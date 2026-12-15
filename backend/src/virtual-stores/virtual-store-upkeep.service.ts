import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  applySale,
  CLAIM_REMIND_DAYS,
  planShrink,
  type ShrinkClaim,
} from './virtual-store-rules.js';
import { updateReturning } from './virtual-store-sql.js';
import {
  MY_STORE_URL,
  VirtualStoresService,
  type PublishableStore,
} from './virtual-stores.service.js';

type SaleListing = {
  listing_id: string;
  claim_id: string;
  catalog_product_id: string;
  organization_id: string;
  user_id: string;
  store_name: string;
  sku: string;
};

/**
 * Keeps virtual stores true to what happens outside them:
 * - a sale on a store listing takes the units off the claim, the listing and
 *   the catalog quantity (order.new, idempotent per order line);
 * - hourly: publish results, expiry reminders, expiry, catalog quantity that
 *   fell below the units held, and listings on stores the holder lost.
 */
@Injectable()
export class VirtualStoreUpkeepService {
  private readonly logger = new Logger(VirtualStoreUpkeepService.name);

  constructor(
    private readonly db: DataSource,
    private readonly stores: VirtualStoresService,
    private readonly notifications: NotificationsService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  private notify(
    recipientId: string | null,
    title: string,
    body: string,
    severity: 'info' | 'success' | 'warning' = 'info',
  ) {
    return this.notifications
      .create({
        recipientId: recipientId ?? undefined,
        type: 'virtual_store',
        title,
        body,
        severity,
        actionUrl: MY_STORE_URL,
      })
      .catch((err: Error) =>
        this.logger.warn(`Notification failed: ${err.message}`),
      );
  }

  // ─── Sales ───

  @OnEvent('order.new')
  async onOrderNew(payload: { orderId: string; channel: string }) {
    if (payload.channel !== 'ebay') return;
    try {
      await this.applyOrder(payload.orderId);
    } catch (err) {
      this.logger.error(
        `Virtual store sale for order ${payload.orderId} failed: ${(err as Error).message}`,
      );
    }
  }

  async applyOrder(orderId: string): Promise<number> {
    const [order] = await this.db.query<
      Array<{ store_id: string | null; status: string; channel_status: string | null }>
    >(
      `SELECT store_id, status, channel_status FROM orders WHERE id = $1 AND channel = 'ebay'`,
      [orderId],
    );
    if (
      !order?.store_id ||
      ['cancelled', 'refunded'].includes(order.status) ||
      ['cancelled', 'refunded'].includes(order.channel_status ?? '')
    )
      return 0;
    const lines = await this.db.query<
      Array<{ id: string; sku: string | null; quantity: number }>
    >(
      `SELECT id, sku, quantity FROM order_items WHERE order_id = $1 AND sku IS NOT NULL`,
      [orderId],
    );
    let applied = 0;
    for (const line of lines) {
      const [hit] = await this.db.query<SaleListing[]>(
        `SELECT l.id AS listing_id, l.claim_id, l.catalog_product_id, l.organization_id, c.user_id,
                s.store_name, p.sku
           FROM virtual_store_listings l
           JOIN virtual_store_claims c ON c.id = l.claim_id
           JOIN catalog_products p ON p.id = l.catalog_product_id
           JOIN stores s ON s.id = l.store_id
          WHERE l.store_id = $1 AND lower(p.sku) = lower(trim($2)) AND l.status IN ('live','pending')
          ORDER BY l.created_at DESC LIMIT 1`,
        [order.store_id, line.sku],
      );
      if (!hit) continue;
      if (await this.applySale(hit, line.id, Math.max(1, line.quantity || 1)))
        applied++;
    }
    return applied;
  }

  private async applySale(
    hit: SaleListing,
    orderItemId: string,
    qty: number,
  ): Promise<boolean> {
    const result = await this.db.transaction(async (m) => {
      // Same lock order as claims: product, then claim and listing.
      await m.query(`SELECT id FROM catalog_products WHERE id = $1 FOR UPDATE`, [
        hit.catalog_product_id,
      ]);
      const inserted = await m.query<Array<{ order_item_id: string }>>(
        `INSERT INTO virtual_store_sales (order_item_id, claim_id, listing_id, qty)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING order_item_id`,
        [orderItemId, hit.claim_id, hit.listing_id, qty],
      );
      if (!inserted.length) return null;
      const [claim] = await m.query<
        Array<{ qty_claimed: number; qty_sold: number }>
      >(
        `SELECT qty_claimed, qty_sold FROM virtual_store_claims WHERE id = $1 FOR UPDATE`,
        [hit.claim_id],
      );
      const [listing] = await m.query<
        Array<{ qty_listed: number; ebay_account_id: string; marketplace_id: string }>
      >(
        `SELECT qty_listed, ebay_account_id, marketplace_id FROM virtual_store_listings WHERE id = $1 FOR UPDATE`,
        [hit.listing_id],
      );
      const next = applySale(
        { qtyClaimed: claim.qty_claimed, qtySold: claim.qty_sold },
        listing.qty_listed,
        qty,
      );
      await m.query(
        `UPDATE virtual_store_claims SET qty_claimed = $2, qty_sold = $3,
                status = CASE WHEN $4 THEN 'sold_out' ELSE status END, updated_at = now()
          WHERE id = $1`,
        [hit.claim_id, next.qtyClaimed, next.qtySold, next.soldOut],
      );
      await m.query(
        `UPDATE virtual_store_listings SET qty_listed = $2,
                status = CASE WHEN $2 = 0 THEN 'sold_out' ELSE status END, updated_at = now()
          WHERE id = $1`,
        [hit.listing_id, next.listingQty],
      );
      if (next.soldOut)
        await m.query(
          `UPDATE virtual_store_listings SET status = 'sold_out', qty_listed = 0, updated_at = now()
            WHERE claim_id = $1 AND status IN ('pending','live')`,
          [hit.claim_id],
        );
      // The listing's next republish must not relist sold units.
      await m.query(
        `UPDATE listing_store_overrides SET quantity_override = $4, updated_at = now()
          WHERE catalog_product_id = $1 AND ebay_account_id = $2 AND marketplace_id = $3`,
        [
          hit.catalog_product_id,
          listing.ebay_account_id,
          listing.marketplace_id,
          next.listingQty,
        ],
      );
      await m.query(
        `UPDATE catalog_products SET quantity = GREATEST(0, COALESCE(quantity, 0) - $2), "updatedAt" = now() WHERE id = $1`,
        [hit.catalog_product_id, qty],
      );
      await m.query(
        `INSERT INTO virtual_store_events (organization_id, claim_id, action, detail)
         VALUES ($1, $2, 'sale', $3::jsonb)`,
        [
          hit.organization_id,
          hit.claim_id,
          JSON.stringify({ orderItemId, qty, storeName: hit.store_name }),
        ],
      );
      return next;
    });
    if (!result) return false;
    await this.notify(
      hit.user_id,
      `Sold ${qty} × ${hit.sku}`,
      `${hit.store_name}: ${result.qtyClaimed} unit${result.qtyClaimed === 1 ? '' : 's'} left in your store${result.soldOut ? ' (sold out)' : ''}.`,
      'success',
    );
    return true;
  }

  // ─── Hourly upkeep ───

  @Cron('17 * * * *', { name: 'virtual-store-upkeep' })
  async scheduled() {
    await this.leader.runIfLeader('virtual-store-upkeep', 50 * 60, () =>
      this.run().then(() => undefined),
    );
  }

  async run() {
    const out = { expired: 0, reminded: 0, shrunk: 0, flagged: 0 };
    await this.stores.refreshPending();
    out.reminded = await this.remind();
    out.expired = await this.expire();
    out.shrunk = await this.shrinkOverheld();
    out.flagged = await this.flagLostAccess();
    if (Object.values(out).some(Boolean))
      this.logger.log(`Virtual store upkeep: ${JSON.stringify(out)}`);
    return out;
  }

  private async remind() {
    const rows = await updateReturning<{
      id: string;
      user_id: string;
      sku: string;
      qty_claimed: number;
    }>(
      this.db,
      `UPDATE virtual_store_claims c SET reminded_at = now()
         FROM catalog_products p
        WHERE p.id = c.catalog_product_id AND c.status = 'active' AND c.reminded_at IS NULL
          AND c.expires_at < now() + make_interval(days => $1)
          AND NOT EXISTS (SELECT 1 FROM virtual_store_listings l WHERE l.claim_id = c.id AND l.status IN ('pending','live'))
        RETURNING c.id, c.user_id, p.sku, c.qty_claimed`,
      [CLAIM_REMIND_DAYS],
    );
    for (const r of rows)
      await this.notify(
        r.user_id,
        `List ${r.sku} or it returns to PIM`,
        `${r.qty_claimed} unit(s) of ${r.sku} in your store are not listed and go back to the pool within ${CLAIM_REMIND_DAYS} days.`,
        'warning',
      );
    return rows.length;
  }

  private async expire() {
    const rows = await updateReturning<{
      id: string;
      organization_id: string;
      user_id: string;
      sku: string;
      qty_claimed: number;
    }>(
      this.db,
      `UPDATE virtual_store_claims c
          SET status = 'expired', release_reason = 'expired', released_at = now(), updated_at = now()
         FROM catalog_products p
        WHERE p.id = c.catalog_product_id AND c.status = 'active' AND c.expires_at < now()
          AND NOT EXISTS (SELECT 1 FROM virtual_store_listings l WHERE l.claim_id = c.id AND l.status IN ('pending','live'))
        RETURNING c.id, c.organization_id, c.user_id, p.sku, c.qty_claimed`,
    );
    for (const r of rows) {
      await this.db.query(
        `INSERT INTO virtual_store_events (organization_id, claim_id, action, detail) VALUES ($1, $2, 'expire', $3::jsonb)`,
        [r.organization_id, r.id, JSON.stringify({ qty: r.qty_claimed })],
      );
      await this.notify(
        r.user_id,
        `${r.sku} returned to PIM`,
        `${r.qty_claimed} unlisted unit(s) of ${r.sku} left your store after the holding period.`,
        'warning',
      );
    }
    return rows.length;
  }

  /** Catalog quantity below the units held: take units back, newest claim first. */
  private async shrinkOverheld() {
    const products = await this.db.query<
      Array<{ id: string; quantity: number; held: number }>
    >(
      `SELECT p.id, GREATEST(0, COALESCE(p.quantity, 0))::int AS quantity, SUM(c.qty_claimed)::int AS held
         FROM virtual_store_claims c JOIN catalog_products p ON p.id = c.catalog_product_id
        WHERE c.status = 'active'
        GROUP BY p.id, p.quantity
       HAVING SUM(c.qty_claimed) > GREATEST(0, COALESCE(p.quantity, 0))
        LIMIT 200`,
    );
    let changed = 0;
    for (const p of products) {
      try {
        changed += await this.shrinkProduct(p.id);
      } catch (err) {
        this.logger.error(
          `Could not shrink claims of product ${p.id}: ${(err as Error).message}`,
        );
      }
    }
    return changed;
  }

  private async shrinkProduct(productId: string): Promise<number> {
    type Ch = {
      listingId: string;
      to: number;
      row: {
        catalog_product_id: string;
        ebay_account_id: string;
        marketplace_id: string;
        store_id: string;
        store_name: string;
      };
    };
    const plan = await this.db.transaction(async (m) => {
      const [product] = await m.query<
        Array<{ quantity: number; sku: string }>
      >(
        `SELECT GREATEST(0, COALESCE(quantity, 0))::int AS quantity, sku FROM catalog_products WHERE id = $1 FOR UPDATE`,
        [productId],
      );
      const claims = await m.query<
        Array<{ id: string; organization_id: string; user_id: string; qty_claimed: number }>
      >(
        `SELECT id, organization_id, user_id, qty_claimed FROM virtual_store_claims
          WHERE catalog_product_id = $1 AND status = 'active' ORDER BY created_at DESC FOR UPDATE`,
        [productId],
      );
      const held = claims.reduce((n, c) => n + c.qty_claimed, 0);
      if (held <= product.quantity) return null;
      const listings = await m.query<
        Array<Ch['row'] & { id: string; claim_id: string; qty_listed: number }>
      >(
        `SELECT l.id, l.claim_id, l.qty_listed, l.catalog_product_id, l.ebay_account_id, l.marketplace_id,
                l.store_id, s.store_name
           FROM virtual_store_listings l JOIN stores s ON s.id = l.store_id
          WHERE l.catalog_product_id = $1 AND l.status = 'live' FOR UPDATE OF l`,
        [productId],
      );
      const steps = planShrink(
        held - product.quantity,
        claims.map(
          (c): ShrinkClaim => ({
            id: c.id,
            qtyClaimed: c.qty_claimed,
            listings: listings
              .filter((l) => l.claim_id === c.id)
              .map((l) => ({ id: l.id, qtyListed: l.qty_listed })),
          }),
        ),
      );
      const changes: Ch[] = [];
      for (const step of steps) {
        const claim = claims.find((c) => c.id === step.claimId)!;
        await m.query(
          `UPDATE virtual_store_claims SET qty_claimed = $2, updated_at = now(),
                  status = CASE WHEN $2 = 0 THEN 'released' ELSE status END,
                  release_reason = CASE WHEN $2 = 0 THEN 'stock_reduced' ELSE release_reason END,
                  released_at = CASE WHEN $2 = 0 THEN now() ELSE released_at END
            WHERE id = $1`,
          [step.claimId, step.to],
        );
        for (const l of step.listings) {
          const row = listings.find((x) => x.id === l.id)!;
          await m.query(
            `UPDATE virtual_store_listings SET qty_listed = $2, updated_at = now(),
                    status = CASE WHEN $2 = 0 THEN 'ended' ELSE 'pending' END, job_id = NULL
              WHERE id = $1`,
            [l.id, l.to],
          );
          await m.query(
            `UPDATE listing_store_overrides SET quantity_override = $4, updated_at = now()
              WHERE catalog_product_id = $1 AND ebay_account_id = $2 AND marketplace_id = $3`,
            [row.catalog_product_id, row.ebay_account_id, row.marketplace_id, l.to],
          );
          changes.push({ listingId: l.id, to: l.to, row });
        }
        await m.query(
          `INSERT INTO virtual_store_events (organization_id, claim_id, action, detail) VALUES ($1, $2, 'stock_reduced', $3::jsonb)`,
          [claim.organization_id, step.claimId, JSON.stringify(step)],
        );
      }
      return { steps, claims, changes, sku: product.sku };
    });
    if (!plan) return 0;

    for (const c of plan.changes) {
      try {
        if (c.to === 0) await this.stores.endOnEbay(c.row);
        else {
          const [org] = await this.db.query<Array<{ organization_id: string; user_id: string }>>(
            `SELECT c.organization_id, c.user_id FROM virtual_store_listings l
               JOIN virtual_store_claims c ON c.id = l.claim_id WHERE l.id = $1`,
            [c.listingId],
          );
          const store: PublishableStore = {
            storeId: c.row.store_id,
            storeName: c.row.store_name,
            ebayAccountId: c.row.ebay_account_id,
            marketplaceId: c.row.marketplace_id,
          };
          await this.stores.enqueuePublish(
            org.user_id,
            org.organization_id,
            c.row.catalog_product_id,
            [{ storeId: store.storeId, store }],
            [c.listingId],
          );
        }
      } catch (err) {
        await this.db.query(
          `UPDATE virtual_store_listings SET last_error = $2, updated_at = now() WHERE id = $1`,
          [c.listingId, `Quantity could not be lowered on eBay: ${(err as Error).message}`.slice(0, 1000)],
        );
      }
    }
    for (const step of plan.steps) {
      const claim = plan.claims.find((c) => c.id === step.claimId)!;
      await this.notify(
        claim.user_id,
        `Stock of ${plan.sku} went down`,
        `PIM now has fewer units, so your store holds ${step.to} instead of ${step.from}${step.listings.length ? `; ${step.listings.length} eBay listing(s) were lowered` : ''}.`,
        'warning',
      );
    }
    return plan.steps.length;
  }

  /** Live listings on a store the holder is no longer assigned to: tell workspace admins once. */
  private async flagLostAccess() {
    const rows = await updateReturning<{
      id: string;
      organization_id: string;
      holder: string;
      store_name: string;
      sku: string;
    }>(
      this.db,
      `UPDATE virtual_store_listings l SET access_flagged_at = now()
         FROM virtual_store_claims c, users u, stores s, catalog_products p
        WHERE c.id = l.claim_id AND u.id = c.user_id AND s.id = l.store_id AND p.id = l.catalog_product_id
          AND l.status IN ('pending','live') AND l.access_flagged_at IS NULL
          AND u.store_access_all = false
          AND NOT EXISTS (SELECT 1 FROM user_store_assignments a
                           WHERE a.user_id = u.id AND a.store_id = l.store_id AND a.access_level IN ('operate','admin'))
        RETURNING l.id, l.organization_id, COALESCE(NULLIF(trim(u.name), ''), u.email) AS holder, s.store_name, p.sku`,
    );
    for (const r of rows) {
      const admins = await this.db.query<Array<{ user_id: string }>>(
        `SELECT user_id FROM organization_members WHERE organization_id = $1 AND role IN ('owner','admin')`,
        [r.organization_id],
      );
      for (const a of admins)
        await this.notify(
          a.user_id,
          'Listing needs a new owner',
          `${r.holder} no longer has ${r.store_name}, but SKU ${r.sku} is still listed there from their virtual store. Reassign the item or end the listing.`,
          'warning',
        );
    }
    return rows.length;
  }
}
