import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { normalizeVerticalConfig } from '../verticals/vertical.config.js';
import { FashionMarketSeller } from './entities/fashion-market-seller.entity.js';
import {
  attributesFromSpecifics,
  mapOmniOrderLine,
  mapTradingItem,
  marketplaceFromCurrency,
  mergeLiveListing,
  normalizeSellerId,
  xmlItemBlocks,
  type InsightsOrderLine,
  type OmniOrderRow,
  type TradingListingPatch,
} from './fashion-insights.mapper.js';
import {
  FashionInsightsStore,
  type StoredListing,
} from './fashion-insights.store.js';

const HOUR = 60 * 60 * 1000;
/** eBay changes older than this are not replayed; a full pull covers the gap. */
const MAX_REPLAY_MS = 30 * 24 * HOUR;
/** GetSellerEvents windows; shorter when a window holds too many changes. */
const EVENT_WINDOW_MS = 24 * HOUR;
const EVENTS_CAP = 2900;
/**
 * How many times a refused window may be halved. 24h -> about 5 s at depth 14.
 * eBay refuses GetSellerEvents for more than 3000 modified items in one window,
 * and bulk revise runs put 2,000-3,000 changes into a single minute
 * (Artistic Haul, 2026-12-15 20:40 and 2026-12-16 15:20 UTC).
 */
const MAX_RECORD_CAP_SPLITS = 14;
const MIN_SPLIT_WINDOW_MS = 15_000;

/**
 * A window worth halving: eBay refuses it for more than 3000 records, or the
 * call timed out (a 24h window of bulk revises took longer than the 60s Trading
 * timeout on 2026-12-17). A smaller window fits both.
 */
function isSplittableWindowError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /only 3000 results are supported|resulted in \d+ records|timeout of \d+ms exceeded|ECONNABORTED|ETIMEDOUT/i.test(
    message,
  );
}

export type FashionStoreLink = {
  storeId: string;
  storeName: string;
  accountId: string;
  connectionStatus: string;
  ebayUsername: string | null;
};

export type SellerSyncResult = {
  sellerId: string;
  storeName: string | null;
  status: 'ok' | 'failed' | 'not_connected';
  listingChanges: number;
  orderLines: number;
  error?: string;
};

/**
 * Keeps the Fashion sales insights current after the 3Dsellers baseline, from
 * the Fashion stores connected in Omni:
 *  - orders: copied from Omni's own eBay order poll (every minute) — no extra
 *    eBay calls;
 *  - listings: GetSellerEvents ("what was listed, revised, sold or ended since
 *    the last run") plus GetSellerList for new listings' details. About two
 *    Trading calls per seller per run; the weekly full pull is ~1 call per
 *    200 live listings.
 * It never touches the shared listing mirror or its schedule.
 */
@Injectable()
export class FashionInsightsSyncService {
  private readonly logger = new Logger(FashionInsightsSyncService.name);
  private running = false;

  constructor(
    private readonly trading: EbayTradingApiService,
    private readonly store: FashionInsightsStore,
    private readonly leader: SchedulerLeaderService,
    @InjectRepository(FashionMarketSeller)
    private readonly sellerRepo: Repository<FashionMarketSeller>,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  private disabled(): boolean {
    const v = process.env.FASHION_INSIGHTS_SYNC_DISABLED;
    return v === '1' || v === 'true';
  }

  @Cron(process.env.FASHION_INSIGHTS_SYNC_CRON ?? '20 * * * *', {
    name: 'fashion-insights-sync',
  })
  async scheduledSync(): Promise<void> {
    if (this.disabled()) return;
    await this.leader.runIfLeader(
      'fashion-insights-sync',
      50 * 60,
      async () => {
        await this.syncAll({ full: false });
      },
    );
  }

  /** Weekly full pull of every live listing: catches anything a gap missed. */
  @Cron(process.env.FASHION_INSIGHTS_FULL_SYNC_CRON ?? '40 4 * * 1', {
    name: 'fashion-insights-full-sync',
  })
  async scheduledFullSync(): Promise<void> {
    if (this.disabled()) return;
    await this.leader.runIfLeader(
      'fashion-insights-full-sync',
      3 * 60 * 60,
      async () => {
        await this.syncAll({ full: true });
      },
    );
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Fashion eBay stores in Omni with the eBay account each is connected through. */
  async fashionStores(): Promise<FashionStoreLink[]> {
    const rows: Array<{
      store_id: string;
      store_name: string;
      vertical_config: unknown;
      account_id: string;
      connection_status: string;
      ebay_username: string | null;
    }> = await this.db.query(
      `SELECT s."id" AS store_id, s."store_name", s."vertical_config",
              a."id" AS account_id, a."connection_status", a."ebay_username"
         FROM "stores" s
         JOIN "connected_ebay_accounts" a ON a."primary_store_id" = s."id"
        WHERE s."channel" = 'ebay' AND s."status" <> 'archived'`,
    );
    return rows
      .filter(
        (r) =>
          normalizeVerticalConfig(r.vertical_config).defaultVertical ===
          'fashion',
      )
      .map((r) => ({
        storeId: r.store_id,
        storeName: r.store_name,
        accountId: r.account_id,
        connectionStatus: r.connection_status,
        ebayUsername: r.ebay_username,
      }));
  }

  async syncAll(options: { full: boolean }): Promise<SellerSyncResult[]> {
    if (this.running) return [];
    this.running = true;
    const results: SellerSyncResult[] = [];
    try {
      const stores = await this.fashionStores();
      const bySeller = new Map<string, FashionStoreLink[]>();
      for (const link of stores) {
        const sellerId = await this.resolveSellerId(link);
        if (!sellerId) {
          results.push({
            sellerId: `(${link.storeName})`,
            storeName: link.storeName,
            status: 'not_connected',
            listingChanges: 0,
            orderLines: 0,
            error: `eBay login unknown (account ${link.connectionStatus})`,
          });
          continue;
        }
        bySeller.set(sellerId, [...(bySeller.get(sellerId) ?? []), link]);
      }
      for (const [sellerId, links] of bySeller) {
        results.push(await this.syncSeller(sellerId, links, options));
      }
      this.logger.log(
        `Fashion insights ${options.full ? 'full ' : ''}sync: ${
          results
            .map(
              (r) =>
                `${r.sellerId} ${r.status} (+${r.listingChanges} listings, ${r.orderLines} order lines)`,
            )
            .join('; ') || 'no Fashion eBay stores'
        }`,
      );
      return results;
    } finally {
      this.running = false;
    }
  }

  /** The store's eBay login: stored on the account when real, else asked of eBay once. */
  private async resolveSellerId(
    link: FashionStoreLink,
  ): Promise<string | null> {
    const stored = normalizeSellerId(link.ebayUsername);
    if (stored && !stored.startsWith('unknown_')) return stored;
    const known = await this.sellerRepo.findOne({
      where: { storeId: link.storeId },
    });
    if (known) return known.sellerId;
    if (link.connectionStatus !== 'active') return null;
    try {
      return normalizeSellerId(await this.trading.getSellerLogin(link.storeId));
    } catch (err) {
      this.logger.warn(
        `GetUser failed for Fashion store ${link.storeName}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async syncSeller(
    sellerId: string,
    links: FashionStoreLink[],
    options: { full: boolean },
  ): Promise<SellerSyncResult> {
    const runStart = new Date();
    const primary =
      links.find((l) => l.connectionStatus === 'active') ?? links[0];
    let seller = await this.sellerRepo.findOne({ where: { sellerId } });
    if (!seller)
      seller = this.sellerRepo.create({ sellerId, lastSyncChanges: 0 });
    seller.storeId = primary.storeId;
    seller.ebayAccountId = primary.accountId;
    seller.storeName = primary.storeName;
    seller.lastSyncAt = runStart;

    const result: SellerSyncResult = {
      sellerId,
      storeName: primary.storeName,
      status: 'ok',
      listingChanges: 0,
      orderLines: 0,
    };

    // Orders: from Omni's own poll, so they stay live even when eBay listing calls fail.
    try {
      const { lines, syncedTo } = await this.copyOmniOrders(
        sellerId,
        links,
        seller.ordersSyncedTo,
      );
      result.orderLines = lines;
      seller.ordersSyncedTo = syncedTo ?? seller.ordersSyncedTo;
    } catch (err) {
      result.status = 'failed';
      result.error = `orders: ${err instanceof Error ? err.message : String(err)}`;
    }

    if (primary.connectionStatus !== 'active') {
      result.status = 'not_connected';
      result.error = `eBay account is ${primary.connectionStatus}; listings are not refreshed until it is reconnected`;
    } else {
      try {
        const watermark =
          seller.listingsSyncedTo ??
          (seller.baselineAt
            ? new Date(seller.baselineAt.getTime() - HOUR)
            : null);
        const needsFull =
          options.full ||
          !watermark ||
          runStart.getTime() - watermark.getTime() > MAX_REPLAY_MS;
        if (needsFull) {
          result.listingChanges += await this.fullPull(
            sellerId,
            primary.storeId,
            runStart,
          );
          // Changes during the pull are caught by the next run's events.
          seller.listingsSyncedTo = new Date(runStart.getTime() - 5 * 60_000);
        } else {
          let from = watermark;
          while (from < runStart) {
            const to = new Date(
              Math.min(from.getTime() + EVENT_WINDOW_MS, runStart.getTime()),
            );
            result.listingChanges += await this.applyChanges(
              sellerId,
              primary.storeId,
              from,
              to,
            );
            seller.listingsSyncedTo = to;
            from = to;
          }
        }
      } catch (err) {
        result.status = 'failed';
        const msg = `listings: ${err instanceof Error ? err.message : String(err)}`;
        result.error = result.error ? `${result.error}; ${msg}` : msg;
      }
    }

    seller.lastSyncStatus = result.status;
    seller.lastSyncError = result.error ?? null;
    seller.lastSyncChanges = result.listingChanges + result.orderLines;
    seller.updatedAt = new Date();
    await this.sellerRepo.save(seller);
    return result;
  }

  /**
   * Listings changed in [from, to). When eBay refuses the window because it
   * holds more than 3000 listings, the window is halved and each half retried.
   * Before this split, such a window failed on every run and the listings
   * watermark never moved past it.
   */
  private async applyChanges(
    sellerId: string,
    storeId: string,
    from: Date,
    to: Date,
    depth = 0,
  ): Promise<number> {
    try {
      return await this.applyWindow(sellerId, storeId, from, to, depth);
    } catch (err) {
      const splittable =
        depth < MAX_RECORD_CAP_SPLITS &&
        to.getTime() - from.getTime() > MIN_SPLIT_WINDOW_MS;
      if (!isSplittableWindowError(err) || !splittable) throw err;
      const mid = new Date(
        from.getTime() + (to.getTime() - from.getTime()) / 2,
      );
      return (
        (await this.applyChanges(sellerId, storeId, from, mid, depth + 1)) +
        (await this.applyChanges(sellerId, storeId, mid, to, depth + 1))
      );
    }
  }

  /** Listings changed in [from, to): events for every change, plus details of new listings. */
  private async applyWindow(
    sellerId: string,
    storeId: string,
    from: Date,
    to: Date,
    depth: number,
  ): Promise<number> {
    const eventsXml = await this.trading.getSellerEventsXml(storeId, from, to);
    const eventBlocks = xmlItemBlocks(eventsXml);
    if (
      eventBlocks.length >= EVENTS_CAP &&
      depth < 5 &&
      to.getTime() - from.getTime() > 10 * 60_000
    ) {
      const mid = new Date(
        from.getTime() + (to.getTime() - from.getTime()) / 2,
      );
      return (
        (await this.applyChanges(sellerId, storeId, from, mid, depth + 1)) +
        (await this.applyChanges(sellerId, storeId, mid, to, depth + 1))
      );
    }
    const patches = new Map<string, TradingListingPatch>();
    for (const block of eventBlocks) {
      const p = mapTradingItem(block, sellerId);
      if (p) patches.set(p.itemId, p);
    }
    // New listings: full detail (specifics, category, pictures) in pages of 200.
    for (let page = 1; page <= 50; page++) {
      const { xml, totalPages } = await this.trading.getSellerListDetailXml(
        storeId,
        {
          startFrom: from,
          startTo: to,
          page,
        },
      );
      for (const block of xmlItemBlocks(xml)) {
        const p = mapTradingItem(block, sellerId);
        if (!p) continue;
        const event = patches.get(p.itemId);
        // The event is the newer state (sold/ended); detail adds what it lacks.
        patches.set(
          p.itemId,
          event
            ? {
                ...p,
                ...stripNulls(event),
                specifics: p.specifics,
                categoryPath: p.categoryPath ?? event.categoryPath,
                imageCount: p.imageCount ?? event.imageCount,
                siteKnown: p.siteKnown || event.siteKnown,
                marketplace: p.siteKnown ? p.marketplace : event.marketplace,
              }
            : p,
        );
      }
      if (page >= totalPages) break;
    }
    return this.applyPatches([...patches.values()]);
  }

  /** Every live listing of the seller; active rows not seen are marked ended. */
  private async fullPull(
    sellerId: string,
    storeId: string,
    runStart: Date,
  ): Promise<number> {
    const seen = new Set<string>();
    let changes = 0;
    let totalPages = 1;
    for (let page = 1; page <= totalPages && page <= 400; page++) {
      const res = await this.trading.getSellerListDetailXml(storeId, { page });
      totalPages = res.totalPages;
      const patches: TradingListingPatch[] = [];
      for (const block of xmlItemBlocks(res.xml)) {
        const p = mapTradingItem(block, sellerId);
        if (!p) continue;
        seen.add(p.itemId);
        patches.push(p);
      }
      changes += await this.applyPatches(patches);
    }
    // The pull finished every page: what is not live any more has ended.
    const ended: [unknown[], number] = await this.db.query(
      `UPDATE "fashion_market_listings"
          SET "status" = 'ended', "end_time" = COALESCE("end_time", $3), "updated_at" = now()
        WHERE "seller_id" = $1 AND "status" = 'active' AND NOT ("item_id" = ANY($2))`,
      [sellerId, [...seen], runStart],
    );
    return changes + (Array.isArray(ended) ? Number(ended[1] ?? 0) : 0);
  }

  private async applyPatches(patches: TradingListingPatch[]): Promise<number> {
    if (!patches.length) return 0;
    const now = new Date();
    const existing = await this.store.getListings(patches.map((p) => p.itemId));
    const merged: StoredListing[] = patches.map((p) => ({
      ...mergeLiveListing(existing.get(p.itemId), p, now),
      source: 'ebay',
    }));
    await this.fillAttributesFromMirror(merged);
    await this.store.upsertListings(merged, { baseline: false });
    return merged.length;
  }

  /** Listings with no brand yet: borrow item specifics Omni's mirror already holds. */
  private async fillAttributesFromMirror(rows: StoredListing[]): Promise<void> {
    const missing = rows.filter((r) => !r.brand);
    if (!missing.length) return;
    const found: Array<{
      ebay_item_id: string;
      item_specifics: Record<string, string[] | string> | null;
    }> = await this.db.query(
      `SELECT DISTINCT ON ("ebay_item_id") "ebay_item_id", "item_specifics"
           FROM "ebay_published_listings" WHERE "ebay_item_id" = ANY($1)`,
      [missing.map((r) => r.itemId)],
    );
    const byId = new Map(found.map((f) => [f.ebay_item_id, f.item_specifics]));
    for (const row of missing) {
      const raw = byId.get(row.itemId);
      if (!raw || typeof raw !== 'object') continue;
      const flat: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        const value = Array.isArray(v) ? v[0] : v;
        if (typeof value === 'string' && value.trim()) flat[k] = value;
      }
      const attrs = attributesFromSpecifics(flat);
      row.brand = attrs.brand;
      row.department = row.department ?? attrs.department;
      row.productType = row.productType ?? attrs.productType;
      row.size = row.size ?? attrs.size;
      row.color = row.color ?? attrs.color;
      row.condition = row.condition ?? attrs.condition;
      row.specificsCount = Math.max(row.specificsCount, attrs.specificsCount);
    }
  }

  /** Omni orders of these stores changed since the watermark → insight order lines. */
  private async copyOmniOrders(
    sellerId: string,
    links: FashionStoreLink[],
    since: Date | null,
  ): Promise<{ lines: number; syncedTo: Date | null }> {
    const rows: Array<
      OmniOrderRow & { store_id: string; changed_at: Date; order_uuid: string }
    > = await this.db.query(
      `SELECT o."id" AS order_uuid, o."store_id", o."external_order_id", o."channel_status", o."status",
              o."ordered_at", o."paid_at", o."shipped_at", o."currency", o."total_amount",
              o."marketplace_fee", o."refund_amount", o."shipping_country", o."shipping_state",
              o."buyer_username", o."shipping_method",
              -- Older Omni imports have no eBay item id. Without it the line key
              -- would differ from the baseline's, counting the order twice, so
              -- take it from the baseline line of the same order (same SKU, or
              -- its only line), else from the seller's listing with that SKU.
              COALESCE(
                NULLIF(oi."external_listing_id", ''),
                (SELECT b."item_id" FROM "fashion_market_order_lines" b
                  WHERE b."order_id" = o."external_order_id" AND b."item_id" IS NOT NULL
                    AND (b."sku" = oi."sku"
                         OR (SELECT count(*) FROM "fashion_market_order_lines" c
                              WHERE c."order_id" = o."external_order_id") = 1)
                  LIMIT 1),
                (SELECT l."item_id" FROM "fashion_market_listings" l
                  WHERE l."seller_id" = $3 AND l."sku" = oi."sku"
                  ORDER BY (l."status" = 'active') DESC, l."updated_at" DESC LIMIT 1)
              ) AS item_id,
              oi."sku", oi."title", oi."quantity", oi."total_price",
              GREATEST(o."updated_at", COALESCE(o."channel_updated_at", o."updated_at")) AS changed_at
         FROM "orders" o
         JOIN "order_items" oi ON oi."order_id" = o."id"
        WHERE o."store_id" = ANY($1) AND o."channel" = 'ebay'
          AND ($2::timestamptz IS NULL OR GREATEST(o."updated_at", COALESCE(o."channel_updated_at", o."updated_at")) > $2)
        ORDER BY o."id", oi."id"`,
      [links.map((l) => l.storeId), since, sellerId],
    );
    let syncedTo: Date | null = null;
    const seenOrders = new Set<string>();
    const lines: Array<InsightsOrderLine & { storeId: string | null }> = [];
    for (const r of rows) {
      const changed = new Date(r.changed_at);
      if (!syncedTo || changed > syncedTo) syncedTo = changed;
      const line = mapOmniOrderLine(
        r,
        sellerId,
        marketplaceFromCurrency(r.currency),
      );
      if (!line) continue;
      // The eBay fee is per order in Omni: count it once.
      if (seenOrders.has(r.order_uuid)) line.fee = null;
      seenOrders.add(r.order_uuid);
      lines.push({ ...line, storeId: r.store_id });
    }
    await this.store.upsertLiveOrderLines(lines);
    return { lines: lines.length, syncedTo };
  }
}

function stripNulls<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v !== null && v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}
