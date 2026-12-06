import {
  buildProfitability,
  buildSkuSummary,
  buildStoreViews,
} from './fashion-insights.service';

describe('buildProfitability', () => {
  const row = (o: Record<string, number | string>) => ({
    seller_id: 'shop',
    marketplace: 'US',
    orders: 0,
    sales_usd: 0,
    fees_usd: 0,
    fee_base_usd: 0,
    no_fee_sales_usd: 0,
    profit_usd: 0,
    profit_base_usd: 0,
    profit_orders: 0,
    no_profit_sales_usd: 0,
    no_profit_orders: 0,
    loss_orders: 0,
    loss_usd: 0,
    refunded_orders: 0,
    refunded_usd: 0,
    ...o,
  });

  it('estimates fees and profit for live orders from the store’s own recorded rates', () => {
    const p = buildProfitability(
      [
        row({
          orders: 3,
          sales_usd: 300,
          fees_usd: 30,
          fee_base_usd: 200,
          no_fee_sales_usd: 100,
          profit_usd: 100,
          profit_base_usd: 200,
          profit_orders: 2,
          no_profit_sales_usd: 100,
          no_profit_orders: 1,
        }),
      ],
      [],
    );
    const a = p.accounts[0];
    expect(a.estFeesUsd).toBe(15); // 15% of the 100 without a fee
    expect(a.estProfitUsd).toBe(50); // 50% margin on the 100 without a profit
    expect(a.profitUsd).toBe(150);
    expect(a.margin).toBe(50);
    expect(a.otherCostsUsd).toBe(105); // 300 - 30 - 15 - 150
    expect(p.totals.profitUsd).toBe(150);
    expect(p.totals.feeRate).toBe(15);
  });

  it('falls back to the all-store margin for a store with no recorded profit', () => {
    const p = buildProfitability(
      [
        row({
          seller_id: 'a',
          orders: 1,
          sales_usd: 100,
          profit_usd: 40,
          profit_base_usd: 100,
          profit_orders: 1,
        }),
        row({
          seller_id: 'b',
          orders: 1,
          sales_usd: 50,
          no_profit_sales_usd: 50,
          no_profit_orders: 1,
        }),
      ],
      [],
    );
    expect(p.accounts.find((x) => x.key === 'b|US')?.estProfitUsd).toBe(20);
    expect(p.totals.margin).toBe(40);
  });

  it('reports no profit when nothing has a recorded figure', () => {
    const p = buildProfitability(
      [
        row({
          orders: 1,
          sales_usd: 80,
          no_profit_sales_usd: 80,
          no_profit_orders: 1,
        }),
      ],
      [],
    );
    expect(p.totals.profitUsd).toBeNull();
    expect(p.totals.margin).toBeNull();
  });
});

describe('buildSkuSummary', () => {
  it('collapses listings to SKUs and parses Postgres arrays', () => {
    const s = buildSkuSummary(
      {
        active_skus: 4,
        active_listings: 10,
        sold_skus: 1,
        one_store: 1,
        two_stores: 1,
        three_plus: 2,
      },
      [],
      [
        {
          sku: 'FA1-1',
          units: 1,
          last_sold: new Date(0),
          sold_accts: '{shop|US}',
          accts: ['other|US', 'shop|US'],
          listings: 2,
        },
      ],
    );
    expect(s.listingsPerSku).toBe(2.5);
    expect(s.sellThrough).toBe(20);
    expect(s.stillListed[0].soldOn).toEqual(['shop|US']);
    expect(s.stillListed[0].listedOn).toEqual(['other|US', 'shop|US']);
  });
});

describe('buildStoreViews', () => {
  it('groups rows per store, keeps rank order and sorts locations', () => {
    const v = buildStoreViews({
      brands: [
        {
          seller_id: 'shop',
          marketplace: 'US',
          name: 'Nike',
          sold: 2,
          sales: 50,
          active: 9,
          rn: 2,
        },
        {
          seller_id: 'shop',
          marketplace: 'US',
          name: 'Lacoste',
          sold: 5,
          sales: 90,
          active: 3,
          rn: 1,
        },
      ],
      types: [],
      health: [
        {
          seller_id: 'shop',
          marketplace: 'US',
          in_stock: 10,
          out_of_stock: 1,
          avg_price_usd: null,
          median_age_days: 12.4,
        },
      ],
      locations: [
        { seller_id: 'shop', marketplace: 'US', country: 'US', active: 2 },
        { seller_id: 'shop', marketplace: 'US', country: 'AE', active: 8 },
      ],
      recent: [],
    });
    const s = v['shop|US'];
    expect(s.brands.map((b) => b.name)).toEqual(['Lacoste', 'Nike']);
    expect(s.locations[0].country).toBe('AE');
    expect(s.health?.medianAgeDays).toBe(12);
    expect(s.health?.avgPriceUsd).toBeNull();
  });
});
