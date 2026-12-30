import * as XLSX from 'xlsx';
import { parseSheet, withSheet } from './sheet';
import type { PhotoItem } from './photo-listings.rules';

const book = (rows: unknown[][]) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Parts');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
};

describe('parseSheet', () => {
  const rows = parseSheet(
    book([
      ['Part Number', 'Price', 'Quantity', 'Vehicle Make', 'Model', 'Year', 'Description', 'SKU'],
      ['4F0857511AA', '$120.50', '2', 'Audi', 'A6', '2009-2011', 'mirror', 'bu1-17425'],
      ['8R0827280', '', '', '', '', '', '', ''],
      ['', '10', '1', '', '', '', '', ''],
    ]),
  );

  it('keeps rows with a SKU or a part number', () => {
    expect(rows.map((r) => [r.sku, r.partNumber, r.rowNo])).toEqual([
      ['BU1-17425', '4F0857511AA', 2],
      [null, '8R0827280', 3],
    ]);
  });

  it('reads filled cells and leaves blank ones empty', () => {
    expect(rows[0]).toMatchObject({
      price: 120.5,
      quantity: 2,
      description: null,
      vehicles: [{ make: 'Audi', model: 'A6', yearFrom: 2009, yearTo: 2011 }],
    });
    expect(rows[1]).toMatchObject({ price: null, quantity: null, vehicles: [] });
  });

  it('reads the weight and puts it over the estimate', () => {
    const [heavy, blank] = parseSheet(
      book([
        ['Part Number', 'SKU', 'Weight Major', 'Weight Minor'],
        ['4F0857511AA', 'BU1-17425', 5.7, ''],
        ['8R0827280', 'BU1-17426', '', 900],
      ]),
    );
    const item = { packedWeightKg: 3 } as PhotoItem;
    expect(withSheet(item, heavy).packedWeightKg).toBe(5.7);
    expect(withSheet(item, blank).packedWeightKg).toBe(3);
  });

  it('puts filled cells over what the photos said', () => {
    const item = { partNumber: 'X', brand: 'BMW', vehicles: [], condition: 'used' } as unknown as PhotoItem;
    expect(withSheet(item, rows[0])).toMatchObject({ partNumber: '4F0857511AA', brand: 'BMW' });
  });
});
