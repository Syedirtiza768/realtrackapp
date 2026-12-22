import { listingSiteCode } from './listing-site.util.js';

describe('listingSiteCode', () => {
  it('counts eBay Motors as the US site', () => {
    expect(listingSiteCode('eBayMotors')).toBe('US');
    expect(listingSiteCode('US')).toBe('US');
  });

  it('gives other sites their country code', () => {
    expect(listingSiteCode('UK')).toBe('GB');
    expect(listingSiteCode('Germany')).toBe('DE');
    expect(listingSiteCode('CanadaFrench')).toBe('CA');
  });

  it('keeps an unknown site by name and an absent one empty', () => {
    expect(listingSiteCode('Netherlands')).toBe('Netherlands');
    expect(listingSiteCode(null)).toBeNull();
    expect(listingSiteCode(' ')).toBeNull();
  });
});
