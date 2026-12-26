import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { User } from '../auth/entities/user.entity.js';
import type { EbayOrder } from '../channels/ebay/ebay-api.types.js';
import { EbayFulfillmentApiService } from '../channels/ebay/ebay-fulfillment-api.service.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { ebayChannelStatus } from '../orders/order-channel-status.util.js';
import { RbacService } from '../rbac/rbac.service.js';
import {
  ItemLocationsService,
  normalizeSku,
} from '../stock/item-locations.service.js';
import { GONE_STATES } from '../stock/warehouse-sheet.util.js';
import {
  GoogleSheetsClient,
  SheetError,
  type SheetTab,
} from './google-sheets.client.js';
import { StoreListsService } from './store-lists.service.js';
import { cleanTracking, StoreOrdersService } from './store-orders.service.js';
import {
  inStoreVertical,
  StoreWorkspaceAccess,
  storeScopeSql,
} from './store-vertical.scope.js';
import type {
  ChooseWarehouseDto,
  ConfirmTrackingDto,
  SaveOrderSheetDto,
  SheetMode,
  WarehouseLinesDto,
} from './warehouse-orders.dto.js';
import {
  addressText,
  isShortened,
  addRowsRequests,
  countryName,
  missingHeadings,
  readOrderTab,
  rowOf,
  rowTexts,
  spreadsheetId,
  trackingIn,
  warehouseRefusal,
  type OrderTab,
  type RowFacts,
  type SheetColumn,
} from './warehouse-orders.util.js';

/** Who may connect a sheet: it receives buyers' addresses. */
export const SHEET_SETUP_PERMISSION = 'stock.warehouses.manage';
/** A mistake must never fill a sheet: more orders than this wait for the next run. */
const PER_RUN = 20;
/** Finished lines stay on the page this long. */
const RECENT = `interval '14 days'`;
/** Google can still finish a write whose answer never came, so a new try waits. */
const LOST_WRITE_MS = 10 * 60_000;

/** eBay's states in which an order still has to be sent. */
const TO_SEND = ['awaiting_shipment', 'partly_shipped', 'partly_refunded'];
const OVER: Record<string, string> = {
  cancelled: 'The order was cancelled.',
  refunded: 'The order was refunded.',
  payment_failed: 'The payment failed.',
};

export type LineStatus =
  | 'choose' // a person says which warehouse
  | 'test' // would have been written
  | 'queued' // will be written
  | 'writing' // handed to Google, no answer yet
  | 'on_sheet' // the warehouse has it
  | 'problem' // the warehouse can't send it, or the row is gone
  | 'to_confirm' // tracking found
  | 'stop' // cancelled after the warehouse got it
  | 'sent' // eBay knows
  | 'closed'; // a person took care of it, or it ended before

const ON_SHEET: LineStatus[] = ['on_sheet', 'problem', 'to_confirm', 'stop'];

type Sheet = {
  warehouseId: string;
  organizationId: string;
  code: string;
  name: string;
  mode: SheetMode;
  spreadsheetId: string;
  tab: string;
  autoTracking: boolean;
  startedAt: Date | null;
  updatedBy: string | null;
};
type OpenSheet = Sheet & { read: OrderTab; info: SheetTab; timeZone: string };
type Line = {
  id: string;
  storeId: string;
  storeName: string;
  orderId: string;
  warehouseId: string | null;
  status: LineStatus;
  box: string | null;
  sheetRow: number | null;
  trackingNumber: string | null;
  carrier: string | null;
  reason: string | null;
  toldAt: Date | null;
  changedAt: Date;
  channelStatus: string | null;
  orderNumber: string;
  sku: string | null;
  title: string;
  quantity: number;
  itemId: string | null;
  lineItemId: string | null;
  linesInOrder: number;
};
type Place = {
  warehouseId: string;
  warehouseCode: string;
  locationCode: string | null;
  state: string | null;
};

const SHEETS = `SELECT s.warehouse_id AS "warehouseId", s.organization_id AS "organizationId", w.code, w.name, s.mode,
    s.spreadsheet_id AS "spreadsheetId", s.tab, s.auto_tracking AS "autoTracking", s.started_at AS "startedAt", s.updated_by AS "updatedBy"
  FROM warehouse_order_sheets s JOIN warehouses w ON w.id = s.warehouse_id`;

const LINES = `SELECT l.id, l.store_id AS "storeId", st.store_name AS "storeName", l.order_id AS "orderId", l.warehouse_id AS "warehouseId",
    l.status, l.box, l.sheet_row AS "sheetRow", l.tracking_number AS "trackingNumber", l.carrier, l.reason, l.told_at AS "toldAt", l.updated_at AS "changedAt",
    o.channel_status AS "channelStatus", o.external_order_id AS "orderNumber", i.sku, i.title, i.quantity,
    i.external_listing_id AS "itemId", i.external_item_id AS "lineItemId",
    (SELECT count(*)::int FROM order_items x WHERE x.order_id = o.id) AS "linesInOrder"
  FROM warehouse_order_lines l
  JOIN orders o ON o.id = l.order_id
  JOIN order_items i ON i.id = l.order_item_id
  JOIN stores st ON st.id = l.store_id`;

const said = (err: unknown) =>
  err instanceof HttpException || err instanceof SheetError
    ? err.message
    : 'Something went wrong. Omni tries again in a few minutes.';

/**
 * Puts new Fashion orders on the Google Sheet of the warehouse that has the
 * item, reads the tracking numbers the warehouse types there, and gives them to
 * eBay once a person has confirmed them.
 *
 * The sheet itself decides whether an order was written: it is read before every
 * write, so an order that someone typed by hand, or a write whose answer got
 * lost, never leads to a second row. Rules: docs/product/warehouse-orders.md.
 */
@Injectable()
export class WarehouseOrdersService {
  private readonly logger = new Logger(WarehouseOrdersService.name);

  constructor(
    private readonly db: DataSource,
    private readonly google: GoogleSheetsClient,
    private readonly places: ItemLocationsService,
    private readonly fulfillment: EbayFulfillmentApiService,
    private readonly orders: StoreOrdersService,
    private readonly lists: StoreListsService,
    private readonly access: StoreWorkspaceAccess,
    private readonly rbac: RbacService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  // ─── The clock ───

  @Cron('*/2 * * * *', { name: 'warehouse-orders' })
  async scheduled(): Promise<void> {
    if (process.env.WAREHOUSE_ORDERS === '0') return;
    await this.leader.runIfLeader('warehouse-orders', 10 * 60, () =>
      this.sweep(),
    );
  }

  async sweep(): Promise<void> {
    const sheets = await this.db.query<Sheet[]>(
      `${SHEETS} WHERE s.mode <> 'off' ORDER BY w.code`,
    );
    // Orders already with a warehouse are followed on eBay even when its sheet is off.
    const waiting = await this.db.query<Array<{ org: string }>>(
      `SELECT DISTINCT organization_id AS org FROM warehouse_order_lines WHERE status = ANY($1)`,
      [ON_SHEET],
    );
    for (const org of new Set([
      ...sheets.map((s) => s.organizationId),
      ...waiting.map((w) => w.org),
    ]))
      try {
        await this.run(
          org,
          sheets.filter((s) => s.organizationId === org),
        );
      } catch (err) {
        this.logger.warn(
          `Warehouse orders of ${org} stopped: ${(err as Error).message}`,
        );
      }
  }

  private async run(org: string, sheets: Sheet[]): Promise<void> {
    await this.plan(org, sheets);
    if (!(await this.open(org)).length) return;
    const read = await this.readSheets(sheets);
    await this.follow(org, read);
    await this.write(org, read);
    await this.sendAutomatically(org, read);
  }

  private open(org: string): Promise<Line[]> {
    return this.db.query<Line[]>(
      `${LINES} WHERE l.organization_id = $1 AND l.status NOT IN ('sent','closed')
          AND (l.status <> 'test' OR l.created_at > now() - ${RECENT}) ORDER BY o.ordered_at, l.order_id, l.id`,
      [org],
    );
  }

  // ─── New orders: which warehouse? ───

  private async plan(org: string, sheets: Sheet[]): Promise<void> {
    const since = sheets
      .map((s) => s.startedAt)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    if (!since) return;
    const fresh = await this.db.query<
      Array<{
        itemId: string;
        orderId: string;
        storeId: string;
        sku: string | null;
        orderedAt: Date;
      }>
    >(
      `SELECT i.id AS "itemId", o.id AS "orderId", o.store_id AS "storeId", i.sku, o.ordered_at AS "orderedAt"
         FROM orders o JOIN stores s ON s.id = o.store_id JOIN order_items i ON i.order_id = o.id
        WHERE s.organization_id = $1 AND ${storeScopeSql('fashion')} AND o.channel = 'ebay' AND o.external_order_id IS NOT NULL
          AND o.ordered_at >= $2 AND o.channel_status = ANY($3)
          AND NOT EXISTS (SELECT 1 FROM warehouse_order_lines l WHERE l.order_item_id = i.id)
        ORDER BY o.ordered_at LIMIT 300`,
      [org, since, TO_SEND],
    );
    if (!fresh.length) return;
    const found = await this.placesOf(
      org,
      fresh.map((f) => f.sku),
    );
    for (const f of fresh) {
      const plan = this.decide(found(f.sku), sheets, f);
      if (!plan) continue;
      await this.db.query(
        `INSERT INTO warehouse_order_lines (organization_id, store_id, order_id, order_item_id, warehouse_id, status, box, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (order_item_id) DO NOTHING`,
        [
          org,
          f.storeId,
          f.orderId,
          f.itemId,
          plan.warehouseId,
          plan.status,
          plan.box,
          plan.reason,
        ],
      );
    }
  }

  private async placesOf(org: string, skus: Array<string | null>) {
    const { locations } = await this.places.bySkus(
      { organizationId: org, userId: null, warehouseIds: null },
      skus.filter((s): s is string => Boolean(s)),
    );
    const known = locations as Record<string, Place[]>;
    return (sku: string | null): Place[] =>
      known[normalizeSku(sku).toUpperCase()] ?? [];
  }

  /** null = the item is in a warehouse whose sheet Omni does not fill. */
  private decide(
    all: Place[],
    sheets: Sheet[],
    order: { sku: string | null; orderedAt: Date },
  ): {
    warehouseId: string | null;
    status: LineStatus;
    box: string | null;
    reason: string | null;
  } | null {
    const choose = (reason: string) => ({
      warehouseId: null,
      status: 'choose' as const,
      box: null,
      reason,
    });
    if (!order.sku) return choose('The listing has no SKU.');
    const there = all.filter((p) => !GONE_STATES.includes(p.state ?? ''));
    const names = [...new Set(there.map((p) => p.warehouseCode))];
    if (names.length > 1)
      return sheets.some((s) => names.includes(s.code))
        ? choose(
            `The item is in ${names.length} warehouses: ${names.join(', ')}.`,
          )
        : null;
    if (!there.length)
      return choose(
        all.length
          ? `Omni has this item as already sent from ${all[0].warehouseCode}.`
          : 'The SKU is not on any warehouse sheet.',
      );
    const sheet = sheets.find((s) => s.warehouseId === there[0].warehouseId);
    if (!sheet?.startedAt || order.orderedAt < sheet.startedAt) return null;
    return {
      warehouseId: sheet.warehouseId,
      status: sheet.mode === 'test' ? 'test' : 'queued',
      box: this.boxes(there),
      reason: null,
    };
  }

  private boxes(places: Place[]): string | null {
    const codes = [
      ...new Set(places.map((p) => p.locationCode).filter(Boolean)),
    ];
    return codes.length ? codes.join(', ').slice(0, 40) : null;
  }

  // ─── What the sheets say ───

  private async readSheets(sheets: Sheet[]): Promise<OpenSheet[]> {
    const read = await Promise.all(
      sheets.map(async (s): Promise<OpenSheet | null> => {
        try {
          const book = await this.google.open(s.spreadsheetId);
          const info = book.tabs.find((t) => t.title === s.tab);
          if (!info)
            throw new SheetError(
              `The tab "${s.tab}" is not there any more.`,
              true,
            );
          const tab = readOrderTab(
            await this.google.values(s.spreadsheetId, s.tab),
          );
          const missing = tab ? missingHeadings(tab) : ['Order ID', 'SKU'];
          if (!tab || missing.length)
            throw new SheetError(
              `The headings of the tab "${s.tab}" changed. Missing: ${missing.join(', ')}.`,
              true,
            );
          await this.db.query(
            `UPDATE warehouse_order_sheets SET read_at = now(), error = NULL WHERE warehouse_id = $1`,
            [s.warehouseId],
          );
          return { ...s, read: tab, info, timeZone: book.timeZone };
        } catch (err) {
          await this.sheetFailed(s, err);
          return null;
        }
      }),
    );
    return read.filter((s): s is OpenSheet => s !== null);
  }

  private async sheetFailed(s: Sheet, err: unknown): Promise<void> {
    this.logger.warn(`Order sheet ${s.code}: ${(err as Error).message}`);
    await this.db.query(
      `UPDATE warehouse_order_sheets SET error = $2 WHERE warehouse_id = $1`,
      [s.warehouseId, said(err)],
    );
  }

  /** Brings every open line up to date with its sheet and with eBay's state. */
  private async follow(org: string, sheets: OpenSheet[]): Promise<void> {
    for (const line of await this.open(org)) {
      const own = sheets.find((s) => s.warehouseId === line.warehouseId);
      const next = this.next(line, own, sheets);
      if (next) await this.save(line, next);
    }
  }

  private next(
    line: Line,
    own: OpenSheet | undefined,
    sheets: OpenSheet[],
  ): (Partial<Line> & { addedBy?: 'omni' | 'hand' }) | null {
    const state = line.channelStatus ?? '';
    const onSheet = ON_SHEET.includes(line.status);
    if (line.status === 'test') {
      // Compares what Omni would do with what the team did.
      const at = sheets
        .map((s) => ({ s, row: rowOf(s.read, line) }))
        .find((x) => x.row && x.row !== 'other');
      if (!at || at.row === 'other' || !at.row) return null;
      const reason =
        at.s === own
          ? null
          : `The team put this order on the sheet of ${at.s.name}.`;
      return line.sheetRow === at.row.row && line.reason === reason
        ? null
        : { sheetRow: at.row.row, reason };
    }
    if (line.status === 'writing') {
      // The answer got lost: the sheet knows. Not readable now: next time.
      if (!own) return null;
      const row = rowOf(own.read, line);
      if (row && row !== 'other')
        return { status: 'on_sheet', sheetRow: row.row, reason: null };
      return Date.now() - line.changedAt.getTime() > LOST_WRITE_MS
        ? { status: 'queued', reason: null }
        : null;
    }
    if (state === 'shipped')
      return onSheet
        ? { status: 'sent', reason: null }
        : {
            status: 'closed',
            reason: 'It was already marked as sent on eBay.',
          };
    if (OVER[state]) {
      if (!onSheet) return { status: 'closed', reason: OVER[state] };
      return line.status === 'stop' && line.reason === OVER[state]
        ? null
        : { status: 'stop', reason: OVER[state], toldAt: null };
    }
    if (state === 'cancel_requested')
      return onSheet && line.status !== 'stop'
        ? {
            status: 'stop',
            reason: 'The buyer asked to cancel. Answer that first.',
            toldAt: null,
          }
        : null;
    if (!TO_SEND.includes(state)) return null;

    if (line.status === 'choose' || line.status === 'queued') {
      // Someone was faster, maybe on the sheet of another warehouse.
      for (const s of own
        ? [own, ...sheets.filter((x) => x !== own)]
        : sheets) {
        const row = rowOf(s.read, line);
        if (row === 'other')
          return line.status === 'choose'
            ? null
            : {
                status: 'choose',
                warehouseId: null,
                reason: `Order ${line.orderNumber} is on the sheet of ${s.name}, but not with this SKU.`,
              };
        // A sheet on test run is only compared, never followed.
        if (row && s.mode === 'on')
          return {
            status: 'on_sheet',
            warehouseId: s.warehouseId,
            sheetRow: row.row,
            reason: null,
            addedBy: 'hand',
          };
      }
      return null;
    }
    if (!own) return null;

    const row = rowOf(own.read, line);
    if (!row || row === 'other')
      return line.status === 'problem' && !line.sheetRow
        ? null
        : {
            status: 'problem',
            sheetRow: null,
            reason: `The row of this order is not on the sheet of ${own.name} any more.`,
          };
    // Told to stop, then the cancellation was turned down: tell the warehouse again.
    const here = {
      sheetRow: row.row,
      ...(line.status === 'stop' ? { toldAt: null } : {}),
    };
    const refusal = warehouseRefusal(row);
    const typed =
      trackingIn(own.read, row) ??
      // Two items in one parcel: the number is often only on the first row.
      own.read.rows
        .filter((r) => r.order === row.order && r !== row)
        .map((r) => trackingIn(own.read, r))
        .filter((t) => t !== null)
        .map((t) => ({
          ...t,
          issue:
            t.issue ??
            'The number is only on another row of this order. Is it one parcel?',
        }))[0];
    if (typed) {
      const issue = refusal ?? typed.issue;
      if (
        line.status !== 'to_confirm' ||
        line.trackingNumber !== typed.tracking ||
        line.carrier !== typed.carrier
      )
        return {
          ...here,
          status: 'to_confirm',
          trackingNumber: typed.tracking,
          carrier: typed.carrier,
          reason: issue,
        };
      // A reason that is there may be eBay's answer, so it stays.
      if (issue && !line.reason) return { ...here, reason: issue };
      return line.sheetRow === row.row ? null : here;
    }
    const cleared = { trackingNumber: null, carrier: null };
    if (refusal)
      return line.status === 'problem' && line.reason === refusal
        ? null
        : { ...here, ...cleared, status: 'problem', reason: refusal };
    return line.status === 'on_sheet' && line.sheetRow === row.row
      ? null
      : { ...here, ...cleared, status: 'on_sheet', reason: null };
  }

  private async save(
    line: Line,
    next: Partial<Line> & { addedBy?: 'omni' | 'hand' },
  ): Promise<void> {
    const m = { ...line, ...next };
    // Only from the state it was read in: a person may have been faster.
    await this.db.query(
      `UPDATE warehouse_order_lines SET status = $3::text, warehouse_id = $4, sheet_row = $5, tracking_number = $6, carrier = $7,
              reason = $8, told_at = $9,
              added_by = COALESCE(added_by, $10::varchar, CASE WHEN $2::text = 'writing' AND $3::text = 'on_sheet' THEN 'omni' END),
              added_at = CASE WHEN $3::text = 'on_sheet' THEN COALESCE(added_at, now()) ELSE added_at END,
              sent_at = CASE WHEN $3::text = 'sent' THEN COALESCE(sent_at, now()) END, updated_at = now()
        WHERE id = $1 AND status = $2::text`,
      [
        line.id,
        line.status,
        m.status,
        m.warehouseId,
        m.sheetRow,
        m.trackingNumber,
        m.carrier,
        m.reason,
        m.toldAt,
        next.addedBy ?? null,
      ],
    );
    Object.assign(line, next);
  }

  // ─── Writing ───

  private async write(org: string, sheets: OpenSheet[]): Promise<void> {
    const queued = (await this.open(org)).filter((l) => l.status === 'queued');
    for (const sheet of sheets.filter((s) => s.mode === 'on')) {
      const ready: Array<{
        line: Line;
        texts: Partial<Record<SheetColumn, string>>;
      }> = [];
      const live = new Map<string, EbayOrder | null>();
      for (const line of queued
        .filter((l) => l.warehouseId === sheet.warehouseId)
        .slice(0, PER_RUN)) {
        if (!live.has(line.orderId))
          live.set(
            line.orderId,
            await this.fulfillment
              .getOrder(line.storeId, line.orderNumber)
              .catch(() => null),
          );
        const ebay = live.get(line.orderId);
        if (!ebay) {
          await this.save(line, {
            reason: 'eBay could not be asked about this order yet.',
          });
          continue;
        }
        // Cancelled or sent a moment ago: the order poll brings that next.
        if (!TO_SEND.includes(ebayChannelStatus(ebay) ?? '')) continue;
        const step = ebay.fulfillmentStartInstructions?.[0]?.shippingStep;
        const address = addressText(step?.shipTo, step?.shipToReferenceId);
        if (!address) {
          await this.save(line, { reason: 'eBay gives no full address.' });
          continue;
        }
        ready.push({
          line,
          texts: rowTexts(this.facts(line, address), sheet.timeZone),
        });
      }
      if (ready.length) await this.addRows(sheet, ready);
    }
  }

  private facts(line: Line, address: string): RowFacts {
    return {
      storeName: line.storeName,
      orderNumber: line.orderNumber,
      itemId: line.itemId,
      title: line.title,
      sku: line.sku ?? '',
      box: line.box,
      quantity: line.quantity,
      address,
    };
  }

  private async addRows(
    sheet: OpenSheet,
    ready: Array<{ line: Line; texts: Partial<Record<SheetColumn, string>> }>,
  ): Promise<void> {
    // eBay took a moment: someone may have typed one of these orders by now.
    try {
      const now = readOrderTab(
        await this.google.values(sheet.spreadsheetId, sheet.tab),
      );
      if (!now || missingHeadings(now).length) return;
      sheet.read = now;
    } catch (err) {
      await this.sheetFailed(sheet, err);
      return;
    }
    ready = ready.filter((r) => !rowOf(sheet.read, r.line));
    // Claimed before Google is called, so nothing can write it a second time.
    const claimed = await this.db.query<[Array<{ id: string }>, number]>(
      `UPDATE warehouse_order_lines SET status = 'writing', reason = NULL, updated_at = now()
        WHERE id = ANY($1) AND status = 'queued' RETURNING id`,
      [ready.map((r) => r.line.id)],
    );
    const ids = new Set(claimed[0].map((r) => r.id));
    const rows = ready.filter((r) => ids.has(r.line.id));
    if (!rows.length) return;
    try {
      await this.google.change(
        sheet.spreadsheetId,
        addRowsRequests(
          sheet.read,
          sheet.info,
          rows.map((r) => r.texts),
        ),
      );
    } catch (err) {
      // Without an answer it stays "writing", and the sheet decides next time.
      if (err instanceof SheetError && err.sure)
        await this.db.query(
          `UPDATE warehouse_order_lines SET status = 'queued', updated_at = now() WHERE id = ANY($1) AND status = 'writing'`,
          [[...ids]],
        );
      await this.sheetFailed(sheet, err);
      return;
    }
    for (const [i, { line }] of rows.entries())
      await this.save(
        { ...line, status: 'writing', reason: null },
        { status: 'on_sheet', sheetRow: sheet.read.lastRow + 1 + i },
      );
    this.logger.log(`${rows.length} order line(s) written for ${sheet.code}`);
  }

  // ─── Tracking to eBay ───

  /** Sheets on automatic: in the name of the person who switched that on. */
  private async sendAutomatically(
    org: string,
    sheets: OpenSheet[],
  ): Promise<void> {
    const auto = sheets.filter((s) => s.autoTracking && s.mode === 'on');
    if (!auto.length) return;
    const lines = (await this.open(org)).filter(
      (l) => l.status === 'to_confirm' && !l.reason && l.carrier,
    );
    for (const sheet of auto) {
      const user =
        sheet.updatedBy &&
        (await this.db.getRepository(User).findOneBy({ id: sheet.updatedBy }));
      if (!user || !(await this.access.may(user, 'ship', 'fashion'))) {
        await this.sheetFailed(
          sheet,
          new SheetError(
            'Tracking is not sent by itself: the person who switched that on may not send orders any more.',
            true,
          ),
        );
        continue;
      }
      const parcels = new Map<string, Line[]>();
      for (const l of lines.filter(
        (x) => x.warehouseId === sheet.warehouseId,
      )) {
        const key = `${l.orderId}:${l.trackingNumber}`;
        parcels.set(key, [...(parcels.get(key) ?? []), l]);
      }
      for (const parcel of parcels.values())
        await inStoreVertical('fashion', () =>
          this.sendParcel(
            user,
            org,
            parcel,
            parcel[0].carrier!,
            parcel[0].trackingNumber!,
          ),
        ).catch((err: Error) =>
          this.logger.warn(
            `Tracking of ${parcel[0].orderNumber} not sent: ${err.message}`,
          ),
        );
    }
  }

  private async sendParcel(
    user: User,
    org: string,
    lines: Line[],
    carrier: string,
    tracking: string,
  ): Promise<{ result: string }> {
    const ids = lines.map((l) => l.id);
    const lineItemIds = lines.map((l) => l.lineItemId);
    if (lineItemIds.some((i) => !i))
      throw new BadRequestException(
        'eBay gave no line number for this order. Send it from the orders of the store.',
      );
    try {
      const done = await this.orders.ship(
        user,
        lines[0].storeId,
        lines[0].orderId,
        {
          organizationId: org,
          carrier,
          trackingNumber: tracking,
          lineItemIds: lineItemIds as string[],
        },
      );
      await this.db.query(
        `UPDATE warehouse_order_lines SET status = 'sent', tracking_number = $2, carrier = $3, reason = NULL,
                sent_at = now(), sent_by = $4, updated_at = now() WHERE id = ANY($1)`,
        [ids, tracking, carrier, user.id],
      );
      return done;
    } catch (err) {
      // With a reason a person has to look; it is never tried again by itself.
      await this.db.query(
        `UPDATE warehouse_order_lines SET reason = $2, updated_at = now() WHERE id = ANY($1) AND status <> 'sent'`,
        [ids, said(err)],
      );
      throw err;
    }
  }

  // ─── The page ───

  async page(user: User, org: string) {
    const { stores } = await this.lists.stores(user, org);
    const [lines, sheets, warehouses, setup] = await Promise.all([
      this.db.query<Array<Line & Record<string, unknown>>>(
        `SELECT x.*, l.added_by AS "addedBy", l.added_at AS "addedAt", l.sent_at AS "sentAt", l.created_at AS "createdAt", l.updated_at AS "updatedAt",
                o.ordered_at AS "orderedAt", o.ship_by AS "shipBy", u.name AS "sentBy",
                CASE WHEN l.status IN ('choose','test','queued') THEN json_build_object('fullName', o.shipping_name, 'contactAddress', json_build_object(
                  'addressLine1', o.shipping_address_1, 'addressLine2', o.shipping_address_2, 'city', o.shipping_city,
                  'stateOrProvince', o.shipping_state, 'postalCode', o.shipping_zip, 'countryCode', o.shipping_country)) END AS "shipTo"
           FROM (${LINES}) x JOIN warehouse_order_lines l ON l.id = x.id JOIN orders o ON o.id = l.order_id
           LEFT JOIN users u ON u.id = l.sent_by
          WHERE l.organization_id = $1 AND l.store_id = ANY($2)
            AND (l.status NOT IN ('sent','closed','test') OR l.updated_at > now() - ${RECENT})
          ORDER BY o.ordered_at DESC, l.order_id, l.id LIMIT 500`,
        [org, stores.map((s) => s.storeId)],
      ),
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT x.*, s.spreadsheet_title AS title, s.read_at AS "readAt", s.error, u.name AS "updatedByName"
           FROM (${SHEETS}) x JOIN warehouse_order_sheets s ON s.warehouse_id = x."warehouseId" LEFT JOIN users u ON u.id = s.updated_by
          WHERE s.organization_id = $1 ORDER BY x.code`,
        [org],
      ),
      this.db.query<Array<{ id: string; code: string; name: string }>>(
        `SELECT id, code, name FROM warehouses WHERE organization_id = $1 AND active ORDER BY code`,
        [org],
      ),
      this.maySetUp(user),
    ]);
    return {
      lines: lines.map(({ shipTo, ...l }) => ({
        ...l,
        preview: shipTo
          ? rowTexts(
              this.facts(
                l,
                addressText(shipTo as Parameters<typeof addressText>[0]) ??
                  countryName(null),
              ),
              'UTC',
              new Date(l.createdAt as string),
            )
          : null,
      })),
      sheets,
      warehouses,
      canEdit: stores.filter((s) => s.canEdit).map((s) => s.storeId),
      maySetUp: setup,
      shareWith: setup ? this.accountEmail() : null,
    };
  }

  private accountEmail(): string | null {
    try {
      return this.google.accountEmail();
    } catch {
      return null; // The key on the server can't be read.
    }
  }

  private maySetUp(user: User): Promise<boolean> {
    return this.rbac.userHasPermission(user.id, SHEET_SETUP_PERMISSION);
  }

  private async assertMaySetUp(user: User, org: string): Promise<void> {
    await this.lists.stores(user, org); // workspace membership
    if (!(await this.maySetUp(user)))
      throw new ForbiddenException(
        'Your account may not connect warehouse sheets. Ask an admin.',
      );
  }

  /** Looks at a sheet and says which of its tabs can take orders. Changes nothing. */
  async check(user: User, org: string, link: string) {
    await this.assertMaySetUp(user, org);
    const id = spreadsheetId(link);
    if (!id)
      throw new BadRequestException(
        'This is not a link of a Google Sheet. Open the sheet and copy the address from the browser.',
      );
    try {
      const { google, canEdit } = await this.google.access(id);
      if (!google)
        throw new SheetError(
          'This is an Excel file opened in Google Sheets. In Google Sheets choose File → Save as Google Sheets, and use the link of the new file.',
          true,
        );
      const book = await this.google.open(id);
      const tabs = await Promise.all(
        book.tabs
          .filter((t) => !t.hidden)
          .slice(0, 20)
          .map(async (t) => {
            const tab = readOrderTab(await this.google.values(id, t.title, 10));
            return {
              title: t.title,
              missing: tab ? missingHeadings(tab) : null,
            };
          }),
      );
      return { id, title: book.title, canEdit, tabs };
    } catch (err) {
      if (err instanceof SheetError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  async saveSheet(user: User, dto: SaveOrderSheetDto) {
    const org = dto.organizationId;
    const checked = await this.check(user, org, dto.link).catch(
      (err: unknown) => {
        // A sheet that can't be opened any more must still be possible to switch off.
        if (dto.mode === 'off' && err instanceof BadRequestException)
          return null;
        throw err;
      },
    );
    const id = checked?.id ?? spreadsheetId(dto.link);
    if (!id)
      throw new BadRequestException('This is not a link of a Google Sheet.');
    const tab = checked?.tabs.find((t) => t.title === dto.tab);
    if (dto.mode !== 'off') {
      if (!tab?.missing)
        throw new BadRequestException(
          'This tab has no headings for the order number and the SKU.',
        );
      if (tab.missing.length)
        throw new BadRequestException(
          `This tab has no heading for: ${tab.missing.join(', ')}.`,
        );
    }
    if (dto.mode === 'on' && !checked?.canEdit)
      throw new BadRequestException(
        `Omni may only read this sheet. Share it with ${this.accountEmail() ?? 'the service account'} as Editor.`,
      );
    await this.db.transaction(async (tx) => {
      const [warehouse] = await tx.query<Array<{ id: string }>>(
        `SELECT id FROM warehouses WHERE id = $1 AND organization_id = $2 AND active FOR UPDATE`,
        [dto.warehouseId, org],
      );
      if (!warehouse) throw new NotFoundException('Warehouse was not found');
      const [taken] = await tx.query<Array<{ name: string }>>(
        `SELECT w.name FROM warehouse_order_sheets s JOIN warehouses w ON w.id = s.warehouse_id
          WHERE s.spreadsheet_id = $1 AND s.tab = $2 AND s.warehouse_id <> $3`,
        [id, dto.tab, dto.warehouseId],
      );
      if (taken)
        throw new BadRequestException(
          `This tab is already the order sheet of another warehouse.`,
        );
      // Only orders from the moment of switching on: older ones are already
      // with the warehouses, on whatever way they got there.
      await tx.query(
        `INSERT INTO warehouse_order_sheets AS s
           (warehouse_id, organization_id, mode, spreadsheet_id, spreadsheet_title, tab, auto_tracking, started_at, updated_by)
         VALUES ($1, $2, $3::text, $4, $5, $6, $7, CASE WHEN $3::text <> 'off' THEN now() END, $8)
         ON CONFLICT (warehouse_id) DO UPDATE SET
           mode = excluded.mode, spreadsheet_id = excluded.spreadsheet_id,
           spreadsheet_title = COALESCE(excluded.spreadsheet_title, s.spreadsheet_title), tab = excluded.tab,
           auto_tracking = excluded.auto_tracking, error = NULL, updated_by = excluded.updated_by, updated_at = now(),
           started_at = CASE WHEN s.mode = excluded.mode THEN s.started_at ELSE excluded.started_at END`,
        [
          dto.warehouseId,
          org,
          dto.mode,
          id,
          checked?.title ?? null,
          dto.tab,
          dto.autoTracking,
          user.id,
        ],
      );
      // Previews and unwritten lines of the old mode mean nothing any more.
      if (dto.mode !== 'on')
        await tx.query(
          `DELETE FROM warehouse_order_lines WHERE warehouse_id = $1 AND status = 'queued'`,
          [dto.warehouseId],
        );
      if (dto.mode !== 'test')
        await tx.query(
          `DELETE FROM warehouse_order_lines WHERE warehouse_id = $1 AND status = 'test'`,
          [dto.warehouseId],
        );
      await tx.query(
        `DELETE FROM warehouse_order_lines WHERE organization_id = $1 AND status = 'choose'
            AND NOT EXISTS (SELECT 1 FROM warehouse_order_sheets s WHERE s.organization_id = $1 AND s.mode <> 'off')`,
        [org],
      );
    });
    return { mode: dto.mode };
  }

  // ─── What a person decides ───

  /** The lines, when the user may work in the stores they belong to. */
  private async mine(user: User, org: string, ids: string[]): Promise<Line[]> {
    const { stores } = await this.lists.stores(user, org);
    const editable = new Set(
      stores.filter((s) => s.canEdit).map((s) => s.storeId),
    );
    const lines = await this.db.query<Line[]>(
      `${LINES} WHERE l.organization_id = $1 AND l.id = ANY($2)`,
      [org, ids],
    );
    if (lines.length !== new Set(ids).size)
      throw new NotFoundException('This order is not on the list any more.');
    if (lines.some((l) => !editable.has(l.storeId)))
      throw new ForbiddenException('You may not send orders of this store.');
    return lines;
  }

  async choose(user: User, id: string, dto: ChooseWarehouseDto) {
    const [line] = await this.mine(user, dto.organizationId, [id]);
    if (!dto.warehouseId) {
      const mayClose =
        ['choose', 'queued', 'problem', 'on_sheet'].includes(line.status) ||
        (line.status === 'stop' && OVER[line.channelStatus ?? '']);
      if (!mayClose)
        throw new BadRequestException(
          'This line can not be taken off the list.',
        );
      await this.save(line, {
        status: 'closed',
        reason: `${line.reason ? `${line.reason} ` : ''}Taken care of by ${user.name ?? user.email}.`,
      });
      return { status: line.status };
    }
    if (!['choose', 'queued'].includes(line.status))
      throw new BadRequestException(
        'The warehouse already has this order, so it can not be moved to another sheet here.',
      );
    const [sheet] = await this.db.query<Sheet[]>(
      `${SHEETS} WHERE s.organization_id = $1 AND s.warehouse_id = $2 AND s.mode <> 'off'`,
      [dto.organizationId, dto.warehouseId],
    );
    if (!sheet)
      throw new BadRequestException(
        'The order sheet of this warehouse is switched off.',
      );
    const there = (await this.placesOf(dto.organizationId, [line.sku]))(
      line.sku,
    ).filter((p) => p.warehouseId === sheet.warehouseId);
    line.box = this.boxes(there);
    await this.db.query(
      `UPDATE warehouse_order_lines SET box = $2 WHERE id = $1`,
      [id, line.box],
    );
    await this.save(line, {
      status: sheet.mode === 'test' ? 'test' : 'queued',
      warehouseId: sheet.warehouseId,
      reason: null,
    });
    return { status: line.status };
  }

  /** The warehouse was told about these lines (new ones, or ones to stop). */
  async told(user: User, dto: WarehouseLinesDto) {
    await this.mine(user, dto.organizationId, dto.lineIds);
    await this.db.query(
      `UPDATE warehouse_order_lines SET told_at = now(), updated_at = now() WHERE id = ANY($1)`,
      [dto.lineIds],
    );
    return { told: dto.lineIds.length };
  }

  /** A person confirms the tracking of one parcel; eBay gets it now. */
  async confirm(user: User, dto: ConfirmTrackingDto) {
    const lines = await this.mine(user, dto.organizationId, dto.lineIds);
    if (new Set(lines.map((l) => l.orderId)).size > 1)
      throw new BadRequestException('One parcel belongs to one order.');
    if (
      lines.some(
        (l) => !['to_confirm', 'on_sheet', 'problem'].includes(l.status),
      )
    )
      throw new BadRequestException(
        'This order can not be marked as sent from here. Load the list again.',
      );
    const tracking = cleanTracking(dto.trackingNumber);
    if (!tracking || isShortened(tracking))
      throw new BadRequestException('Enter the whole tracking number.');
    return this.sendParcel(
      user,
      dto.organizationId,
      lines,
      dto.carrier.trim(),
      tracking,
    );
  }
}
