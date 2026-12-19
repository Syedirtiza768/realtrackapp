import {
  fromBasePrice,
  isPrimaryMarketplace,
  marketplaceMultiplier,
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
});
