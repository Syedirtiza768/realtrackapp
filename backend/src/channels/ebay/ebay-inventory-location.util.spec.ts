import {
  buildDefaultInventoryLocationPayload,
  pickPreferredInventoryLocationKey,
  resolveInventoryLocationAddress,
  resolvePreferredMerchantLocationKey,
  DEFAULT_MERCHANT_LOCATION_KEY,
  correctUaeCityCountry,
  resolveTradingItemLocation,
} from './ebay-inventory-location.util.js';

function mockConfig(values: Record<string, string> = {}): {
  get: (key: string, fallback?: string) => string;
} {
  return {
    get: (key: string, fallback = '') => values[key] ?? fallback,
  };
}

describe('ebay-inventory-location.util', () => {
  it('uses store locationKey when set', () => {
    const key = resolvePreferredMerchantLocationKey(mockConfig() as never, {
      locationKey: 'warehouse-1',
      config: {},
    });
    expect(key).toBe('warehouse-1');
  });

  it('falls back to AE_Dubai merchant location key', () => {
    const key = resolvePreferredMerchantLocationKey(mockConfig() as never, {
      locationKey: null,
      config: {},
    });
    expect(key).toBe(DEFAULT_MERCHANT_LOCATION_KEY);
    expect(key).toBe('AE_Dubai');
  });

  it('builds Dubai warehouse payload with env overrides', () => {
    const config = mockConfig({
      EBAY_DEFAULT_INVENTORY_CITY: 'Abu Dhabi',
      EBAY_DEFAULT_INVENTORY_COUNTRY: 'AE',
    });
    const payload = buildDefaultInventoryLocationPayload(config as never, {
      storeName: 'Test Store',
      config: {},
    });
    expect(payload.locationTypes).toEqual(['WAREHOUSE']);
    expect(payload.merchantLocationStatus).toBe('ENABLED');
    expect(payload.location.address.city).toBe('Abu Dhabi');
    expect(payload.location.address.country).toBe('AE');
    expect(payload.name).toBe('Test Store - Dubai');
  });

  it('defaults ship-from address to Dubai AE', () => {
    const address = resolveInventoryLocationAddress(mockConfig() as never, {
      storeName: 'Shop',
      config: {},
    });
    expect(address.city).toBe('Dubai');
    expect(address.country).toBe('AE');
    expect(address.postalCode).toBeUndefined();
    expect(address.stateOrProvince).toBeUndefined();
  });

  it('never emits US state/ZIP when country is AE even if env sets them', () => {
    const address = resolveInventoryLocationAddress(
      mockConfig({
        EBAY_DEFAULT_INVENTORY_STATE: 'TX',
        EBAY_DEFAULT_INVENTORY_POSTAL_CODE: '77001',
        EBAY_DEFAULT_INVENTORY_COUNTRY: 'AE',
      }) as never,
      { storeName: 'Shop', config: {} },
    );
    expect(address.country).toBe('AE');
    expect(address.stateOrProvince).toBeUndefined();
    expect(address.postalCode).toBeUndefined();
  });

  it('reads ship-from address from store config', () => {
    const config = mockConfig();
    const address = resolveInventoryLocationAddress(config as never, {
      storeName: 'Shop',
      config: {
        shipFromAddress: {
          city: 'Sharjah',
          country: 'AE',
          addressLine1: 'Warehouse 12',
        },
      },
    });
    expect(address.city).toBe('Sharjah');
    expect(address.addressLine1).toBe('Warehouse 12');
    expect(address.country).toBe('AE');
  });

  it('prefers AE_Dubai over legacy US_77001', () => {
    const key = pickPreferredInventoryLocationKey([
      {
        merchantLocationKey: 'US_77001',
        location: { address: { country: 'US', postalCode: '77001' } },
      },
      {
        merchantLocationKey: 'default',
        location: {
          address: { city: 'Houston', country: 'US', postalCode: '77001' },
        },
      },
      {
        merchantLocationKey: 'AE_Dubai',
        location: { address: { city: 'Dubai', country: 'AE' } },
      },
    ]);
    expect(key).toBe('AE_Dubai');
  });

  it('normalizes the legacy default key to AE_Dubai', () => {
    const key = resolvePreferredMerchantLocationKey(
      mockConfig() as never,
      { locationKey: 'default', config: {} },
      'default',
    );
    expect(key).toBe('AE_Dubai');
  });

  it('normalizes a persisted USA default to AE_Dubai', () => {
    const key = resolvePreferredMerchantLocationKey(
      mockConfig() as never,
      { locationKey: 'USA', config: {} },
      'USA',
    );
    expect(key).toBe('AE_Dubai');
  });

  it('keeps AE_Dubai as the absolute fallback for a legacy value', () => {
    const key = resolvePreferredMerchantLocationKey(
      mockConfig({
        EBAY_DEFAULT_MERCHANT_LOCATION_KEY: 'AE_AbuDhabi',
      }) as never,
      { locationKey: 'warehouse-1', config: {} },
      'USA',
    );
    expect(key).toBe('AE_Dubai');
  });

  it('ignores a default key hint when selecting an existing location', () => {
    const key = pickPreferredInventoryLocationKey(
      [{ merchantLocationKey: 'AE_Dubai' }, { merchantLocationKey: 'default' }],
      'default',
    );
    expect(key).toBe('AE_Dubai');
  });

  it('never selects a US location when no UAE location exists', () => {
    const key = pickPreferredInventoryLocationKey([
      {
        merchantLocationKey: 'USA',
        location: {
          address: { city: 'Houston', country: 'US', postalCode: '77001' },
        },
      },
      {
        merchantLocationKey: 'US_77001',
        location: { address: { country: 'US', postalCode: '77001' } },
      },
    ]);
    expect(key).toBeUndefined();
  });

  it('never selects a key named AE_Dubai when its address is US', () => {
    const key = pickPreferredInventoryLocationKey([
      {
        merchantLocationKey: 'AE_Dubai',
        location: { address: { city: 'Houston', country: 'US' } },
      },
    ]);
    expect(key).toBeUndefined();
  });

  describe('resolveTradingItemLocation', () => {
    const store = { storeName: 'Parts Bazar 360', config: {} };
    const dubai = (name: string) => ({
      name,
      location: { address: { city: 'Dubai', country: 'AE' } },
    });

    it('sends the city, not the location name, as the item location', () => {
      expect(
        resolveTradingItemLocation(
          mockConfig() as never,
          store,
          dubai('Parts Bazar 360 - Dubai') as never,
        ),
      ).toEqual({ location: 'Dubai', country: 'AE', postalCode: null });
    });

    it('falls back to Dubai, AE (not the marketplace country) when the location is unreadable', () => {
      expect(
        resolveTradingItemLocation(mockConfig() as never, store, null),
      ).toEqual({ location: 'Dubai', country: 'AE', postalCode: null });
    });

    it('ignores a leftover US location and an incomplete address', () => {
      const houston = {
        location: {
          address: { city: 'Houston', country: 'US', postalCode: '77001' },
        },
      };
      expect(
        resolveTradingItemLocation(mockConfig() as never, store, houston as never),
      ).toEqual({ location: 'Dubai', country: 'AE', postalCode: null });
      const noCountry = { location: { address: { city: 'Dubai', country: '' } } };
      expect(
        resolveTradingItemLocation(mockConfig() as never, store, noCountry as never)
          .country,
      ).toBe('AE');
    });

    it('keeps another UAE city from the live address', () => {
      const sharjah = {
        location: { address: { city: 'Sharjah', country: 'ARE' } },
      };
      expect(
        resolveTradingItemLocation(mockConfig() as never, store, sharjah as never),
      ).toEqual({ location: 'Sharjah', country: 'AE', postalCode: null });
    });

    it('uses the store ship-from address when eBay has no location', () => {
      expect(
        resolveTradingItemLocation(
          mockConfig() as never,
          {
            storeName: 'X',
            config: { shipFromAddress: { city: 'Abu Dhabi', country: 'AE' } },
          },
          null,
        ),
      ).toEqual({ location: 'Abu Dhabi', country: 'AE', postalCode: null });
    });
  });

  describe('correctUaeCityCountry', () => {
    it('moves a Dubai listing stored with country US to AE', () => {
      expect(
        correctUaeCityCountry({
          location: 'Dubai',
          country: 'US',
          postalCode: '77001',
          title: 't',
        }),
      ).toEqual({ location: 'Dubai', country: 'AE', postalCode: null, title: 't' });
    });

    it('leaves non-UAE cities and correct listings alone', () => {
      const us = { location: 'Dallas', country: 'US', postalCode: '75234' };
      expect(correctUaeCityCountry(us)).toBe(us);
      const ae = { location: 'Dubai', country: 'AE', postalCode: null };
      expect(correctUaeCityCountry(ae)).toBe(ae);
    });
  });
});
