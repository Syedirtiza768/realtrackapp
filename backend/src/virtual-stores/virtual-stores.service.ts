import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import type { User } from '../auth/entities/user.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { pimPublishBlock } from '../catalog-import/pim/pim-publish.js';
import { EbayInventoryApiService } from '../channels/ebay/ebay-inventory-api.service.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayMultiStoreListingService } from '../integrations/ebay/services/ebay-multi-store-listing.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import type {
  ClaimItemDto,
  ClaimQueryDto,
  PublishTargetDto,
  ReleaseClaimDto,
} from './virtual-stores.dto.js';
import {
  availableUnits,
  claimExpiry,
  planSplit,
  type StoreQty,
} from './virtual-store-rules.js';
import { updateReturning } from './virtual-store-sql.js';

export const MY_STORE_URL = '/auto-parts/my-store';
const PAGE_SIZE = 50;

type ClaimRow = {
  id: string;
  organization_id: string;
  user_id: string;
  catalog_product_id: string;
  qty_claimed: number;
  qty_sold: number;
  status: string;
  expires_at: Date | null;
};
type ListingRow = {
  id: string;
  claim_id: string;
  catalog_product_id: string;
  store_id: string;
  ebay_account_id: string;
  marketplace_id: string;
  qty_listed: number;
  status: string;
};
export type PublishableStore = {
  storeId: string;
  storeName: string;
  ebayAccountId: string;
  marketplaceId: string;
};

@Injectable()
export class VirtualStoresService {
  private readonly logger = new Logger(VirtualStoresService.name);

  constructor(
    private readonly db: DataSource,
    private readonly automotive: AutomotiveAccessScopeService,
    private readonly storeAccess: StoreAccessService,
    private readonly rbac: RbacService,
    private readonly listings: EbayMultiStoreListingService,
    private readonly inventoryApi: EbayInventoryApiService,
    private readonly trading: EbayTradingApiService,
    private readonly notifications: NotificationsService,
  ) {}

  // ─── Access helpers ───

  private can(user: User, key: string) {
    return this.rbac.userHasPermission(user.id, key);
  }

  /** Validates the workspace and returns a product query limited to it. */
  private async products(user: User, org: string, manager: EntityManager) {
    const access = await this.automotive.buildFilter(user, 'p', org);
    return manager
      .getRepository(CatalogProduct)
      .createQueryBuilder('p')
      .where(access!.sql, access!.params);
  }

  /** Locks the product row; every change to its claims goes through this lock. */
  private async lockProduct(
    user: User,
    org: string,
    id: string,
    manager: EntityManager,
  ): Promise<CatalogProduct> {
    const product = await (await this.products(user, org, manager))
      .andWhere('p.id = :id', { id })
      .setLock('pessimistic_write')
      .getOne();
    if (!product) throw new NotFoundException('Product was not found');
    return product;
  }

  private async held(manager: EntityManager, productId: string) {
    const [row] = await manager.query<Array<{ held: number }>>(
      `SELECT COALESCE(SUM(qty_claimed), 0)::int AS held FROM virtual_store_claims
        WHERE catalog_product_id = $1 AND status = 'active'`,
      [productId],
    );
    return row.held;
  }

  /** Claim of `org`, readable by its holder or by someone with `permission`. */
  private async loadClaim(
    user: User,
    org: string,
    claimId: string,
    manager: EntityManager = this.db.manager,
    opts: { lock?: boolean; permission?: string } = {},
  ): Promise<ClaimRow> {
    await this.automotive.buildFilter(user, 'p', org);
    const [claim] = await manager.query<ClaimRow[]>(
      `SELECT * FROM virtual_store_claims WHERE id = $1 AND organization_id = $2${opts.lock ? ' FOR UPDATE' : ''}`,
      [claimId, org],
    );
    if (!claim) throw new NotFoundException('Virtual store item was not found');
    if (
      claim.user_id !== user.id &&
      !(await this.can(user, opts.permission ?? 'virtual_store.manage'))
    )
      throw new NotFoundException('Virtual store item was not found');
    return claim;
  }

  private async openListings(
    manager: EntityManager,
    claimId: string,
  ): Promise<ListingRow[]> {
    return manager.query<ListingRow[]>(
      `SELECT * FROM virtual_store_listings WHERE claim_id = $1 AND status IN ('pending','live') ORDER BY created_at`,
      [claimId],
    );
  }

  private async event(
    manager: EntityManager,
    org: string,
    claimId: string | null,
    actor: string | null,
    action: string,
    detail: Record<string, unknown> = {},
  ) {
    await manager.query(
      `INSERT INTO virtual_store_events (organization_id, claim_id, actor_user_id, action, detail)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [org, claimId, actor, action, JSON.stringify(detail)],
    );
  }

  private notify(
    recipientId: string,
    title: string,
    body: string,
    severity: 'info' | 'success' | 'warning' = 'info',
    claimId?: string,
  ) {
    return this.notifications
      .create({
        recipientId,
        type: 'virtual_store',
        title,
        body,
        severity,
        entityType: 'virtual_store_claim',
        entityId: claimId,
        actionUrl: MY_STORE_URL,
      })
      .catch((err: Error) =>
        this.logger.warn(`Notification failed: ${err.message}`),
      );
  }

  // ─── Stores ───

  /** Active eBay stores in `org` that `user` may publish to (operate or admin). */
  async publishableStores(
    user: User,
    org: string,
  ): Promise<PublishableStore[]> {
    await this.automotive.buildFilter(user, 'p', org);
    const allowed = user.storeAccessAll
      ? null
      : [...(await this.storeAccess.getStoreIdsAtLevel(user, 'operate'))];
    if (allowed && !allowed.length) return [];
    return this.db.query<PublishableStore[]>(
      `SELECT s.id AS "storeId", s.store_name AS "storeName", a.id AS "ebayAccountId",
              COALESCE(NULLIF(s.ebay_marketplace_id, ''), 'EBAY_US') AS "marketplaceId"
         FROM stores s
         JOIN connected_ebay_accounts a
           ON a.primary_store_id = s.id AND a.organization_id = s.organization_id AND a.connection_status = 'active'
        WHERE s.organization_id = $1 AND s.channel = 'ebay' AND s.status = 'active'
          AND ($2::uuid[] IS NULL OR s.id = ANY($2::uuid[]))
        ORDER BY s.store_name`,
      [org, allowed],
    );
  }

  // ─── Availability (PIM page) ───

  async availability(user: User, org: string, productIds: string[]) {
    const ids = [...new Set(productIds)].slice(0, 200);
    if (!ids.length) return { items: [] };
    const [sql, params] = (await this.products(user, org, this.db.manager))
      .andWhere('p.id IN (:...ids)', { ids })
      .select('p.id', 'id')
      .addSelect('p.quantity', 'quantity')
      .getQueryAndParameters();
    const rows = await this.db.query<
      Array<{
        id: string;
        quantity: number | null;
        held: number;
        mine: number;
        holders: Array<{ userId: string; name: string; qty: number }> | null;
      }>
    >(
      `SELECT v.id, v.quantity,
              COALESCE(SUM(c.qty_claimed), 0)::int AS held,
              COALESCE(SUM(c.qty_claimed) FILTER (WHERE c.user_id = $${params.length + 1}), 0)::int AS mine,
              json_agg(json_build_object('userId', c.user_id,
                'name', COALESCE(NULLIF(trim(u.name), ''), u.email), 'qty', c.qty_claimed)
                ORDER BY c.created_at) FILTER (WHERE c.id IS NOT NULL) AS holders
         FROM (${sql}) v
         LEFT JOIN virtual_store_claims c ON c.catalog_product_id = v.id AND c.status = 'active'
         LEFT JOIN users u ON u.id = c.user_id
        GROUP BY v.id, v.quantity`,
      [...params, user.id],
    );
    const products = await (await this.products(user, org, this.db.manager))
      .andWhere('p.id IN (:...ids)', { ids })
      .select([
        'p.id',
        'p.vertical',
        'p.quantity',
        'p.conditionId',
        'p.pimStockSource',
        'p.pimProductionType',
        'p.pimPartClass',
        'p.pimEngineCondition',
        'p.pimReviewState',
      ])
      .getMany();
    const blocks = new Map(
      products.map((p) => [p.id, pimPublishBlock(p) ?? null]),
    );
    return {
      items: rows.map((r) => ({
        catalogProductId: r.id,
        blocked: blocks.get(r.id) ?? null,
        quantity: Math.max(0, Math.floor(Number(r.quantity ?? 0))),
        held: r.held,
        mine: r.mine,
        available: availableUnits(r.quantity, r.held),
        holders: r.holders ?? [],
      })),
    };
  }

  // ─── Claims ───

  async claim(user: User, org: string, items: ClaimItemDto[]) {
    const stores = await this.publishableStores(user, org);
    if (!stores.length)
      throw new BadRequestException(
        'No active eBay stores are assigned to you. Ask a manager to assign a store first.',
      );
    const results: Array<{
      catalogProductId: string;
      ok: boolean;
      claimId?: string;
      qtyClaimed?: number;
      error?: string;
    }> = [];
    for (const item of items) {
      try {
        const out = await this.db.transaction(async (m) => {
          const product = await this.lockProduct(
            user,
            org,
            item.catalogProductId,
            m,
          );
          const block = pimPublishBlock(product);
          if (block) throw new BadRequestException(block);
          const available = availableUnits(
            product.quantity,
            await this.held(m, product.id),
          );
          if (item.qty > available)
            throw new ConflictException(
              available
                ? `Only ${available} unit${available === 1 ? '' : 's'} of SKU ${product.sku} are free`
                : `No units of SKU ${product.sku} are free`,
            );
          const [existing] = await m.query<ClaimRow[]>(
            `SELECT * FROM virtual_store_claims WHERE user_id = $1 AND catalog_product_id = $2 AND status = 'active' FOR UPDATE`,
            [user.id, product.id],
          );
          if (existing) {
            const open = await this.openListings(m, existing.id);
            const [row] = await updateReturning<ClaimRow>(
              m,
              `UPDATE virtual_store_claims
                  SET qty_claimed = qty_claimed + $2, updated_at = now(),
                      expires_at = CASE WHEN $3 THEN expires_at ELSE $4::timestamptz END,
                      reminded_at = CASE WHEN $3 THEN reminded_at ELSE NULL END
                WHERE id = $1 RETURNING *`,
              [existing.id, item.qty, open.length > 0, claimExpiry()],
            );
            await this.event(m, org, row.id, user.id, 'claim_add', {
              qty: item.qty,
              total: row.qty_claimed,
            });
            return row;
          }
          const [row] = await m.query<ClaimRow[]>(
            `INSERT INTO virtual_store_claims (organization_id, user_id, catalog_product_id, qty_claimed, expires_at)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [org, user.id, product.id, item.qty, claimExpiry()],
          );
          await this.event(m, org, row.id, user.id, 'claim', {
            qty: item.qty,
            sku: product.sku,
          });
          return row;
        });
        results.push({
          catalogProductId: item.catalogProductId,
          ok: true,
          claimId: out.id,
          qtyClaimed: out.qty_claimed,
        });
      } catch (err) {
        results.push({
          catalogProductId: item.catalogProductId,
          ok: false,
          error: (err as Error).message,
        });
      }
    }
    return { results, claimed: results.filter((r) => r.ok).length };
  }

  async list(user: User, query: ClaimQueryDto) {
    const org = query.organizationId;
    await this.automotive.buildFilter(user, 'p', org);
    const all = query.scope === 'all';
    if (all && !(await this.can(user, 'virtual_store.view_all')))
      throw new ForbiddenException('You can only see your own store');
    await this.refreshPending(org);

    const where = ['c.organization_id = $1'];
    const params: unknown[] = [org];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (!all) add('c.user_id = ?', user.id);
    else if (query.userId) add('c.user_id = ?', query.userId);
    const status = query.status ?? 'open';
    if (status === 'open') where.push(`c.status = 'active'`);
    else add('c.status = ?', status);
    if (query.q?.trim()) {
      params.push(`%${query.q.trim().replace(/[\\%_]/g, '\\$&')}%`);
      where.push(
        `(p.sku ILIKE $${params.length} OR p.title ILIKE $${params.length})`,
      );
    }
    if (query.storeId)
      add(
        `EXISTS (SELECT 1 FROM virtual_store_listings sl WHERE sl.claim_id = c.id AND sl.store_id = ? AND sl.status IN ('pending','live'))`,
        query.storeId,
      );
    const whereSql = where.join(' AND ');

    const [totals] = await this.db.query<
      Array<{
        claims: number;
        held: number;
        listed: number;
        sold: number;
        value: string;
      }>
    >(
      `SELECT count(*)::int AS claims,
              COALESCE(SUM(c.qty_claimed), 0)::int AS held,
              COALESCE(SUM((SELECT COALESCE(SUM(l.qty_listed),0) FROM virtual_store_listings l
                             WHERE l.claim_id = c.id AND l.status IN ('pending','live'))), 0)::int AS listed,
              COALESCE(SUM(c.qty_sold), 0)::int AS sold,
              COALESCE(SUM(c.qty_claimed * COALESCE(p.price, 0)), 0)::numeric(14,2)::text AS value
         FROM virtual_store_claims c JOIN catalog_products p ON p.id = c.catalog_product_id
        WHERE ${whereSql}`,
      params,
    );

    const offset = query.offset ?? 0;
    const items = await this.db.query(
      `SELECT c.id, c.user_id AS "userId",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS "userName",
              c.catalog_product_id AS "catalogProductId", c.qty_claimed AS "qtyClaimed",
              c.qty_sold AS "qtySold", c.status, c.expires_at AS "expiresAt",
              c.release_reason AS "releaseReason", c.created_at AS "createdAt", c.updated_at AS "updatedAt",
              p.sku, p.title, p.price, p.quantity AS "catalogQuantity",
              (p.image_urls)[1] AS "imageUrl",
              COALESCE((SELECT json_agg(json_build_object(
                  'id', l.id, 'storeId', l.store_id, 'storeName', s.store_name,
                  'ebayAccountId', l.ebay_account_id, 'marketplaceId', l.marketplace_id,
                  'qtyListed', l.qty_listed, 'status', l.status, 'lastError', l.last_error,
                  'listingUrl', ch.listing_url, 'updatedAt', l.updated_at) ORDER BY l.created_at)
                FROM virtual_store_listings l
                JOIN stores s ON s.id = l.store_id
                LEFT JOIN ebay_listing_channels ch ON ch.catalog_product_id = l.catalog_product_id
                  AND ch.ebay_account_id = l.ebay_account_id AND ch.marketplace_id = l.marketplace_id
               WHERE l.claim_id = c.id AND (l.status IN ('pending','live','failed') OR l.updated_at > now() - interval '30 days')
              ), '[]'::json) AS listings
         FROM virtual_store_claims c
         JOIN catalog_products p ON p.id = c.catalog_product_id
         JOIN users u ON u.id = c.user_id
        WHERE ${whereSql}
        ORDER BY c.updated_at DESC, c.id
        OFFSET ${Number(offset)} LIMIT ${PAGE_SIZE}`,
      params,
    );
    return { items, total: totals.claims, totals, pageSize: PAGE_SIZE };
  }

  /** Per-person summary for managers. */
  async team(user: User, org: string) {
    await this.automotive.buildFilter(user, 'p', org);
    if (!(await this.can(user, 'virtual_store.view_all')))
      throw new ForbiddenException('You can only see your own store');
    await this.refreshPending(org);
    return this.db.query(
      `SELECT c.user_id AS "userId", COALESCE(NULLIF(trim(u.name), ''), u.email) AS "userName",
              count(*) FILTER (WHERE c.status = 'active')::int AS "openItems",
              COALESCE(SUM(c.qty_claimed) FILTER (WHERE c.status = 'active'), 0)::int AS held,
              COALESCE(SUM(lst.listed) FILTER (WHERE c.status = 'active'), 0)::int AS listed,
              COALESCE(SUM(c.qty_sold), 0)::int AS sold,
              count(*) FILTER (WHERE c.status = 'active' AND c.expires_at < now() + interval '2 days')::int AS "expiringSoon",
              COALESCE(SUM(c.qty_claimed * COALESCE(p.price, 0)) FILTER (WHERE c.status = 'active'), 0)::numeric(14,2)::text AS "heldValue"
         FROM virtual_store_claims c
         JOIN users u ON u.id = c.user_id
         JOIN catalog_products p ON p.id = c.catalog_product_id
         LEFT JOIN LATERAL (SELECT SUM(l.qty_listed) AS listed FROM virtual_store_listings l
                             WHERE l.claim_id = c.id AND l.status IN ('pending','live')) lst ON true
        WHERE c.organization_id = $1
        GROUP BY c.user_id, u.name, u.email
        ORDER BY held DESC, "userName"`,
      [org],
    );
  }

  /** Active members of the workspace, for the manager's reassign picker. */
  async people(user: User, org: string) {
    await this.automotive.buildFilter(user, 'p', org);
    if (!(await this.can(user, 'virtual_store.manage')))
      throw new ForbiddenException('Only managers can move items between people');
    return this.db.query(
      `SELECT u.id, COALESCE(NULLIF(trim(u.name), ''), u.email) AS name, u.email,
              u.store_access_all AS "storeAccessAll"
         FROM organization_members om JOIN users u ON u.id = om.user_id
        WHERE om.organization_id = $1 AND u.active = true
        ORDER BY 2`,
      [org],
    );
  }

  async history(user: User, org: string, claimId: string) {
    await this.loadClaim(user, org, claimId, this.db.manager, {
      permission: 'virtual_store.view_all',
    });
    return this.db.query(
      `SELECT e.id, e.action, e.detail, e.created_at AS "createdAt",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS actor
         FROM virtual_store_events e LEFT JOIN users u ON u.id = e.actor_user_id
        WHERE e.claim_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 200`,
      [claimId],
    );
  }

  async setQuantity(user: User, org: string, claimId: string, qty: number) {
    return this.db.transaction(async (m) => {
      const peek = await this.loadClaim(user, org, claimId, m);
      const product = await this.lockProduct(
        user,
        org,
        peek.catalog_product_id,
        m,
      );
      const claim = await this.loadClaim(user, org, claimId, m, {
        lock: true,
      });
      if (claim.status !== 'active')
        throw new ConflictException('This item is no longer in the store');
      const open = await this.openListings(m, claim.id);
      const listed = open.reduce((n, l) => n + l.qty_listed, 0);
      if (qty < listed)
        throw new ConflictException(
          `${listed} unit${listed === 1 ? ' is' : 's are'} listed on eBay. Lower or end store listings first.`,
        );
      if (qty > claim.qty_claimed) {
        const free = availableUnits(
          product.quantity,
          await this.held(m, product.id),
        );
        if (qty - claim.qty_claimed > free)
          throw new ConflictException(
            `Only ${free} more unit${free === 1 ? ' is' : 's are'} free`,
          );
      }
      if (qty === 0) {
        await m.query(
          `UPDATE virtual_store_claims SET qty_claimed = 0, status = 'released', release_reason = 'released',
                  released_by = $2, released_at = now(), updated_at = now() WHERE id = $1`,
          [claim.id, user.id],
        );
        await this.event(m, org, claim.id, user.id, 'release', {
          qty: claim.qty_claimed,
        });
        return { id: claim.id, qtyClaimed: 0, status: 'released' };
      }
      await m.query(
        `UPDATE virtual_store_claims SET qty_claimed = $2, updated_at = now() WHERE id = $1`,
        [claim.id, qty],
      );
      await this.event(m, org, claim.id, user.id, 'quantity', {
        from: claim.qty_claimed,
        to: qty,
      });
      return { id: claim.id, qtyClaimed: qty, status: 'active' };
    });
  }

  async release(
    user: User,
    org: string,
    claimId: string,
    dto: ReleaseClaimDto,
  ) {
    const claim = await this.loadClaim(user, org, claimId);
    if (claim.status !== 'active')
      throw new ConflictException('This item is no longer in the store');
    const open = await this.openListings(this.db.manager, claim.id);
    if (open.some((l) => l.status === 'pending'))
      throw new ConflictException(
        'A publish is still running for this item. Try again when it finishes.',
      );
    if (open.length && !dto.endListings)
      throw new ConflictException(
        `This item is live on ${open.length} store${open.length === 1 ? '' : 's'}. End the listings to release it.`,
      );
    for (const l of open) await this.endListing(user, org, l.id);
    const reason =
      dto.reason?.trim() ||
      (claim.user_id === user.id ? 'released' : 'manager_release');
    await this.db.transaction(async (m) => {
      const [row] = await updateReturning<ClaimRow>(
        m,
        `UPDATE virtual_store_claims SET status = 'released', release_reason = $2, released_by = $3,
                released_at = now(), updated_at = now()
          WHERE id = $1 AND status = 'active' RETURNING *`,
        [claim.id, reason, user.id],
      );
      if (!row) throw new ConflictException('This item is no longer in the store');
      await this.event(m, org, claim.id, user.id, 'release', {
        qty: claim.qty_claimed,
        reason,
        endedListings: open.length,
      });
    });
    if (claim.user_id !== user.id)
      await this.notify(
        claim.user_id,
        'Item removed from your store',
        `A manager released ${claim.qty_claimed} unit(s) from your virtual store${open.length ? ` and ended ${open.length} listing(s)` : ''}.`,
        'warning',
        claim.id,
      );
    return { id: claim.id, status: 'released', endedListings: open.length };
  }

  async reassign(user: User, org: string, claimId: string, toUserId: string) {
    if (!(await this.can(user, 'virtual_store.manage')))
      throw new ForbiddenException('Only managers can move items between people');
    const [target] = await this.db.query<
      Array<{ id: string; store_access_all: boolean }>
    >(
      `SELECT u.id, u.store_access_all FROM users u
         JOIN organization_members om ON om.user_id = u.id AND om.organization_id = $2
        WHERE u.id = $1 AND u.active = true`,
      [toUserId, org],
    );
    if (!target)
      throw new BadRequestException('That person is not an active member of this workspace');
    const result = await this.db.transaction(async (m) => {
      const claim = await this.loadClaim(user, org, claimId, m, { lock: true });
      if (claim.status !== 'active')
        throw new ConflictException('This item is no longer in the store');
      if (claim.user_id === toUserId) return { claim, unchanged: true };
      const [clash] = await m.query<Array<{ id: string }>>(
        `SELECT id FROM virtual_store_claims WHERE user_id = $1 AND catalog_product_id = $2 AND status = 'active'`,
        [toUserId, claim.catalog_product_id],
      );
      if (clash)
        throw new ConflictException(
          'That person already holds this product. Release one of the two first.',
        );
      await m.query(
        `UPDATE virtual_store_claims SET user_id = $2, updated_at = now(), reminded_at = NULL WHERE id = $1`,
        [claim.id, toUserId],
      );
      await this.event(m, org, claim.id, user.id, 'reassign', {
        from: claim.user_id,
        to: toUserId,
      });
      return { claim, unchanged: false };
    });
    const open = await this.openListings(this.db.manager, claimId);
    let storesWithoutAccess: string[] = [];
    if (!target.store_access_all && open.length) {
      const ids = new Set(
        (
          await this.db.query<Array<{ store_id: string }>>(
            `SELECT store_id FROM user_store_assignments WHERE user_id = $1 AND access_level IN ('operate','admin')`,
            [toUserId],
          )
        ).map((r) => r.store_id),
      );
      storesWithoutAccess = open
        .filter((l) => !ids.has(l.store_id))
        .map((l) => l.store_id);
    }
    if (!result.unchanged) {
      await this.notify(
        toUserId,
        'Item added to your store',
        `A manager moved ${result.claim.qty_claimed} unit(s) into your virtual store.`,
        'info',
        claimId,
      );
      await this.notify(
        result.claim.user_id,
        'Item moved out of your store',
        `A manager moved ${result.claim.qty_claimed} unit(s) from your virtual store to someone else.`,
        'warning',
        claimId,
      );
    }
    return { id: claimId, userId: toUserId, storesWithoutAccess };
  }

  // ─── Publishing ───

  async publish(
    user: User,
    org: string,
    claimId: string,
    targets: PublishTargetDto[],
  ) {
    const claim0 = await this.loadClaim(user, org, claimId);
    if (claim0.status !== 'active')
      throw new ConflictException('This item is no longer in the store');
    const actorStores = new Map(
      (await this.publishableStores(user, org)).map((s) => [s.storeId, s]),
    );
    let ownerStores = actorStores;
    if (claim0.user_id !== user.id) {
      const [owner] = await this.db.query<User[]>(
        `SELECT id, store_access_all AS "storeAccessAll" FROM users WHERE id = $1`,
        [claim0.user_id],
      );
      ownerStores = new Map(
        (await this.publishableStores(owner, org)).map((s) => [s.storeId, s]),
      );
    }
    const resolved = targets.map((t) => {
      const store = actorStores.get(t.storeId);
      if (!store || !ownerStores.has(t.storeId))
        throw new ForbiddenException(
          `Store ${t.storeId} is not assigned to ${store ? 'the item holder' : 'you'} or is not connected`,
        );
      return { ...t, store };
    });

    const prepared = await this.db.transaction(async (m) => {
      const product = await this.lockProduct(
        user,
        org,
        claim0.catalog_product_id,
        m,
      );
      const claim = await this.loadClaim(user, org, claimId, m, { lock: true });
      if (claim.status !== 'active')
        throw new ConflictException('This item is no longer in the store');
      const block = pimPublishBlock(product);
      if (block) throw new BadRequestException(block);
      const open = await this.openListings(m, claim.id);
      if (
        open.some(
          (l) =>
            l.status === 'pending' &&
            resolved.some((r) => r.storeId === l.store_id),
        )
      )
        throw new ConflictException(
          'A publish to one of these stores is still running. Try again when it finishes.',
        );
      const plan = planSplit(
        claim.qty_claimed,
        open.map((l): StoreQty => ({ storeId: l.store_id, qty: l.qty_listed })),
        resolved.map((r): StoreQty => ({ storeId: r.storeId, qty: r.qty })),
      );
      if ('error' in plan) throw new ConflictException(plan.error);

      for (const r of resolved) {
        const [other] = await m.query<
          Array<{ owner: string | null; claim_id: string }>
        >(
          `SELECT l.claim_id, COALESCE(NULLIF(trim(u.name), ''), u.email) AS owner
             FROM virtual_store_listings l
             JOIN virtual_store_claims c ON c.id = l.claim_id
             JOIN users u ON u.id = c.user_id
            WHERE l.catalog_product_id = $1 AND l.ebay_account_id = $2 AND l.marketplace_id = $3
              AND l.status IN ('pending','live') AND l.claim_id <> $4
            LIMIT 1`,
          [product.id, r.store.ebayAccountId, r.store.marketplaceId, claim.id],
        );
        if (other)
          throw new ConflictException(
            `SKU ${product.sku} is already listed on ${r.store.storeName} from ${other.owner ?? 'another'} virtual store`,
          );
        const ours = open.find((l) => l.store_id === r.storeId);
        if (!ours) {
          const [live] = await m.query<Array<{ listing_status: string }>>(
            `SELECT listing_status FROM ebay_listing_channels
              WHERE catalog_product_id = $1 AND ebay_account_id = $2 AND marketplace_id = $3
                AND listing_status IN ('published','publishing','revising')
              LIMIT 1`,
            [product.id, r.store.ebayAccountId, r.store.marketplaceId],
          );
          if (live)
            throw new ConflictException(
              `SKU ${product.sku} is already live on ${r.store.storeName} outside virtual stores. Ask a manager to end that listing first.`,
            );
        }
      }

      const listingIds: string[] = [];
      for (const r of resolved) {
        await m.query(
          `INSERT INTO listing_store_overrides (catalog_product_id, ebay_account_id, marketplace_id, quantity_override, price_override)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ON CONSTRAINT uq_listing_store_override DO UPDATE
             SET quantity_override = EXCLUDED.quantity_override,
                 price_override = COALESCE(EXCLUDED.price_override, listing_store_overrides.price_override),
                 updated_at = now()`,
          [
            product.id,
            r.store.ebayAccountId,
            r.store.marketplaceId,
            r.qty,
            r.price ?? null,
          ],
        );
        const ours = open.find((l) => l.store_id === r.storeId);
        if (ours) {
          await m.query(
            `UPDATE virtual_store_listings SET qty_listed = $2, status = 'pending', last_error = NULL,
                    job_id = NULL, updated_at = now() WHERE id = $1`,
            [ours.id, r.qty],
          );
          listingIds.push(ours.id);
        } else {
          const [row] = await m.query<Array<{ id: string }>>(
            `INSERT INTO virtual_store_listings
               (claim_id, organization_id, catalog_product_id, store_id, ebay_account_id, marketplace_id, qty_listed)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [
              claim.id,
              org,
              product.id,
              r.storeId,
              r.store.ebayAccountId,
              r.store.marketplaceId,
              r.qty,
            ],
          );
          listingIds.push(row.id);
        }
      }
      await m.query(
        `UPDATE virtual_store_claims SET expires_at = NULL, reminded_at = NULL, updated_at = now() WHERE id = $1`,
        [claim.id],
      );
      await this.event(m, org, claim.id, user.id, 'publish', {
        stores: resolved.map((r) => ({
          storeId: r.storeId,
          storeName: r.store.storeName,
          qty: r.qty,
          price: r.price ?? null,
        })),
      });
      return { productId: product.id, listingIds };
    });

    return this.enqueuePublish(user.id, org, prepared.productId, resolved, prepared.listingIds);
  }

  /** Starts the eBay publish job for prepared listings and records the outcome. */
  async enqueuePublish(
    requestedByUserId: string,
    org: string,
    catalogProductId: string,
    targets: Array<{
      storeId: string;
      store: PublishableStore;
      fulfillmentPolicyId?: string;
      paymentPolicyId?: string;
      returnPolicyId?: string;
    }>,
    listingIds: string[],
  ) {
    const byAccount = new Map(
      targets.map((t, i) => [
        `${t.store.ebayAccountId}|${t.store.marketplaceId}`,
        listingIds[i],
      ]),
    );
    try {
      const { job, skipped } = await this.listings.createPublishJob({
        organizationId: org,
        requestedByUserId,
        catalogProductId,
        targets: targets.map((t) => ({
          ebayAccountId: t.store.ebayAccountId,
          marketplaceId: t.store.marketplaceId,
          fulfillmentPolicyId: t.fulfillmentPolicyId,
          paymentPolicyId: t.paymentPolicyId,
          returnPolicyId: t.returnPolicyId,
        })),
      });
      const failed = new Map<string, string>();
      for (const s of skipped) {
        const id = byAccount.get(`${s.ebayAccountId}|${s.marketplaceId}`);
        if (id) failed.set(id, s.errors.join('; ') || 'Validation failed');
      }
      for (const id of listingIds) {
        if (failed.has(id))
          await this.db.query(
            `UPDATE virtual_store_listings SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1`,
            [id, failed.get(id)!.slice(0, 1000)],
          );
        else
          await this.db.query(
            `UPDATE virtual_store_listings SET job_id = $2, updated_at = now() WHERE id = $1`,
            [id, job.id],
          );
      }
      await this.resetExpiryIfUnlisted(catalogProductId);
      return {
        jobId: job.id,
        listings: listingIds.map((id) => ({
          id,
          status: failed.has(id) ? 'failed' : 'pending',
          error: failed.get(id) ?? null,
        })),
      };
    } catch (err) {
      const body = (err as { getResponse?: () => unknown }).getResponse?.();
      const message =
        (body && typeof body === 'object' && 'message' in body
          ? String((body as { message: unknown }).message)
          : null) ?? (err as Error).message;
      // "No targets passed validation" lists each store's own errors.
      const failures =
        body && typeof body === 'object' && 'failures' in body
          ? ((body as { failures: unknown }).failures as Array<{
              ebayAccountId: string;
              marketplaceId: string;
              errors: string[];
            }>)
          : [];
      const perStore = new Map<string, string>();
      for (const f of Array.isArray(failures) ? failures : []) {
        const id = byAccount.get(`${f.ebayAccountId}|${f.marketplaceId}`);
        if (id && f.errors?.length) perStore.set(id, f.errors.join('; '));
      }
      for (const id of listingIds)
        await this.db.query(
          `UPDATE virtual_store_listings SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1`,
          [id, (perStore.get(id) ?? message).slice(0, 1000)],
        );
      await this.resetExpiryIfUnlisted(catalogProductId);
      throw err;
    }
  }

  /** Ends one store listing on eBay and frees its units inside the claim. */
  async endListing(user: User, org: string, listingId: string) {
    const [listing] = await this.db.query<
      Array<ListingRow & { user_id: string }>
    >(
      `SELECT l.*, c.user_id FROM virtual_store_listings l JOIN virtual_store_claims c ON c.id = l.claim_id
        WHERE l.id = $1 AND l.organization_id = $2`,
      [listingId, org],
    );
    if (!listing) throw new NotFoundException('Listing was not found');
    await this.loadClaim(user, org, listing.claim_id);
    if (listing.status === 'pending')
      throw new ConflictException('This listing is still publishing');
    if (listing.status !== 'live')
      return { id: listing.id, status: listing.status };
    await this.endOnEbay(listing);
    await this.db.transaction(async (m) => {
      await m.query(
        `UPDATE virtual_store_listings SET status = 'ended', qty_listed = 0, updated_at = now() WHERE id = $1`,
        [listing.id],
      );
      await this.event(m, org, listing.claim_id, user.id, 'end_listing', {
        storeId: listing.store_id,
        qty: listing.qty_listed,
      });
    });
    await this.resetExpiryIfUnlisted(listing.catalog_product_id);
    return { id: listing.id, status: 'ended' };
  }

  /** Withdraws the offer (Inventory API) or ends the item (Trading API). */
  async endOnEbay(
    listing: Pick<
      ListingRow,
      'catalog_product_id' | 'ebay_account_id' | 'marketplace_id' | 'store_id'
    >,
  ) {
    const [ch] = await this.db.query<
      Array<{ id: string; offer_id: string | null; listing_id: string | null }>
    >(
      `SELECT id, offer_id, listing_id FROM ebay_listing_channels
        WHERE catalog_product_id = $1 AND ebay_account_id = $2 AND marketplace_id = $3
        ORDER BY updated_at DESC LIMIT 1`,
      [
        listing.catalog_product_id,
        listing.ebay_account_id,
        listing.marketplace_id,
      ],
    );
    if (!ch || (!ch.offer_id && !ch.listing_id)) return;
    try {
      if (ch.offer_id)
        await this.inventoryApi.withdrawOffer(listing.store_id, ch.offer_id);
      else
        await this.trading.endFixedPriceItem(
          listing.store_id,
          ch.listing_id!,
          listing.marketplace_id,
        );
    } catch (err) {
      const msg = (err as Error).message ?? '';
      // Already ended or withdrawn on eBay counts as ended.
      if (!/not found|already (been )?ended|25713|1047|no longer available/i.test(msg))
        throw new BadRequestException(`eBay could not end the listing: ${msg}`);
    }
    await this.db.query(
      `UPDATE ebay_listing_channels SET listing_status = 'ended', updated_at = now() WHERE id = $1`,
      [ch.id],
    );
    if (ch.listing_id)
      await this.db.query(
        `UPDATE ebay_published_listings SET listing_status = 'ended', quantity_available = 0, updated_at = now()
          WHERE ebay_item_id = $1`,
        [ch.listing_id],
      );
  }

  // ─── Status upkeep ───

  /** Moves pending listings to live/failed from their publish job results. */
  async refreshPending(org?: string) {
    const scope = org ? `AND l.organization_id = $1` : '';
    const params = org ? [org] : [];
    await this.db.query(
      `UPDATE virtual_store_listings l SET status = 'live', last_error = NULL, updated_at = now()
         FROM ebay_listing_job_targets t
        WHERE l.status = 'pending' AND l.job_id IS NOT NULL ${scope}
          AND t.listing_job_id = l.job_id AND t.ebay_account_id = l.ebay_account_id
          AND t.marketplace_id = l.marketplace_id AND t.status = 'success'`,
      params,
    );
    const failed = await updateReturning<{ catalog_product_id: string }>(
      this.db,
      `UPDATE virtual_store_listings l SET status = 'failed', updated_at = now(),
              last_error = left(concat_ws(': ', t.error_payload->>'message',
                NULLIF((t.error_payload->'errors')::text, 'null')), 1000)
         FROM ebay_listing_job_targets t
        WHERE l.status = 'pending' AND l.job_id IS NOT NULL ${scope}
          AND t.listing_job_id = l.job_id AND t.ebay_account_id = l.ebay_account_id
          AND t.marketplace_id = l.marketplace_id AND t.status IN ('failed','skipped')
        RETURNING l.catalog_product_id`,
      params,
    );
    for (const id of new Set(failed.map((f) => f.catalog_product_id)))
      await this.resetExpiryIfUnlisted(id);
  }

  /** A claim left with no open listing starts its expiry clock again. */
  async resetExpiryIfUnlisted(catalogProductId: string) {
    await this.db.query(
      `UPDATE virtual_store_claims c SET expires_at = $2, reminded_at = NULL, updated_at = now()
        WHERE c.catalog_product_id = $1 AND c.status = 'active' AND c.expires_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM virtual_store_listings l
                           WHERE l.claim_id = c.id AND l.status IN ('pending','live'))`,
      [catalogProductId, claimExpiry()],
    );
  }
}
