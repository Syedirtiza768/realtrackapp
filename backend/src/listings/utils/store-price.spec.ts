import {
  applyStorePriceRule,
  pimPriceForStore,
  type StorePriceRule,
} from './store-price.js';

const rule = (over: Partial<StorePriceRule>): StorePriceRule => ({
  percent: 0,
  amount: 0,
  rounding: 'none',
  minimum: null,
  ...over,
});

describe('applyStorePriceRule', () => {
  it('leaves the price alone without a rule', () => {
    expect(applyStorePriceRule(93.99, null)).toBe(93.99);
    expect(applyStorePriceRule(93.99, rule({}))).toBe(93.99);
  });

  it('adds the percentage first, then the amount', () => {
    expect(applyStorePriceRule(100, rule({ percent: 10, amount: 5 }))).toBe(
      115,
    );
    expect(applyStorePriceRule(100, rule({ percent: -10, amount: -5 }))).toBe(
      85,
    );
    expect(applyStorePriceRule(93.99, rule({ percent: 7.5 }))).toBe(101.04);
  });

  it('rounds up, and keeps a price that already has the ending', () => {
    expect(applyStorePriceRule(120.3, rule({ rounding: '0.99' }))).toBe(120.99);
    expect(applyStorePriceRule(120.99, rule({ rounding: '0.99' }))).toBe(
      120.99,
    );
    expect(applyStorePriceRule(120.97, rule({ rounding: '0.95' }))).toBe(
      121.95,
    );
    expect(applyStorePriceRule(120.01, rule({ rounding: 'whole' }))).toBe(121);
    expect(applyStorePriceRule(120, rule({ rounding: 'whole' }))).toBe(120);
  });

  it('never goes below the minimum or below zero', () => {
    expect(applyStorePriceRule(10, rule({ percent: -50, minimum: 9.5 }))).toBe(
      9.5,
    );
    expect(applyStorePriceRule(10, rule({ amount: -50 }))).toBe(0);
  });
});

describe('pimPriceForStore', () => {
  const price = (over: Partial<Parameters<typeof pimPriceForStore>[0]>) =>
    pimPriceForStore({
      rowPrice: null,
      rowMarketplace: null,
      basePrice: 100,
      marketplaceId: 'EBAY_MOTORS_US',
      currency: 'USD',
      ...over,
    });

  it('uses the base price for US stores and the fixed rates for AU and DE', () => {
    expect(price({})).toBe(100);
    expect(price({ marketplaceId: 'EBAY_AU', currency: 'AUD' })).toBe(155);
    expect(price({ marketplaceId: 'EBAY_DE', currency: 'EUR' })).toBe(92);
  });

  it('takes the marketplace row as it is when its currency already matches', () => {
    expect(
      price({
        rowPrice: 170,
        rowMarketplace: 'AU',
        marketplaceId: 'EBAY_AU',
        currency: 'AUD',
      }),
    ).toBe(170);
    expect(
      price({
        rowPrice: 155,
        rowMarketplace: 'AU',
        marketplaceId: 'EBAY_MOTORS_US',
      }),
    ).toBe(100);
  });

  it('converts to pounds at the configured rate, and gives nothing without one', () => {
    const before = process.env.EBAY_FX_USD_GBP;
    try {
      process.env.EBAY_FX_USD_GBP = '0.79';
      expect(price({ marketplaceId: 'EBAY_GB', currency: 'GBP' })).toBe(79);
      delete process.env.EBAY_FX_USD_GBP;
      expect(price({ marketplaceId: 'EBAY_GB', currency: 'GBP' })).toBeNull();
    } finally {
      if (before === undefined) delete process.env.EBAY_FX_USD_GBP;
      else process.env.EBAY_FX_USD_GBP = before;
    }
  });

  it('gives nothing when there is no usable price', () => {
    expect(price({ basePrice: null })).toBeNull();
    expect(price({ basePrice: 0 })).toBeNull();
    expect(price({ rowPrice: 50, rowMarketplace: 'IT' })).toBeNull();
  });
});
