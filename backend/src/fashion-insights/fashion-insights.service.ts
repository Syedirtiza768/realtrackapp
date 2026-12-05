import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  buildFxTable,
  round2,
  type FxTable,
} from '../dashboard/all-verticals-overview.util.js';
import { MARKETPLACE_LABELS } from './fashion-insights.mapper.js';

export const INSIGHTS_PERIODS = [30, 90, 180, 365, 0] as const;

const STATUS_LABELS: Record<string, string> = {
  awaiting_payment: 'Awaiting payment',
  awaiting_shipment: 'Awaiting shipment',
  shipped: 'Shipped',
  cancel_requested: 'Cancel requested',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
  not_tracked: 'Not tracked yet',
};

const PRICE_BANDS: Array<[number, number | null, string]> = [
  [0, 20, 'Under $20'],
  [20, 30, '$20–30'],
  [30, 40, '$30–40'],
  [40, 50, '$40–50'],
  [50, 70, '$50–70'],
  [70, 100, '$70–100'],
  [100, null, '$100+'],
];

const AGE_BUCKETS: Array<[number, number | null, string]> = [
  [0, 30, '0–30 days'],
  [30, 60, '31–60 days'],
  [60, 90, '61–90 days'],
  [90, 180, '91–180 days'],
  [180, null, 'Over 180 days'],
];

type Num = string | number | null;
const n = (v: Num | undefined): number =>
  v === null || v === undefined ? 0 : Number(v) || 0;

/** A number for SQL text: only finite rates from the FX table are ever inlined. */
function lit(v: number): string {
  return Number.isFinite(v) && v > 0 ? String(v) : '1';
}

export function accountKey(sellerId: string, marketplace: string): string {
  return `${sellerId}|${marketplace}`;
}

export type TrendPoint = {
  bucket: string;
  orders: number;
  units: number;
  salesUsd: number;
  profitUsd: number;
};

/** UTC start of the day / ISO week (Monday) / month that holds `d`. */
export function bucketStart(d: Date, bucket: 'day' | 'week' | 'month'): Date {
  const x = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  if (bucket === 'week')
    x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  if (bucket === 'month') x.setUTCDate(1);
  return x;
}

/** One point per bucket from the period start (or the first sale) to now, zeros where nothing sold. */
export function fillTrendGaps(
  points: TrendPoint[],
  bucket: 'day' | 'week' | 'month',
  from: Date | null,
  now: Date,
): TrendPoint[] {
  if (!points.length && !from) return [];
  const byKey = new Map(points.map((p) => [p.bucket, p]));
  const start = bucketStart(from ?? new Date(points[0].bucket), bucket);
  const end = bucketStart(now, bucket);
  const out: TrendPoint[] = [];
  for (let t = start; t <= end && out.length < 1000; ) {
    const key = t.toISOString();
    out.push(
      byKey.get(key) ?? {
        bucket: key,
        orders: 0,
        units: 0,
        salesUsd: 0,
        profitUsd: 0,
      },
    );
    const next = new Date(t);
    if (bucket === 'day') next.setUTCDate(next.getUTCDate() + 1);
    else if (bucket === 'week') next.setUTCDate(next.getUTCDate() + 7);
    else next.setUTCMonth(next.getUTCMonth() + 1);
    t = next;
  }
  return out;
}

export function parseAccountKey(
  key: string | undefined | null,
): { sellerId: string; marketplace: string } | null {
  if (!key || key === 'all') return null;
  const [sellerId, marketplace] = key.split('|');
  if (!sellerId || !marketplace) return null;
  return {
    sellerId: sellerId.toLowerCase(),
    marketplace: marketplace.toUpperCase(),
  };
}

/**
 * Fashion sales insights: one vertical-wide read over the insights tables
 * (3Dsellers baseline + live eBay sync). Money is shown per currency where it
 * matters and as an approximate USD total (reference exchange rates).
 */
@Injectable()
export class FashionInsightsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  private fx(): FxTable {
    return buildFxTable(
      (k) => this.config.get<string>(k),
      ['USD', 'GBP', 'EUR', 'AUD', 'CAD'],
    );
  }

  /** `expr` converted to USD by the row's currency column. */
  private usd(fx: FxTable, expr: string, currencyCol: string): string {
    const cases = Object.entries(fx.perUsd)
      .filter(([cur]) => cur !== 'USD' && /^[A-Z]{3}$/.test(cur))
      .map(([cur, rate]) => `WHEN '${cur}' THEN (${expr}) / ${lit(rate)}`)
      .join(' ');
    return `(CASE ${currencyCol} ${cases} ELSE (${expr}) END)`;
  }

  async getInsights(input: { days: number; account?: string | null }) {
    const days = (INSIGHTS_PERIODS as readonly number[]).includes(input.days)
      ? input.days
      : 90;
    const scope = parseAccountKey(input.account);
    const now = new Date();
    const from = days
      ? new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
      : new Date('2000-01-01T00:00:00Z');
    const fx = this.fx();
    const usdPrice = this.usd(fx, 'l."price"', 'l."currency"');
    const usdLine = this.usd(fx, 'ol."line_total"', 'ol."currency"');

    // $1 seller, $2 marketplace (both null = all), $3 period start.
    const params = [scope?.sellerId ?? null, scope?.marketplace ?? null, from];
    const lScope = `($1::text IS NULL OR (l."seller_id" = $1 AND l."marketplace" = $2))`;
    const oScope = `($1::text IS NULL OR (ol."seller_id" = $1 AND ol."marketplace" = $2))`;

    /** Units sold since `fromP`: order lines, plus sold listings no order line explains. */
    const soldCteFor = (ls: string, os: string, fromP: string) => `
      sold AS (
        SELECT ol."item_id", ol."quantity" AS units, ${usdLine} AS sales_usd
          FROM "fashion_market_order_lines" ol
         WHERE ${os} AND ol."ordered_at" >= ${fromP} AND ol."status" NOT IN ('cancelled', 'refunded')
        UNION ALL
        SELECT l."item_id", l."quantity_sold" AS units, ${usdPrice} * l."quantity_sold" AS sales_usd
          FROM "fashion_market_listings" l
         WHERE ${ls} AND l."quantity_sold" > 0
           AND COALESCE(l."last_sale_at", CASE WHEN l."status" = 'ended' THEN l."end_time" END) >= ${fromP}
           AND NOT EXISTS (SELECT 1 FROM "fashion_market_order_lines" x WHERE x."item_id" = l."item_id")
      )`;
    const soldCte = soldCteFor(lScope, oScope, '$3');

    const dimension = async (column: string, limit: number) => {
      const rows: Array<{
        name: string;
        active: Num;
        avg_price: Num;
        sold: Num;
        sales: Num;
      }> = await this.db.query(
        `WITH ${soldCte},
         active AS (
           SELECT ${column === 'brand' ? `lower(trim(l."brand"))` : `l."${column}"`} AS k,
                  ${column === 'brand' ? `mode() WITHIN GROUP (ORDER BY l."brand")` : `max(l."${column}")`} AS name,
                  count(*) AS active, avg(${usdPrice}) AS avg_price
             FROM "fashion_market_listings" l
            WHERE ${lScope} AND l."status" = 'active' AND l."${column}" IS NOT NULL
            GROUP BY 1
         ),
         sold_by AS (
           SELECT ${column === 'brand' ? `lower(trim(l."brand"))` : `l."${column}"`} AS k,
                  ${column === 'brand' ? `mode() WITHIN GROUP (ORDER BY l."brand")` : `max(l."${column}")`} AS name,
                  sum(s.units) AS sold, sum(s.sales_usd) AS sales
             FROM sold s JOIN "fashion_market_listings" l ON l."item_id" = s."item_id"
            WHERE l."${column}" IS NOT NULL
            GROUP BY 1
         )
         SELECT COALESCE(a.name, b.name) AS name, COALESCE(a.active, 0) AS active, a.avg_price,
                COALESCE(b.sold, 0) AS sold, COALESCE(b.sales, 0) AS sales
           FROM active a FULL JOIN sold_by b ON a.k = b.k
          ORDER BY COALESCE(b.sold, 0) DESC, COALESCE(a.active, 0) DESC
          LIMIT ${limit}`,
        params,
      );
      return rows.map((r) => {
        const active = n(r.active);
        const sold = n(r.sold);
        return {
          name: r.name,
          active,
          avgPriceUsd: r.avg_price === null ? null : round2(n(r.avg_price)),
          sold,
          salesUsd: round2(n(r.sales)),
          sellThrough:
            active + sold ? round2((sold / (active + sold)) * 100) : null,
        };
      });
    };

    const bucket =
      days === 0 || days > 180 ? 'month' : days > 31 ? 'week' : 'day';

    const [
      accountRows,
      sellerRows,
      orderAccountRows,
      soldAccountRows,
      trendRows,
      brands,
      productTypes,
      departments,
      categories,
      conditions,
      sizes,
      colors,
      bandRows,
      ageRows,
      locationRows,
      qualityRows,
      statusRows,
      stateRows,
      countryRows,
      buyerRows,
      recentRows,
      sourceRows,
      importRows,
    ] = (await Promise.all([
      this.db.query(
        `SELECT l."seller_id", l."marketplace",
                count(*) FILTER (WHERE l."status" = 'active') AS active,
                count(*) FILTER (WHERE l."status" = 'ended') AS ended,
                COALESCE(sum(${usdPrice} * GREATEST(l."quantity", 1)) FILTER (WHERE l."status" = 'active'), 0) AS active_value_usd,
                max(l."currency") AS currency,
                COALESCE(sum(l."price" * GREATEST(l."quantity", 1)) FILTER (WHERE l."status" = 'active'), 0) AS active_value,
                avg(${usdPrice}) FILTER (WHERE l."status" = 'active') AS avg_price_usd,
                max(l."updated_at") FILTER (WHERE l."source" = 'ebay') AS last_live_change
           FROM "fashion_market_listings" l
          GROUP BY 1, 2`,
      ),
      this.db.query(`SELECT * FROM "fashion_market_sellers"`),
      this.db.query(
        `WITH o AS (
           SELECT ol."seller_id", ol."marketplace", ol."order_id", max(ol."currency") AS currency,
                  max(ol."ordered_at") AS ordered_at, max(ol."status") AS status,
                  max(ol."order_total") AS order_total, sum(ol."line_total") AS item_total,
                  sum(ol."fee") AS fee, count(ol."fee") AS fee_lines, max(ol."profit") AS profit,
                  max(ol."refund") AS refund, bool_or(ol."return_status" IS NOT NULL) AS returned
             FROM "fashion_market_order_lines" ol
            WHERE ol."ordered_at" >= $1
            GROUP BY 1, 2, 3
         )
         SELECT o."seller_id", o."marketplace",
                count(*) AS orders,
                count(*) FILTER (WHERE o.status = 'cancelled') AS cancelled,
                count(*) FILTER (WHERE o.returned) AS returns,
                count(*) FILTER (WHERE o.status = 'awaiting_shipment') AS awaiting,
                COALESCE(sum(${this.usd(fx, 'COALESCE(o.order_total, o.item_total)', 'o.currency')}) FILTER (WHERE o.status NOT IN ('cancelled')), 0) AS sales_usd,
                COALESCE(sum(${this.usd(fx, 'o.item_total', 'o.currency')}) FILTER (WHERE o.status NOT IN ('cancelled')), 0) AS item_sales_usd,
                COALESCE(sum(${this.usd(fx, 'o.fee', 'o.currency')}) FILTER (WHERE o.fee_lines > 0), 0) AS fees_usd,
                COALESCE(sum(${this.usd(fx, 'COALESCE(o.order_total, o.item_total)', 'o.currency')}) FILTER (WHERE o.fee_lines > 0 AND o.status NOT IN ('cancelled')), 0) AS fee_base_usd,
                count(*) FILTER (WHERE o.fee_lines > 0) AS fee_orders,
                COALESCE(sum(${this.usd(fx, 'o.profit', 'o.currency')}) FILTER (WHERE o.profit IS NOT NULL), 0) AS profit_usd,
                count(*) FILTER (WHERE o.profit IS NOT NULL) AS profit_orders,
                COALESCE(sum(${this.usd(fx, 'o.refund', 'o.currency')}), 0) AS refunds_usd,
                max(o.ordered_at) AS last_order_at
           FROM o GROUP BY 1, 2`,
        [from],
      ),
      this.db.query(
        `WITH ${soldCteFor('TRUE', 'TRUE', '$1')}
         SELECT l."seller_id", l."marketplace", sum(s.units) AS sold
           FROM sold s JOIN "fashion_market_listings" l ON l."item_id" = s."item_id"
          GROUP BY 1, 2`,
        [from],
      ),
      this.db.query(
        `WITH o AS (
           SELECT ol."order_id", max(ol."currency") AS currency, min(ol."ordered_at") AS ordered_at,
                  max(ol."status") AS status, COALESCE(max(ol."order_total"), sum(ol."line_total")) AS total,
                  max(ol."profit") AS profit, sum(ol."quantity") AS units
             FROM "fashion_market_order_lines" ol
            WHERE ${oScope} AND ol."ordered_at" >= $3
            GROUP BY 1
         )
         SELECT (date_trunc('${bucket}', o.ordered_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS bucket,
                count(*) FILTER (WHERE o.status <> 'cancelled') AS orders,
                COALESCE(sum(o.units) FILTER (WHERE o.status <> 'cancelled'), 0) AS units,
                COALESCE(sum(${this.usd(fx, 'o.total', 'o.currency')}) FILTER (WHERE o.status <> 'cancelled'), 0) AS sales_usd,
                COALESCE(sum(${this.usd(fx, 'o.profit', 'o.currency')}) FILTER (WHERE o.status <> 'cancelled'), 0) AS profit_usd
           FROM o GROUP BY 1 ORDER BY 1`,
        params,
      ),
      dimension('brand', 20),
      dimension('product_type', 15),
      dimension('department', 10),
      dimension('category_leaf', 15),
      dimension('condition', 10),
      dimension('size', 15),
      dimension('color', 12),
      this.db.query(
        `WITH ${soldCte}
         SELECT 'active' AS kind, ${usdPrice} AS p, 1 AS units FROM "fashion_market_listings" l
          WHERE ${lScope} AND l."status" = 'active' AND l."price" IS NOT NULL
         UNION ALL
         SELECT 'sold', ${usdPrice}, s.units FROM sold s JOIN "fashion_market_listings" l ON l."item_id" = s."item_id"
          WHERE l."price" IS NOT NULL`,
        params,
      ),
      this.db.query(
        `SELECT GREATEST(0, EXTRACT(EPOCH FROM (now() - l."start_time")) / 86400)::int AS age,
                (l."tags" ILIKE '%low views%') AS low_views, (l."watch_count" > 0) AS watched
           FROM "fashion_market_listings" l
          WHERE ${lScope} AND l."status" = 'active' AND l."start_time" IS NOT NULL`,
        params.slice(0, 2),
      ),
      this.db.query(
        `SELECT COALESCE(l."item_location", '—') AS country, count(*) AS active
           FROM "fashion_market_listings" l
          WHERE ${lScope} AND l."status" = 'active'
          GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
        params.slice(0, 2),
      ),
      this.db.query(
        `SELECT count(*) AS active,
                count(*) FILTER (WHERE l."brand" IS NULL) AS no_brand,
                count(*) FILTER (WHERE l."size" IS NULL) AS no_size,
                count(*) FILTER (WHERE l."color" IS NULL) AS no_color,
                count(*) FILTER (WHERE l."department" IS NULL) AS no_department,
                count(*) FILTER (WHERE l."product_type" IS NULL) AS no_type,
                count(*) FILTER (WHERE l."image_count" < 3) AS few_photos,
                count(*) FILTER (WHERE l."tags" ILIKE '%low views%') AS low_views,
                count(*) FILTER (WHERE l."tags" ILIKE '%stale%') AS stale,
                count(*) FILTER (WHERE l."sku" IS NULL) AS no_sku,
                avg(l."specifics_count") AS avg_specifics,
                avg(l."image_count") AS avg_photos
           FROM "fashion_market_listings" l
          WHERE ${lScope} AND l."status" = 'active'`,
        params.slice(0, 2),
      ),
      this.db.query(
        `SELECT s.status, count(*) AS orders, COALESCE(sum(${this.usd(fx, 's.total', 's.currency')}), 0) AS sales_usd
           FROM (SELECT ol."order_id", max(ol."status") AS status, max(ol."currency") AS currency,
                        COALESCE(max(ol."order_total"), sum(ol."line_total")) AS total
                   FROM "fashion_market_order_lines" ol
                  WHERE ${oScope} AND ol."ordered_at" >= $3 GROUP BY 1) s
          GROUP BY 1 ORDER BY 2 DESC`,
        params,
      ),
      this.db.query(
        `SELECT ol."ship_state" AS state, max(ol."ship_country") AS country, count(DISTINCT ol."order_id") AS orders
           FROM "fashion_market_order_lines" ol
          WHERE ${oScope} AND ol."ordered_at" >= $3 AND ol."ship_state" IS NOT NULL AND ol."status" <> 'cancelled'
          GROUP BY 1 ORDER BY 3 DESC LIMIT 10`,
        params,
      ),
      this.db.query(
        `SELECT COALESCE(ol."ship_country", '—') AS country, count(DISTINCT ol."order_id") AS orders
           FROM "fashion_market_order_lines" ol
          WHERE ${oScope} AND ol."ordered_at" >= $3 AND ol."status" <> 'cancelled'
          GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
        params,
      ),
      this.db.query(
        `SELECT count(*) AS buyers, count(*) FILTER (WHERE c > 1) AS repeat
           FROM (SELECT ol."buyer_key", count(DISTINCT ol."order_id") AS c
                   FROM "fashion_market_order_lines" ol
                  WHERE ${oScope} AND ol."ordered_at" >= $3 AND ol."buyer_key" IS NOT NULL
                  GROUP BY 1) b`,
        params,
      ),
      this.db.query(
        `SELECT ol."ordered_at", ol."seller_id", ol."marketplace", ol."order_id", ol."item_id",
                COALESCE(ol."title", l."title") AS title, COALESCE(ol."sku", l."sku") AS sku, l."brand",
                ol."line_total", ol."currency", ol."profit", ol."fee", ol."status", ol."return_status", ol."source",
                l."url"
           FROM "fashion_market_order_lines" ol
           LEFT JOIN "fashion_market_listings" l ON l."item_id" = ol."item_id"
          WHERE ${oScope}
          ORDER BY ol."ordered_at" DESC LIMIT 25`,
        params.slice(0, 2),
      ),
      this.db.query(
        `SELECT 'listings' AS t, l."source", count(*) AS c FROM "fashion_market_listings" l GROUP BY 2
         UNION ALL
         SELECT 'orders', ol."source", count(*) FROM "fashion_market_order_lines" ol GROUP BY 2
         UNION ALL
         SELECT 'earliest_order', NULL, EXTRACT(EPOCH FROM min(ol."ordered_at"))::bigint FROM "fashion_market_order_lines" ol`,
      ),
      this.db.query(
        `SELECT "id", "file_name", "kind", "seller_ids", "marketplaces", "row_count", "skipped_count",
                "ended_count", "exported_at", "status", "error", "started_at", "finished_at"
           FROM "fashion_market_imports" ORDER BY "started_at" DESC LIMIT 20`,
      ),
    ])) as unknown[];

    /* ── Accounts (seller × marketplace) ── */
    type Acc = Record<string, unknown>;
    const sellers = new Map<string, Acc>(
      (sellerRows as Acc[]).map((s) => [String(s.seller_id), s]),
    );
    const orderByKey = new Map<string, Acc>(
      (orderAccountRows as Acc[]).map((r) => [
        accountKey(String(r.seller_id), String(r.marketplace)),
        r,
      ]),
    );
    const soldByKey = new Map<string, number>(
      (soldAccountRows as Acc[]).map((r) => [
        accountKey(String(r.seller_id), String(r.marketplace)),
        n(r.sold as Num),
      ]),
    );
    const keys = new Set<string>([
      ...(accountRows as Acc[]).map((r) =>
        accountKey(String(r.seller_id), String(r.marketplace)),
      ),
      ...orderByKey.keys(),
    ]);
    const listingByKey = new Map<string, Acc>(
      (accountRows as Acc[]).map((r) => [
        accountKey(String(r.seller_id), String(r.marketplace)),
        r,
      ]),
    );
    const accounts = [...keys]
      .map((key) => {
        const [sellerId, marketplace] = key.split('|');
        const l = listingByKey.get(key) ?? {};
        const o = orderByKey.get(key) ?? {};
        const s = sellers.get(sellerId) ?? {};
        const active = n(l.active as Num);
        const sold = soldByKey.get(key) ?? 0;
        const orders = n(o.orders as Num);
        const salesUsd = round2(n(o.sales_usd as Num));
        return {
          key,
          sellerId,
          marketplace,
          marketplaceLabel:
            MARKETPLACE_LABELS[marketplace] ?? `eBay ${marketplace}`,
          storeName: (s.store_name as string | null) ?? null,
          activeListings: active,
          endedListings: n(l.ended as Num),
          activeValue: round2(n(l.active_value as Num)),
          currency: (l.currency as string | null) ?? null,
          activeValueUsd: round2(n(l.active_value_usd as Num)),
          avgPriceUsd:
            l.avg_price_usd === null || l.avg_price_usd === undefined
              ? null
              : round2(n(l.avg_price_usd as Num)),
          soldUnits: sold,
          sellThrough:
            active + sold ? round2((sold / (active + sold)) * 100) : null,
          orders,
          cancelled: n(o.cancelled as Num),
          returns: n(o.returns as Num),
          awaitingShipment: n(o.awaiting as Num),
          salesUsd,
          itemSalesUsd: round2(n(o.item_sales_usd as Num)),
          feesUsd: round2(n(o.fees_usd as Num)),
          feeBaseUsd: round2(n(o.fee_base_usd as Num)),
          feeOrders: n(o.fee_orders as Num),
          profitUsd: round2(n(o.profit_usd as Num)),
          profitOrders: n(o.profit_orders as Num),
          refundsUsd: round2(n(o.refunds_usd as Num)),
          avgOrderUsd:
            orders - n(o.cancelled as Num) > 0
              ? round2(salesUsd / (orders - n(o.cancelled as Num)))
              : null,
          lastOrderAt: (o.last_order_at as Date | null) ?? null,
          sync: {
            status: (s.last_sync_status as string | null) ?? null,
            lastSyncAt: (s.last_sync_at as Date | null) ?? null,
            listingsSyncedTo: (s.listings_synced_to as Date | null) ?? null,
            ordersSyncedTo: (s.orders_synced_to as Date | null) ?? null,
            baselineAt: (s.baseline_at as Date | null) ?? null,
            error: (s.last_sync_error as string | null) ?? null,
            connected: Boolean(s.store_id),
          },
        };
      })
      .sort(
        (a, b) =>
          b.salesUsd - a.salesUsd || b.activeListings - a.activeListings,
      );

    const visible = scope
      ? accounts.filter(
          (a) => a.key === accountKey(scope.sellerId, scope.marketplace),
        )
      : accounts;
    const sum = (f: (a: (typeof accounts)[number]) => number) =>
      round2(visible.reduce((t, a) => t + f(a), 0));
    const totals = {
      accounts: visible.length,
      activeListings: sum((a) => a.activeListings),
      endedListings: sum((a) => a.endedListings),
      activeValueUsd: sum((a) => a.activeValueUsd),
      soldUnits: sum((a) => a.soldUnits),
      orders: sum((a) => a.orders),
      cancelled: sum((a) => a.cancelled),
      returns: sum((a) => a.returns),
      awaitingShipment: sum((a) => a.awaitingShipment),
      salesUsd: sum((a) => a.salesUsd),
      itemSalesUsd: sum((a) => a.itemSalesUsd),
      feesUsd: sum((a) => a.feesUsd),
      feeBaseUsd: sum((a) => a.feeBaseUsd),
      feeOrders: sum((a) => a.feeOrders),
      profitUsd: sum((a) => a.profitUsd),
      profitOrders: sum((a) => a.profitOrders),
      refundsUsd: sum((a) => a.refundsUsd),
      avgOrderUsd: null as number | null,
      sellThrough: null as number | null,
      feeRate: null as number | null,
    };
    const placed = totals.orders - totals.cancelled;
    totals.avgOrderUsd = placed > 0 ? round2(totals.salesUsd / placed) : null;
    totals.sellThrough =
      totals.activeListings + totals.soldUnits
        ? round2(
            (totals.soldUnits / (totals.activeListings + totals.soldUnits)) *
              100,
          )
        : null;
    totals.feeRate = totals.feeBaseUsd
      ? round2((totals.feesUsd / totals.feeBaseUsd) * 100)
      : null;

    /* ── Price bands and listing age ── */
    const bands = PRICE_BANDS.map(([, , label]) => ({
      label,
      active: 0,
      sold: 0,
    }));
    for (const r of bandRows as Array<{ kind: string; p: Num; units: Num }>) {
      const p = n(r.p);
      const i = PRICE_BANDS.findIndex(
        ([lo, hi]) => p >= lo && (hi === null || p < hi),
      );
      if (i < 0) continue;
      if (r.kind === 'active') bands[i].active += 1;
      else bands[i].sold += n(r.units);
    }
    const ages = AGE_BUCKETS.map(([, , label]) => ({
      label,
      active: 0,
      lowViews: 0,
      watched: 0,
    }));
    for (const r of ageRows as Array<{
      age: Num;
      low_views: boolean;
      watched: boolean;
    }>) {
      const a = n(r.age);
      const i = AGE_BUCKETS.findIndex(
        ([lo, hi]) => a >= lo && (hi === null || a < hi),
      );
      if (i < 0) continue;
      ages[i].active += 1;
      if (r.low_views) ages[i].lowViews += 1;
      if (r.watched) ages[i].watched += 1;
    }

    const q = ((qualityRows as Acc[])[0] ?? {}) as Record<string, Num>;
    const buyers = ((buyerRows as Acc[])[0] ?? {}) as Record<string, Num>;
    const sources: Record<string, Record<string, number>> = {
      listings: {},
      orders: {},
    };
    let earliestOrderAt: string | null = null;
    for (const r of sourceRows as Array<{
      t: string;
      source: string | null;
      c: Num;
    }>) {
      if (r.t === 'earliest_order') {
        earliestOrderAt = r.c ? new Date(n(r.c) * 1000).toISOString() : null;
      } else {
        sources[r.t][r.source ?? 'unknown'] = n(r.c);
      }
    }

    const lastSync =
      (sellerRows as Acc[])
        .map((s) => s.last_sync_at as Date | null)
        .filter(Boolean)
        .sort(
          (a, b) =>
            new Date(b as Date).getTime() - new Date(a as Date).getTime(),
        )[0] ?? null;

    return {
      generatedAt: now.toISOString(),
      period: { days, from: days ? from.toISOString() : null, bucket },
      account: scope ? accountKey(scope.sellerId, scope.marketplace) : 'all',
      fx: { perUsd: fx.perUsd, fromEnv: fx.fromEnv },
      sync: {
        lastSyncAt: lastSync,
        cron: process.env.FASHION_INSIGHTS_SYNC_CRON ?? '20 * * * *',
        disabled: ['1', 'true'].includes(
          process.env.FASHION_INSIGHTS_SYNC_DISABLED ?? '',
        ),
      },
      totals,
      accounts,
      trend: fillTrendGaps(
        (trendRows as Acc[]).map((r) => ({
          bucket: new Date(r.bucket as string).toISOString(),
          orders: n(r.orders as Num),
          units: n(r.units as Num),
          salesUsd: round2(n(r.sales_usd as Num)),
          profitUsd: round2(n(r.profit_usd as Num)),
        })),
        bucket,
        days ? from : null,
        now,
      ),
      dimensions: {
        brands,
        productTypes,
        departments,
        categories,
        conditions,
        sizes,
        colors,
      },
      priceBands: bands,
      listingAge: ages,
      stockLocations: (locationRows as Acc[]).map((r) => ({
        country: String(r.country),
        active: n(r.active as Num),
      })),
      quality: {
        active: n(q.active),
        missingBrand: n(q.no_brand),
        missingSize: n(q.no_size),
        missingColor: n(q.no_color),
        missingDepartment: n(q.no_department),
        missingType: n(q.no_type),
        missingSku: n(q.no_sku),
        fewPhotos: n(q.few_photos),
        lowViews: n(q.low_views),
        staleChecked: n(q.stale),
        avgSpecifics:
          q.avg_specifics === null ? null : round2(n(q.avg_specifics)),
        avgPhotos: q.avg_photos === null ? null : round2(n(q.avg_photos)),
      },
      orderStatuses: (statusRows as Acc[]).map((r) => ({
        status: String(r.status),
        label: STATUS_LABELS[String(r.status)] ?? String(r.status),
        orders: n(r.orders as Num),
        salesUsd: round2(n(r.sales_usd as Num)),
      })),
      shipTo: {
        states: (stateRows as Acc[]).map((r) => ({
          state: String(r.state),
          country: r.country as string | null,
          orders: n(r.orders as Num),
        })),
        countries: (countryRows as Acc[]).map((r) => ({
          country: String(r.country),
          orders: n(r.orders as Num),
        })),
      },
      buyers: { buyers: n(buyers.buyers), repeat: n(buyers.repeat) },
      recentSales: (recentRows as Acc[]).map((r) => ({
        orderedAt: r.ordered_at as Date,
        account: accountKey(String(r.seller_id), String(r.marketplace)),
        orderId: String(r.order_id),
        itemId: (r.item_id as string | null) ?? null,
        title: (r.title as string | null) ?? null,
        sku: (r.sku as string | null) ?? null,
        brand: (r.brand as string | null) ?? null,
        amount: round2(n(r.line_total as Num)),
        currency: String(r.currency),
        profit: r.profit === null ? null : round2(n(r.profit as Num)),
        fee: r.fee === null ? null : round2(n(r.fee as Num)),
        status: String(r.status),
        statusLabel: STATUS_LABELS[String(r.status)] ?? String(r.status),
        returnStatus: (r.return_status as string | null) ?? null,
        source: String(r.source),
        url: (r.url as string | null) ?? null,
      })),
      data: {
        listings: sources.listings,
        orders: sources.orders,
        earliestOrderAt,
      },
      imports: (importRows as Acc[]).map((r) => ({
        id: String(r.id),
        fileName: String(r.file_name),
        kind: r.kind as string | null,
        sellers: (r.seller_ids as string | null) ?? null,
        marketplaces: (r.marketplaces as string | null) ?? null,
        rows: n(r.row_count as Num),
        skipped: n(r.skipped_count as Num),
        ended: n(r.ended_count as Num),
        exportedAt: r.exported_at as Date | null,
        status: String(r.status),
        error: (r.error as string | null) ?? null,
        startedAt: r.started_at as Date,
        finishedAt: r.finished_at as Date | null,
      })),
    };
  }
}
