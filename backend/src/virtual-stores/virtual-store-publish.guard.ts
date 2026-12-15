import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';

/**
 * Server-side checks for the publish routes that existed before virtual
 * stores (catalog publish dialog, bulk publish).
 *
 * 1. Store access: a user limited to assigned stores (users.store_access_all
 *    = false) may publish only to stores assigned at `operate` or `admin`.
 *    Before 2026-12-15 this was enforced only by hiding stores in the UI.
 * 2. Virtual-store stock (automotive products only, like pimPublishBlock):
 *    once any units of a product are claimed into a virtual store, that
 *    product is published only from My Store, so the claim split is never
 *    overwritten with the full catalog quantity. Users limited to assigned
 *    stores always publish automotive stock from My Store.
 */
@Injectable()
export class VirtualStorePublishGuard {
  constructor(
    private readonly db: DataSource,
    private readonly storeAccess: StoreAccessService,
  ) {}

  async assertStores(
    user: User,
    storeIds: string[],
    level: 'view' | 'operate' | 'admin' = 'operate',
  ): Promise<void> {
    if (user.storeAccessAll) return;
    for (const id of new Set(storeIds)) {
      await this.storeAccess.assertStoreAccess(user, id, level);
    }
  }

  /** Store access for targets given by eBay account (primary store). */
  async assertAccounts(
    user: User,
    organizationId: string,
    ebayAccountIds: string[],
  ): Promise<void> {
    if (user.storeAccessAll || !ebayAccountIds.length) return;
    const rows = await this.db.query<
      Array<{ id: string; primary_store_id: string }>
    >(
      `SELECT id, primary_store_id FROM connected_ebay_accounts
        WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
      [organizationId, [...new Set(ebayAccountIds)]],
    );
    const byId = new Map(rows.map((r) => [r.id, r.primary_store_id]));
    for (const id of new Set(ebayAccountIds)) {
      const storeId = byId.get(id);
      if (!storeId)
        throw new ForbiddenException(`You do not have access to eBay account ${id}`);
      await this.storeAccess.assertStoreAccess(user, storeId, 'operate');
    }
  }

  /** Claim rules for publishing products outside My Store. */
  async assertOutsideVirtualStore(
    user: User,
    catalogProductIds: string[],
  ): Promise<void> {
    const ids = [...new Set(catalogProductIds)];
    if (!ids.length) return;
    const rows = await this.db.query<
      Array<{ id: string; sku: string; held: number; holders: string | null }>
    >(
      `SELECT p.id, p.sku,
              COALESCE(SUM(c.qty_claimed), 0)::int AS held,
              string_agg(DISTINCT COALESCE(NULLIF(trim(u.name), ''), u.email), ', ') AS holders
         FROM catalog_products p
         LEFT JOIN virtual_store_claims c ON c.catalog_product_id = p.id AND c.status = 'active'
         LEFT JOIN users u ON u.id = c.user_id
        WHERE p.id = ANY($1::uuid[]) AND (p.vertical IS NULL OR p.vertical = 'automotive')
        GROUP BY p.id, p.sku`,
      [ids],
    );
    if (!rows.length) return;
    if (!user.storeAccessAll)
      throw new ForbiddenException(
        `Publish auto parts stock from My Store: add ${rows.length === 1 ? `SKU ${rows[0].sku}` : `these ${rows.length} SKUs`} to your store first.`,
      );
    const held = rows.filter((r) => r.held > 0);
    if (held.length)
      throw new ConflictException(
        `${held
          .slice(0, 5)
          .map((r) => `SKU ${r.sku} (${r.held} held by ${r.holders ?? 'a user'})`)
          .join('; ')}${held.length > 5 ? ` and ${held.length - 5} more` : ''}: units are in virtual stores. Publish them from My Store.`,
      );
  }
}
