import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  InsightsListing,
  InsightsOrderLine,
} from './fashion-insights.mapper.js';

export type StoredListing = InsightsListing & { source: string };

const LISTING_COLUMNS: Array<[string, (l: StoredListing) => unknown]> = [
  ['item_id', (l) => l.itemId],
  ['seller_id', (l) => l.sellerId],
  ['marketplace', (l) => l.marketplace],
  ['status', (l) => l.status],
  ['sku', (l) => l.sku],
  ['title', (l) => l.title],
  ['url', (l) => l.url],
  ['price', (l) => l.price],
  ['currency', (l) => l.currency],
  ['quantity', (l) => l.quantity],
  ['quantity_sold', (l) => l.quantitySold],
  ['start_time', (l) => l.startTime],
  ['end_time', (l) => l.endTime],
  ['last_sale_at', (l) => l.lastSaleAt],
  ['category_id', (l) => l.categoryId],
  ['category_path', (l) => l.categoryPath],
  ['category_leaf', (l) => l.categoryLeaf],
  ['department', (l) => l.department],
  ['product_type', (l) => l.productType],
  ['brand', (l) => l.brand],
  ['size', (l) => l.size],
  ['color', (l) => l.color],
  ['condition', (l) => l.condition],
  ['item_location', (l) => l.itemLocation],
  ['tags', (l) => l.tags],
  ['image_count', (l) => l.imageCount],
  ['specifics_count', (l) => l.specificsCount],
  ['watch_count', (l) => l.watchCount],
  ['source', (l) => l.source],
];

const ORDER_COLUMNS: Array<
  [
    string,
    (
      o: InsightsOrderLine & { source: string; storeId: string | null },
    ) => unknown,
  ]
> = [
  ['line_id', (o) => o.lineId],
  ['order_id', (o) => o.orderId],
  ['seller_id', (o) => o.sellerId],
  ['marketplace', (o) => o.marketplace],
  ['store_id', (o) => o.storeId],
  ['ordered_at', (o) => o.orderedAt],
  ['paid_at', (o) => o.paidAt],
  ['shipped_at', (o) => o.shippedAt],
  ['status', (o) => o.status],
  ['return_status', (o) => o.returnStatus],
  ['currency', (o) => o.currency],
  ['item_id', (o) => o.itemId],
  ['sku', (o) => o.sku],
  ['title', (o) => o.title],
  ['quantity', (o) => o.quantity],
  ['line_total', (o) => o.lineTotal],
  ['order_total', (o) => o.orderTotal],
  ['fee', (o) => o.fee],
  ['profit', (o) => o.profit],
  ['refund', (o) => o.refund],
  ['ship_country', (o) => o.shipCountry],
  ['ship_state', (o) => o.shipState],
  ['buyer_key', (o) => o.buyerKey],
  ['shipping_service', (o) => o.shippingService],
  ['source', (o) => o.source],
];

function valuesSql(columnCount: number, rowCount: number): string {
  const rows: string[] = [];
  let p = 1;
  for (let r = 0; r < rowCount; r++) {
    const cells: string[] = [];
    for (let c = 0; c < columnCount; c++) cells.push(`$${p++}`);
    rows.push(`(${cells.join(',')})`);
  }
  return rows.join(',');
}

/** Batched upserts for the insights tables (raw SQL: 500 rows per statement). */
@Injectable()
export class FashionInsightsStore {
  static readonly BATCH = 500;

  constructor(@InjectDataSource() private readonly db: DataSource) {}

  /**
   * Insert or replace listings. With `baseline`, a row the live eBay sync has
   * already written is left alone: live data is newer than any export.
   */
  async upsertListings(
    rows: StoredListing[],
    options: { baseline: boolean },
  ): Promise<void> {
    // The same item twice in one statement makes ON CONFLICT fail; keep the last.
    const unique = [...new Map(rows.map((r) => [r.itemId, r])).values()];
    const cols = LISTING_COLUMNS.map(([c]) => c);
    const updates = cols
      .filter((c) => c !== 'item_id')
      .map((c) => `"${c}" = EXCLUDED."${c}"`)
      .concat(['"updated_at" = now()'])
      .join(', ');
    for (let i = 0; i < unique.length; i += FashionInsightsStore.BATCH) {
      const batch = unique.slice(i, i + FashionInsightsStore.BATCH);
      const params = batch.flatMap((l) =>
        LISTING_COLUMNS.map(([, get]) => get(l)),
      );
      await this.db.query(
        `INSERT INTO "fashion_market_listings" (${cols.map((c) => `"${c}"`).join(',')})
         VALUES ${valuesSql(cols.length, batch.length)}
         ON CONFLICT ("item_id") DO UPDATE SET ${updates}
         ${options.baseline ? `WHERE "fashion_market_listings"."source" <> 'ebay'` : ''}`,
        params,
      );
    }
  }

  async getListings(itemIds: string[]): Promise<Map<string, StoredListing>> {
    const out = new Map<string, StoredListing>();
    for (let i = 0; i < itemIds.length; i += 1000) {
      const rows: Array<Record<string, unknown>> = await this.db.query(
        `SELECT * FROM "fashion_market_listings" WHERE "item_id" = ANY($1)`,
        [itemIds.slice(i, i + 1000)],
      );
      for (const r of rows) out.set(String(r.item_id), rowToListing(r));
    }
    return out;
  }

  /**
   * Baseline order lines. When the live poll already wrote a line, its status,
   * shipping and refund stay (newer); the export adds fee, profit and returns.
   */
  async upsertBaselineOrderLines(rows: InsightsOrderLine[]): Promise<void> {
    await this.upsertOrderLines(
      rows.map((r) => ({ ...r, source: '3dsellers', storeId: null })),
      `"store_id" = COALESCE("fashion_market_order_lines"."store_id", EXCLUDED."store_id"),
       "status" = CASE WHEN "fashion_market_order_lines"."source" = '3dsellers' THEN EXCLUDED."status" ELSE "fashion_market_order_lines"."status" END,
       "shipped_at" = COALESCE("fashion_market_order_lines"."shipped_at", EXCLUDED."shipped_at"),
       "paid_at" = COALESCE("fashion_market_order_lines"."paid_at", EXCLUDED."paid_at"),
       "refund" = GREATEST("fashion_market_order_lines"."refund", EXCLUDED."refund"),
       "return_status" = EXCLUDED."return_status",
       "fee" = COALESCE(EXCLUDED."fee", "fashion_market_order_lines"."fee"),
       "profit" = COALESCE(EXCLUDED."profit", "fashion_market_order_lines"."profit"),
       "order_total" = COALESCE(EXCLUDED."order_total", "fashion_market_order_lines"."order_total"),
       "line_total" = EXCLUDED."line_total",
       "ship_country" = COALESCE(EXCLUDED."ship_country", "fashion_market_order_lines"."ship_country"),
       "ship_state" = COALESCE(EXCLUDED."ship_state", "fashion_market_order_lines"."ship_state"),
       "buyer_key" = COALESCE(EXCLUDED."buyer_key", "fashion_market_order_lines"."buyer_key"),
       "shipping_service" = COALESCE(EXCLUDED."shipping_service", "fashion_market_order_lines"."shipping_service"),
       "sku" = COALESCE(EXCLUDED."sku", "fashion_market_order_lines"."sku"),
       "title" = COALESCE(EXCLUDED."title", "fashion_market_order_lines"."title"),
       "source" = CASE WHEN "fashion_market_order_lines"."source" = '3dsellers' THEN '3dsellers' ELSE 'both' END,
       "updated_at" = now()`,
    );
  }

  /** Live order lines from Omni's eBay order poll: status and money from eBay win. */
  async upsertLiveOrderLines(
    rows: Array<InsightsOrderLine & { storeId: string | null }>,
  ): Promise<void> {
    await this.upsertOrderLines(
      rows.map((r) => ({ ...r, source: 'omni' })),
      `"store_id" = EXCLUDED."store_id",
       "status" = EXCLUDED."status",
       "paid_at" = COALESCE(EXCLUDED."paid_at", "fashion_market_order_lines"."paid_at"),
       "shipped_at" = COALESCE(EXCLUDED."shipped_at", "fashion_market_order_lines"."shipped_at"),
       "refund" = GREATEST("fashion_market_order_lines"."refund", EXCLUDED."refund"),
       "order_total" = COALESCE(EXCLUDED."order_total", "fashion_market_order_lines"."order_total"),
       "line_total" = CASE WHEN EXCLUDED."line_total" > 0 THEN EXCLUDED."line_total" ELSE "fashion_market_order_lines"."line_total" END,
       "quantity" = EXCLUDED."quantity",
       "fee" = COALESCE("fashion_market_order_lines"."fee", EXCLUDED."fee"),
       "ship_country" = COALESCE("fashion_market_order_lines"."ship_country", EXCLUDED."ship_country"),
       "ship_state" = COALESCE("fashion_market_order_lines"."ship_state", EXCLUDED."ship_state"),
       "buyer_key" = COALESCE("fashion_market_order_lines"."buyer_key", EXCLUDED."buyer_key"),
       "shipping_service" = COALESCE("fashion_market_order_lines"."shipping_service", EXCLUDED."shipping_service"),
       "sku" = COALESCE("fashion_market_order_lines"."sku", EXCLUDED."sku"),
       "title" = COALESCE("fashion_market_order_lines"."title", EXCLUDED."title"),
       "source" = CASE WHEN "fashion_market_order_lines"."source" = 'omni' THEN 'omni' ELSE 'both' END,
       "updated_at" = now()`,
    );
  }

  private async upsertOrderLines(
    rows: Array<InsightsOrderLine & { source: string; storeId: string | null }>,
    onConflict: string,
  ): Promise<void> {
    const unique = [...new Map(rows.map((r) => [r.lineId, r])).values()];
    const cols = ORDER_COLUMNS.map(([c]) => c);
    for (let i = 0; i < unique.length; i += FashionInsightsStore.BATCH) {
      const batch = unique.slice(i, i + FashionInsightsStore.BATCH);
      const params = batch.flatMap((o) =>
        ORDER_COLUMNS.map(([, get]) => get(o)),
      );
      await this.db.query(
        `INSERT INTO "fashion_market_order_lines" (${cols.map((c) => `"${c}"`).join(',')})
         VALUES ${valuesSql(cols.length, batch.length)}
         ON CONFLICT ("line_id") DO UPDATE SET ${onConflict}`,
        params,
      );
    }
  }
}

/** A database value as text (pg returns text, numbers or Dates). */
function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean')
    return String(v);
  return JSON.stringify(v);
}

function d(v: unknown): Date | null {
  if (!v) return null;
  const x = v instanceof Date ? v : new Date(text(v) ?? '');
  return Number.isNaN(x.getTime()) ? null : x;
}

export function rowToListing(r: Record<string, unknown>): StoredListing {
  const s = text;
  return {
    itemId: text(r.item_id) ?? '',
    sellerId: text(r.seller_id) ?? '',
    marketplace: text(r.marketplace) ?? 'US',
    status: r.status === 'active' ? 'active' : 'ended',
    sku: s(r.sku),
    title: text(r.title) ?? '',
    url: s(r.url),
    price: r.price === null || r.price === undefined ? null : Number(r.price),
    currency: text(r.currency) ?? 'USD',
    quantity: Number(r.quantity ?? 0),
    quantitySold: Number(r.quantity_sold ?? 0),
    startTime: d(r.start_time),
    endTime: d(r.end_time),
    lastSaleAt: d(r.last_sale_at),
    categoryId: s(r.category_id),
    categoryPath: s(r.category_path),
    categoryLeaf: s(r.category_leaf),
    department: s(r.department),
    productType: s(r.product_type),
    brand: s(r.brand),
    size: s(r.size),
    color: s(r.color),
    condition: s(r.condition),
    itemLocation: s(r.item_location),
    tags: s(r.tags),
    imageCount: Number(r.image_count ?? 0),
    specificsCount: Number(r.specifics_count ?? 0),
    watchCount:
      r.watch_count === null || r.watch_count === undefined
        ? null
        : Number(r.watch_count),
    source: text(r.source) ?? 'ebay',
  };
}
