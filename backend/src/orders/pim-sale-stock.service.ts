import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';

type LineRow = { id: string; sku: string | null; quantity: number };
type ProductRow = { id: string; sku: string; quantity: number | null };

/**
 * Shared PIM stock. The same part can sit in several stores' lists, all drawing
 * on one catalog_products.quantity. When one store sells it, this takes the
 * sold quantity off that shared number, so the part shows as sold out in every
 * list and cannot be published again; CrossStoreSaleSyncService ends or lowers
 * the other live listings.
 *
 * Left alone on purpose:
 * - a part with warehouse stock (a stocked inventory item): the stock ledger
 *   owns its quantity and rewrites it, so subtracting here would count twice;
 * - a unit a personal virtual store sold: VirtualStoreUpkeepService books it;
 * - fashion and other verticals: their quantity means something else;
 * - past orders imported for the record: they emit no `order.new`.
 */
@Injectable()
export class PimSaleStockService {
  private readonly logger = new Logger(PimSaleStockService.name);

  constructor(private readonly db: DataSource) {}

  @OnEvent('order.new')
  async onOrderNew(payload: {
    orderId: string;
    channel: string;
  }): Promise<void> {
    if (payload.channel !== 'ebay') return;
    try {
      await this.applyOrder(payload.orderId);
    } catch (err) {
      this.logger.error(
        `PIM stock for order ${payload.orderId} failed: ${(err as Error).message}`,
      );
    }
  }

  /** Returns the number of order lines that took stock off the PIM. */
  async applyOrder(orderId: string): Promise<number> {
    const [order] = await this.db.query<
      Array<{
        status: string;
        channel_status: string | null;
        store_id: string | null;
        organization_id: string | null;
      }>
    >(
      `SELECT o.status, o.channel_status, o.store_id, s.organization_id
         FROM orders o LEFT JOIN stores s ON s.id = o.store_id
        WHERE o.id = $1 AND o.channel = 'ebay'`,
      [orderId],
    );
    if (
      !order ||
      ['cancelled', 'refunded'].includes(order.status) ||
      ['cancelled', 'refunded'].includes(order.channel_status ?? '')
    )
      return 0;
    const lines = await this.db.query<LineRow[]>(
      `SELECT id, sku, quantity FROM order_items WHERE order_id = $1 AND sku IS NOT NULL`,
      [orderId],
    );
    let applied = 0;
    for (const line of lines) {
      if (await this.applyLine(line, order.store_id, order.organization_id))
        applied++;
    }
    return applied;
  }

  private async applyLine(
    line: LineRow,
    storeId: string | null,
    organizationId: string | null,
  ): Promise<boolean> {
    const sku = (line.sku ?? '').trim();
    if (!sku) return false;
    const qty = Math.max(1, Math.trunc(line.quantity || 1));
    return this.db.transaction(async (m) => {
      const products = await m.query<ProductRow[]>(
        `SELECT p.id, p.sku, p.quantity
           FROM catalog_products p
          WHERE lower(p.sku) = lower($1)
            AND (p.vertical = 'automotive' OR p.vertical IS NULL)
            AND (p.organization_id IS NULL OR $2::uuid IS NULL OR p.organization_id = $2::uuid)`,
        [sku, organizationId],
      );
      // Two parts under one SKU: cannot tell which one sold.
      if (products.length !== 1) {
        if (products.length > 1)
          this.logger.warn(
            `SKU ${sku} matches ${products.length} parts; PIM stock not changed`,
          );
        return false;
      }
      const product = products[0];
      const [ledger] = await m.query<Array<{ one: number }>>(
        `SELECT 1 AS one FROM inventory_items
          WHERE catalog_product_id = $1 AND sourcing_mode = 'stocked' LIMIT 1`,
        [product.id],
      );
      if (ledger) return false;
      // Virtual stores book their own sales in VirtualStoreUpkeepService, which
      // also takes the quantity off. That runs on the same order.new event, so
      // the order of the two is not fixed: a live virtual listing of this part
      // in this store means the sale is theirs, whichever runs first.
      const [virtualSale] = await m.query<Array<{ one: number }>>(
        `SELECT 1 AS one FROM virtual_store_sales WHERE order_item_id = $1 LIMIT 1`,
        [line.id],
      );
      if (virtualSale) return false;
      const [virtualListing] = await m.query<Array<{ one: number }>>(
        `SELECT 1 AS one FROM virtual_store_listings
          WHERE store_id = $1 AND catalog_product_id = $2 AND status IN ('live', 'pending')
          LIMIT 1`,
        [storeId, product.id],
      );
      if (virtualListing) return false;

      // Lock the part, then record the line: a repeated event finds the row.
      const [locked] = await m.query<Array<{ quantity: number | null }>>(
        `SELECT quantity FROM catalog_products WHERE id = $1 FOR UPDATE`,
        [product.id],
      );
      const before = Math.max(0, locked?.quantity ?? 0);
      const after = Math.max(0, before - qty);
      const inserted = await m.query<Array<{ order_item_id: string }>>(
        `INSERT INTO catalog_sale_deductions
           (order_item_id, catalog_product_id, sku, qty, quantity_before, quantity_after)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT DO NOTHING RETURNING order_item_id`,
        [line.id, product.id, product.sku, qty, before, after],
      );
      if (!inserted.length) return false;
      await m.query(
        `UPDATE catalog_products SET quantity = $2, "updatedAt" = now() WHERE id = $1`,
        [product.id, after],
      );
      return true;
    });
  }
}
