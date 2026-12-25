import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { EbayMediaApiService } from '../channels/ebay/ebay-media-api.service.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import type { TradingItemDetails } from '../channels/ebay/ebay-trading-get-item.util.js';
import {
  listingKey,
  StorePhotosService,
} from '../channels/ebay/store-photos.service.js';
import { plainTitle } from '../channels/ebay/ebay-trading-desk.util.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';
import { listingMarketplaceId } from '../published-listings/listing-site.util.js';
import { PublishedListingsSyncService } from '../published-listings/services/published-listings-sync.service.js';
import { updateReturning } from '../common/utils/update-returning.js';
import {
  LOW_PRICE_RATIO,
  PRICE_SEND_TRADING_RESERVE,
} from './store-list-prices.service.js';
import type {
  LiveChangeAction,
  LiveChangesDto,
  LiveListingsQueryDto,
} from './store-lists.dto.js';
import { StoreListsService, type StoreRow } from './store-lists.service.js';
import {
  cents,
  isActive,
  liveQuantity,
  StoreLiveEbayService,
  type LiveFields,
  type LiveTarget,
} from './store-live-ebay.service.js';

export const STORE_LIVE_QUEUE = 'store-live-changes';
export const LIVE_PAGE_SIZE = 50;
/** Read, change, read back. */
export const CALLS_PER_CHANGE = 3;
/** A change left open this long lost its worker (a restart); it is closed. */
const STUCK = `interval '2 hours'`;

type Payload = LiveFields & {
  mode?: 'set' | 'percent' | 'amount';
  value?: number;
  confirmLow?: boolean;
  template?: string;
  /** What the person saw when they typed the change (Published Listings table). */
  shown?: ShownValues;
  /** The row edited there. */
  listingId?: string;
};
export type ShownValues = {
  title?: string;
  price?: number;
  quantity?: number;
};
type Change = {
  id: string;
  org: string;
  store_id: string;
  item: string;
  action: LiveChangeAction;
  payload: Payload;
};

/** The new price for a listing, from its price on eBay now. */
export function nextPrice(current: number | null, p: Payload): number {
  if (!p.mode || p.mode === 'set') return cents(p.value ?? 0);
  if (current == null) throw new Error('eBay did not return the current price');
  return cents(
    p.mode === 'percent'
      ? current * (1 + (p.value ?? 0) / 100)
      : current + (p.value ?? 0),
  );
}

/**
 * Compares a change with what eBay shows now. Values eBay already has are
 * left out of `fields`; `moved` names the ones that are no longer what the
 * person saw, for example because a unit was sold in between.
 */
export function compareWithShown(
  live: TradingItemDetails,
  shown: ShownValues,
  wanted: LiveFields,
): { fields: LiveFields; moved: string[] } {
  const fields = { ...wanted };
  const moved: string[] = [];
  const text = (v: string | null | undefined) =>
    (v ?? '').replace(/\s+/g, ' ').trim();
  if (wanted.title != null) {
    if (live.title?.trim() === wanted.title.trim()) delete fields.title;
    else if (shown.title != null && text(live.title) !== text(shown.title))
      moved.push(`the title is now "${text(live.title)}"`);
  }
  const price = live.startPrice ?? live.price;
  if (wanted.price != null && price != null) {
    if (cents(price) === cents(wanted.price)) delete fields.price;
    else if (shown.price != null && cents(price) !== cents(shown.price))
      moved.push(
        `the price is now ${price.toFixed(2)}, not ${shown.price.toFixed(2)}`,
      );
  }
  const quantity = liveQuantity(live);
  if (wanted.quantity != null) {
    if (quantity === wanted.quantity) delete fields.quantity;
    else if (shown.quantity != null && quantity !== shown.quantity)
      moved.push(`the quantity is now ${quantity}, not ${shown.quantity}`);
  }
  return { fields, moved };
}

/**
 * Everything live in a store on eBay, and changes to it: edit, price,
 * quantity, photos, policies, end and relist. Rules:
 * docs/product/store-workspace.md. Every change is queued, read back from
 * eBay and kept in store_live_changes with the values it replaced.
 */
@Injectable()
export class StoreLiveService {
  private readonly logger = new Logger(StoreLiveService.name);

  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly ebay: StoreLiveEbayService,
    private readonly trading: EbayTradingApiService,
    private readonly media: EbayMediaApiService,
    private readonly photos: StorePhotosService,
    private readonly quota: EbayTradingQuotaService,
    private readonly sync: PublishedListingsSyncService,
    @InjectQueue(STORE_LIVE_QUEUE)
    private readonly queue: Queue<{ changeId: string }>,
  ) {}

  // ─── Reading ───

  /** One page of the store's listings from the synced copy of eBay. */
  async list(user: User, storeId: string, query: LiveListingsQueryDto) {
    const store = await this.lists.resolveStore(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const params: unknown[] = [storeId];
    const p = (v: unknown) => `$${params.push(v)}`;
    const like = (v: string) => `%${v.trim().replace(/[\\%_]/g, '\\$&')}%`;
    // Filters and sorts use only columns held in idx_epl_store_workspace:
    // anything else would read hundreds of thousands of wide rows from disk.
    const where = [
      'l.store_id = $1',
      `l.listing_status = ${p(query.status ?? 'active')}`,
    ];
    if (query.q?.trim()) {
      const n = p(like(query.q));
      where.push(
        `(l.title ILIKE ${n} OR l.sku ILIKE ${n} OR l.ebay_item_id = ${p(query.q.trim())})`,
      );
    }
    if (query.sku?.trim()) where.push(`l.sku ILIKE ${p(like(query.sku))}`);
    if (query.title?.trim())
      where.push(`l.title ILIKE ${p(like(query.title))}`);
    if (query.category?.trim())
      where.push(
        `(l.category_name ILIKE ${p(like(query.category))} OR l.category_id = ${p(query.category.trim())})`,
      );
    if (query.minPrice != null) where.push(`l.price >= ${p(query.minPrice)}`);
    if (query.maxPrice != null) where.push(`l.price <= ${p(query.maxPrice)}`);
    if (query.minQuantity != null)
      where.push(`l.quantity_available >= ${p(query.minQuantity)}`);
    if (query.maxQuantity != null)
      where.push(`l.quantity_available <= ${p(query.maxQuantity)}`);
    if (query.hasSales === 'yes') where.push('l.quantity_sold > 0');
    if (query.hasSales === 'no') where.push('COALESCE(l.quantity_sold, 0) = 0');
    const photoCount = `CASE WHEN jsonb_typeof(l.image_urls) = 'array' THEN jsonb_array_length(l.image_urls) ELSE 0 END`;
    if (query.listedFrom)
      where.push(`l.ebay_start_time >= ${p(query.listedFrom)}::date`);
    if (query.listedTo)
      where.push(
        `l.ebay_start_time < ${p(query.listedTo)}::date + interval '1 day'`,
      );
    const autoPart = `(cp.vertical = 'automotive' OR cp.vertical IS NULL)`;
    const inCatalog = `EXISTS (SELECT 1 FROM catalog_products cp WHERE cp.sku = l.sku AND ${autoPart})`;
    if (query.inCatalog === 'yes') where.push(inCatalog);
    if (query.inCatalog === 'no') where.push(`NOT ${inCatalog}`);
    if (query.brand?.trim())
      where.push(
        `EXISTS (SELECT 1 FROM catalog_products cp WHERE cp.sku = l.sku AND ${autoPart} AND lower(cp.brand) = ${p(query.brand.trim().toLowerCase())})`,
      );

    const order = {
      sku: 'l.sku, l.id',
      newest: 'l.ebay_start_time DESC NULLS LAST, l.id',
      oldest: 'l.ebay_start_time, l.id',
      price_desc: 'l.price DESC NULLS LAST, l.id',
      price_asc: 'l.price, l.id',
      sold: 'l.quantity_sold DESC NULLS LAST, l.id',
      title: 'l.title, l.id',
    }[query.sort ?? 'sku'];
    const forCount = [...params];
    const limit = p(LIVE_PAGE_SIZE);
    const offset = p(query.offset ?? 0);
    const [items, count, sync, open] = await Promise.all([
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT l.id, l.ebay_item_id AS "itemId", l.sku, l.title, l.price, l.currency, l.quantity_available AS quantity,
                l.quantity_sold AS sold, l.image_urls->>0 AS "imageUrl", ${photoCount} AS "photoCount",
                l.category_name AS category, l.ebay_start_time AS "listedAt", l.listing_status AS status, l.last_synced_at AS "syncedAt",
                prod.id AS "catalogProductId", prod.image AS "catalogImage", prod.brand,
                (SELECT row_to_json(c) FROM (SELECT x.action, x.status, x.result FROM store_live_changes x
                   WHERE x.store_id = l.store_id AND x.ebay_item_id = l.ebay_item_id ORDER BY x.created_at DESC LIMIT 1) c) AS "lastChange"
           FROM (SELECT l.id FROM ebay_published_listings l WHERE ${where.join(' AND ')}
                  ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}) found
           JOIN ebay_published_listings l ON l.id = found.id
           LEFT JOIN LATERAL (SELECT cp.id, cp.brand, (cp.image_urls)[1] AS image FROM catalog_products cp
                               WHERE cp.sku = l.sku AND ${autoPart} LIMIT 1) prod ON true
          ORDER BY ${order}`,
        params,
      ),
      this.db.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM ebay_published_listings l WHERE ${where.join(' AND ')}`,
        forCount,
      ),
      this.db.query<Array<{ at: string | null }>>(
        `SELECT last_successful_sync_at AS at FROM connected_ebay_accounts WHERE id = $1`,
        [store.accountId],
      ),
      this.db.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM store_live_changes
          WHERE store_id = $1 AND status IN ('queued','running') AND created_at > now() - ${STUCK}`,
        [storeId],
      ),
    ]);
    return {
      store,
      // Shown without the XML escapes some titles are kept with (KNOWN_ISSUES R41).
      items: items.map((i) =>
        typeof i.title === 'string' ? { ...i, title: plainTitle(i.title) } : i,
      ),
      total: count[0].n,
      pageSize: LIVE_PAGE_SIZE,
      syncedAt: sync[0]?.at ?? null,
      changing: open[0].n,
    };
  }

  /** The listing as eBay has it now (one Trading call). */
  async details(user: User, org: string, storeId: string, item: string) {
    const store = await this.openStore(user, org, storeId, 'view');
    await this.known(storeId, [item]);
    const target = await this.target(storeId, item);
    const d = await this.trading.getItemDetails(
      storeId,
      item,
      target.marketplaceId,
    );
    return {
      itemId: item,
      currency: d.currency ?? store.currency,
      active: isActive(d),
      sku: d.sku,
      title: d.title,
      description: d.description,
      price: d.startPrice ?? d.price,
      quantity: liveQuantity(d),
      sold: d.quantitySold ?? 0,
      categoryId: d.categoryId,
      imageUrls: d.imageUrls,
      itemSpecifics: d.itemSpecifics,
      shippingPolicyId: d.shippingProfileId,
      returnPolicyId: d.returnProfileId,
      paymentPolicyId: d.paymentProfileId,
      fitmentCount: d.compatibility?.compatibleProducts.length ?? 0,
      hasEarlierPhotos: !!(await this.photos.originals(
        storeId,
        listingKey(d.sku, item),
      )),
      catalogProductId: target.productId,
    };
  }

  async policies(user: User, org: string, storeId: string) {
    const store = await this.lists.resolveStore(user, org, storeId, 'view');
    const rows = await this.db.query<
      Array<{ type: string; id: string; name: string; isDefault: boolean }>
    >(
      `SELECT DISTINCT ON (policy_type, ebay_policy_id) policy_type AS type, ebay_policy_id AS id, name, is_default AS "isDefault"
         FROM ebay_business_policies
        WHERE ebay_account_id = $1
          AND (marketplace_id = $2 OR ($2 = 'EBAY_MOTORS_US' AND marketplace_id = 'EBAY_US'))
        ORDER BY policy_type, ebay_policy_id, is_default DESC`,
      [store.accountId, store.marketplaceId],
    );
    const of = (type: string) =>
      rows
        .filter((r) => r.type === type)
        .map(({ id, name, isDefault }) => ({ id, name, isDefault }))
        .sort((a, b) => a.name.localeCompare(b.name));
    return {
      shipping: of('fulfillment'),
      return: of('return'),
      payment: of('payment'),
    };
  }

  /** Closes changes whose worker was lost, so the listing can be changed again. */
  async closeStuck(storeIds: string[]): Promise<void> {
    await this.db.query(
      `UPDATE store_live_changes SET status = 'failed', finished_at = now(),
              result = 'Stopped before it finished. Check the listing on eBay, then try again.'
        WHERE store_id = ANY($1::uuid[]) AND status IN ('queued','running') AND created_at < now() - ${STUCK}`,
      [storeIds],
    );
  }

  /** What was changed in the store lately, newest first; one batch if given. */
  async changes(user: User, org: string, storeId: string, batchId?: string) {
    await this.lists.resolveStore(user, org, storeId, 'view');
    await this.closeStuck([storeId]);
    const scope = 'c.store_id = $1 AND ($2::uuid IS NULL OR c.batch_id = $2)';
    const params = [storeId, batchId ?? null];
    const [items, counts] = await Promise.all([
      this.db.query<Array<Record<string, unknown>>>(
        `SELECT c.id, c.batch_id AS "batchId", c.ebay_item_id AS "itemId", c.sku, c.title, c.action, c.status, c.result,
                c.created_at AS "createdAt", COALESCE(NULLIF(trim(u.name), ''), u.email) AS "by"
           FROM store_live_changes c LEFT JOIN users u ON u.id = c.requested_by
          WHERE ${scope} ORDER BY ${batchId ? "(c.status = 'failed') DESC, " : ''}c.created_at DESC, c.id LIMIT 200`,
        params,
      ),
      this.db.query<Array<{ open: number; done: number; failed: number }>>(
        `SELECT count(*) FILTER (WHERE status IN ('queued','running'))::int AS open,
                count(*) FILTER (WHERE status = 'done')::int AS done,
                count(*) FILTER (WHERE status = 'failed')::int AS failed
           FROM store_live_changes c WHERE ${scope}`,
        params,
      ),
    ]);
    return { items, ...counts[0] };
  }

  /** Reads the whole store from eBay again, when the daily allowance permits. */
  async refreshStore(user: User, org: string, storeId: string) {
    const store = await this.openStore(user, org, storeId, 'operate');
    if (await this.sync.isBeingRead(store.accountId!))
      throw new BadRequestException(
        'This store is already being read from eBay.',
      );
    const [{ n }] = await this.db.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM ebay_published_listings WHERE store_id = $1 AND listing_status = 'active'`,
      [storeId],
    );
    // 200 listings a call, plus the empty date windows.
    const calls = Math.ceil(n / 200) + 20;
    await this.assertAllowance(
      calls,
      `Reading all ${n.toLocaleString('en-US')} listings`,
    );
    await this.sync.enqueueSync({
      organizationId: org,
      ebayAccountId: store.accountId!,
      userId: user.id,
      trigger: 'manual',
      syncMode: 'full',
    });
    await this.lists.event(org, storeId, user.id, 'live_refresh', [], {
      calls,
    });
    return { started: true, calls };
  }

  // ─── Asking for changes ───

  private async openStore(
    user: User,
    org: string,
    storeId: string,
    level: 'view' | 'operate',
  ): Promise<StoreRow> {
    const store = await this.lists.resolveStore(user, org, storeId, level);
    if (!store.connected)
      throw new BadRequestException(
        "This store's eBay login has expired. Reconnect it first.",
      );
    return store;
  }

  /** Refuses when too few of today's shared eBay calls would be left. */
  async assertAllowance(calls: number, what: string) {
    const { remaining, reset } = await this.quota.getPublishCapacity();
    if (remaining - calls < PRICE_SEND_TRADING_RESERVE)
      throw new BadRequestException(
        `${what} needs about ${calls.toLocaleString('en-US')} eBay calls and too few are left today. The allowance resets at ${reset.toISOString()}.`,
      );
  }

  private checkRequest(dto: LiveChangesDto) {
    const f = dto.fields ?? {};
    const refuse = (message: string) => {
      throw new BadRequestException(message);
    };
    if (dto.action === 'edit') {
      if (dto.itemIds.length !== 1) refuse('Edit one listing at a time');
      if (!Object.values(f).some((v) => v !== undefined))
        refuse('Nothing was changed');
      for (const [name, values] of Object.entries(f.itemSpecifics ?? {}))
        if (
          !name.trim() ||
          !Array.isArray(values) ||
          !values.length ||
          values.some((v) => typeof v !== 'string' || !v.trim())
        )
          refuse('Every item specific needs a name and a value');
    }
    if (dto.action === 'price') {
      if (dto.value == null || !dto.mode) refuse('Enter the new price');
      if (dto.mode === 'set' && dto.value! <= 0)
        refuse('Prices must be above zero');
    }
    if (
      dto.action === 'quantity' &&
      !(Number.isInteger(dto.value) && dto.value! >= 0)
    )
      refuse('Enter a whole number for the quantity');
    if (
      dto.action === 'policies' &&
      !f.shippingPolicyId &&
      !f.returnPolicyId &&
      !f.paymentPolicyId
    )
      refuse('Choose at least one policy');
  }

  /** The given listings that belong to this store; refuses when none does. */
  private async known(storeId: string, itemIds: string[]) {
    const rows = await this.db.query<
      Array<{ item: string; sku: string | null; title: string | null }>
    >(
      `SELECT DISTINCT ON (item) item, sku, title FROM (
         SELECT ebay_item_id AS item, sku, title FROM ebay_published_listings WHERE store_id = $1 AND ebay_item_id = ANY($2::text[])
         UNION ALL
         SELECT i.ebay_item_id, p.sku, p.title FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
          WHERE i.store_id = $1 AND i.ebay_item_id = ANY($2::text[])) x ORDER BY item`,
      [storeId, itemIds],
    );
    if (!rows.length)
      throw new BadRequestException('These listings are not in this store');
    return rows;
  }

  /** Queues one change per listing. A listing with an open change is skipped. */
  async request(user: User, storeId: string, dto: LiveChangesDto) {
    const org = dto.organizationId;
    await this.openStore(user, org, storeId, 'operate');
    this.checkRequest(dto);
    const itemIds = [...new Set(dto.itemIds)];
    const known = await this.known(storeId, itemIds);
    await this.assertAllowance(
      known.length * (dto.action === 'refresh' ? 1 : CALLS_PER_CHANGE),
      `Changing ${known.length} listing${known.length === 1 ? '' : 's'}`,
    );
    const batchId = randomUUID();
    const payload: Payload = {
      ...dto.fields,
      mode: dto.mode,
      value: dto.value,
      template: dto.template,
      confirmLow: dto.confirmLow,
    };
    const rows = await this.db.query<Array<{ id: string }>>(
      `INSERT INTO store_live_changes (batch_id, organization_id, store_id, ebay_item_id, sku, title, action, payload, requested_by)
       SELECT $1, $2, $3, x.item, x.sku, x.title, $4, $5::jsonb, $6
         FROM unnest($7::text[], $8::text[], $9::text[]) AS x(item, sku, title)
       ON CONFLICT (store_id, ebay_item_id) WHERE status IN ('queued','running') DO NOTHING
       RETURNING id`,
      [
        batchId,
        org,
        storeId,
        dto.action,
        JSON.stringify(payload),
        user.id,
        known.map((k) => k.item),
        known.map((k) => k.sku),
        known.map((k) => k.title),
      ],
    );
    await this.queue.addBulk(
      rows.map((r) => ({
        name: dto.action,
        data: { changeId: r.id },
        // Not retried: the person sees the reason and decides.
        opts: { attempts: 1, removeOnComplete: 500, removeOnFail: 500 },
      })),
    );
    return {
      batchId,
      queued: rows.length,
      skipped: itemIds.length - rows.length,
    };
  }

  // ─── Carrying them out ───

  private async target(storeId: string, item: string): Promise<LiveTarget> {
    const [row] = await this.db.query<
      Array<Omit<LiveTarget, 'marketplaceId'> & { site: string | null }>
    >(
      `SELECT s.id AS "storeId", $2::text AS item, l.listing_site AS site,
              COALESCE(NULLIF(s.ebay_marketplace_id, ''), s.config->>'marketplace', 'EBAY_US') AS "storeMarketplaceId",
              a.id AS "accountId", l.id AS "mirrorId", COALESCE(l.offer_id, c.offer_id) AS "offerId",
              COALESCE(i.catalog_product_id, c.catalog_product_id) AS "productId"
         FROM stores s
         JOIN LATERAL (SELECT id FROM connected_ebay_accounts
                        WHERE primary_store_id = s.id AND connection_status = 'active' LIMIT 1) a ON true
         LEFT JOIN LATERAL (SELECT id, offer_id, listing_site FROM ebay_published_listings
                             WHERE ebay_account_id = a.id AND ebay_item_id = $2::text
                             ORDER BY (listing_status = 'active') DESC LIMIT 1) l ON true
         LEFT JOIN LATERAL (SELECT offer_id, catalog_product_id FROM ebay_listing_channels
                             WHERE ebay_account_id = a.id AND listing_id = $2::text LIMIT 1) c ON true
         LEFT JOIN LATERAL (SELECT catalog_product_id FROM store_list_items
                             WHERE store_id = s.id AND ebay_item_id = $2::text LIMIT 1) i ON true
        WHERE s.id = $1`,
      [storeId, item],
    );
    if (!row)
      throw new BadRequestException("This store's eBay login has expired");
    const { site, ...target } = row;
    return {
      ...target,
      marketplaceId: listingMarketplaceId(target.storeMarketplaceId, site),
    };
  }

  /** The queue worker: one change, start to finish. */
  async run(changeId: string): Promise<void> {
    const [job] = await updateReturning<Change>(
      this.db,
      `UPDATE store_live_changes SET status = 'running' WHERE id = $1 AND status = 'queued'
       RETURNING id, organization_id AS org, store_id, ebay_item_id AS item, action, payload`,
      [changeId],
    );
    if (!job) return;
    let before: Record<string, unknown> | null = null;
    let status: 'done' | 'failed' = 'done';
    let result: string;
    try {
      const target = await this.target(job.store_id, job.item);
      const live = await this.trading.getItemDetails(
        job.store_id,
        job.item,
        target.marketplaceId,
      );
      if (job.action !== 'refresh')
        before = {
          title: live.title,
          price: live.startPrice ?? live.price,
          quantity: liveQuantity(live),
          description: live.description,
          imageUrls: live.imageUrls,
          itemSpecifics: live.itemSpecifics,
          categoryId: live.categoryId,
          shippingPolicyId: live.shippingProfileId,
          returnPolicyId: live.returnProfileId,
          paymentPolicyId: live.paymentProfileId,
        };
      result = await this.carryOut(job, target, live);
    } catch (err) {
      status = 'failed';
      result = (err as Error).message.slice(0, 1000);
      this.logger.warn(
        `${job.action} on eBay item ${job.item} failed: ${result}`,
      );
    }
    await this.db.query(
      `UPDATE store_live_changes SET status = $2, result = $3, before = $4::jsonb, finished_at = now() WHERE id = $1`,
      [changeId, status, result, before && JSON.stringify(before)],
    );
  }

  private async carryOut(
    { action, payload, item }: Change,
    target: LiveTarget,
    live: TradingItemDetails,
  ): Promise<string> {
    if (action === 'relist') return this.relist(target, live);
    if (action === 'refresh' || !isActive(live)) {
      await this.saveLive(target, live);
      if (action === 'refresh')
        return isActive(live) ? 'Read from eBay' : 'This listing has ended';
      if (action === 'end') return 'The listing had already ended';
      throw new Error('This listing has ended on eBay');
    }
    if (action === 'end') {
      await this.saveLive(target, await this.ebay.end(target, live));
      return 'Listing ended';
    }

    const { storeId } = target;
    const key = listingKey(live.sku, item);
    let fields: LiveFields = {};
    if (action === 'price')
      fields.price = this.safePrice(
        live,
        nextPrice(live.startPrice ?? live.price, payload),
        payload.confirmLow,
      );
    if (action === 'quantity') fields.quantity = payload.value;
    if (action === 'policies' || action === 'edit') {
      fields.shippingPolicyId = payload.shippingPolicyId;
      fields.returnPolicyId = payload.returnPolicyId;
      fields.paymentPolicyId = payload.paymentPolicyId;
    }
    if (action === 'edit') {
      fields.title = payload.title;
      fields.description = payload.description;
      fields.quantity = payload.quantity;
      fields.categoryId = payload.categoryId;
      fields.itemSpecifics = payload.itemSpecifics;
      fields.price = payload.price;
      if (payload.shown) {
        const now = compareWithShown(live, payload.shown, fields);
        if (now.moved.length) {
          // The table then shows eBay's values, and the person decides.
          await this.saveLive(target, live);
          throw new Error(
            `Not sent: this listing changed on eBay since you saw it (${now.moved.join('; ')}). Check your change and save again.`,
          );
        }
        fields = now.fields;
        if (!Object.values(fields).some((v) => v !== undefined)) {
          await this.saveLive(target, live);
          return 'eBay already shows these values';
        }
      }
      if (fields.price != null)
        fields.price = this.safePrice(live, fields.price, payload.confirmLow);
      if (payload.imageUrls)
        fields.imageUrls = await this.media.hostImages(
          storeId,
          payload.imageUrls,
        );
    }
    let note = '';
    if (action === 'photos') {
      const saved = await this.photos.originals(storeId, key);
      const base = saved ?? live.imageUrls;
      const out = await this.photos.compose(storeId, base, payload.template);
      if (!out.changed && !saved)
        throw new Error(
          out.warnings.join('. ') ||
            'The template and closing photos leave this gallery as it is',
        );
      fields.imageUrls = await this.media.hostImages(storeId, [
        ...out.photos,
        ...out.closing,
      ]);
      // Kept before eBay changes, so a design is never put on twice.
      await this.photos.saveOriginals(storeId, key, base);
      note = ` Template on ${out.designed.length} photo${out.designed.length === 1 ? '' : 's'}, ${out.closing.length} closing photo${out.closing.length === 1 ? '' : 's'}. ${out.warnings.join('. ')}`;
    }
    if (action === 'restore_photos') {
      const saved = await this.photos.originals(storeId, key);
      if (!saved)
        throw new Error('No earlier photos are kept for this listing');
      fields.imageUrls = await this.media.hostImages(storeId, saved);
    }

    if (fields.price != null)
      await this.assertFashionFloor(storeId, live, fields.price);
    const after = await this.ebay.change(target, live, fields);
    if (action === 'restore_photos' || (action === 'edit' && fields.imageUrls))
      await this.photos.forgetOriginals(storeId, key);
    await this.saveLive(target, after);
    if (fields.price != null) await this.keepStorePrice(target, fields.price);
    return `Changed on eBay.${note}`.trim();
  }

  /**
   * Fashion stores: a live price is never lowered under the item's MergeKart
   * price (owner rule, 2026-12-16; the price kept with the catalogue product,
   * 0 = no floor). A listing already under its floor may still be raised
   * towards it. The floor is in US dollars, so listings in another currency
   * are not compared.
   */
  private async assertFashionFloor(
    storeId: string,
    live: TradingItemDetails,
    price: number,
  ): Promise<void> {
    if (!live.sku || (live.currency ?? 'USD') !== 'USD') return;
    const now = live.startPrice ?? live.price;
    if (now != null && price >= now) return;
    const [row] = await this.db.query<Array<{ floor: string | null }>>(
      `SELECT max(NULLIF(regexp_replace(p.vertical_attributes->'_sellerpundit'->>'Price', '[^0-9.]', '', 'g'), '')::numeric) AS floor
         FROM stores s
         JOIN catalog_products p ON p.sku = $2 AND p.vertical = 'fashion'
        WHERE s.id = $1
          AND COALESCE(s.vertical_config->>'ownerVertical', s.vertical_config->>'defaultVertical') = 'fashion'`,
      [storeId, live.sku],
    );
    const floor = Number(row?.floor ?? 0);
    if (floor > 0 && price < floor)
      throw new Error(
        `${price.toFixed(2)} is under this item's MergeKart price of ${floor.toFixed(2)}, the lowest a fashion listing may be sold for.`,
      );
  }

  private safePrice(
    live: TradingItemDetails,
    price: number,
    confirmed?: boolean,
  ): number {
    if (price <= 0) throw new Error('The new price would be zero or less');
    const now = live.startPrice ?? live.price;
    if (now != null && price < now * LOW_PRICE_RATIO && !confirmed)
      throw new Error(
        `${price.toFixed(2)} is more than 30% below the current ${now.toFixed(2)}. Confirm the low price to send it.`,
      );
    return price;
  }

  private async relist(
    target: LiveTarget,
    live: TradingItemDetails,
  ): Promise<string> {
    if (isActive(live)) {
      await this.saveLive(target, live);
      return 'The listing is already live';
    }
    const [other] = await this.db.query<Array<{ item: string }>>(
      `SELECT ebay_item_id AS item FROM ebay_published_listings
        WHERE store_id = $1 AND sku = $2 AND listing_status = 'active' AND ebay_item_id <> $3 LIMIT 1`,
      [target.storeId, live.sku, target.item],
    );
    if (other)
      throw new Error(
        `SKU ${live.sku} is already live in this store as item ${other.item}`,
      );
    if (target.productId) {
      const [part] = await this.db.query<Array<{ quantity: number | null }>>(
        `SELECT quantity FROM catalog_products WHERE id = $1`,
        [target.productId],
      );
      if (Number(part?.quantity ?? 0) <= 0)
        throw new Error('This part is sold out, so it was not relisted');
    }
    const itemId = await this.ebay.relist(target);
    // The change keeps the old number; the listing now carries the new one.
    await this.db.transaction(async (m) => {
      if (target.mirrorId)
        await m.query(
          `UPDATE ebay_published_listings
              SET ebay_item_id = $2::varchar, listing_status = 'active', listing_url = replace(listing_url, $3::text, $2::text), updated_at = now()
            WHERE id = $1`,
          [target.mirrorId, itemId, target.item],
        );
      await m.query(
        `UPDATE ebay_listing_channels
            SET listing_id = $3::varchar, listing_status = 'published', listing_url = replace(listing_url, $2::text, $3::text), updated_at = now()
          WHERE ebay_account_id = $1 AND listing_id = $2::varchar`,
        [target.accountId, target.item, itemId],
      );
      await m.query(
        `UPDATE store_list_items SET ebay_item_id = $3::varchar, live_status = 'live', live_checked_at = now()
          WHERE store_id = $1 AND ebay_item_id = $2::varchar`,
        [target.storeId, target.item, itemId],
      );
    });
    return `Relisted as item ${itemId}`;
  }

  // ─── Omni's copy ───

  /** Copies what eBay shows now onto Omni's rows for the listing. */
  private async saveLive(target: LiveTarget, d: TradingItemDetails) {
    const active = isActive(d);
    const price = d.startPrice ?? d.price;
    const quantity = liveQuantity(d);
    await this.db.transaction(async (m) => {
      if (target.mirrorId)
        await m.query(
          `UPDATE ebay_published_listings
              SET title = COALESCE($2, title), price = COALESCE($3, price), quantity_available = $4, quantity_sold = COALESCE($5, quantity_sold),
                  image_urls = CASE WHEN jsonb_array_length($6::jsonb) > 0 THEN $6::jsonb ELSE image_urls END,
                  category_id = COALESCE($7, category_id),
                  listing_status = CASE WHEN NOT $8::boolean THEN 'ended' WHEN $4::int = 0 THEN 'out_of_stock' ELSE 'active' END, last_synced_at = now(), updated_at = now()
            WHERE id = $1`,
          [
            target.mirrorId,
            d.title,
            price,
            quantity,
            d.quantitySold,
            JSON.stringify(d.imageUrls),
            d.categoryId,
            active,
          ],
        );
      await m.query(
        `UPDATE ebay_listing_channels
            SET channel_price = COALESCE($3, channel_price), channel_quantity = $4, listing_status = $5, last_synced_at = now(), updated_at = now()
          WHERE ebay_account_id = $1 AND listing_id = $2`,
        [
          target.accountId,
          target.item,
          price,
          quantity,
          active ? 'published' : 'ended',
        ],
      );
      await m.query(
        `UPDATE store_list_items
            SET live_status = $3, live_price = COALESCE($4, live_price), live_quantity = $5, live_checked_at = now()
          WHERE store_id = $1 AND ebay_item_id = $2`,
        [
          target.storeId,
          target.item,
          active ? 'live' : 'ended',
          price,
          quantity,
        ],
      );
    });
  }

  /** A price set on the live listing becomes the part's own price in this store. */
  private async keepStorePrice(target: LiveTarget, price: number) {
    // A price in another site's currency is not the store's price.
    if (!target.productId || target.marketplaceId !== target.storeMarketplaceId)
      return;
    await this.db.query(
      `INSERT INTO listing_store_overrides (catalog_product_id, ebay_account_id, marketplace_id, price_override)
       SELECT i.catalog_product_id, $2, $3, $4 FROM store_list_items i
        WHERE i.store_id = $1 AND i.catalog_product_id = $5
       ON CONFLICT (catalog_product_id, ebay_account_id, marketplace_id)
       DO UPDATE SET price_override = EXCLUDED.price_override, updated_at = now()`,
      [
        target.storeId,
        target.accountId,
        target.marketplaceId,
        price,
        target.productId,
      ],
    );
  }
}
