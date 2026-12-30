import { AllVerticalsOverviewService } from './all-verticals-overview.service.js';
import {
  buildFxTable,
  overviewPeriod,
  toUsd,
} from './all-verticals-overview.util.js';

const DAY = 24 * 60 * 60_000;

function service() {
  return new AllVerticalsOverviewService(
    {} as never,
    { get: () => undefined } as never,
    {} as never,
  );
}

const stock = {
  available: true,
  itemsOnHand: 0,
  unitsOnHand: 0,
  valueAtCost: null,
  uncostedItems: 0,
  canSeeCost: false,
};

describe('all verticals overview helpers', () => {
  it('converts to approximate USD and reports currencies without a rate', () => {
    const fx = buildFxTable(
      (k) => (k === 'EBAY_FX_USD_GBP' ? '0.8' : undefined),
      ['GBP', 'XYZ'],
    );
    expect(fx.fromEnv).toEqual(['GBP']);
    expect(toUsd({ USD: 10, GBP: 8, XYZ: 5 }, fx)).toEqual({
      usd: 20,
      missing: ['XYZ'],
    });
  });

  it('falls back to 30 days for an unsupported period', () => {
    expect(overviewPeriod(12).days).toBe(30);
    const p = overviewPeriod(7, new Date('2026-12-05T00:00:00Z'));
    expect(p.from.toISOString()).toBe('2026-11-28T00:00:00.000Z');
    expect(p.previousFrom.toISOString()).toBe('2026-11-21T00:00:00.000Z');
  });
});

describe('AllVerticalsOverviewService.assemble', () => {
  const now = Date.now();
  const fresh = new Date(now - DAY).toISOString();
  const old = new Date(now - 20 * DAY).toISOString();
  const fx = buildFxTable(() => undefined, []);

  const result = service().assemble({
    period: overviewPeriod(30),
    refreshing: false,
    snapshot: {
      computedAt: new Date(now).toISOString(),
      durationMs: 1,
      rows: [
        {
          storeId: 'auto-1',
          site: 'EBAY_MOTORS_US',
          currency: 'USD',
          listings: 100,
          units: 120,
          value: 5000,
          lastSyncedAt: fresh,
        },
        {
          storeId: 'auto-1',
          site: 'EBAY_GB',
          currency: 'GBP',
          listings: 40,
          units: 40,
          value: 760,
          lastSyncedAt: fresh,
        },
        {
          storeId: 'fash-1',
          site: 'EBAY_US',
          currency: 'USD',
          listings: 10,
          units: 10,
          value: 300,
          lastSyncedAt: old,
        },
        {
          storeId: 'gone',
          site: 'EBAY_US',
          currency: 'USD',
          listings: 999,
          units: 999,
          value: 1,
          lastSyncedAt: fresh,
        },
      ],
    },
    stores: [
      {
        id: 'auto-1',
        store_name: 'Auto One',
        channel: 'ebay',
        status: 'active',
        vertical_config: null,
        account_status: 'active',
        account_name: 'auto',
      },
      {
        id: 'fash-1',
        store_name: 'Fashion One',
        channel: 'ebay',
        status: 'active',
        vertical_config: {
          enabledVerticals: ['fashion'],
          defaultVertical: 'fashion',
        },
        account_status: 'reconnect_required',
        account_name: 'fash',
      },
      {
        id: 'bi-1',
        store_name: 'B&I One',
        channel: 'ebay',
        status: 'active',
        vertical_config: {
          enabledVerticals: ['business_industrial'],
          defaultVertical: 'business_industrial',
        },
        account_status: null,
        account_name: null,
      },
    ],
    orderRows: [
      {
        store_id: 'auto-1',
        channel_status: 'shipped',
        currency: 'USD',
        orders: 3,
        prev_orders: 1,
        units: 4,
        revenue: '300',
        prev_revenue: '100',
      },
      {
        store_id: 'auto-1',
        channel_status: 'cancelled',
        currency: 'USD',
        orders: 1,
        prev_orders: 0,
        units: 1,
        revenue: '50',
        prev_revenue: null,
      },
      {
        store_id: 'auto-1',
        channel_status: 'awaiting_shipment',
        currency: 'GBP',
        orders: 1,
        prev_orders: 0,
        units: 1,
        revenue: '76',
        prev_revenue: null,
      },
      {
        store_id: 'fash-1',
        channel_status: 'not_tracked',
        currency: 'USD',
        orders: 2,
        prev_orders: 2,
        units: 2,
        revenue: '40',
        prev_revenue: '60',
      },
    ],
    stateRows: [
      {
        store_id: 'auto-1',
        awaiting_shipment: 1,
        last_order_at: new Date(now),
      },
    ],
    stock,
    fx,
  });

  it('totals listings and listed value across stores, leaving out unknown stores', () => {
    expect(result.totals.activeListings).toBe(150);
    expect(result.totals.listedValue).toEqual({ USD: 5300, GBP: 760 });
    expect(result.totals.listedValueUsd).toBe(6300);
  });

  it('splits active listings by eBay site', () => {
    expect(result.marketplaces.map((m) => [m.site, m.activeListings])).toEqual([
      ['EBAY_MOTORS_US', 100],
      ['EBAY_GB', 40],
      ['EBAY_US', 10],
    ]);
  });

  it('counts every order but leaves cancelled ones out of revenue', () => {
    const auto = result.stores.find((s) => s.storeId === 'auto-1')!;
    expect(auto.orders).toBe(5);
    expect(auto.revenue).toEqual({ USD: 300, GBP: 76 });
    expect(auto.revenueUsd).toBe(400);
    expect(auto.avgOrderValueUsd).toBe(100);
    expect(auto.awaitingShipment).toBe(1);
  });

  it('groups stores by vertical', () => {
    const byVertical = Object.fromEntries(
      result.verticals.map((v) => [v.vertical, v.stores]),
    );
    expect(byVertical).toEqual({
      automotive: 1,
      business_industrial: 1,
      fashion: 1,
    });
  });

  it('flags stale listings and disconnected accounts', () => {
    const fash = result.stores.find((s) => s.storeId === 'fash-1')!;
    const bi = result.stores.find((s) => s.storeId === 'bi-1')!;
    expect(fash.listingsStale).toBe(true);
    expect(fash.connection).toBe('reconnect_required');
    expect(bi.connection).toBe('not_connected');
    expect(result.totals.storesNeedingAttention).toBe(2);
  });

  it('lists order statuses in a fixed order with labels', () => {
    expect(result.orderStatuses.map((s) => [s.status, s.count])).toEqual([
      ['awaiting_shipment', 1],
      ['shipped', 3],
      ['cancelled', 1],
      ['not_tracked', 2],
    ]);
    expect(result.orderStatuses[0].open).toBe(true);
  });

  it('shows only one vertical when asked', () => {
    const scoped = service().assemble({
      period: overviewPeriod(30),
      refreshing: false,
      snapshot: null,
      stores: [
        {
          id: 'auto-1',
          store_name: 'Auto One',
          channel: 'ebay',
          status: 'active',
          vertical_config: null,
          account_status: 'active',
          account_name: null,
        },
        {
          id: 'fash-1',
          store_name: 'Fashion One',
          channel: 'ebay',
          status: 'active',
          vertical_config: {
            enabledVerticals: ['fashion'],
            defaultVertical: 'fashion',
          },
          account_status: 'active',
          account_name: null,
        },
      ],
      orderRows: [
        {
          store_id: 'auto-1',
          channel_status: 'shipped',
          currency: 'USD',
          orders: 3,
          prev_orders: 0,
          units: 3,
          revenue: '30',
          prev_revenue: null,
        },
        {
          store_id: 'fash-1',
          channel_status: 'shipped',
          currency: 'USD',
          orders: 2,
          prev_orders: 0,
          units: 2,
          revenue: '20',
          prev_revenue: null,
        },
        {
          store_id: null,
          channel_status: 'shipped',
          currency: 'USD',
          orders: 9,
          prev_orders: 0,
          units: 9,
          revenue: '90',
          prev_revenue: null,
        },
      ],
      stateRows: [],
      stock,
      fx: buildFxTable(() => undefined, []),
      vertical: 'fashion',
    });
    expect(scoped.stores.map((s) => s.storeId)).toEqual(['fash-1']);
    expect(scoped.totals.orders).toBe(2);
    expect(scoped.verticals.map((v) => v.vertical)).toEqual(['fashion']);
    expect(scoped.verticalLabel).toBe('Fashion');
  });
});

describe('AllVerticalsOverviewService.computeListingSnapshot', () => {
  it('groups listings by URL start before working out the site', async () => {
    const sql: string[] = [];
    const runner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn((text: string) => {
        sql.push(text);
        return Promise.resolve(
          text.includes('ebay_published_listings')
            ? [
                {
                  storeId: 's1',
                  site: 'EBAY_GB',
                  currency: 'GBP',
                  listings: 2,
                  units: '3',
                  value: '10.50',
                  lastSyncedAt: '2026-12-30T00:00:00.000Z',
                },
              ]
            : [],
        );
      }),
    };
    const save = jest.fn();
    const snapshot = await new AllVerticalsOverviewService(
      { createQueryRunner: () => runner } as never,
      {} as never,
      { save } as never,
    ).computeListingSnapshot();

    expect(snapshot.rows).toEqual([
      {
        storeId: 's1',
        site: 'EBAY_GB',
        currency: 'GBP',
        listings: 2,
        units: 3,
        value: 10.5,
        lastSyncedAt: '2026-12-30T00:00:00.000Z',
      },
    ]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(runner.release).toHaveBeenCalledTimes(1);
    // The host pattern on every listing row is what took about 55 s.
    const listings = sql.find((q) => q.includes('ebay_published_listings'))!;
    const perRow = listings.slice(listings.lastIndexOf('SELECT p.store_id'));
    expect(perRow).toContain('split_part(p.listing_url');
    expect(perRow).toContain('GROUP BY 1, 2, 3, 4');
    expect(perRow).not.toMatch(/substring|LIKE/);
  });
});
