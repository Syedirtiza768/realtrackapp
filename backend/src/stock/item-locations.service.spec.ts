import {
  locationCodeFor,
  locationExternalId,
  normalizeSku,
} from './item-locations.service.js';

describe('item location helpers', () => {
  it('normalizes SKUs: trims and collapses inner whitespace and line breaks', () => {
    expect(normalizeSku('  BU1-4686 ')).toBe('BU1-4686');
    expect(normalizeSku('FOR-FIE-0110-ST3-J\n2')).toBe('FOR-FIE-0110-ST3-J 2');
    expect(normalizeSku(null)).toBe('');
    expect(normalizeSku('   ')).toBe('');
  });

  it('builds bin codes from rack / shelf / bin, upper case, skipping blanks', () => {
    expect(
      locationCodeFor({ rackCode: 'r1', shelfCode: 'S3', binCode: 'b1' }),
    ).toBe('R1-S3-B1');
    expect(locationCodeFor({ rackCode: 'R1' })).toBe('R1');
    expect(
      locationCodeFor({ rackCode: 'R1', shelfCode: ' ', binCode: 'B2' }),
    ).toBe('R1-B2');
    expect(locationCodeFor({})).toBeNull();
  });

  it('points at the deepest level the row names', () => {
    expect(locationExternalId({ rackId: '2', shelfId: '3', binId: '9' })).toBe(
      'bin:9',
    );
    expect(locationExternalId({ rackId: '2', shelfId: '3' })).toBe('shelf:3');
    expect(locationExternalId({ rackId: '2' })).toBe('rack:2');
    expect(locationExternalId({ rackId: '', shelfId: null })).toBeNull();
  });
});
