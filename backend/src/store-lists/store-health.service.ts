import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { plainTitle } from '../channels/ebay/ebay-trading-desk.util.js';
import { StoreBuyersService } from './store-buyers.service.js';
import { StoreLiveService } from './store-live.service.js';
import { StoreMarketingService } from './store-marketing.service.js';
import { StoreOrderActionsService } from './store-order-actions.service.js';
import { StoreReturnsService } from './store-returns.service.js';
import type { StoreCapability } from './store-vertical.scope.js';

/**
 * Store health: what eBay's rules and good selling practice say about this
 * store right now, each finding with its reason, the listings or buyers it is
 * about, and, where one safe step fixes it, a one-click action.
 *
 * It only advises: nothing here blocks publishing, orders or any other work.
 * Every finding is counted from the store's own data or read from eBay at that
 * moment; a part that could not be read is named in `unchecked`, never guessed.
 * Applying a finding uses the same checked and logged paths as the rest of the
 * workspace. Rules: docs/product/store-workspace.md, "Store health".
 */

export type HealthSeverity = 'act_now' | 'should' | 'could';
export type HealthArea = 'buyers' | 'listings' | 'selling' | 'account';
export type HealthActionId =
  | 'leave_feedback'
  | 'check_duplicates'
  | 'end_duplicates'
  | 'read_store'
  | 'sale_stale'
  | 'offer_watchers';

export type HealthFinding = {
  id: string;
  area: HealthArea;
  severity: HealthSeverity;
  /** What is wrong, with the number. */
  title: string;
  /** The eBay rule or selling practice behind it. */
  why: string;
  count: number;
  /** Points this takes off the score of 100. */
  points: number;
  examples: Array<{ itemId?: string; label: string; detail?: string }>;
  /** The view (and filters) that shows everything this is about. */
  see?: { view: string; filters?: Record<string, string> };
  /** One step that fixes it; `allowed` is false when the user may not take it. */
  action?: {
    id: HealthActionId;
    label: string;
    /** Exactly what happens on eBay, shown before it is sent. */
    confirm: string;
    allowed: boolean;
  };
};

export type StoreHealth = {
  score: number;
  /** In one word, for the header: good (85+), fair (65+), poor. */
  level: 'good' | 'fair' | 'poor';
  findings: HealthFinding[];
  /** Parts that could not be read just now, in plain words. */
  unchecked: string[];
  listings: number;
  checkedAt: string;
};

/** What waits in a store, counted from Omni's own tables. */
export type StoreAttention = {
  late: number;
  dueToday: number;
  cancelRequests: number;
  /** Changes to live listings eBay refused in the last day. */
  failedChanges: number;
  /** Things sent in the last day that eBay never confirmed. */
  uncertain: number;
  /** When the whole store was last read from eBay. */
  readAt: string | null;
};

/** Which right each one-click action needs. */
export const HEALTH_ACTION_NEEDS: Record<HealthActionId, StoreCapability> = {
  leave_feedback: 'answer',
  check_duplicates: 'listings',
  end_duplicates: 'listings',
  read_store: 'listings',
  sale_stale: 'promotions',
  offer_watchers: 'promotions',
};

const CACHE_MS = 5 * 60_000;
const BASE: Record<HealthSeverity, number> = {
  act_now: 12,
  should: 6,
  could: 2,
};
export const STALE_DAYS = 90;
export const SHORT_TITLE = 40;
/** Photo counts are read from full rows, so only the newest listings are looked at. */
const PHOTO_SAMPLE = 2000;
export const HEALTH_SALE_PERCENT = 10;
export const HEALTH_SALE_DAYS = 14;
export const HEALTH_OFFER_PERCENT = 10;
export const HEALTH_FEEDBACK_TEXT = 'Great buyer, fast payment. Thank you!';
const MAX_END = 100;
const MAX_CHECK = 200;
/** SKUs looked at for duplicates; a store with more shows "more than". */
const MAX_DUPLICATE_SKUS = 2000;
const MAX_SALE = 500;
const MAX_OFFERS = 50;
const MAX_FEEDBACK = 25;

const many = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;

/** A finding about a share of the listings costs more the larger the share. */
export function sharePoints(
  severity: HealthSeverity,
  affected: number,
  total: number,
): number {
  if (affected <= 0) return 0;
  if (total <= 0) return BASE[severity];
  return Math.max(
    1,
    Math.round(BASE[severity] * Math.min(1, (affected / total) * 4)),
  );
}

export function healthLevel(score: number): StoreHealth['level'] {
  return score >= 85 ? 'good' : score >= 65 ? 'fair' : 'poor';
}

type May = Record<StoreCapability, boolean>;
type Duplicate = {
  sku: string;
  keep: string;
  end: string[];
  title: string;
  /** Every copy was read from eBay within a day, so the copy can be trusted. */
  checked: boolean;
};

@Injectable()
export class StoreHealthService {
  private readonly logger = new Logger(StoreHealthService.name);
  private readonly cache = new Map<
    string,
    { at: number; value: Promise<StoreHealth> }
  >();

  constructor(
    private readonly db: DataSource,
    private readonly actions: StoreOrderActionsService,
    private readonly buyers: StoreBuyersService,
    private readonly marketing: StoreMarketingService,
    private readonly returns: StoreReturnsService,
    private readonly live: StoreLiveService,
  ) {}

  async health(
    user: User,
    org: string,
    storeId: string,
    may: May,
    refresh = false,
  ): Promise<StoreHealth> {
    await this.actions.store(user, org, storeId, 'view');
    // What is shown depends on what the user may see, so that is part of the key.
    const key = `${storeId}:${Object.values(may)
      .map((v) => (v ? 1 : 0))
      .join('')}`;
    const last = this.cache.get(key);
    if (last && !refresh && Date.now() - last.at < CACHE_MS) return last.value;
    const value = this.build(user, org, storeId, may);
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.delete(key));
    if (this.cache.size > 300)
      for (const [k, v] of this.cache)
        if (Date.now() - v.at > CACHE_MS) this.cache.delete(k);
    return value;
  }

  private forget(storeId: string): void {
    for (const key of this.cache.keys())
      if (key.startsWith(`${storeId}:`)) this.cache.delete(key);
  }

  // ─── Every store at a glance ───

  /**
   * What waits in each store, from Omni's own tables only: no eBay call, so
   * it can be shown for every store at once and as often as the page opens.
   * Order counts are left out for someone who may not see buyers.
   */
  async attention(storeIds: string[], seesBuyers: boolean) {
    if (!storeIds.length) return new Map<string, StoreAttention>();
    const rows = await this.db.query<
      Array<StoreAttention & { storeId: string }>
    >(
      `SELECT s.id AS "storeId",
              (SELECT count(*) FROM orders o WHERE o.store_id = s.id AND o.channel = 'ebay'
                  AND o.channel_status IN ('awaiting_shipment', 'partly_shipped') AND o.ship_by < now())::int AS late,
              (SELECT count(*) FROM orders o WHERE o.store_id = s.id AND o.channel = 'ebay'
                  AND o.channel_status IN ('awaiting_shipment', 'partly_shipped')
                  AND o.ship_by >= now() AND o.ship_by < now() + interval '24 hours')::int AS "dueToday",
              (SELECT count(*) FROM orders o WHERE o.store_id = s.id AND o.channel = 'ebay'
                  AND o.channel_status = 'cancel_requested')::int AS "cancelRequests",
              (SELECT count(*) FROM store_live_changes c WHERE c.store_id = s.id AND c.status = 'failed'
                  AND c.created_at > now() - interval '24 hours')::int AS "failedChanges",
              (SELECT count(*) FROM store_order_actions a WHERE a.store_id = s.id AND a.status = 'unknown'
                  AND a.created_at > now() - interval '24 hours')::int AS "uncertain",
              (SELECT a.last_successful_sync_at FROM connected_ebay_accounts a
                WHERE a.primary_store_id = s.id AND a.connection_status = 'active' LIMIT 1) AS "readAt"
         FROM stores s WHERE s.id = ANY($1::uuid[])`,
      [storeIds],
    );
    return new Map(
      rows.map(({ storeId, ...r }) => [
        storeId,
        seesBuyers ? r : { ...r, late: 0, dueToday: 0, cancelRequests: 0 },
      ]),
    );
  }

  // ─── What the store's own data says ───

  private async listingFacts(storeId: string) {
    const [row] = await this.db.query<
      Array<{
        live: number;
        stale: number;
        shortTitles: number;
        noSku: number;
        syncedAt: string | null;
      }>
    >(
      // Index-only on idx_epl_store_workspace: no wide rows are read.
      `SELECT count(*) FILTER (WHERE l.listing_status = 'active')::int AS live,
              count(*) FILTER (WHERE l.listing_status = 'active' AND l.quantity_available > 0
                                 AND COALESCE(l.quantity_sold, 0) = 0
                                 AND l.ebay_start_time < now() - make_interval(days => $2))::int AS stale,
              count(*) FILTER (WHERE l.listing_status = 'active' AND char_length(l.title) < $3)::int AS "shortTitles",
              count(*) FILTER (WHERE l.listing_status = 'active' AND COALESCE(l.sku, '') = '')::int AS "noSku",
              -- Some stores are read by a path that does not record the full read:
              -- for those a sample of rows says how fresh the copy is (the whole
              -- store has no index on that date and took over 30 s on production).
              COALESCE((SELECT a.last_successful_sync_at FROM connected_ebay_accounts a
                         WHERE a.primary_store_id = $1 AND a.connection_status = 'active' LIMIT 1),
                       (SELECT max(n.last_synced_at)
                          FROM (SELECT x.last_synced_at FROM ebay_published_listings x
                                 WHERE x.store_id = $1 AND x.listing_status = 'active'
                                 ORDER BY x.sku, x.id LIMIT 200) n)) AS "syncedAt"
         FROM ebay_published_listings l
        WHERE l.store_id = $1 AND l.listing_status = 'active'`,
      [storeId, STALE_DAYS, SHORT_TITLE],
    );
    return row;
  }

  /** A few listings a finding is about; without them the finding still stands. */
  private async examples(
    storeId: string,
    where: string,
    params: unknown[] = [],
  ): Promise<Array<{ itemId: string; title: string; sku: string | null }>> {
    try {
      return (await this.examplesOf(storeId, where, params)).map((l) => ({
        ...l,
        title: plainTitle(l.title),
      }));
    } catch {
      return [];
    }
  }

  private examplesOf(storeId: string, where: string, params: unknown[]) {
    return this.db.query<
      Array<{ itemId: string; title: string; sku: string | null }>
    >(
      `SELECT l.ebay_item_id AS "itemId", l.title, l.sku
         FROM ebay_published_listings l
        WHERE l.store_id = $1 AND l.listing_status = 'active' AND ${where}
        ORDER BY l.sku, l.id LIMIT 5`,
      [storeId, ...params],
    );
  }

  private staleIds(storeId: string, limit: number) {
    return this.db
      .query<Array<{ itemId: string }>>(
        `SELECT l.ebay_item_id AS "itemId" FROM ebay_published_listings l
          WHERE l.store_id = $1 AND l.listing_status = 'active' AND l.quantity_available > 0
            AND COALESCE(l.quantity_sold, 0) = 0
            AND l.ebay_start_time < now() - make_interval(days => $2)
          ORDER BY l.ebay_start_time LIMIT $3`,
        [storeId, STALE_DAYS, limit],
      )
      .then((rows) => rows.map((r) => r.itemId));
  }

  /**
   * SKUs live more than once on the same eBay site. Per SKU the listing with
   * the most sales stays (then the oldest), so its history and watchers are
   * kept. The same SKU on two sites (US and UK, say) is not a duplicate.
   *
   * The copy of the store can be behind eBay: a listing that ended and was
   * listed again looks like two. So a group counts as `checked` only when
   * every one of its listings was read from eBay within the last day, and
   * only checked groups are ever ended.
   */
  async duplicates(storeId: string): Promise<Duplicate[]> {
    const rows = await this.db.query<
      Array<{
        sku: string;
        site: string;
        items: string[];
        title: string;
        checked: boolean;
      }>
    >(
      `WITH twice AS (
         SELECT l.sku FROM ebay_published_listings l
          WHERE l.store_id = $1 AND l.listing_status = 'active' AND COALESCE(l.sku, '') <> ''
          GROUP BY l.sku HAVING count(*) > 1 LIMIT ${MAX_DUPLICATE_SKUS})
       SELECT l.sku, COALESCE(l.listing_site, l.currency, '') AS site,
              array_agg(l.ebay_item_id ORDER BY COALESCE(l.quantity_sold, 0) DESC, l.ebay_start_time NULLS LAST, l.id) AS items,
              min(l.title) AS title,
              bool_and(l.last_synced_at > now() - interval '24 hours') AS checked
         FROM ebay_published_listings l JOIN twice t ON t.sku = l.sku
        WHERE l.store_id = $1 AND l.listing_status = 'active'
        GROUP BY l.sku, COALESCE(l.listing_site, l.currency, '')
       HAVING count(*) > 1
        ORDER BY l.sku`,
      [storeId],
    );
    return rows.map((r) => ({
      sku: r.sku,
      keep: r.items[0],
      end: r.items.slice(1),
      title: plainTitle(r.title),
      checked: r.checked === true,
    }));
  }

  /**
   * Fashion stores: live dollar listings priced under their MergeKart price,
   * the lowest a fashion item may be sold for. Nothing for other stores.
   */
  private async underFloor(storeId: string) {
    const rows = await this.db.query<
      Array<{
        itemId: string;
        title: string;
        price: string;
        floor: string;
        n: number;
      }>
    >(
      `SELECT l.ebay_item_id AS "itemId", l.title, l.price, f.floor, count(*) OVER ()::int AS n
         FROM stores s
         JOIN ebay_published_listings l ON l.store_id = s.id AND l.listing_status = 'active'
         JOIN LATERAL (
           SELECT max(NULLIF(regexp_replace(p.vertical_attributes->'_sellerpundit'->>'Price', '[^0-9.]', '', 'g'), '')::numeric) AS floor
             FROM catalog_products p WHERE p.sku = l.sku AND p.vertical = 'fashion'
         ) f ON f.floor > 0
        WHERE s.id = $1
          AND COALESCE(s.vertical_config->>'ownerVertical', s.vertical_config->>'defaultVertical') = 'fashion'
          AND COALESCE(l.currency, 'USD') = 'USD' AND l.price::numeric < f.floor
        ORDER BY f.floor - l.price::numeric DESC LIMIT 5`,
      [storeId],
    );
    return { count: rows[0]?.n ?? 0, rows };
  }

  private async onePhoto(storeId: string) {
    const [row] = await this.db.query<Array<{ looked: number; one: number }>>(
      `SELECT count(*)::int AS looked,
              count(*) FILTER (WHERE CASE WHEN jsonb_typeof(l.image_urls) = 'array'
                                          THEN jsonb_array_length(l.image_urls) ELSE 0 END <= 1)::int AS one
         FROM (SELECT id FROM ebay_published_listings
                WHERE store_id = $1 AND listing_status = 'active'
                ORDER BY sku DESC, id DESC LIMIT $2) newest
         JOIN ebay_published_listings l ON l.id = newest.id`,
      [storeId, PHOTO_SAMPLE],
    );
    return row;
  }

  private async orderFacts(storeId: string) {
    const [row] = await this.db.query<Array<{ late: number; today: number }>>(
      `SELECT count(*) FILTER (WHERE o.ship_by < now())::int AS late,
              count(*) FILTER (WHERE o.ship_by >= now() AND o.ship_by < now() + interval '24 hours')::int AS today
         FROM orders o
        WHERE o.store_id = $1 AND o.channel = 'ebay'
          AND o.channel_status IN ('awaiting_shipment', 'partly_shipped')`,
      [storeId],
    );
    return row;
  }

  // ─── Putting it together ───

  private async build(
    user: User,
    org: string,
    storeId: string,
    may: May,
  ): Promise<StoreHealth> {
    const unchecked: string[] = [];
    /** A part that fails is named, and the rest is still shown. */
    const part = async <T>(
      name: string,
      allowed: boolean,
      load: () => Promise<T>,
    ): Promise<T | null> => {
      if (!allowed) return null;
      try {
        return await load();
      } catch (err) {
        this.logger.warn(
          `Health of store ${storeId}, ${name}: ${(err as Error).message}`,
        );
        unchecked.push(name);
        return null;
      }
    };
    const scope = { organizationId: org };
    const [
      [facts, duplicates, photos, floors],
      orders,
      questions,
      offers,
      negative,
      owed,
      returns,
      watchers,
      limit,
      money,
    ] = await Promise.all([
      // One after another: on a store of 100,000 listings each takes seconds,
      // and together they would crowd the database.
      (async () => {
        const f = await part('the listings', true, () =>
          this.listingFacts(storeId),
        );
        const d = await part('duplicate listings', true, () =>
          this.duplicates(storeId),
        );
        const p = await part('photo counts', true, () =>
          this.onePhoto(storeId),
        );
        const u = await part('price floors', true, () =>
          this.underFloor(storeId),
        );
        return [f, d, p, u] as const;
      })(),
      part('orders to send', may.buyers, () => this.orderFacts(storeId)),
      part('buyer questions', may.buyers, () =>
        this.buyers.questions(user, storeId, { ...scope, status: 'waiting' }),
      ),
      part('offers from buyers', may.buyers, () =>
        this.buyers.offers(user, storeId, scope),
      ),
      part('feedback', may.buyers, () =>
        this.buyers.feedback(user, storeId, { ...scope, rating: 'Negative' }),
      ),
      part('feedback we owe', may.buyers, () =>
        this.buyers.awaitingFeedback(user, storeId, scope),
      ),
      part('returns and requests', may.buyers, () =>
        this.returns.list(user, storeId, scope as never),
      ),
      part('listings with watchers', true, () =>
        this.marketing.watcherListings(user, storeId, scope),
      ),
      part('the selling limit', true, () =>
        this.marketing.sellingLimit(user, org, storeId),
      ),
      part('payouts', may.money, () =>
        this.marketing.money(user, storeId, scope),
      ),
    ]);

    const live = facts?.live ?? 0;
    const findings: HealthFinding[] = [];
    const add = (f: Omit<HealthFinding, 'points'> & { points?: number }) => {
      if (f.count > 0)
        findings.push({ ...f, points: f.points ?? BASE[f.severity] });
    };
    const act = (
      id: HealthActionId,
      label: string,
      confirm: string,
    ): HealthFinding['action'] => ({
      id,
      label,
      confirm,
      allowed: may[HEALTH_ACTION_NEEDS[id]],
    });
    const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
    const inADay = new Date(Date.now() + 24 * 3600_000).toISOString();

    // Buyers come first: these have deadlines.
    if (returns)
      add({
        id: 'returns_waiting',
        area: 'buyers',
        severity: 'act_now',
        title: `${many(returns.counts.needsReply, 'return or request waits', 'returns or requests wait')} for our answer`,
        why: 'When the seller does not answer in time, the buyer can ask eBay to step in. eBay then decides, usually for the buyer, and the case counts against the seller level.',
        count: returns.counts.needsReply,
        examples: [],
        see: { view: 'returns' },
      });
    if (orders) {
      add({
        id: 'orders_late',
        area: 'buyers',
        severity: 'act_now',
        title: `${many(orders.late, 'order is', 'orders are')} past the date eBay expects ${orders.late === 1 ? 'it' : 'them'} sent`,
        why: 'eBay counts an order as late when tracking is not uploaded by the handling date. The late shipment rate is part of the seller level.',
        count: orders.late,
        examples: [],
        see: { view: 'orders' },
      });
      add({
        id: 'orders_today',
        area: 'buyers',
        severity: 'should',
        title: `${many(orders.today, 'order has', 'orders have')} to be sent within 24 hours`,
        why: 'Sending with tracking before the handling date keeps the late shipment rate down.',
        count: orders.today,
        examples: [],
        see: { view: 'orders' },
      });
    }
    if (questions) {
      const old = questions.items.filter(
        (q) => (q.askedAt ?? '') < dayAgo,
      ).length;
      add({
        id: 'questions_waiting',
        area: 'buyers',
        severity: old ? 'act_now' : 'should',
        title: `${many(questions.total, 'buyer is', 'buyers are')} waiting for an answer${old ? `, ${old} for more than a day` : ''}`,
        why: 'Buyers who get an answer within a day buy far more often, and communication is one of the ratings buyers give the store.',
        count: questions.total,
        examples: questions.items.slice(0, 5).map((q) => ({
          itemId: q.itemId ?? undefined,
          label: q.buyer,
          detail: q.itemTitle ?? q.subject,
        })),
        see: { view: 'messages' },
      });
    }
    if (offers) {
      const soon = offers.items.filter(
        (o) => (o.expiresAt ?? 'z') < inADay,
      ).length;
      add({
        id: 'offers_waiting',
        area: 'buyers',
        severity: soon ? 'act_now' : 'should',
        title: `${many(offers.items.length, 'offer waits', 'offers wait')} for an answer${soon ? `, ${soon} ${soon === 1 ? 'expires' : 'expire'} within a day` : ''}`,
        why: 'An offer that is not answered within 48 hours expires, and the buyer is gone.',
        count: offers.items.length,
        examples: offers.items.slice(0, 5).map((o) => ({
          itemId: o.itemId,
          label: o.itemTitle ?? o.itemId,
          detail: o.offer
            ? `${o.buyer} offers ${o.offer.value.toFixed(2)} ${o.offer.currency}`
            : o.buyer,
        })),
        see: { view: 'offers' },
      });
    }
    if (negative) {
      const open = negative.items.filter((f) => !f.reply);
      add({
        id: 'feedback_unanswered',
        area: 'buyers',
        severity: 'should',
        title: `${many(open.length, 'negative feedback has', 'negative feedback entries have')} no reply from us`,
        why: 'New buyers read negative feedback first. A short, factual reply shows how the store deals with a problem.',
        count: open.length,
        examples: open.slice(0, 5).map((f) => ({
          itemId: f.itemId ?? undefined,
          label: f.from,
          detail: f.text,
        })),
        see: { view: 'feedback' },
      });
    }
    if (owed)
      add({
        id: 'feedback_owed',
        area: 'buyers',
        severity: 'could',
        title: `${many(owed.items.length, 'buyer has', 'buyers have')} no feedback from us yet`,
        why: 'Buyers who receive feedback leave feedback more often, which builds the store’s score.',
        count: owed.items.length,
        examples: owed.items.slice(0, 5).map((s) => ({
          itemId: s.itemId,
          label: s.buyer,
          detail: s.itemTitle ?? undefined,
        })),
        see: { view: 'feedback' },
        action: act(
          'leave_feedback',
          `Leave positive feedback for ${Math.min(owed.items.length, MAX_FEEDBACK)}`,
          `Leaves the positive feedback "${HEALTH_FEEDBACK_TEXT}" for ${many(Math.min(owed.items.length, MAX_FEEDBACK), 'buyer')}. Feedback cannot be taken back.`,
        ),
      });

    // Listings.
    if (duplicates?.length) {
      const extra = duplicates.reduce((n, d) => n + d.end.length, 0);
      const sure = duplicates.filter((d) => d.checked);
      const unsure = duplicates.filter((d) => !d.checked);
      const toEnd = Math.min(
        sure.reduce((n, d) => n + d.end.length, 0),
        MAX_END,
      );
      const toCheck = Math.min(
        unsure.reduce((n, d) => n + d.end.length + 1, 0),
        MAX_CHECK,
      );
      const more = duplicates.length >= MAX_DUPLICATE_SKUS ? 'More than ' : '';
      add({
        id: 'duplicates',
        area: 'listings',
        // Until eBay has confirmed them they may only be old rows of the copy.
        severity: sure.length ? 'act_now' : 'should',
        title: `${more}${many(duplicates.length, 'SKU is', 'SKUs are')} live more than once on the same eBay site (${many(extra, 'extra listing')})${unsure.length ? `; ${unsure.length === duplicates.length ? 'none' : sure.length} confirmed on eBay yet` : ''}`,
        why: 'eBay’s duplicate listings policy allows one fixed-price listing per identical item. Duplicates can be hidden from search or removed, and repeated cases limit the account. A listing that ended and was listed again can look like two here until it is read from eBay again, so each one is checked on eBay before anything is ended.',
        count: duplicates.length,
        points: sharePoints(sure.length ? 'act_now' : 'should', extra, live),
        examples: [...sure, ...unsure].slice(0, 5).map((d) => ({
          itemId: d.keep,
          label: d.sku,
          detail: `${d.title} · ${d.end.length + 1} listings${d.checked ? '' : ' · not checked on eBay yet'}`,
        })),
        action: unsure.length
          ? act(
              'check_duplicates',
              `Check ${toCheck} on eBay`,
              `Reads ${many(toCheck, 'listing')} from eBay again (one eBay call each) and corrects the copy here. Nothing on eBay changes. The ones that really are live twice can be ended afterwards.`,
            )
          : act(
              'end_duplicates',
              `End ${toEnd} extra ${toEnd === 1 ? 'copy' : 'copies'}`,
              `Ends ${many(toEnd, 'listing')} on eBay. For each SKU the listing with the most sales (then the oldest) stays live, so its history and watchers are kept. An ended listing can be relisted from "Live on eBay".`,
            ),
      });
    }
    if (facts) {
      const staleFrom = new Date(Date.now() - STALE_DAYS * 86400_000)
        .toISOString()
        .slice(0, 10);
      const onSale = Math.min(facts.stale, MAX_SALE);
      add({
        id: 'stale',
        area: 'listings',
        severity: 'should',
        title: `${many(facts.stale, 'listing has', 'listings have')} been live for ${STALE_DAYS} days or more without a sale`,
        why: 'eBay’s search favours listings that sell. One that has not sold in three months sinks; a lower price, an offer to its watchers, or a better title and photos bring it back.',
        count: facts.stale,
        points: sharePoints('should', facts.stale, live),
        examples: (
          await this.examples(
            storeId,
            `l.quantity_available > 0 AND COALESCE(l.quantity_sold, 0) = 0 AND l.ebay_start_time < now() - make_interval(days => $2)`,
            [STALE_DAYS],
          )
        ).map((l) => ({
          itemId: l.itemId,
          label: l.title,
          detail: l.sku ?? undefined,
        })),
        see: { view: 'live', filters: { listedTo: staleFrom, hasSales: 'no' } },
        action: act(
          'sale_stale',
          `Put ${onSale} on sale: ${HEALTH_SALE_PERCENT}% for ${HEALTH_SALE_DAYS} days`,
          `Creates a sale on eBay: ${HEALTH_SALE_PERCENT}% off the ${many(onSale, 'listing')} that ${onSale === 1 ? 'has' : 'have'} waited longest, for ${HEALTH_SALE_DAYS} days. eBay shows the old price crossed out and puts it back when the sale ends. Fashion listings that would go under their MergeKart price are left out.`,
        ),
      });
      add({
        id: 'short_titles',
        area: 'listings',
        severity: 'should',
        title: `${many(facts.shortTitles, 'title uses', 'titles use')} less than half of eBay’s 80 characters`,
        why: 'eBay’s search matches the words of the title. Brand, model or part number, size, colour and condition in the title put the listing in front of more buyers.',
        count: facts.shortTitles,
        points: sharePoints('should', facts.shortTitles, live),
        examples: (
          await this.examples(storeId, `char_length(l.title) < $2`, [
            SHORT_TITLE,
          ])
        ).map((l) => ({
          itemId: l.itemId,
          label: l.title,
          detail: l.sku ?? undefined,
        })),
      });
      add({
        id: 'no_sku',
        area: 'listings',
        severity: 'could',
        title: `${many(facts.noSku, 'listing has', 'listings have')} no SKU (custom label)`,
        why: 'Without a SKU a sale cannot be matched to the stock here, so the same item can be sold again in another store.',
        count: facts.noSku,
        points: sharePoints('could', facts.noSku, live),
        examples: (
          await this.examples(storeId, `COALESCE(l.sku, '') = ''`)
        ).map((l) => ({ itemId: l.itemId, label: l.title })),
      });
      const age = facts.syncedAt
        ? Math.floor(
            (Date.now() - new Date(facts.syncedAt).getTime()) / 86400_000,
          )
        : null;
      if (live > 0 && (age == null || age > 8))
        add({
          id: 'old_copy',
          area: 'listings',
          severity: 'should',
          title:
            age == null
              ? 'This store’s listings have never been read from eBay in full'
              : `The copy of this store’s listings is ${age} days old`,
          why: 'Everything on this page, and every list of live listings, is counted from that copy. Listings changed or ended on eBay since then are not in it.',
          count: 1,
          examples: [],
          action: act(
            'read_store',
            'Read all from eBay',
            'Reads every listing of the store from eBay again. It takes a while and uses part of today’s shared eBay allowance; nothing on eBay changes.',
          ),
        });
    }
    if (floors)
      add({
        id: 'under_floor',
        area: 'listings',
        severity: 'should',
        title: `${many(floors.count, 'listing is', 'listings are')} priced under ${floors.count === 1 ? 'its' : 'their'} MergeKart price`,
        why: 'The store’s own rule: a fashion item is never sold for less than its MergeKart price. Raise the price in "Live on eBay"; eBay refuses a raise while a sale runs on the listing, so end the sale for it first.',
        count: floors.count,
        points: sharePoints('should', floors.count, live),
        examples: floors.rows.map((r) => ({
          itemId: r.itemId,
          label: plainTitle(r.title),
          detail: `${Number(r.price).toFixed(2)} now, floor ${Number(r.floor).toFixed(2)}`,
        })),
      });
    if (photos)
      add({
        id: 'one_photo',
        area: 'listings',
        severity: 'should',
        title: `${many(photos.one, 'listing has', 'listings have')} one photo or none (of ${photos.looked.toLocaleString('en-US')} looked at)`,
        why: 'eBay allows 24 photos at no cost. Listings with several clear photos sell more often and come back less.',
        count: photos.one,
        points: sharePoints('should', photos.one, photos.looked),
        examples: [],
      });

    // Selling more.
    if (watchers) {
      const n = Math.min(watchers.total, MAX_OFFERS);
      add({
        id: 'watchers',
        area: 'selling',
        severity: 'could',
        title: `${many(watchers.total, 'listing has', 'listings have')} watchers who can get an offer now`,
        why: 'eBay lets a seller send a private discount to buyers who watch a listing or have it in their cart: the buyers closest to buying.',
        count: watchers.total,
        points: 1,
        examples: watchers.items.slice(0, 5).map((l) => ({
          itemId: l.itemId as string,
          label: (l.title as string | null) ?? (l.itemId as string),
        })),
        see: { view: 'offers' },
        action: act(
          'offer_watchers',
          `Send ${HEALTH_OFFER_PERCENT}% off to the watchers of ${n}`,
          `Sends an offer of ${HEALTH_OFFER_PERCENT}% off to the buyers watching ${many(n, 'listing')}. Each offer is open for 2 days, and a buyer who accepts has bought the item. Fashion listings that would go under their MergeKart price are left out.`,
        ),
      });
    }

    // The account.
    if (limit) {
      const byValue =
        limit.amount && limit.activeValue != null && limit.amount.value > 0
          ? limit.activeValue / limit.amount.value
          : 0;
      const byCount = limit.quantity
        ? limit.activeListings / limit.quantity
        : 0;
      const used = Math.round(Math.max(byValue, byCount) * 100);
      if (used >= 85)
        add({
          id: 'limit_near',
          area: 'account',
          severity: used >= 95 ? 'act_now' : 'should',
          title: `About ${used}% of the monthly selling limit is taken by what is live`,
          why: 'At the limit eBay refuses every new listing. Only the seller can ask eBay for a higher limit (Seller Hub, "Request to list more"); ending out-of-stock and duplicate listings frees room.',
          count: 1,
          examples: [],
          see: { view: 'money' },
        });
    }
    if (money?.funds?.available && money.funds.available.value < 0)
      add({
        id: 'funds_negative',
        area: 'account',
        severity: 'act_now',
        title: `eBay shows ${money.funds.available.value.toFixed(2)} ${money.funds.available.currency} ready for payout: the account owes money`,
        why: 'Fees and refunds are larger than the sales held by eBay. eBay takes the difference from the payment method on file; when that fails, selling can be restricted.',
        count: 1,
        examples: [],
        see: { view: 'money' },
      });

    const order: HealthSeverity[] = ['act_now', 'should', 'could'];
    findings.sort(
      (a, b) =>
        order.indexOf(a.severity) - order.indexOf(b.severity) ||
        b.points - a.points,
    );
    const score = Math.max(0, 100 - findings.reduce((n, f) => n + f.points, 0));
    return {
      score,
      level: healthLevel(score),
      findings,
      unchecked,
      listings: live,
      checkedAt: new Date().toISOString(),
    };
  }

  // ─── One click ───

  /**
   * Carries out a finding's action. What it acts on is worked out again here,
   * from the store as it is now: never from what the screen sent.
   */
  async apply(
    user: User,
    org: string,
    storeId: string,
    action: HealthActionId,
  ): Promise<{ result: string }> {
    await this.actions.store(user, org, storeId, 'operate');
    const scope = { organizationId: org };
    let result: string;
    switch (action) {
      case 'leave_feedback': {
        const owed = await this.buyers.awaitingFeedback(user, storeId, {
          ...scope,
          refresh: 'yes',
        });
        if (!owed.items.length)
          throw new BadRequestException('Every buyer already has feedback.');
        const out = await this.buyers.leaveFeedback(user, storeId, {
          ...scope,
          text: HEALTH_FEEDBACK_TEXT,
          sales: owed.items.slice(0, MAX_FEEDBACK).map((s) => ({
            itemId: s.itemId,
            buyer: s.buyer,
            transactionId: s.transactionId ?? undefined,
            orderLineItemId: s.orderLineItemId ?? undefined,
          })),
        });
        result = `Feedback left for ${many(out.left, 'buyer')}${out.refused ? `, ${out.refused} refused by eBay` : ''}.`;
        break;
      }
      case 'check_duplicates': {
        const itemIds = (await this.duplicates(storeId))
          .filter((d) => !d.checked)
          .flatMap((d) => [d.keep, ...d.end])
          .slice(0, MAX_CHECK);
        if (!itemIds.length)
          throw new BadRequestException(
            'Every duplicate has been checked on eBay already.',
          );
        const out = await this.live.request(user, storeId, {
          ...scope,
          itemIds,
          action: 'refresh',
        } as never);
        result = `${many(out.queued, 'listing is', 'listings are')} being read from eBay. Look at this page again in a few minutes.`;
        break;
      }
      case 'end_duplicates': {
        // Only groups eBay confirmed within the last day: an old row of the
        // copy must never cost a SKU its only live listing.
        const itemIds = (await this.duplicates(storeId))
          .filter((d) => d.checked)
          .flatMap((d) => d.end)
          .slice(0, MAX_END);
        if (!itemIds.length)
          throw new BadRequestException(
            'No duplicate is confirmed on eBay right now. Check them on eBay first.',
          );
        const out = await this.live.request(user, storeId, {
          ...scope,
          itemIds,
          action: 'end',
        } as never);
        result = `${many(out.queued, 'listing is', 'listings are')} being ended on eBay${out.skipped ? `; ${out.skipped} already had a change waiting` : ''}. Follow it under Changes.`;
        break;
      }
      case 'read_store': {
        const out = await this.live.refreshStore(user, org, storeId);
        result = out.started
          ? `Reading the whole store from eBay (about ${out.calls.toLocaleString('en-US')} calls). The page updates when it finishes.`
          : 'The store is already being read from eBay.';
        break;
      }
      case 'sale_stale': {
        const itemIds = await this.staleIds(storeId, MAX_SALE);
        if (!itemIds.length)
          throw new BadRequestException('No listing is waiting that long now.');
        const end = new Date(Date.now() + HEALTH_SALE_DAYS * 86400_000);
        const out = await this.marketing.createSale(user, storeId, {
          ...scope,
          name: `Sale ending ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`,
          percentOff: HEALTH_SALE_PERCENT,
          endDate: end.toISOString(),
          itemIds,
        });
        result = `${out.result}.`;
        break;
      }
      case 'offer_watchers': {
        const found = await this.marketing.watcherListings(user, storeId, {
          ...scope,
          refresh: 'yes',
        });
        const itemIds = found.items
          .map((l) => l.itemId as string)
          .slice(0, MAX_OFFERS);
        if (!itemIds.length)
          throw new BadRequestException(
            'No listing can get an offer right now.',
          );
        const out = await this.marketing.offerToWatchers(user, storeId, {
          ...scope,
          itemIds,
          percentOff: HEALTH_OFFER_PERCENT,
        });
        result = `Offers sent for ${many(out.sent, 'listing')}${out.refused ? `, ${out.refused} not sent` : ''}.`;
        break;
      }
      default:
        throw new BadRequestException('Unknown action');
    }
    this.forget(storeId);
    return { result };
  }
}
