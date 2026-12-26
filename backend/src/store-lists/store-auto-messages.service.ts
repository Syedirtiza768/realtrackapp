import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, type EntityManager } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import {
  assertTradingOk,
  messageToBuyerRequest,
  plainTitle,
  TradingRefusal,
} from '../channels/ebay/ebay-trading-desk.util.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';
import { isExpiredLoginError } from '../orders/order-import-ebay.service.js';
import {
  fill,
  measurementPatch,
  measurementsOf,
  measurementText,
  MESSAGE_MAX,
  messageProblems,
  placeholdersIn,
  SUGGESTED_MESSAGES,
  type ItemMeasurements,
} from './auto-message.util.js';
import type {
  CopyMessagesDto,
  MessageListQueryDto,
  MessageMode,
  MessageModeDto,
  MessageTextDto,
  MessageView,
  SaveMeasurementsDto,
  SaveMessageRuleDto,
} from './store-auto-messages.dto.js';
import { StoreListsService } from './store-lists.service.js';
import { ebayMessage, isUnclear } from './store-order-actions.service.js';
import { storeScopeSql } from './store-vertical.scope.js';

/** Automatic messages stop when this few Trading calls are left; people go on. */
export const AUTO_MESSAGE_RESERVE = 200;
/** eBay allows 75 messages a minute per store; one run never comes near it. */
const PER_RUN = 40;
const PAGE = 50;
/** A thank-you that comes days late does more harm than none. */
const LATE_DAYS = { queued: 3, waiting: 7 };
/** A message still "sending" after this lost its process (a restart). */
const STUCK = `interval '10 minutes'`;
const UNCLEAR =
  'eBay did not answer, so it is not certain whether the buyer got this. Look at the messages on eBay before sending it again.';

/** eBay's state of an order a message may still go out for. */
const GOOD = [
  'awaiting_shipment',
  'partly_shipped',
  'partly_refunded',
  'shipped',
];
/** The buyer's order is over: a message would only annoy. */
const OVER: Record<string, string> = {
  cancelled: 'The order was cancelled.',
  refunded: 'The order was refunded.',
  payment_failed: 'The payment failed.',
};

const EVENT_AT = `CASE r.trigger WHEN 'sold' THEN o.ordered_at WHEN 'shipped' THEN o.shipped_at ELSE o.delivered_at END`;
/** Orders and rules that belong together; aliases s, st, r, o. */
const PLAN_FROM = `store_message_settings s
  JOIN stores st ON st.id = s.store_id
  JOIN store_message_rules r ON r.store_id = s.store_id AND r.enabled AND r.archived_at IS NULL
  JOIN orders o ON o.store_id = s.store_id AND o.channel = 'ebay'
   AND o.ordered_at >= GREATEST(s.started_at, r.active_from)
   AND o.channel_status = ANY($1)
 WHERE s.mode <> 'off' AND ${EVENT_AT} IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM store_messages m WHERE m.order_id = o.id AND m.rule_id = r.id)`;

/** The lines of an order with their catalogue item (same workspace, same SKU). */
const ITEMS = `COALESCE((SELECT json_agg(json_build_object('itemId', i.external_listing_id, 'sku', i.sku, 'title', i.title,
      'transactionId', i.transaction_id, 'productId', c.id, 'attributes', c.vertical_attributes) ORDER BY i.created_at, i.id)
    FROM order_items i
    LEFT JOIN LATERAL (SELECT p.id, p.vertical_attributes FROM catalog_products p
       WHERE p.sku = i.sku AND p.vertical = 'fashion' AND (p.organization_id = st.organization_id OR p.organization_id IS NULL)
       ORDER BY p."updatedAt" DESC LIMIT 1) c ON true
   WHERE i.order_id = o.id), '[]'::json)`;

type OrderLine = {
  itemId: string | null;
  sku: string | null;
  title: string;
  transactionId: string | null;
  productId: string | null;
  attributes: Record<string, unknown> | null;
};
type OrderFacts = {
  buyer: string | null;
  orderNumber: string;
  trackingNumber: string | null;
  carrier: string | null;
  storeName: string;
  items: OrderLine[];
};
type OpenMessage = OrderFacts & {
  id: string;
  storeId: string;
  marketplaceId: string;
  status: 'queued' | 'waiting';
  waitFor: string | null;
  test: boolean;
  dueAt: Date;
  mode: MessageMode;
  active: boolean;
  connected: boolean;
  channelStatus: string | null;
  subject: string;
  body: string;
};
type Rendered =
  | {
      ready: true;
      subject: string;
      body: string;
      itemId: string;
      buyer: string;
    }
  | { ready: false; skip: string }
  | { ready: false; waitFor: string; reason: string };

const itemNames = (items: OrderLine[]) => {
  const titles = items.map((i) => plainTitle(i.title));
  return titles.length > 2
    ? `${titles[0]} and ${titles.length - 1} more items`
    : titles.join(' and ');
};

const waitingFor = (m: ItemMeasurements, line: OrderLine) =>
  m.state === 'unit'
    ? `${line.sku ?? line.title}: inches or centimetres?`
    : `${line.sku ?? line.title}: ${line.productId ? 'no measurements' : 'not in the Fashion catalogue'}`;

/** The message as the buyer would read it, or why it can't go out (yet). */
export function renderMessage(
  subject: string,
  body: string,
  order: OrderFacts,
): Rendered {
  const line = order.items.find((i) => i.itemId);
  if (!order.buyer || !line?.itemId)
    return {
      ready: false,
      skip: 'eBay gave no buyer or listing for this order.',
    };
  const used = placeholdersIn(`${subject}\n${body}`);
  const values: Record<string, string> = {
    buyer: order.buyer,
    items: itemNames(order.items),
    order_number: order.orderNumber,
    store_name: order.storeName,
  };
  if (used.has('measurements')) {
    const measured = order.items.map((i) => ({
      line: i,
      title: i.title,
      measurements: measurementsOf(i.attributes),
    }));
    const open = measured.filter((m) =>
      ['unit', 'missing'].includes(m.measurements.state),
    );
    if (open.length)
      return {
        ready: false,
        waitFor: 'measurements',
        reason: open.map((m) => waitingFor(m.measurements, m.line)).join('; '),
      };
    values.measurements = measurementText(measured);
    if (!values.measurements)
      return {
        ready: false,
        skip: 'Nothing in this order is measured (no garment).',
      };
  }
  if (used.has('tracking_number') || used.has('carrier')) {
    if (!order.trackingNumber || !order.carrier)
      return {
        ready: false,
        waitFor: 'tracking',
        reason: 'eBay has no tracking number for this order yet.',
      };
    values.tracking_number = order.trackingNumber;
    values.carrier = order.carrier;
  }
  if (used.has('feedback_link')) {
    if (!line.transactionId)
      return {
        ready: false,
        waitFor: 'feedback_link',
        reason: 'The sale number for the feedback link is not known yet.',
      };
    values.feedback_link = `https://www.ebay.com/fdbk/leave_single_feedback?item_id=${line.itemId}&transaction_id=${line.transactionId}`;
  }
  const out = {
    subject: fill(subject, values).replace(/\s+/g, ' ').trim().slice(0, 200),
    body: fill(body, values).trim(),
  };
  if (out.body.length > MESSAGE_MAX)
    return {
      ready: false,
      skip: `With this order's details the message is ${out.body.length} characters long; eBay allows ${MESSAGE_MAX}.`,
    };
  return { ready: true, ...out, itemId: line.itemId, buyer: order.buyer };
}

/**
 * Sends the messages a store has set up, at their time, to the buyers of its
 * orders. Every message is one row per order and rule, claimed in the database
 * before eBay is called, so a restart or a second server can't send it twice.
 * When eBay's answer is missing the message is never repeated by itself.
 * Rules: docs/product/auto-messages.md.
 */
@Injectable()
export class StoreAutoMessagesService {
  private readonly logger = new Logger(StoreAutoMessagesService.name);

  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly trading: EbayTradingApiService,
    private readonly quota: EbayTradingQuotaService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  // ─── The clock ───

  @Cron('* * * * *', { name: 'store-auto-messages' })
  async scheduled(): Promise<void> {
    if (process.env.STORE_AUTO_MESSAGES === '0') return;
    await this.leader.runIfLeader('store-auto-messages', 5 * 60, () =>
      this.sweep(),
    );
  }

  async sweep(): Promise<void> {
    await this.db.query(
      `INSERT INTO store_messages (organization_id, store_id, rule_id, order_id, test, due_at)
       SELECT s.organization_id, s.store_id, r.id, o.id, s.mode = 'test', ${EVENT_AT} + r.delay_minutes * interval '1 minute'
         FROM ${PLAN_FROM} AND ${EVENT_AT} + r.delay_minutes * interval '1 minute' <= now()
       ON CONFLICT (order_id, rule_id) DO NOTHING`,
      [GOOD],
    );
    await this.db.query(
      `UPDATE store_messages SET status = 'unknown', reason = $1, updated_at = now()
        WHERE status = 'sending' AND updated_at < now() - ${STUCK}`,
      [UNCLEAR],
    );
    const open = await this.open();
    let sent = 0;
    let allowed: boolean | null = null;
    const down = new Set<string>();
    for (const m of open) {
      const stop = this.stopReason(m);
      if (stop) {
        await this.close(m.id, 'skipped', stop);
        continue;
      }
      // Unpaid, or the buyer asked to cancel: decided later.
      if (!GOOD.includes(m.channelStatus ?? '')) continue;
      const out = renderMessage(m.subject, m.body, m);
      if (!out.ready) {
        if ('skip' in out) await this.close(m.id, 'skipped', out.skip);
        else if (m.status !== 'waiting' || m.waitFor !== out.waitFor)
          await this.db.query(
            `UPDATE store_messages SET status = 'waiting', wait_for = $2, reason = $3, updated_at = now()
              WHERE id = $1 AND status IN ('queued','waiting')`,
            [m.id, out.waitFor, out.reason],
          );
        continue;
      }
      if (m.test) {
        await this.db.query(
          `UPDATE store_messages SET status = 'test', subject = $2, body = $3, wait_for = NULL, reason = NULL, updated_at = now()
            WHERE id = $1 AND status IN ('queued','waiting')`,
          [m.id, out.subject, out.body],
        );
        continue;
      }
      if (!m.connected || down.has(m.storeId) || sent >= PER_RUN) continue;
      allowed ??= await this.allowance();
      if (!allowed) continue;
      sent++;
      if (!(await this.send(m, out))) down.add(m.storeId);
    }
    if (allowed === false)
      this.logger.warn(
        'Automatic messages wait: few eBay calls are left today, or the number could not be read',
      );
    if (sent) this.logger.log(`${sent} automatic message(s) handed to eBay`);
  }

  private open(): Promise<OpenMessage[]> {
    return this.db.query<OpenMessage[]>(
      `SELECT m.id, m.store_id AS "storeId", m.status, m.wait_for AS "waitFor", m.test, m.due_at AS "dueAt",
              COALESCE(NULLIF(st.ebay_marketplace_id, ''), st.config->>'marketplace', 'EBAY_US') AS "marketplaceId",
              COALESCE(s.mode, 'off') AS mode, r.enabled AND r.archived_at IS NULL AS active, r.subject, r.body,
              EXISTS (SELECT 1 FROM connected_ebay_accounts a WHERE a.primary_store_id = st.id AND a.connection_status = 'active') AS connected,
              st.store_name AS "storeName", o.channel_status AS "channelStatus", o.buyer_username AS buyer,
              o.external_order_id AS "orderNumber", o.tracking_number AS "trackingNumber", o.tracking_carrier AS carrier,
              ${ITEMS} AS items
         FROM store_messages m
         JOIN store_message_rules r ON r.id = m.rule_id
         JOIN stores st ON st.id = m.store_id
         JOIN orders o ON o.id = m.order_id
         LEFT JOIN store_message_settings s ON s.store_id = m.store_id
        WHERE m.status IN ('queued','waiting') ORDER BY m.due_at LIMIT 1000`,
    );
  }

  private stopReason(m: OpenMessage): string | null {
    if (m.mode === 'off') return 'Automatic messages were switched off.';
    if (!m.active) return 'This message was switched off.';
    if (m.test !== (m.mode === 'test')) return 'The test run ended.';
    const over = OVER[m.channelStatus ?? ''];
    if (over) return over;
    const late = Date.now() - new Date(m.dueAt).getTime();
    if (late > LATE_DAYS[m.status] * 86_400_000)
      return m.status === 'waiting'
        ? `Waited ${LATE_DAYS.waiting} days. ${m.waitFor === 'measurements' ? 'The measurements were not filled in.' : ''}`.trim()
        : 'It was too late to send this.';
    return null;
  }

  /** False when this store can't send right now; the message then stays queued. */
  private async send(
    m: OpenMessage,
    out: Extract<Rendered, { ready: true }>,
  ): Promise<boolean> {
    // The claim checks once more that nobody switched it off a moment ago.
    const claimed = this.rows<{ id: string }>(
      await this.db.query(
        `UPDATE store_messages m SET status = 'sending', subject = $2, body = $3, wait_for = NULL, reason = NULL, updated_at = now()
           FROM store_message_settings s, store_message_rules r, orders o
          WHERE m.id = $1 AND m.status IN ('queued','waiting') AND NOT m.test
            AND s.store_id = m.store_id AND s.mode = 'on'
            AND r.id = m.rule_id AND r.enabled AND r.archived_at IS NULL
            AND o.id = m.order_id AND o.channel_status = ANY($4)
        RETURNING m.id`,
        [m.id, out.subject, out.body, GOOD],
      ),
    );
    if (!claimed.length) return true;
    try {
      assertTradingOk(
        await this.trading.call(
          m.storeId,
          'AddMemberMessageAAQToPartner',
          messageToBuyerRequest({
            itemId: out.itemId,
            buyer: out.buyer,
            subject: out.subject,
            body: out.body,
            topic: 'CustomizedSubject',
          }),
          m.marketplaceId,
        ),
      );
    } catch (err) {
      return this.notSent(m, err as Error);
    }
    await this.close(m.id, 'sent', null);
    return true;
  }

  private async notSent(m: OpenMessage, err: Error): Promise<boolean> {
    const refused = err instanceof TradingRefusal;
    if (isUnclear(err)) {
      await this.close(m.id, 'unknown', UNCLEAR);
      return true;
    }
    const status = (err as { response?: { status?: number } }).response?.status;
    // Nothing reached the buyer and it is not about this message: try again later.
    if (
      (refused && /(usage|call) limit|too many requests/i.test(err.message)) ||
      isExpiredLoginError(err) ||
      (!refused && (!status || [401, 403, 429].includes(status)))
    ) {
      await this.db.query(
        `UPDATE store_messages SET status = 'queued', reason = $2, updated_at = now() WHERE id = $1`,
        [m.id, `Not sent yet: ${err.message}`.slice(0, 500)],
      );
      this.logger.warn(
        `Store ${m.storeId} can't send messages: ${err.message}`,
      );
      return false;
    }
    const text = refused ? err.message : ebayMessage(err);
    await this.close(m.id, 'failed', text.slice(0, 500));
    this.logger.warn(`Automatic message ${m.id} refused by eBay: ${text}`);
    return true;
  }

  private close(
    id: string,
    status: 'sent' | 'failed' | 'unknown' | 'skipped',
    reason: string | null,
  ) {
    return this.db.query(
      `UPDATE store_messages SET status = $2::varchar, reason = $3, updated_at = now(),
              sent_at = CASE WHEN $2::varchar = 'sent' THEN now() END WHERE id = $1`,
      [id, status, reason],
    );
  }

  /** TypeORM answers an UPDATE … RETURNING with [rows, count]. */
  private rows<T>(result: unknown): T[] {
    const [first] = result as [unknown];
    return (Array.isArray(first) ? first : result) as T[];
  }

  private async allowance(): Promise<boolean> {
    try {
      return (
        (await this.quota.getPublishCapacity()).remaining >=
        AUTO_MESSAGE_RESERVE
      );
    } catch {
      return false; // The messages wait a minute instead of using up calls blindly.
    }
  }

  // ─── For the page ───

  async overview(user: User, org: string, storeId: string) {
    const store = await this.lists.resolveStore(user, org, storeId, 'view');
    const [[settings], rules, counts, upcoming] = await Promise.all([
      this.db.query<Array<{ mode: MessageMode; startedAt: Date | null }>>(
        `SELECT mode, started_at AS "startedAt" FROM store_message_settings WHERE store_id = $1`,
        [storeId],
      ),
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT r.id, r.name, r.trigger, r.delay_minutes AS "delayMinutes", r.subject, r.body, r.enabled,
                (SELECT count(*)::int FROM store_messages m WHERE m.rule_id = r.id AND m.status = 'sent') AS sent
           FROM store_message_rules r WHERE r.store_id = $1 AND r.archived_at IS NULL
          ORDER BY array_position(ARRAY['sold','shipped','delivered']::varchar[], r.trigger), r.delay_minutes, r.created_at`,
        [storeId],
      ),
      this.db.query<Array<{ status: string; n: number }>>(
        `SELECT CASE WHEN status = 'waiting' AND wait_for = 'measurements' THEN 'measurements' ELSE status END AS status, count(*)::int AS n
           FROM store_messages WHERE store_id = $1
            AND (status IN ('queued','waiting') OR updated_at > now() - interval '30 days') GROUP BY 1`,
        [storeId],
      ),
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT o.external_order_id AS "orderNumber", o.buyer_username AS buyer, r.name AS message,
                ${EVENT_AT} + r.delay_minutes * interval '1 minute' AS "dueAt"
           FROM ${PLAN_FROM} AND s.store_id = $2 AND ${EVENT_AT} + r.delay_minutes * interval '1 minute' > now()
          ORDER BY 4 LIMIT 10`,
        [GOOD, storeId],
      ),
    ]);
    return {
      mode: settings?.mode ?? 'off',
      startedAt: settings?.startedAt ?? null,
      connected: store.connected,
      rules,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      upcoming,
    };
  }

  async messages(user: User, storeId: string, query: MessageListQueryDto) {
    await this.lists.resolveStore(user, query.organizationId, storeId, 'view');
    const statuses: Record<MessageView, string[] | null> = {
      all: null,
      open: ['queued', 'waiting', 'sending'],
      sent: ['sent'],
      problems: ['failed', 'unknown'],
      skipped: ['skipped'],
      test: ['test'],
    };
    const page = query.page ?? 1;
    const params = [storeId, statuses[query.view ?? 'all']];
    const where = `m.store_id = $1 AND ($2::varchar[] IS NULL OR m.status = ANY($2))`;
    const [items, [{ total }]] = await Promise.all([
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT m.id, m.status, m.test, m.reason, m.subject, m.body, m.due_at AS "dueAt", m.sent_at AS "sentAt",
                r.name AS message, o.external_order_id AS "orderNumber", o.buyer_username AS buyer,
                (SELECT i.title FROM order_items i WHERE i.order_id = o.id ORDER BY i.created_at, i.id LIMIT 1) AS title
           FROM store_messages m JOIN store_message_rules r ON r.id = m.rule_id JOIN orders o ON o.id = m.order_id
          WHERE ${where} ORDER BY m.updated_at DESC, m.id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`,
        params,
      ),
      this.db.query<Array<{ total: number }>>(
        `SELECT count(*)::int AS total FROM store_messages m WHERE ${where}`,
        params,
      ),
    ]);
    return {
      items: items.map((i) => ({
        ...i,
        title: i.title ? plainTitle(i.title as string) : null,
      })),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / PAGE)),
    };
  }

  // ─── Setting it up ───

  async setMode(user: User, storeId: string, dto: MessageModeDto) {
    const store = await this.lists.resolveStore(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    if (dto.mode !== 'off') {
      const [{ n }] = await this.db.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM store_message_rules WHERE store_id = $1 AND enabled AND archived_at IS NULL`,
        [storeId],
      );
      if (!n)
        throw new BadRequestException(
          'There is no message to send yet. Add one, or switch one on, first.',
        );
      if (!store.connected)
        throw new BadRequestException(
          "This store's eBay login has expired. Reconnect it first.",
        );
    }
    // Only orders placed from now on: started_at moves whenever the mode does.
    await this.db.query(
      `INSERT INTO store_message_settings (store_id, organization_id, mode, started_at, updated_by)
       VALUES ($1, $2, $3::varchar, CASE WHEN $3::varchar <> 'off' THEN now() END, $4)
       ON CONFLICT (store_id) DO UPDATE SET mode = EXCLUDED.mode, updated_by = EXCLUDED.updated_by, updated_at = now(),
         started_at = CASE WHEN store_message_settings.mode = EXCLUDED.mode THEN store_message_settings.started_at ELSE EXCLUDED.started_at END`,
      [storeId, dto.organizationId, dto.mode, user.id],
    );
    this.logger.log(
      `Automatic messages of store ${storeId} set to ${dto.mode} by ${user.id}`,
    );
    return this.overview(user, dto.organizationId, storeId);
  }

  private check(dto: Pick<MessageTextDto, 'trigger' | 'subject' | 'body'>) {
    const problems = messageProblems(dto.trigger, dto.subject, dto.body);
    if (problems.length) throw new BadRequestException(problems.join(' '));
  }

  async saveRule(user: User, storeId: string, dto: SaveMessageRuleDto) {
    await this.lists.resolveStore(user, dto.organizationId, storeId, 'operate');
    this.check(dto);
    const values = [
      storeId,
      dto.name.trim(),
      dto.trigger,
      dto.delayMinutes,
      dto.subject.trim(),
      dto.body.trim(),
      dto.enabled,
      user.id,
    ];
    if (dto.id) {
      // Switched back on, or moved to another event: only for new orders.
      const saved = this.rows(
        await this.db.query(
          `UPDATE store_message_rules SET name = $2, delay_minutes = $4, subject = $5, body = $6, updated_by = $8, updated_at = now(),
                  active_from = CASE WHEN ($7 AND NOT enabled) OR trigger <> $3::varchar THEN now() ELSE active_from END,
                  trigger = $3::varchar, enabled = $7
            WHERE store_id = $1 AND id = $9 AND archived_at IS NULL RETURNING id`,
          [...values, dto.id],
        ),
      );
      if (!saved.length) throw new NotFoundException('Message was not found');
    } else
      await this.db.query(
        `INSERT INTO store_message_rules (store_id, name, trigger, delay_minutes, subject, body, enabled, updated_by, organization_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [...values, dto.organizationId],
      );
    return this.overview(user, dto.organizationId, storeId);
  }

  async removeRule(user: User, org: string, storeId: string, id: string) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    // Kept in the table: what it sent stays readable.
    await this.db.query(
      `UPDATE store_message_rules SET archived_at = now(), updated_by = $3 WHERE store_id = $1 AND id = $2 AND archived_at IS NULL`,
      [storeId, id, user.id],
    );
    return this.overview(user, org, storeId);
  }

  private async assertEmpty(tx: EntityManager, storeId: string) {
    // One at a time per store, so a double click can't add everything twice.
    await tx.query(`SELECT id FROM stores WHERE id = $1 FOR UPDATE`, [storeId]);
    const [{ n }] = await tx.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM store_message_rules WHERE store_id = $1 AND archived_at IS NULL`,
      [storeId],
    );
    if (n)
      throw new BadRequestException(
        'This store already has messages. Remove them first, or change them one by one.',
      );
  }

  async addSuggested(user: User, org: string, storeId: string) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    await this.db.transaction(async (tx) => {
      await this.assertEmpty(tx, storeId);
      for (const m of SUGGESTED_MESSAGES)
        await tx.query(
          `INSERT INTO store_message_rules (store_id, organization_id, name, trigger, delay_minutes, subject, body, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            storeId,
            org,
            m.name,
            m.trigger,
            m.delayMinutes,
            m.subject,
            m.body,
            user.id,
          ],
        );
    });
    return this.overview(user, org, storeId);
  }

  async copyFrom(user: User, storeId: string, dto: CopyMessagesDto) {
    const org = dto.organizationId;
    await this.lists.resolveStore(user, org, storeId, 'operate');
    await this.lists.resolveStore(user, org, dto.fromStoreId, 'view');
    await this.db.transaction(async (tx) => {
      await this.assertEmpty(tx, storeId);
      const copied = await tx.query<unknown[]>(
        `INSERT INTO store_message_rules (store_id, organization_id, name, trigger, delay_minutes, subject, body, enabled, updated_by)
         SELECT $1, $2, name, trigger, delay_minutes, subject, body, enabled, $4
           FROM store_message_rules WHERE store_id = $3 AND archived_at IS NULL ORDER BY created_at RETURNING id`,
        [storeId, org, dto.fromStoreId, user.id],
      );
      if (!copied.length)
        throw new BadRequestException('That store has no messages to copy.');
    });
    return this.overview(user, org, storeId);
  }

  /** The message with the details of the store's newest order. Sends nothing. */
  async preview(user: User, storeId: string, dto: MessageTextDto) {
    const store = await this.lists.resolveStore(
      user,
      dto.organizationId,
      storeId,
      'view',
    );
    const problems = messageProblems(dto.trigger, dto.subject, dto.body);
    if (problems.length) return { problems };
    const orders = await this.db.query<OrderFacts[]>(
      `SELECT o.buyer_username AS buyer, o.external_order_id AS "orderNumber", o.tracking_number AS "trackingNumber",
              o.tracking_carrier AS carrier, st.store_name AS "storeName", ${ITEMS} AS items
         FROM orders o JOIN stores st ON st.id = o.store_id
        WHERE o.store_id = $1 AND o.channel = 'ebay' AND o.channel_status = ANY($2) ORDER BY o.ordered_at DESC LIMIT 30`,
      [storeId, GOOD],
    );
    for (const order of orders) {
      const out = renderMessage(dto.subject, dto.body, order);
      if (out.ready)
        return {
          problems,
          subject: out.subject,
          body: out.body,
          orderNumber: order.orderNumber,
        };
    }
    // No order has everything yet: show it with made-up details.
    const out = renderMessage(dto.subject, dto.body, {
      buyer: 'buyer_name',
      orderNumber: '12-34567-89012',
      trackingNumber: '9400100000000000000000',
      carrier: 'USPS',
      storeName: store.storeName,
      items: [
        {
          itemId: '123456789012',
          sku: 'SAMPLE',
          title: 'Sample shirt',
          transactionId: '12345678901234',
          productId: null,
          attributes: {
            size: 'L',
            measurementsUnit: 'in',
            chestMeasurement: '22',
            bodyLengthMeasurement: '29',
            shoulderMeasurement: '18.5',
            sleeveMeasurement: '25',
          },
        },
      ],
    });
    return out.ready
      ? { problems, subject: out.subject, body: out.body, orderNumber: null }
      : { problems: ['skip' in out ? out.skip : out.reason] };
  }

  // ─── One message ───

  async skip(user: User, org: string, storeId: string, id: string) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    return this.act(
      user,
      storeId,
      id,
      `status = 'skipped', reason = 'Left out by hand.'`,
      ['queued', 'waiting', 'failed', 'unknown'],
      'Left out',
    );
  }

  async retry(user: User, org: string, storeId: string, id: string) {
    await this.lists.resolveStore(user, org, storeId, 'operate');
    const [row] = await this.db.query<Array<{ mode: MessageMode | null }>>(
      `SELECT mode FROM store_message_settings WHERE store_id = $1`,
      [storeId],
    );
    if (row?.mode !== 'on')
      throw new BadRequestException(
        'Automatic messages are not switched on for this store.',
      );
    return this.act(
      user,
      storeId,
      id,
      `status = 'queued', reason = NULL, due_at = now()`,
      ['failed', 'unknown'],
      'It goes out within a minute or two',
    );
  }

  private async act(
    user: User,
    storeId: string,
    id: string,
    set: string,
    from: string[],
    result: string,
  ) {
    const done = this.rows(
      await this.db.query(
        `UPDATE store_messages SET ${set}, acted_by = $4, updated_at = now()
          WHERE id = $1 AND store_id = $2 AND status = ANY($3) RETURNING id`,
        [id, storeId, from, user.id],
      ),
    );
    if (!done.length)
      throw new BadRequestException(
        'This message has changed in the meantime. Load the page again.',
      );
    return { result };
  }

  // ─── Measurements ───

  /** Orders whose measurements message waits for a person, oldest first. */
  async missingMeasurements(user: User, org: string, storeId: string) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    const rows = await this.db.query<
      Array<{
        id: string;
        orderNumber: string;
        buyer: string;
        orderedAt: Date;
        channelStatus: string;
        test: boolean;
        items: OrderLine[];
      }>
    >(
      `SELECT m.id, m.test, o.external_order_id AS "orderNumber", o.buyer_username AS buyer, o.ordered_at AS "orderedAt",
              o.channel_status AS "channelStatus", ${ITEMS} AS items
         FROM store_messages m JOIN orders o ON o.id = m.order_id JOIN stores st ON st.id = m.store_id
        WHERE m.store_id = $1 AND m.status = 'waiting' AND m.wait_for = 'measurements'
        ORDER BY o.ordered_at LIMIT 200`,
      [storeId],
    );
    const orders = rows.map(({ items, ...order }) => ({
      ...order,
      items: items.flatMap((i) => {
        const m = measurementsOf(i.attributes);
        return m.state === 'unit' || m.state === 'missing'
          ? [
              {
                itemId: i.itemId,
                sku: i.sku,
                title: plainTitle(i.title),
                inCatalogue: Boolean(i.productId),
                state: m.state,
                size: m.size,
                values: m.values,
              },
            ]
          : [];
      }),
    }));
    // Filled in a moment ago: these go out with the next run.
    return { items: orders.filter((o) => o.items.length) };
  }

  /** Saves them on the catalogue item, so the next order of it needs nobody. */
  async saveMeasurements(
    user: User,
    storeId: string,
    dto: SaveMeasurementsDto,
  ) {
    await this.lists.resolveStore(user, dto.organizationId, storeId, 'operate');
    const [line] = await this.db.query<Array<{ id: string }>>(
      `SELECT i.id FROM store_messages m JOIN order_items i ON i.order_id = m.order_id
        WHERE m.id = $1 AND m.store_id = $2 AND m.status = 'waiting' AND i.sku = $3 LIMIT 1`,
      [dto.messageId, storeId, dto.sku],
    );
    if (!line)
      throw new BadRequestException(
        'This order no longer waits for measurements. Load the page again.',
      );
    await this.db.transaction(async (tx) => {
      const [item] = await tx.query<
        Array<{ id: string; attributes: Record<string, unknown> | null }>
      >(
        `SELECT p.id, p.vertical_attributes AS attributes FROM catalog_products p
          WHERE p.sku = $1 AND p.vertical = 'fashion' AND (p.organization_id = $2 OR p.organization_id IS NULL)
          ORDER BY p."updatedAt" DESC LIMIT 1 FOR UPDATE`,
        [dto.sku, dto.organizationId],
      );
      if (!item)
        throw new BadRequestException(
          `${dto.sku} is not in the Fashion catalogue, so its measurements can't be saved. Write to the buyer by hand and leave this message out.`,
        );
      let patch: Record<string, unknown>;
      try {
        patch = measurementPatch(item.attributes ?? {}, dto);
      } catch (err) {
        throw new BadRequestException((err as Error).message);
      }
      await tx.query(
        `UPDATE catalog_products SET vertical_attributes = COALESCE(vertical_attributes, '{}'::jsonb) || $2::jsonb, "updatedAt" = now() WHERE id = $1`,
        [item.id, JSON.stringify(patch)],
      );
    });
    return { result: 'Saved. The message goes out within a minute or two.' };
  }

  /** Stores of the workspace that have messages to copy. */
  async copyable(user: User, org: string, storeId: string) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    const { stores } = await this.lists.stores(user, org);
    const rows = await this.db.query<Array<{ id: string }>>(
      `SELECT DISTINCT r.store_id AS id FROM store_message_rules r JOIN stores s ON s.id = r.store_id
        WHERE r.archived_at IS NULL AND r.store_id <> $1 AND s.organization_id = $2 AND ${storeScopeSql()}`,
      [storeId, org],
    );
    const have = new Set(rows.map((r) => r.id));
    return stores
      .filter((s) => have.has(s.storeId))
      .map((s) => ({ storeId: s.storeId, storeName: s.storeName }));
  }
}
