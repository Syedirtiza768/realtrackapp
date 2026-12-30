import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { DashboardCache } from './entities/dashboard-cache.entity.js';
import {
  CHANNEL_ORDER_STATUS_LABELS,
  OPEN_CHANNEL_STATUSES,
  UNTRACKED_CHANNEL_STATUS,
} from '../orders/order-channel-status.util.js';
import {
  normalizeVerticalConfig,
  VERTICAL_PROFILES,
} from '../verticals/vertical.config.js';
import type { ProductVertical } from '../verticals/vertical.types.js';
import {
  LISTING_SITE_SQL,
  LISTINGS_STALE_AFTER_MS,
  addMoney,
  buildFxTable,
  connectionState,
  mergeMoney,
  overviewPeriod,
  round2,
  siteLabel,
  toUsd,
  type FxTable,
  type MoneyByCurrency,
} from './all-verticals-overview.util.js';

export const LISTINGS_SNAPSHOT_KEY = 'all-verticals:listings';
/** A snapshot older than this is recomputed in the background on the next read. */
const SNAPSHOT_REFRESH_AFTER_MS = 2 * 60 * 60_000;

/** One row of the hourly listing snapshot: a store's active listings on one site in one currency. */
export type ListingSnapshotRow = {
  storeId: string;
  site: string;
  currency: string;
  listings: number;
  units: number;
  value: number;
  lastSyncedAt: string | null;
};

export type ListingSnapshot = {
  computedAt: string;
  durationMs: number;
  rows: ListingSnapshotRow[];
};

type StoreRow = {
  id: string;
  store_name: string;
  channel: string;
  status: string;
  vertical_config: unknown;
  account_status: string | null;
  account_name: string | null;
};

type OrderAggRow = {
  store_id: string | null;
  channel_status: string;
  currency: string;
  orders: number;
  prev_orders: number;
  units: number;
  revenue: string | null;
  prev_revenue: string | null;
};

type StoreOrderStateRow = {
  store_id: string | null;
  awaiting_shipment: number;
  last_order_at: Date | null;
};

const REVENUE_EXCLUDED = new Set(['cancelled', 'refunded']);

/**
 * All verticals overview: every non-archived store across Automotive, Fashion
 * and Business & Industrial, with active listings per eBay site, listed value,
 * warehouse stock, orders and their eBay status.
 *
 * Makes no eBay calls. Listing figures come from an hourly snapshot of the
 * published-listings mirror (the aggregation reads ~1.5M rows), cached in
 * dashboard_metrics_cache; order figures are read live (a few thousand rows).
 */
@Injectable()
export class AllVerticalsOverviewService {
  private readonly logger = new Logger(AllVerticalsOverviewService.name);
  private snapshotInFlight: Promise<ListingSnapshot> | null = null;

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    @InjectRepository(DashboardCache)
    private readonly cacheRepo: Repository<DashboardCache>,
  ) {}

  /** Recompute the listing snapshot (hourly job); concurrent callers share one run. */
  computeListingSnapshot(): Promise<ListingSnapshot> {
    if (!this.snapshotInFlight) {
      this.snapshotInFlight = this.runListingSnapshot().finally(() => {
        this.snapshotInFlight = null;
      });
    }
    return this.snapshotInFlight;
  }

  private async runListingSnapshot(): Promise<ListingSnapshot> {
    const started = Date.now();
    const runner = this.db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction('READ COMMITTED');
      // The aggregation takes ~2 s on production, more from a cold disk; give it
      // room without touching the session default (pooled connections).
      await runner.query(`SET LOCAL statement_timeout = '600s'`);
      // Listings are grouped by the start of their URL ("https://host") first, so
      // the host pattern and the site rules run on ~50 groups. On every one of
      // the 730,000 listings they took about 55 s.
      const ebayRows = (await runner.query(
        `SELECT store_id AS "storeId", ${LISTING_SITE_SQL} AS site, currency,
                SUM(listings)::int AS listings,
                COALESCE(SUM(units), 0)::bigint AS units,
                COALESCE(SUM(value), 0)::numeric(16,2) AS value,
                MAX(last_synced_at) AS "lastSyncedAt"
           FROM (
             SELECT store_id,
                    lower(substring(origin from '^https?://([^/:?#]+)')) AS host,
                    upper(COALESCE(NULLIF(currency, ''), 'USD')) AS currency,
                    marketplace_id, listings, units, value, last_synced_at
               FROM (
                 SELECT p.store_id,
                        split_part(p.listing_url, '/', 1) || '/' ||
                        split_part(p.listing_url, '/', 2) || '/' ||
                        split_part(p.listing_url, '/', 3) AS origin,
                        p.currency, p.marketplace_id,
                        COUNT(*) AS listings,
                        SUM(GREATEST(COALESCE(p.quantity_available, 0), 0)) AS units,
                        SUM(COALESCE(p.price, 0) *
                            GREATEST(COALESCE(p.quantity_available, 0), 0)) AS value,
                        MAX(p.last_synced_at) AS last_synced_at
                   FROM ebay_published_listings p
                  WHERE p.listing_status = 'active'
                    AND p.is_test_listing = false
                    AND p.store_id IS NOT NULL
                  GROUP BY 1, 2, 3, 4
               ) g
           ) l
          GROUP BY 1, 2, 3`,
      )) as Array<Record<string, unknown>>;
      // PartsBazar360 stores: listings linked through their channel connection.
      const pbRows = (await runner.query(
        `SELECT s.id AS "storeId", 'PARTSBAZAR360' AS site, 'USD' AS currency,
                COUNT(i.id)::int AS listings, 0::bigint AS units,
                0::numeric AS value, MAX(i.updated_at) AS "lastSyncedAt"
           FROM stores s
           JOIN listing_channel_instances i ON i.connection_id = s.connection_id
          WHERE s.channel = 'partsbazar360' AND s.status <> 'archived'
          GROUP BY s.id`,
      )) as Array<Record<string, unknown>>;
      await runner.commitTransaction();

      const rows = [...ebayRows, ...pbRows].map(
        (r): ListingSnapshotRow => ({
          storeId: String(r.storeId),
          site: String(r.site),
          currency: String(r.currency),
          listings: Number(r.listings) || 0,
          units: Number(r.units) || 0,
          value: round2(Number(r.value) || 0),
          lastSyncedAt: r.lastSyncedAt
            ? new Date(r.lastSyncedAt as string).toISOString()
            : null,
        }),
      );
      const snapshot: ListingSnapshot = {
        computedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
        rows,
      };
      await this.cacheRepo.save({
        metricKey: LISTINGS_SNAPSHOT_KEY,
        metricValue: snapshot as unknown as Record<string, unknown>,
      });
      this.logger.log(
        `All verticals listing snapshot: ${rows.length} row(s) in ${snapshot.durationMs} ms`,
      );
      return snapshot;
    } catch (err) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw err;
    } finally {
      await runner.release();
    }
  }

  private async readListingSnapshot(): Promise<{
    snapshot: ListingSnapshot | null;
    refreshing: boolean;
  }> {
    const row = await this.cacheRepo.findOne({
      where: { metricKey: LISTINGS_SNAPSHOT_KEY },
    });
    const snapshot = (row?.metricValue as unknown as ListingSnapshot) ?? null;
    const age = snapshot
      ? Date.now() - new Date(snapshot.computedAt).getTime()
      : Infinity;
    if (age > SNAPSHOT_REFRESH_AFTER_MS) {
      // Never block the page on the aggregation.
      this.computeListingSnapshot().catch((err: unknown) =>
        this.logger.warn(
          `All verticals listing snapshot failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      return { snapshot, refreshing: true };
    }
    return { snapshot, refreshing: this.snapshotInFlight !== null };
  }

  /**
   * The overview of one vertical (its own stores only), or of every vertical
   * when `vertical` is omitted.
   */
  async getOverview(options: {
    days?: number;
    vertical?: ProductVertical;
    canSeeCost: boolean;
  }) {
    const period = overviewPeriod(Number(options.days) || 30);
    const [{ snapshot, refreshing }, stores, orderRows, stateRows, stock] =
      await Promise.all([
        this.readListingSnapshot(),
        this.loadStores(),
        this.loadOrderAggregates(period.from, period.previousFrom),
        this.loadStoreOrderState(),
        this.loadStock(options.canSeeCost, options.vertical),
      ]);

    const currencies = new Set<string>();
    snapshot?.rows.forEach((r) => currencies.add(r.currency));
    orderRows.forEach((r) => currencies.add(r.currency));
    const fx = buildFxTable((k) => this.config.get<string>(k), currencies);

    return this.assemble({
      period,
      snapshot,
      refreshing,
      stores,
      orderRows,
      stateRows,
      stock,
      fx,
      vertical: options.vertical,
    });
  }

  /** Builds the response from loaded rows (separate so it can be unit tested). */
  assemble(input: {
    period: ReturnType<typeof overviewPeriod>;
    snapshot: ListingSnapshot | null;
    refreshing: boolean;
    stores: StoreRow[];
    orderRows: OrderAggRow[];
    stateRows: StoreOrderStateRow[];
    stock: Awaited<ReturnType<AllVerticalsOverviewService['loadStock']>>;
    fx: FxTable;
    /** Only this vertical's stores (and their listings and orders). */
    vertical?: ProductVertical;
  }) {
    const { period, snapshot, orderRows, stateRows, fx } = input;
    const stores = input.vertical
      ? input.stores.filter(
          (s) =>
            normalizeVerticalConfig(s.vertical_config).defaultVertical ===
            input.vertical,
        )
      : input.stores;
    const now = Date.now();
    const usd = (m: MoneyByCurrency) => toUsd(m, fx).usd;
    const missingFx = new Set<string>();
    const noteMissing = (m: MoneyByCurrency) =>
      toUsd(m, fx).missing.forEach((c) => missingFx.add(c));

    type StoreAcc = {
      activeListings: number;
      listedValue: MoneyByCurrency;
      sites: Map<string, number>;
      lastListingSyncAt: string | null;
      hasListingRows: boolean;
      orders: number;
      previousOrders: number;
      units: number;
      revenue: MoneyByCurrency;
      previousRevenue: MoneyByCurrency;
      statusCounts: Record<string, number>;
      awaitingShipment: number;
      lastOrderAt: string | null;
    };
    const blank = (): StoreAcc => ({
      activeListings: 0,
      listedValue: {},
      sites: new Map(),
      lastListingSyncAt: null,
      hasListingRows: false,
      orders: 0,
      previousOrders: 0,
      units: 0,
      revenue: {},
      previousRevenue: {},
      statusCounts: {},
      awaitingShipment: 0,
      lastOrderAt: null,
    });
    const acc = new Map<string, StoreAcc>();
    const get = (id: string) => {
      let a = acc.get(id);
      if (!a) acc.set(id, (a = blank()));
      return a;
    };

    // Marketplace (site) totals.
    const siteAcc = new Map<
      string,
      { listings: number; value: MoneyByCurrency; stores: Set<string> }
    >();
    const knownStoreIds = new Set(stores.map((s) => s.id));

    for (const r of snapshot?.rows ?? []) {
      if (!knownStoreIds.has(r.storeId)) continue; // archived or deleted store
      const a = get(r.storeId);
      a.hasListingRows = true;
      a.activeListings += r.listings;
      addMoney(a.listedValue, r.currency, r.value);
      a.sites.set(r.site, (a.sites.get(r.site) ?? 0) + r.listings);
      if (
        r.lastSyncedAt &&
        (!a.lastListingSyncAt || r.lastSyncedAt > a.lastListingSyncAt)
      )
        a.lastListingSyncAt = r.lastSyncedAt;
      let s = siteAcc.get(r.site);
      if (!s)
        siteAcc.set(
          r.site,
          (s = { listings: 0, value: {}, stores: new Set() }),
        );
      s.listings += r.listings;
      addMoney(s.value, r.currency, r.value);
      s.stores.add(r.storeId);
    }

    // Order status totals for the period.
    const statusAcc = new Map<
      string,
      { count: number; revenue: MoneyByCurrency }
    >();
    let unassignedOrders = 0;
    for (const r of orderRows) {
      const status = r.channel_status || UNTRACKED_CHANNEL_STATUS;
      if (r.store_id && knownStoreIds.has(r.store_id)) {
        const a = get(r.store_id);
        a.orders += r.orders;
        a.previousOrders += r.prev_orders;
        a.units += r.units;
        if (!REVENUE_EXCLUDED.has(status)) {
          addMoney(a.revenue, r.currency, Number(r.revenue) || 0);
          addMoney(a.previousRevenue, r.currency, Number(r.prev_revenue) || 0);
        }
        if (r.orders)
          a.statusCounts[status] = (a.statusCounts[status] ?? 0) + r.orders;
      } else {
        // Another vertical's store, or an order with no store.
        if (input.vertical) continue;
        unassignedOrders += r.orders;
      }
      if (r.orders) {
        let s = statusAcc.get(status);
        if (!s) statusAcc.set(status, (s = { count: 0, revenue: {} }));
        s.count += r.orders;
        addMoney(s.revenue, r.currency, Number(r.revenue) || 0);
      }
    }
    for (const r of stateRows) {
      if (!r.store_id || !knownStoreIds.has(r.store_id)) continue;
      const a = get(r.store_id);
      a.awaitingShipment = r.awaiting_shipment;
      a.lastOrderAt = r.last_order_at
        ? new Date(r.last_order_at).toISOString()
        : null;
    }

    const storeViews = stores.map((s) => {
      const a = acc.get(s.id) ?? blank();
      const config = normalizeVerticalConfig(s.vertical_config);
      const vertical: ProductVertical = config.defaultVertical;
      const connection = connectionState(s.channel, s.account_status);
      const lastSync = a.lastListingSyncAt;
      const listingsStale =
        s.channel === 'ebay' &&
        (!lastSync ||
          now - new Date(lastSync).getTime() > LISTINGS_STALE_AFTER_MS);
      noteMissing(a.listedValue);
      noteMissing(a.revenue);
      const revenueUsd = usd(a.revenue);
      const nonCancelledOrders =
        a.orders -
        (a.statusCounts.cancelled ?? 0) -
        (a.statusCounts.refunded ?? 0);
      return {
        storeId: s.id,
        storeName: s.store_name,
        channel: s.channel,
        storeStatus: s.status,
        vertical,
        verticalLabel: VERTICAL_PROFILES[vertical].label,
        connection,
        accountName: s.account_name,
        activeListings: a.activeListings,
        marketplaces: [...a.sites.entries()]
          .sort((x, y) => y[1] - x[1])
          .map(([site, listings]) => ({
            site,
            label: siteLabel(site),
            listings,
          })),
        listedValue: a.listedValue,
        listedValueUsd: usd(a.listedValue),
        lastListingSyncAt: lastSync,
        listingsStale,
        orders: a.orders,
        previousOrders: a.previousOrders,
        units: a.units,
        revenue: a.revenue,
        revenueUsd,
        previousRevenueUsd: usd(a.previousRevenue),
        avgOrderValueUsd:
          nonCancelledOrders > 0
            ? round2(revenueUsd / nonCancelledOrders)
            : null,
        statusCounts: a.statusCounts,
        awaitingShipment: a.awaitingShipment,
        lastOrderAt: a.lastOrderAt,
        needsAttention:
          connection === 'reconnect_required' ||
          connection === 'disabled' ||
          (connection === 'not_connected' && s.channel === 'ebay') ||
          listingsStale,
      };
    });
    storeViews.sort(
      (x, y) =>
        y.revenueUsd - x.revenueUsd ||
        y.activeListings - x.activeListings ||
        x.storeName.localeCompare(y.storeName),
    );

    const verticalIds = input.vertical
      ? [input.vertical]
      : (Object.keys(VERTICAL_PROFILES) as ProductVertical[]);
    const verticals = verticalIds.map((v) => {
      const list = storeViews.filter((s) => s.vertical === v);
      const listedValue = list.reduce<MoneyByCurrency>(
        (m, s) => mergeMoney(m, s.listedValue),
        {},
      );
      const revenue = list.reduce<MoneyByCurrency>(
        (m, s) => mergeMoney(m, s.revenue),
        {},
      );
      return {
        vertical: v,
        label: VERTICAL_PROFILES[v].label,
        stores: list.length,
        storesNeedingAttention: list.filter((s) => s.needsAttention).length,
        activeListings: list.reduce((n, s) => n + s.activeListings, 0),
        listedValue,
        listedValueUsd: usd(listedValue),
        orders: list.reduce((n, s) => n + s.orders, 0),
        previousOrders: list.reduce((n, s) => n + s.previousOrders, 0),
        revenue,
        revenueUsd: usd(revenue),
        previousRevenueUsd: round2(
          list.reduce((n, s) => n + s.previousRevenueUsd, 0),
        ),
        awaitingShipment: list.reduce((n, s) => n + s.awaitingShipment, 0),
      };
    });

    const totalListed = storeViews.reduce<MoneyByCurrency>(
      (m, s) => mergeMoney(m, s.listedValue),
      {},
    );
    const totalRevenue = storeViews.reduce<MoneyByCurrency>(
      (m, s) => mergeMoney(m, s.revenue),
      {},
    );

    const statusOrder = Object.keys(CHANNEL_ORDER_STATUS_LABELS);
    const orderStatuses = [...statusAcc.entries()]
      .map(([status, s]) => ({
        status,
        label:
          CHANNEL_ORDER_STATUS_LABELS[
            status as keyof typeof CHANNEL_ORDER_STATUS_LABELS
          ] ?? status,
        count: s.count,
        revenueUsd: usd(s.revenue),
        open: (OPEN_CHANNEL_STATUSES as readonly string[]).includes(status),
      }))
      .sort(
        (x, y) => statusOrder.indexOf(x.status) - statusOrder.indexOf(y.status),
      );

    const marketplaces = [...siteAcc.entries()]
      .map(([site, s]) => ({
        site,
        label: siteLabel(site),
        activeListings: s.listings,
        listedValue: s.value,
        listedValueUsd: usd(s.value),
        stores: s.stores.size,
      }))
      .sort((x, y) => y.activeListings - x.activeListings);

    return {
      generatedAt: new Date(now).toISOString(),
      vertical: input.vertical ?? null,
      verticalLabel: input.vertical
        ? VERTICAL_PROFILES[input.vertical].label
        : 'All verticals',
      period: {
        days: period.days,
        from: period.from.toISOString(),
        to: period.to.toISOString(),
        previousFrom: period.previousFrom.toISOString(),
      },
      listingsSnapshot: {
        computedAt: snapshot?.computedAt ?? null,
        refreshing: input.refreshing,
      },
      fx: {
        perUsd: fx.perUsd,
        fromEnv: fx.fromEnv,
        missing: [...missingFx].sort(),
      },
      totals: {
        stores: storeViews.length,
        storesNeedingAttention: storeViews.filter((s) => s.needsAttention)
          .length,
        activeListings: storeViews.reduce((n, s) => n + s.activeListings, 0),
        listedValue: totalListed,
        listedValueUsd: usd(totalListed),
        orders: storeViews.reduce((n, s) => n + s.orders, 0) + unassignedOrders,
        previousOrders: storeViews.reduce((n, s) => n + s.previousOrders, 0),
        units: storeViews.reduce((n, s) => n + s.units, 0),
        revenue: totalRevenue,
        revenueUsd: usd(totalRevenue),
        previousRevenueUsd: round2(
          storeViews.reduce((n, s) => n + s.previousRevenueUsd, 0),
        ),
        awaitingShipment: storeViews.reduce(
          (n, s) => n + s.awaitingShipment,
          0,
        ),
        ordersWithoutStore: unassignedOrders,
      },
      verticals,
      orderStatuses,
      marketplaces,
      stores: storeViews,
      stock: input.stock,
    };
  }

  private async loadStores(): Promise<StoreRow[]> {
    return (await this.db.query(
      `SELECT s.id, s.store_name, s.channel, s.status, s.vertical_config,
              a.connection_status AS account_status,
              a.account_display_name AS account_name
         FROM stores s
         LEFT JOIN LATERAL (
           SELECT ca.connection_status, ca.account_display_name
             FROM connected_ebay_accounts ca
            WHERE ca.primary_store_id = s.id
            ORDER BY (ca.connection_status = 'active') DESC, ca.updated_at DESC
            LIMIT 1
         ) a ON true
        WHERE s.status <> 'archived'
        ORDER BY s.store_name`,
    )) as StoreRow[];
  }

  private async loadOrderAggregates(
    from: Date,
    previousFrom: Date,
  ): Promise<OrderAggRow[]> {
    const rows = (await this.db.query(
      `SELECT o.store_id, COALESCE(o.channel_status, '${UNTRACKED_CHANNEL_STATUS}') AS channel_status,
              upper(COALESCE(NULLIF(o.currency, ''), 'USD')) AS currency,
              COUNT(*) FILTER (WHERE o.ordered_at >= $1)::int AS orders,
              COUNT(*) FILTER (WHERE o.ordered_at < $1)::int AS prev_orders,
              COALESCE(SUM(u.units) FILTER (WHERE o.ordered_at >= $1), 0)::int AS units,
              SUM(o.total_amount) FILTER (WHERE o.ordered_at >= $1) AS revenue,
              SUM(o.total_amount) FILTER (WHERE o.ordered_at < $1) AS prev_revenue
         FROM orders o
         LEFT JOIN LATERAL (
           SELECT SUM(oi.quantity)::int AS units FROM order_items oi WHERE oi.order_id = o.id
         ) u ON true
        WHERE o.ordered_at >= $2
        GROUP BY 1, 2, 3`,
      [from, previousFrom],
    )) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      store_id: (r.store_id as string) ?? null,
      channel_status: String(r.channel_status),
      currency: String(r.currency),
      orders: Number(r.orders) || 0,
      prev_orders: Number(r.prev_orders) || 0,
      units: Number(r.units) || 0,
      revenue: (r.revenue as string) ?? null,
      prev_revenue: (r.prev_revenue as string) ?? null,
    }));
  }

  /** Open orders (any age) and the latest order per store. */
  private async loadStoreOrderState(): Promise<StoreOrderStateRow[]> {
    const rows = (await this.db.query(
      `SELECT o.store_id,
              COUNT(*) FILTER (WHERE o.channel_status = ANY($1::varchar[]))::int AS awaiting_shipment,
              MAX(o.ordered_at) AS last_order_at
         FROM orders o
        GROUP BY o.store_id`,
      [[...OPEN_CHANNEL_STATUSES]],
    )) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      store_id: (r.store_id as string) ?? null,
      awaiting_shipment: Number(r.awaiting_shipment) || 0,
      last_order_at: (r.last_order_at as Date) ?? null,
    }));
  }

  /** Warehouse stock from the Stock module; value only for users who may see cost. */
  async loadStock(canSeeCost: boolean, vertical?: ProductVertical) {
    try {
      const [row] = (await this.db.query(
        `SELECT COUNT(DISTINCT sl.inventory_item_id) FILTER (WHERE sl.on_hand > 0)::int AS items,
                COALESCE(SUM(sl.on_hand) FILTER (WHERE sl.on_hand > 0), 0)::bigint AS units,
                COALESCE(SUM(sl.on_hand * i.unit_cost) FILTER (WHERE sl.on_hand > 0), 0)::numeric(16,2) AS value,
                COUNT(DISTINCT sl.inventory_item_id) FILTER (WHERE sl.on_hand > 0 AND i.unit_cost IS NULL)::int AS uncosted
           FROM stock_levels sl
           JOIN inventory_items i ON i.id = sl.inventory_item_id
          WHERE ($1::varchar IS NULL OR i.vertical = $1)`,
        [vertical ?? null],
      )) as Array<Record<string, unknown>>;
      return {
        available: true,
        itemsOnHand: Number(row?.items) || 0,
        unitsOnHand: Number(row?.units) || 0,
        valueAtCost: canSeeCost ? round2(Number(row?.value) || 0) : null,
        uncostedItems: Number(row?.uncosted) || 0,
        canSeeCost,
      };
    } catch {
      return {
        available: false,
        itemsOnHand: 0,
        unitsOnHand: 0,
        valueAtCost: null,
        uncostedItems: 0,
        canSeeCost,
      };
    }
  }
}
