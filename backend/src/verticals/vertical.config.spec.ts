import { numericAspectValue, singleAspectValue } from './verticals.service.js';
import {
  attributesFromImportRow,
  normalizeVerticalConfig,
  storeSupportsVertical,
  validateVerticalAttributes,
} from './vertical.config.js';

describe('vertical configuration', () => {
  it('keeps automotive as the safe default when no store config exists', () => {
    expect(normalizeVerticalConfig(null)).toEqual({
      enabledVerticals: ['automotive'],
      defaultVertical: 'automotive',
      workflows: {},
    });
  });

  it('treats a store with no config as automotive-only', () => {
    expect(storeSupportsVertical(null, 'automotive')).toBe(true);
    expect(storeSupportsVertical(null, 'fashion')).toBe(false);
  });

  it('rejects an automotive upload to a fashion-only store', () => {
    const fashionOnly = { enabledVerticals: ['fashion'], defaultVertical: 'fashion' };
    expect(storeSupportsVertical(fashionOnly, 'fashion')).toBe(true);
    expect(storeSupportsVertical(fashionOnly, 'automotive')).toBe(false);
  });

  it('allows a store that enables several verticals', () => {
    const mixed = { enabledVerticals: ['automotive', 'fashion'], defaultVertical: 'automotive' };
    expect(storeSupportsVertical(mixed, 'automotive')).toBe(true);
    expect(storeSupportsVertical(mixed, 'fashion')).toBe(true);
    expect(storeSupportsVertical(mixed, 'business_industrial')).toBe(false);
  });

  it('does not allow a disabled default vertical', () => {
    const config = normalizeVerticalConfig({
      enabledVerticals: ['fashion'],
      defaultVertical: 'business_industrial',
      workflows: { fashion: { intake: 'pilot' } },
    });

    expect(config.enabledVerticals).toEqual(['fashion']);
    expect(config.defaultVertical).toBe('automotive');
    expect(config.workflows.fashion).toEqual({ intake: 'pilot' });
  });

  it('maps fashion intake fields without importing automotive fitment', () => {
    expect(
      attributesFromImportRow('fashion', {
        brand: 'Acme',
        size: 'M',
        color: 'Navy',
        fitment: '2018 Sedan',
      }),
    ).toEqual({ brand: 'Acme', size: 'M', color: 'Navy' });
  });

  it('rejects fitment and VIN attributes for pilot verticals', () => {
    const result = validateVerticalAttributes('business_industrial', {
      manufacturer: 'Acme',
      fitment: ['not applicable'],
      vin: 'not applicable',
    });

    expect(result.errors).toEqual([
      'business_industrial products cannot contain automotive fitment or VIN attributes',
    ]);
    expect(result.attributes.manufacturer).toBe('Acme');
  });

  it('keeps Fashion identification metadata keys instead of camel-casing them', () => {
    const result = validateVerticalAttributes('fashion', {
      color: 'Navy',
      _suggestedKeys: ['color'],
      _confirmedKeys: ['brand'],
    });
    expect(result.errors).toEqual([]);
    expect(result.attributes._suggestedKeys).toEqual(['color']);
    expect(result.attributes._confirmedKeys).toEqual(['brand']);
    expect(result.attributes.SuggestedKeys).toBeUndefined();
  });

  it('keeps object-valued internal metadata (e.g. the _sellerpundit import record) without an error', () => {
    const record = { Id: 1, SKU: 'AVP-1-M', Status: 'failed' };
    const result = validateVerticalAttributes('fashion', {
      color: 'Navy',
      _sellerpundit: record,
    });
    expect(result.errors).toEqual([]);
    expect(result.attributes._sellerpundit).toEqual(record);
  });

  it('still rejects object values on item-specific keys', () => {
    const result = validateVerticalAttributes('fashion', { color: { a: 1 } });
    expect(result.errors).toEqual([
      'color must be a string, number, boolean, or string array',
    ]);
  });
});

describe('numericAspectValue', () => {
  it('keeps the number of a NUMBER aspect, at most one decimal', () => {
    expect(numericAspectValue(['16'])).toBe('16');
    expect(numericAspectValue(['7.25 oz'])).toBe('7.3');
    expect(numericAspectValue(['Heavy', '220 gsm'])).toBe('220');
    expect(numericAspectValue(['5,5'])).toBe('5.5');
  });
  it('returns null for words eBay would reject (Fabric Weight "Heavy", 2026-12-01)', () => {
    expect(numericAspectValue(['Heavy'])).toBeNull();
    expect(numericAspectValue(['Medium'])).toBeNull();
    expect(numericAspectValue(['0'])).toBeNull();
  });
});

describe('singleAspectValue', () => {
  it('rejoins a free-text value that was split at commas', () => {
    expect(singleAspectValue(['Machine Wash Cold', 'With Like Colors'], 'FREE_TEXT', [])).toBe(
      'Machine Wash Cold, With Like Colors',
    );
  });
  it('keeps the first part when the rejoined text is longer than eBay allows', () => {
    const long = ['a'.repeat(40), 'b'.repeat(40)];
    expect(singleAspectValue(long, 'FREE_TEXT', [])).toBe(long[0]);
  });
  it('picks the first allowed value for a selection-only aspect', () => {
    expect(singleAspectValue(['Teal', 'blue'], 'SELECTION_ONLY', ['Blue', 'Red'])).toBe('Blue');
  });
});
