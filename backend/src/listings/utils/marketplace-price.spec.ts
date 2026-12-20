import {
  convertMarketplacePrice,
  fromBasePrice,
  isPrimaryMarketplace,
  marketplaceKeyForEbay,
  marketplaceMultiplier,
  marketplacePriceFields,
  normaliseMarketplace,
  toBasePrice,
} from './marketplace-price';

describe('marketplace price conversion', () => {
  it('treats a row without a marketplace as the US version', () => {
    expect(normaliseMarketplace(null)).toBe('US');
    expect(normaliseMarketplace(' ebay_au ')).toBe('AU');
    expect(isPrimaryMarketplace(null)).toBe(true);
    expect(isPrimaryMarketplace('US')).toBe(true);
    expect(isPrimaryMarketplace('DE')).toBe(false);
  });

  it('uses the Seller Hub template rates', () => {
    expect(marketplaceMultiplier('AU')).toBe(1.55);
    expect(marketplaceMultiplier('DE')).toBe(0.92);
    expect(marketplaceMultiplier('UK')).toBeNull();
  });

  it('converts a US price to each marketplace currency', () => {
    expect(fromBasePrice(100, 'US')).toBe(100);
    expect(fromBasePrice(100, 'AU')).toBe(155);
    expect(fromBasePrice(19.99, 'DE')).toBe(18.39);
    expect(fromBasePrice(100, 'UK')).toBeNull();
  });

  it('converts a marketplace price back to the US base', () => {
    expect(toBasePrice(155, 'AU')).toBe(100);
    expect(toBasePrice(92, 'DE')).toBe(100);
    expect(toBasePrice(42.5, null)).toBe(42.5);
    expect(toBasePrice(null, 'AU')).toBeNull();
    expect(toBasePrice(10, 'UK')).toBeNull();
  });

  it('round-trips an AU price to the cent', () => {
    for (const aud of [99.99, 12.34, 1550, 0.99]) {
      expect(fromBasePrice(toBasePrice(aud, 'AU'), 'AU')).toBeCloseTo(aud, 1);
    }
  });

  it('converts the US price when a marketplace version is created from it', () => {
    expect(marketplacePriceFields('100', 100, 'AU')).toEqual({
      startPrice: '155',
      startPriceNum: 155,
    });
    // TypeORM returns numeric columns as strings
    expect(marketplacePriceFields('19.99', '19.99', 'DE')).toEqual({
      startPrice: '18.39',
      startPriceNum: 18.39,
    });
    expect(marketplacePriceFields('59.99', null, 'AU').startPriceNum).toBe(92.98);
    expect(marketplacePriceFields('59.99', '59.99', 'US')).toEqual({
      startPrice: '59.99',
      startPriceNum: 59.99,
    });
    expect(marketplacePriceFields(null, null, 'AU')).toEqual({
      startPrice: null,
      startPriceNum: null,
    });
    expect(marketplacePriceFields('100', 100, 'UK')).toEqual({
      startPrice: null,
      startPriceNum: null,
    });
  });

  it('maps eBay marketplace ids to listing-row keys', () => {
    expect(marketplaceKeyForEbay('EBAY_MOTORS_US')).toBe('US');
    expect(marketplaceKeyForEbay('EBAY_US')).toBe('US');
    expect(marketplaceKeyForEbay('EBAY_AU')).toBe('AU');
    expect(marketplaceKeyForEbay('EBAY_DE')).toBe('DE');
    expect(marketplaceKeyForEbay('EBAY_GB')).toBe('GB');
  });

  it('restates a price between marketplaces through the US-dollar base', () => {
    expect(convertMarketplacePrice(100, 'US', 'AU')).toBe(155);
    expect(convertMarketplacePrice(155, 'AU', 'US')).toBe(100);
    expect(convertMarketplacePrice(155, 'AU', 'DE')).toBe(92);
    expect(convertMarketplacePrice(100, 'US', 'GB')).toBeNull();
  });
});
