import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import type { User } from '../auth/entities/user.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { pimPublishBlock } from '../catalog-import/pim/pim-publish.js';
import { PimService } from '../catalog-import/pim/pim.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { updateReturning } from '../virtual-stores/virtual-store-sql.js';
import { AUTO_STORE_SQL, STAGE_SQL } from './store-list.sql.js';
import type {
  AddStoreListItemsDto,
  StoreListItemsQueryDto,
  StoreListStage,
} from './store-lists.dto.js';

export const STORE_LIST_PAGE_SIZE = 50;
/** "Add everything that matches" is refused above this many products. */
export const MAX_FILTER_ADD = 5000;
const SYNC_BATCH = 1000;

export type StoreRow = {
  storeId: string;
  storeName: string;
  marketplaceId: string;
  currency: string;
  /** The store's eBay account, connected or not; null when it has none. */
  accountId: string | null;
  /** False when the eBay login has expired. */
  connected: boolean;
};

/** Product fields pimPublishBlock() reads. */
const BLOCK_COLUMNS = [
  'p.id',
  'p.sku',
  'p.vertical',
  'p.quantity',
  'p.conditionId',
  'p.pimStockSource',
  'p.pimProductionType',
  'p.pimPartClass',
  'p.pimEngineCondition',
  'p.pimReviewState',
];

@Injectable()
export class StoreListsService {
  private readonly logger = new Logger(StoreListsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly automotive: AutomotiveAccessScopeService,
    private readonly storeAccess: StoreAccessService,
    private readonly pim: PimService,
    private readonly leader: SchedulerLeaderService,
    private readonly config: ConfigService,
    private readonly marketplaces: EbayMarketplaceConfigService,
  ) {}

  private currency(marketplaceId: string): string {
    try {
      return this.marketplaces.require(marketplaceId).currency;
    } catch {
      return 'USD';
    }
  }

  /** Audit trail; one row per part, or one for the store when `productIds` is empty. */
  async event(
    org: string,
    storeId: string,
    actorId: string,
    action: string,
    productIds: string[],
    detail: object = {},
    db: Pick<DataSource, 'query'> = this.db,
  ): Promise<void> {
    await db.query(
      `INSERT INTO store_list_events (organization_id, store_id, catalog_product_id, actor_user_id, action, detail)
       SELECT $1, $2, x, $3, $4, $6::jsonb FROM unnest($5::uuid[]) x`,
      [
        org,
        storeId,
        actorId,
        action,
        productIds.length ? productIds : [null],
        JSON.stringify(detail),
      ],
    );
  }

  /** The store, if it is in `org` and the user has `level` access to it. */
  async resolveStore(
    user: User,
    org: string,
    storeId: string,
    level: 'view' | 'operate',
  ): Promise<StoreRow> {
    await this.automotive.buildFilter(user, 'p', org); // workspace membership
    const [row] = await this.db.query<Array<Omit<StoreRow, 'currency'>>>(
      `SELECT s.id AS "storeId", s.store_name AS "storeName",
              COALESCE(NULLIF(s.ebay_marketplace_id, ''), s.config->>'marketplace', 'EBAY_US') AS "marketplaceId",
              a.id AS "accountId", COALESCE(a.connection_status = 'active', false) AS connected
         FROM stores s
         LEFT JOIN LATERAL (SELECT c.id, c.connection_status FROM connected_ebay_accounts c
                             WHERE c.primary_store_id = s.id
                             ORDER BY (c.connection_status = 'active') DESC, c.created_at LIMIT 1) a ON true
        WHERE s.id = $1 AND s.organization_id = $2 AND ${AUTO_STORE_SQL}`,
      [storeId, org],
    );
    if (!row) throw new NotFoundException('Store was not found');
    await this.storeAccess.assertStoreAccess(user, storeId, level);
    return { ...row, currency: this.currency(row.marketplaceId) };
  }

  /** Every store list the user may open, with its team and counts. */
  async stores(user: User, org: string) {
    await this.automotive.buildFilter(user, 'p', org);
    const [visible, editable] = user.storeAccessAll
      ? [null, null]
      : await Promise.all([
          this.storeAccess.getStoreIdsAtLevel(user, 'view'),
          this.storeAccess.getStoreIdsAtLevel(user, 'operate'),
        ]);
    await this.refreshPublishing(null);
    const rows = await this.db.query<
      Array<
        Pick<StoreRow, 'storeId' | 'storeName' | 'marketplaceId'> & {
          connected: boolean;
          teams: Array<{ id: string; name: string; color: string }>;
          counts: Partial<Record<StoreListStage, number>>;
        }
      >
    >(
      `SELECT s.id AS "storeId", s.store_name AS "storeName",
              COALESCE(NULLIF(s.ebay_marketplace_id, ''), 'EBAY_US') AS "marketplaceId",
              EXISTS (SELECT 1 FROM connected_ebay_accounts a
                       WHERE a.primary_store_id = s.id AND a.connection_status = 'active') AS connected,
              COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY t.name)
                          FROM team_stores ts JOIN teams t ON t.id = ts.team_id AND t.active
                         WHERE ts.store_id = s.id), '[]'::json) AS teams,
              COALESCE(c.counts, '{}'::json) AS counts
         FROM stores s
         LEFT JOIN (
           SELECT store_id, json_object_agg(stage, n) AS counts
             FROM (SELECT i.store_id, ${STAGE_SQL} AS stage, count(*)::int AS n
                     FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
                    WHERE i.organization_id = $1 GROUP BY 1, 2) g
            GROUP BY store_id
         ) c ON c.store_id = s.id
        WHERE s.organization_id = $1 AND ${AUTO_STORE_SQL}
          AND ($2::uuid[] IS NULL OR s.id = ANY($2::uuid[]))
        ORDER BY s.store_name`,
      [org, visible && [...visible]],
    );
    return {
      stores: rows.map((r) => ({
        ...r,
        canEdit: !editable || editable.has(r.storeId),
      })),
    };
  }

  /** Which store lists each product is in, and why a product cannot be picked. */
  async products(user: User, org: string, productIds: string[]) {
    const ids = [...new Set(productIds)].slice(0, 200);
    if (!ids.length) return { items: [] };
    const products = await this.findProducts(user, org, ids);
    const rows = await this.db.query<
      Array<{
        catalog_product_id: string;
        stores: Array<{ storeId: string; storeName: string; live: boolean }>;
      }>
    >(
      `SELECT i.catalog_product_id,
              json_agg(json_build_object('storeId', s.id, 'storeName', s.store_name, 'live', i.live_status = 'live')
                       ORDER BY s.store_name) AS stores
         FROM store_list_items i JOIN stores s ON s.id = i.store_id
        WHERE i.organization_id = $1 AND i.catalog_product_id = ANY($2::uuid[])
        GROUP BY 1`,
      [org, products.map((p) => p.id)],
    );
    const byId = new Map(rows.map((r) => [r.catalog_product_id, r.stores]));
    return {
      items: products.map((p) => ({
        catalogProductId: p.id,
        quantity: Math.max(0, Number(p.quantity ?? 0)),
        blocked: pimPublishBlock(p) ?? null,
        stores: byId.get(p.id) ?? [],
      })),
    };
  }

  private async findProducts(
    user: User,
    org: string,
    ids: string[],
  ): Promise<CatalogProduct[]> {
    const access = await this.automotive.buildFilter(user, 'p', org);
    return this.db
      .getRepository(CatalogProduct)
      .createQueryBuilder('p')
      .where(access!.sql, access!.params)
      .andWhere('p.id = ANY(:ids)', { ids })
      .select(BLOCK_COLUMNS)
      .getMany();
  }

  async items(user: User, storeId: string, query: StoreListItemsQueryDto) {
    const store = await this.resolveStore(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    await this.refreshPublishing(storeId);
    const { params, where } = this.itemsWhere(storeId, query);
    const pageItems = () => this.itemsPage(where, params, query);
    let items = await pageItems();
    // The rows on screen are checked against eBay's latest known state first.
    const changed = await this.refreshLive(
      storeId,
      items.map((r) => r.catalogProductId),
    );
    if (changed) items = await pageItems();
    const counts = await this.db.query<Array<{ stage: string; n: number }>>(
      `SELECT ${STAGE_SQL} AS stage, count(*)::int AS n
         FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE ${where.join(' AND ')} GROUP BY 1`,
      params,
    );
    const byStage = Object.fromEntries(counts.map((c) => [c.stage, c.n]));
    return {
      store,
      items,
      counts: byStage,
      total: query.stage
        ? (byStage[query.stage] ?? 0)
        : counts.reduce((n, c) => n + c.n, 0),
      pageSize: STORE_LIST_PAGE_SIZE,
    };
  }

  private itemsWhere(
    storeId: string,
    query: Pick<StoreListItemsQueryDto, 'source' | 'q'>,
  ) {
    const params: unknown[] = [storeId];
    const where = ['i.store_id = $1'];
    if (query.source) {
      params.push(query.source);
      where.push(`i.source = $${params.length}`);
    }
    if (query.q?.trim()) {
      params.push(`%${query.q.trim().replace(/[\\%_]/g, '\\$&')}%`);
      const n = `$${params.length}`;
      where.push(
        `(p.sku ILIKE ${n} OR p.title ILIKE ${n} OR p.mpn ILIKE ${n} OR p.oem_part_number ILIKE ${n})`,
      );
    }
    return { params, where };
  }

  /** Product ids the page's filters match, in the page's order. */
  async matching(
    storeId: string,
    query: Pick<StoreListItemsQueryDto, 'stage' | 'q'>,
    limit: number,
    offset: number,
  ): Promise<{ ids: string[]; total: number }> {
    const { params, where } = this.itemsWhere(storeId, query);
    if (query.stage) {
      params.push(query.stage);
      where.push(`${STAGE_SQL} = $${params.length}`);
    }
    const from = `FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id WHERE ${where.join(' AND ')}`;
    const n = params.length;
    const [[{ total }], rows] = await Promise.all([
      this.db.query<Array<{ total: number }>>(
        `SELECT count(*)::int AS total ${from}`,
        params,
      ),
      this.db.query<Array<{ id: string }>>(
        `SELECT i.catalog_product_id AS id ${from} ORDER BY i.created_at DESC, i.id LIMIT $${n + 1} OFFSET $${n + 2}`,
        [...params, limit, offset],
      ),
    ]);
    return { ids: rows.map((r) => r.id), total };
  }

  private itemsPage(
    baseWhere: string[],
    baseParams: unknown[],
    query: StoreListItemsQueryDto,
  ) {
    const params = [...baseParams];
    const where = [...baseWhere];
    if (query.stage) {
      params.push(query.stage);
      where.push(`${STAGE_SQL} = $${params.length}`);
    }
    params.push(STORE_LIST_PAGE_SIZE, query.offset ?? 0);
    return this.db.query<Array<{ catalogProductId: string }>>(
      `SELECT i.id, i.catalog_product_id AS "catalogProductId", i.source, ${STAGE_SQL} AS stage,
              p.sku, p.title, p.mpn, p.price AS "basePrice", COALESCE(p.quantity, 0) AS quantity,
              (p.image_urls)[1] AS "imageUrl",
              i.ebay_item_id AS "ebayItemId", i.live_price AS "livePrice", i.live_currency AS "liveCurrency",
              i.check_errors AS "checkErrors", i.publish_error AS "publishError",
              i.price_send_status AS "priceSendStatus", i.price_send_error AS "priceSendError",
              i.created_at AS "addedAt",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS "addedBy",
              COALESCE((SELECT json_agg(json_build_object('storeName', s.store_name, 'live', o.live_status = 'live')
                                        ORDER BY s.store_name)
                          FROM store_list_items o JOIN stores s ON s.id = o.store_id
                         WHERE o.catalog_product_id = i.catalog_product_id AND o.store_id <> i.store_id), '[]'::json) AS "otherStores"
         FROM store_list_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
         LEFT JOIN users u ON u.id = i.added_by
        WHERE ${where.join(' AND ')}
        ORDER BY i.created_at DESC, i.id
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
  }

  /** Adds products to a store's list. Never changes the product itself. */
  async add(user: User, storeId: string, dto: AddStoreListItemsDto) {
    const org = dto.organizationId;
    if (
      [dto.catalogProductIds, dto.listingIds, dto.filter].filter(Boolean)
        .length !== 1
    )
      throw new BadRequestException('Choose parts or a filter to add');
    const store = await this.resolveStore(user, org, storeId, 'operate');

    let products: CatalogProduct[];
    let notFound = 0;
    if (dto.filter) {
      if (dto.filter.organizationId !== org)
        throw new BadRequestException('The filter is for another workspace');
      const qb = await this.pim.filteredProducts(user, dto.filter);
      const total = await qb.getCount();
      if (total > MAX_FILTER_ADD)
        throw new BadRequestException(
          `${total.toLocaleString('en-US')} parts match. Narrow the filter to ${MAX_FILTER_ADD.toLocaleString('en-US')} or fewer.`,
        );
      products = await qb.select(BLOCK_COLUMNS).getMany();
    } else {
      let ids = [...new Set(dto.catalogProductIds ?? [])];
      if (dto.listingIds) {
        const rows = await this.db.query<Array<{ product_id: string | null }>>(
          `SELECT p.id AS product_id
             FROM listing_records r
             LEFT JOIN catalog_products p ON p.sku = r."customLabelSku"
            WHERE r.id = ANY($1::uuid[]) AND r."deletedAt" IS NULL`,
          [[...new Set(dto.listingIds)]],
        );
        notFound = rows.filter((r) => !r.product_id).length;
        ids = [
          ...new Set(rows.flatMap((r) => (r.product_id ? [r.product_id] : []))),
        ];
      }
      products = await this.findProducts(user, org, ids);
      notFound += ids.length - products.length;
    }

    const blocked: Array<{ sku: string | null; reason: string }> = [];
    const pick: string[] = [];
    for (const p of products) {
      const reason = pimPublishBlock(p);
      if (reason) blocked.push({ sku: p.sku, reason });
      else pick.push(p.id);
    }
    const added = pick.length
      ? await this.db.transaction(async (m) => {
          const rows = await m.query<Array<{ catalog_product_id: string }>>(
            `INSERT INTO store_list_items (organization_id, store_id, catalog_product_id, source, added_by)
             SELECT $1, $2, x, 'picked', $3 FROM unnest($4::uuid[]) x
             ON CONFLICT (store_id, catalog_product_id) DO NOTHING
             RETURNING catalog_product_id`,
            [org, storeId, user.id, pick],
          );
          const ids = rows.map((r) => r.catalog_product_id);
          if (ids.length)
            await this.event(org, storeId, user.id, 'added', ids, {}, m);
          return ids;
        })
      : [];
    await this.refreshLive(storeId, added);
    return {
      storeName: store.storeName,
      added: added.length,
      alreadyInList: pick.length - added.length,
      blockedCount: blocked.length,
      blocked: blocked.slice(0, 20),
      notFound,
    };
  }

  /** Takes parts off a list. A part that is live in this store stays. */
  async remove(user: User, org: string, storeId: string, productIds: string[]) {
    await this.resolveStore(user, org, storeId, 'operate');
    const ids = [...new Set(productIds)];
    await this.refreshPublishing(storeId);
    await this.refreshLive(storeId, ids);
    const removed = await this.db.transaction(async (m) => {
      const rows = await updateReturning<{ catalog_product_id: string }>(
        m,
        `DELETE FROM store_list_items
          WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[]) AND live_status <> 'live'
            AND publish_status <> 'queued'
          RETURNING catalog_product_id`,
        [storeId, ids],
      );
      const gone = rows.map((r) => r.catalog_product_id);
      if (gone.length)
        await this.event(org, storeId, user.id, 'removed', gone, {}, m);
      return rows.length;
    });
    const [{ n: stillLive }] = await this.db.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM store_list_items
        WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[])`,
      [storeId, ids],
    );
    return { removed, stillLive };
  }

  // ─── What eBay shows ───

  /**
   * Moves finished publishes on: success makes the part live, a failure keeps
   * its reason. `null` covers every store.
   */
  async refreshPublishing(storeId: string | null): Promise<void> {
    const rows = await updateReturning<{
      store_id: string;
      catalog_product_id: string;
      publish_status: string;
    }>(
      this.db,
      `WITH done AS (
         SELECT i.id, t.status, t.error_payload AS err
           FROM store_list_items i
           LEFT JOIN LATERAL (SELECT status, error_payload FROM ebay_listing_job_targets
                               WHERE listing_job_id = i.publish_job_id AND catalog_product_id = i.catalog_product_id
                               LIMIT 1) t ON true
          WHERE i.publish_status = 'queued' AND ($1::uuid IS NULL OR i.store_id = $1)
            AND CASE WHEN i.publish_job_id IS NULL THEN i.publish_at < now() - interval '10 minutes'
                     ELSE t.status IS NULL OR t.status NOT IN ('pending', 'processing') END
       )
       UPDATE store_list_items i
          SET publish_status = CASE WHEN d.status IN ('success', 'skipped') THEN 'none' ELSE 'failed' END,
              publish_error = CASE
                WHEN d.status IN ('success', 'skipped') THEN NULL
                WHEN d.status IS NULL THEN 'The publish did not start. Try again.'
                WHEN d.err->>'source' = 'internal' AND jsonb_typeof(d.err->'errors') = 'array' AND jsonb_array_length(d.err->'errors') > 0
                  THEN left((SELECT string_agg(e, '; ') FROM jsonb_array_elements_text(d.err->'errors') e), 1000)
                ELSE left(COALESCE(d.err->>'message', 'eBay refused the listing'), 1000) END,
              check_status = NULL, check_errors = NULL
         FROM done d
        WHERE i.id = d.id
        RETURNING i.store_id, i.catalog_product_id, i.publish_status`,
      [storeId],
    );
    const published = new Map<string, string[]>();
    for (const r of rows)
      if (r.publish_status === 'none')
        published.set(r.store_id, [
          ...(published.get(r.store_id) ?? []),
          r.catalog_product_id,
        ]);
    for (const [id, products] of published)
      await this.refreshLive(id, products);
  }

  /**
   * Copies eBay's state onto list items: live when the synced listings have an
   * active listing for the SKU in this store, or Omni published it there.
   * Something that was live and no longer is becomes `ended`. Returns the
   * number of items that changed.
   */
  async refreshLive(storeId: string, productIds: string[]): Promise<number> {
    if (!productIds.length) return 0;
    const rows = await updateReturning<{ id: string }>(
      this.db,
      `WITH target AS (
         SELECT i.id, i.catalog_product_id, p.sku
           FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
          WHERE i.store_id = $1 AND i.catalog_product_id = ANY($2::uuid[])
       ), synced AS (
         SELECT DISTINCT ON (t.id) t.id, l.ebay_item_id AS item, l.price, l.currency, l.quantity_available AS qty
           FROM target t
           JOIN ebay_published_listings l
             ON l.store_id = $1 AND l.sku = t.sku AND l.listing_status = 'active'
          ORDER BY t.id, l.ebay_item_id DESC
       ), omni AS (
         SELECT DISTINCT ON (t.id) t.id, c.listing_id AS item, c.channel_price AS price, c.channel_quantity AS qty
           FROM target t
           JOIN ebay_listing_channels c ON c.catalog_product_id = t.catalog_product_id AND c.listing_status = 'published'
           JOIN connected_ebay_accounts a ON a.id = c.ebay_account_id AND a.primary_store_id = $1
          ORDER BY t.id, c.published_at DESC NULLS LAST
       ), next AS (
         SELECT i.id,
                (CASE WHEN COALESCE(s.id, o.id) IS NOT NULL THEN 'live'
                      WHEN i.live_status IN ('live', 'ended') THEN 'ended' ELSE 'none' END)::varchar AS status,
                (CASE WHEN s.id IS NOT NULL THEN s.item WHEN o.id IS NOT NULL THEN o.item ELSE i.ebay_item_id END)::varchar AS item,
                (CASE WHEN s.id IS NOT NULL THEN s.price ELSE o.price END)::numeric(12,2) AS price,
                s.currency::varchar AS currency,
                (CASE WHEN s.id IS NOT NULL THEN s.qty ELSE o.qty END)::int AS qty
           FROM target t JOIN store_list_items i ON i.id = t.id
           LEFT JOIN synced s ON s.id = t.id LEFT JOIN omni o ON o.id = t.id
       )
       UPDATE store_list_items i
          SET live_status = n.status, ebay_item_id = n.item, live_price = n.price,
              live_currency = n.currency, live_quantity = n.qty, live_checked_at = now()
         FROM next n
        WHERE i.id = n.id
          AND (i.live_checked_at IS NULL OR
               (i.live_status, i.ebay_item_id, i.live_price, i.live_currency, i.live_quantity)
               IS DISTINCT FROM (n.status, n.item, n.price, n.currency, n.qty))
        RETURNING i.id`,
      [storeId, productIds],
    );
    return rows.length;
  }

  /** Adds parts that are already live in the store, then refreshes every item. */
  async syncStore(
    storeId: string,
  ): Promise<{ added: number; changed: number }> {
    const [store] = await this.db.query<Array<{ org: string | null }>>(
      `SELECT s.organization_id AS org FROM stores s WHERE s.id = $1 AND ${AUTO_STORE_SQL}`,
      [storeId],
    );
    if (!store?.org) return { added: 0, changed: 0 };
    // Old catalogue rows have no workspace; they belong to the legacy one.
    const legacy =
      this.config.get<string>('LEGACY_AUTOMOTIVE_ORGANIZATION_ID') ===
      store.org;
    const added = await this.db.query<Array<{ id: string }>>(
      `INSERT INTO store_list_items (organization_id, store_id, catalog_product_id, source)
       SELECT $2, $1, p.id, 'existing'
         FROM catalog_products p
        WHERE (p.vertical = 'automotive' OR p.vertical IS NULL)
          AND (p.organization_id = $2 OR ($3::boolean AND p.organization_id IS NULL))
          AND (EXISTS (SELECT 1 FROM ebay_published_listings l
                        WHERE l.store_id = $1 AND l.sku = p.sku AND l.listing_status = 'active')
            OR EXISTS (SELECT 1 FROM ebay_listing_channels c
                         JOIN connected_ebay_accounts a ON a.id = c.ebay_account_id AND a.primary_store_id = $1
                        WHERE c.catalog_product_id = p.id AND c.listing_status = 'published'))
       ON CONFLICT (store_id, catalog_product_id) DO NOTHING
       RETURNING id`,
      [storeId, store.org, legacy],
    );
    const ids = (
      await this.db.query<Array<{ id: string }>>(
        `SELECT catalog_product_id AS id FROM store_list_items WHERE store_id = $1`,
        [storeId],
      )
    ).map((r) => r.id);
    let changed = 0;
    for (let i = 0; i < ids.length; i += SYNC_BATCH)
      changed += await this.refreshLive(storeId, ids.slice(i, i + SYNC_BATCH));
    return { added: added.length, changed };
  }

  /** Starts syncStore in the background; a second start while it runs is a no-op. */
  async startSync(user: User, org: string, storeId: string) {
    const store = await this.resolveStore(user, org, storeId, 'operate');
    void this.leader
      .runIfLeader(`store-list-sync:${storeId}`, 15 * 60, () =>
        this.syncAndLog(storeId, store.storeName),
      )
      .catch((err: Error) =>
        this.logger.error(`Store list sync lock failed: ${err.message}`),
      );
    return { started: true };
  }

  @Cron('25 4 * * *', { name: 'store-lists-sync' })
  async scheduled() {
    await this.leader.runIfLeader('store-lists-sync', 2 * 60 * 60, () =>
      this.syncAll(),
    );
  }

  async syncAll(): Promise<void> {
    const stores = await this.db.query<Array<{ id: string; name: string }>>(
      `SELECT s.id, s.store_name AS name FROM stores s WHERE ${AUTO_STORE_SQL} ORDER BY s.store_name`,
    );
    for (const s of stores) await this.syncAndLog(s.id, s.name);
  }

  private async syncAndLog(storeId: string, name: string): Promise<void> {
    try {
      const out = await this.syncStore(storeId);
      this.logger.log(
        `Store list ${name}: ${out.added} live parts added, ${out.changed} refreshed`,
      );
    } catch (err) {
      this.logger.error(
        `Store list ${name} sync failed: ${(err as Error).message}`,
      );
    }
  }
}
