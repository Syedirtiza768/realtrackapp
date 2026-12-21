import { BadRequestException } from '@nestjs/common';
import { PimService } from './pim.service.js';

type Built = { sql: string; params: unknown[] };

// The filter builder reads only its arguments, so the service needs no database here.
const service = new PimService({} as never, {} as never);
const build = (filters: Record<string, unknown>): Built => {
  const { sql, params } = (
    service as unknown as {
      where: (f: Record<string, unknown>) => Built;
    }
  ).where(filters);
  return { sql, params };
};

describe('PIM product filters (SellerPundit parity)', () => {
  it('matches SKU and part number exactly', () => {
    expect(build({ sku: 'ABC-1' })).toEqual({
      sql: 'WHERE p.sku = $1',
      params: ['ABC-1'],
    });
    expect(build({ mpn: '0446502470' })).toEqual({
      sql: 'WHERE p.mpn = $1',
      params: ['0446502470'],
    });
  });

  it('requires every title word, case-insensitively', () => {
    expect(build({ title: '  brake   pad ' })).toEqual({
      sql: 'WHERE p.title ILIKE $1 AND p.title ILIKE $2',
      params: ['%brake%', '%pad%'],
    });
  });

  it('escapes LIKE wildcards in free text', () => {
    expect(build({ brandText: ' 50%_x ' })).toEqual({
      sql: 'WHERE p.brand ILIKE $1',
      params: ['%50\\%\\_x%'],
    });
  });

  it('matches the category name or its leaf', () => {
    expect(build({ categoryText: 'steering' })).toEqual({
      sql: 'WHERE (p.category_name ILIKE $1 OR p.category_leaf ILIKE $1)',
      params: ['%steering%'],
    });
  });

  it('filters by stock source, where (none) means not yet assigned', () => {
    expect(build({ stockSource: 'New vendor' })).toEqual({
      sql: 'WHERE p.stock_source = $1',
      params: ['New vendor'],
    });
    expect(build({ stockSource: '(none)' })).toEqual({
      sql: 'WHERE p.stock_source IS NULL',
      params: [],
    });
  });

  it('applies quantity bounds inclusively', () => {
    expect(build({ quantityMin: 1, quantityMax: 5 })).toEqual({
      sql: 'WHERE p.quantity >= $1 AND p.quantity <= $2',
      params: [1, 5],
    });
  });

  it('includes both days of a created range', () => {
    expect(build({ createdFrom: '2026-12-01', createdTo: '2026-12-14' })).toEqual({
      sql: 'WHERE p.imported_at >= $1::date AND p.imported_at < ($2::date + 1)',
      params: ['2026-12-01', '2026-12-14'],
    });
  });

  it('finds what the studio photographed on a day, in its own day folders', () => {
    const { sql, params } = build({
      driveFrom: '2026-12-14',
      driveTo: '2026-12-15',
    });
    expect(sql).toMatch(/^WHERE p\.sku IN \(SELECT i\.sku FROM photo_listing_items i /);
    expect(sql).toContain('day >= $1::date AND day <= $2::date)');
    expect(params).toEqual(['2026-12-14', '2026-12-15']);
    expect(build({ driveTo: '2026-12-15' }).params).toEqual(['2026-12-15']);
    expect(() => build({ driveFrom: '2026-02-30' })).toThrow(
      BadRequestException,
    );
  });

  it('rejects a day that does not exist', () => {
    expect(() => build({ createdFrom: '2026-02-30' })).toThrow(
      BadRequestException,
    );
  });

  it('splits "not listed" from "listed"', () => {
    expect(build({ notListed: true })).toEqual({
      sql: 'WHERE p.live_listings = 0',
      params: [],
    });
    expect(build({ notListed: false })).toEqual({
      sql: 'WHERE p.live_listings > 0',
      params: [],
    });
  });

  it('ignores blank free-text values', () => {
    expect(build({ brandText: '   ', categoryText: '' })).toEqual({
      sql: '',
      params: [],
    });
  });

  it('numbers placeholders in order across combined filters', () => {
    // Price is built before the newer filters, so its placeholder comes first.
    expect(
      build({ sku: 'X', priceMin: 10, quantityMax: 2, notListed: true }),
    ).toEqual({
      sql: 'WHERE p.price >= $1 AND p.sku = $2 AND p.quantity <= $3 AND p.live_listings = 0',
      params: [10, 'X', 2],
    });
  });
});
