import { readFileSync } from 'fs';
import { join } from 'path';
import {
  parsePipelineUploadRows,
  amount,
  repeatedDriveSheetSkus,
  unfilledDriveSheetRows,
  validatePipelineGridxHeaders,
} from '../ingestion/pipeline-gridx-format.js';
import type { PhotoFacts } from './photo-facts.js';
import type { PhotoItem } from './photo-listings.rules.js';
import {
  DRIVE_SHEET_HEADERS,
  buildDriveSheet,
  driveSheetRows,
  onlyDays,
  settleSkus,
  type DriveSheetFolder,
  type SheetProduct,
} from './pipeline-sheet.js';
import { cut, parseSheet, personCells, typedSku } from './sheet.js';

const item = (sku: string | null, more: Partial<PhotoItem> = {}): PhotoItem => ({
  sku, skuSource: sku ? 'sticker' : 'none', partNumber: '8J0609721E', otherPartNumbers: [],
  brand: 'Audi', partName: 'Brake Caliper', position: 'Front Left',
  vehicles: [{ make: 'Audi', model: 'TT', yearFrom: 2008, yearTo: 2014 }],
  condition: 'used', description: 'An original brake caliper.', color: 'Silver', material: 'Metal',
  countryOfOrigin: null, features: [], packedWeightKg: 1.2, categoryId: null, comparableIds: [],
  photoIds: ['p1', 'p2'], confidence: 'high', problems: [], ...more,
});

const draft = (sku: string | null, price: number | null = 120.99) => ({
  item: item(sku),
  title: '2008-2014 Audi TT Front Left Brake Caliper 8J0609721E OEM Used',
  price,
  priceBasis: price ? 'middle price of 4 eBay sellers of this used part, shipping included' : '',
  priceRange: price ? '$90.00 to $150.00 (4 listings)' : '',
  categoryId: '33563',
  categoryName: 'Brake Calipers',
  checks: [],
  marketAt: '2026-12-30T00:00:00Z',
});

const folder = (partNumber: string, more: Partial<DriveSheetFolder> = {}): DriveSheetFolder => ({
  id: partNumber, name: partNumber, partNumber, stickerSkus: [], catalogueSkus: [],
  unread: false, status: 'Processed', drafts: [], facts: [], items: [], ...more,
});

const product = (sku: string, more: Partial<SheetProduct> = {}): SheetProduct => ({
  sku, title: 'Audi TT Caliper', mpn: '8J0609721E', oem: null, price: 80, quantity: 1,
  categoryId: null, categoryName: null, listed: false, ...more,
});

const cells = (f: DriveSheetFolder, products: SheetProduct[] = []) =>
  driveSheetRows([f], new Map(products.map((p) => [p.sku, p])), new Map([['p1', 'https://x/1.jpg']]))
    .map((row) => row.cells);

describe('Image Drive pipeline sheet', () => {
  it('has one row per sticker and says why a SKU is missing', () => {
    const rows = [
      ...cells(folder('8J0609721E', { stickerSkus: ['BU1-1001', 'BU1-1002'], catalogueSkus: ['BU1-1009'] })),
      ...cells(folder('31357757', { catalogueSkus: ['BU1-1003'], unread: true })),
      ...cells(folder('4H0907064', { stickerSkus: ['BU1-1004'], unread: true })),
      ...cells(folder('0012345678')),
    ];
    expect(rows.map((r) => [r['Part Number'], r.SKU, r['Filled From']])).toEqual([
      ['8J0609721E', 'BU1-1001', 'Sticker'],
      ['8J0609721E', 'BU1-1002', 'Sticker'],
      ['31357757', '', 'Blank: photos not read yet'],
      ['4H0907064', 'BU1-1004', 'Sticker'],
      ['4H0907064', '', 'Blank: newer photos not read yet'],
      ['0012345678', '', 'Blank: no sticker found in the photos'],
    ]);
    expect(rows[2].Check).toContain('Same part number in catalogue: BU1-1003');
  });

  it('fills the columns from photos, AI and eBay', () => {
    const [row] = cells(folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] }));
    expect(row).toMatchObject({
      Price: '120.99',
      Quantity: '1',
      'Vehicle Make': 'Audi',
      'Image URLs': 'https://x/1.jpg',
      'Fits Vehicles': 'Audi | TT | 2008-2014',
      'Weight Major': '3',
      'eBay Category ID': '33563',
      'Filled From': 'Photos, AI and eBay',
    });
    expect(row['eBay Prices']).toContain('Price is the middle price of 4 eBay sellers');
  });

  it("takes eBay's price, else the house price, and never the catalogue's", () => {
    const at = (price: number | null, products: SheetProduct[]) =>
      cells(folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001', price)] }), products)[0];
    const live = at(120.99, [product('BU1-1001', { listed: true })]);
    expect([live.Price, live.Check]).toEqual([
      '120.99', 'Listed at $80.00 now: uploading changes it to the eBay price',
    ]);
    const stored = at(null, [product('BU1-1001')]);
    expect([stored.Price, stored.Check]).toEqual([
      '93.99', 'No eBay price for this number: Price is the house price (catalogue: $80.00)',
    ]);
    const house = at(null, []);
    expect([house.Price, house.Check]).toEqual([
      '93.99', 'No eBay price for this number: Price is the house price',
    ]);
    expect(at(25.99, []).Check).toContain('below the house price');
  });

  it('keeps the SKU of the sticker when the catalogue has another part under it', () => {
    const [row] = cells(
      folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] }),
      [product('BU1-1001', { mpn: '51217202143', title: 'BMW lock' })],
    );
    expect(row.SKU).toBe('BU1-1001');
    expect(row.Check).toContain('The catalogue has BU1-1001 as "BMW lock" (51217202143). Uploading corrects it');
  });

  it('is a sheet the pipeline can read, and knows what a person changed', () => {
    const [row] = driveSheetRows([
      folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] }),
    ]);
    const buffer = buildDriveSheet([row]);
    const rows = parsePipelineUploadRows(buffer);
    expect(validatePipelineGridxHeaders(rows).ok).toBe(true);
    expect(unfilledDriveSheetRows(rows)).toEqual([]);
    const [read] = parseSheet(buffer);
    expect(read).toMatchObject({ sku: 'BU1-1001', folder: '8J0609721E', price: 120.99, categoryId: '33563' });
    expect(personCells(read, row.cells as Record<string, string>)).toEqual({});
    read.cells.Price = '99';
    delete read.cells.Position;
    read.empty = [...(read.empty ?? []), 'Position'];
    expect(personCells(read, row.cells as Record<string, string>)).toEqual({ Price: '99', Position: '' });
  });

  it("keeps the owner's column order, in the pipeline's sample as well", () => {
    expect(DRIVE_SHEET_HEADERS.slice(0, 13)).toEqual([
      'SKU', 'Part Number', 'Price', 'Quantity', 'Vehicle Make', 'Brand', 'Title', 'Weight Major',
      'Description', 'Part Name', 'Position', 'Image URLs', 'Check',
    ]);
    // The enrichment script takes the first heading that contains the name.
    const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const wanted of ['SKU', 'Part Number', 'Price', 'Quantity', 'Vehicle Make', 'Description', 'Image URLs', 'Weight Major']) {
      expect(DRIVE_SHEET_HEADERS.find((h) => norm(h).includes(norm(wanted)))).toBe(wanted);
    }
    const sample = parsePipelineUploadRows(
      readFileSync(join(__dirname, '../../../public/pipeline-gridx-sample.xlsx')),
    );
    const headings = sample[1].map(String);
    const known = headings.filter((h) => (DRIVE_SHEET_HEADERS as readonly string[]).includes(h));
    expect(known).toEqual(DRIVE_SHEET_HEADERS.filter((h) => headings.includes(h)));
    expect(known).toHaveLength(22);
    expect(validatePipelineGridxHeaders(sample).ok).toBe(true);
    expect(unfilledDriveSheetRows(sample)).toEqual([]);
  });

  const facts = (sku: string | null, stickerNumber: string | null, photoIds: string[]) =>
    ({ sku, stickerNumber, photoIds, problems: [], otherNumbers: [], features: [] }) as unknown as PhotoFacts;

  it('shows only the items and photos of the days asked for', () => {
    const second = { ...draft('BU1-1002'), item: item('BU1-1002', { photoIds: ['p3'] }) };
    const whole = folder('8J0609721E', {
      facts: [facts('BU1-1001', null, ['p1', 'p2']), facts('BU1-1002', null, ['p3'])],
      drafts: [draft('BU1-1001'), second],
      items: [item('BU1-1003', { photoIds: ['p4'] })],
    });
    const day = onlyDays(whole, ['p2']);
    expect(day.stickerSkus).toEqual(['BU1-1001']);
    expect(day.drafts.map((d) => d.item.photoIds)).toEqual([['p2']]);
    expect(onlyDays(whole, ['p2', 'p3', 'p4']).stickerSkus).toEqual(['BU1-1001', 'BU1-1002', 'BU1-1003']);
  });

  it('makes one row of an item whose photos are in two folders', () => {
    const rows = driveSheetRows(
      [
        folder('8J0609721E', { stickerSkus: ['BU1-1001'] }),
        folder('8J0609721E.', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] }),
      ],
      new Map(),
      new Map([['p1', 'https://x/1.jpg']]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].folderIds).toEqual(['8J0609721E', '8J0609721E.']);
    expect(rows[0].cells).toMatchObject({
      SKU: 'BU1-1001', Price: '120.99', 'Image URLs': 'https://x/1.jpg',
      'Drive Folder': '8J0609721E | 8J0609721E.',
    });
  });

  it('shows an item once after a person typed its missing SKU', () => {
    const nameless = { ...draft('BU1-1001'), item: item(null as never, { photoIds: ['p1', 'p2'] }) };
    const seen = { facts: [facts(null as never, null, ['p1', 'p2'])], drafts: [nameless] };
    const skus = (more: object) =>
      driveSheetRows([folder('8J0609721E', { ...seen, ...more })]).map((r) => r.cells.SKU);
    expect(skus({})).toEqual(['']);
    const uploaded = { stickerSkus: ['BU1-9001'], items: [item('BU1-9001', { photoIds: ['p2'] })] };
    expect(skus(uploaded)).toEqual(['BU1-9001']);
    // Another item of the folder stays open.
    expect(skus({ stickerSkus: ['BU1-9002'], items: [item('BU1-9002', { photoIds: ['p7'] })] })).toEqual(['BU1-9002', '']);
  });

  it('leaves a SKU on the part its sticker names, or on none', () => {
    const two = (sticker: string | null) =>
      driveSheetRows([
        folder('8J0609721E', { stickerSkus: ['BU1-1001'], facts: [facts('BU1-1001', sticker, ['p1'])] }),
        folder('51217202143', { stickerSkus: ['BU1-1001'] }),
      ]).map((r) => r.cells);
    expect(two('8J0609721E').map((c) => c.SKU)).toEqual(['BU1-1001', '']);
    const unclear = two(null);
    expect(unclear.map((c) => c.SKU)).toEqual(['', '']);
    expect(unclear[1].Check).toContain('so does another part in folder 8J0609721E');
  });

  it('keeps what a person wrote in the last upload, and says when it was used', () => {
    const [row] = driveSheetRows(
      [folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] })],
      new Map(), new Map(),
      new Map([['BU1-1001', {
        exported: '2026-12-29T10:00:00Z', uploaded: '2026-12-29T20:00:00Z',
        cells: { 'Part Number': '8J0609721E', Price: '99', Color: 'Red', Check: 'old', Quantity: '5' },
        empty: ['Position'],
      }]]),
    );
    expect(row.cells).toMatchObject({
      Price: '99', Color: 'Red', Position: '', Quantity: '1', 'Filled From': 'Your last upload',
      'Exported Before': 'Uploaded 30 Dec, Exported 29 Dec',
    });
    expect(row.machine).toMatchObject({ Price: '120.99', Color: 'Silver', Position: 'Front Left' });
  });

  it('takes the make from the vehicles when the last upload named another', () => {
    const make = (cells: Record<string, string>) => driveSheetRows(
      [folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] })],
      new Map(), new Map(),
      new Map([['BU1-1001', { uploaded: '2026-12-29T20:00:00Z', cells: { 'Part Number': '8J0609721E', ...cells } }]]),
    )[0].cells['Vehicle Make'];
    const fits = { 'Fits Vehicles': 'Mini | Cooper | 2007-2014; BMW | X3 | 2011-2017' };
    expect(make({ ...fits, 'Vehicle Make': 'Mini Cooper' })).toBe('Mini');
    expect(make({ ...fits, 'Vehicle Make': 'BMW' })).toBe('BMW');
    expect(make({ 'Fits Vehicles': 'any car', 'Vehicle Make': 'Mini Cooper' })).toBe('Mini Cooper');
  });

  it('gives rows of one number one price, and fills what one of them lacks', () => {
    const basis = (n: number) => `middle price of ${n} eBay sellers of this used part, shipping included`;
    const bare = draft('BU1-1003', null);
    bare.item = item('BU1-1003', { vehicles: [], brand: null, packedWeightKg: null });
    const rows = () => driveSheetRows([
      folder('8J0609721E', {
        stickerSkus: ['BU1-1001', 'BU1-1002', 'BU1-1003', 'BU1-1004'],
        drafts: [
          { ...draft('BU1-1001', 50.99), priceBasis: basis(3) },
          { ...draft('BU1-1002', 29.99), priceBasis: basis(9) },
          bare,
          { ...draft('BU1-1004', 77.99), item: item('BU1-1004', { condition: 'for_parts' }) },
        ],
      }),
    ], new Map(), new Map(), new Map([['BU1-1001', {
      uploaded: '2026-12-29T20:00:00Z', cells: { 'Part Number': '8J0609721E', Price: '60' },
    }]])).map((r) => r.cells);
    const [uploaded, best, blank, broken] = rows();
    expect([uploaded, best, blank, broken].map((c) => c.Price)).toEqual(['60', '29.99', '29.99', '77.99']);
    expect(blank).toMatchObject({ Brand: 'Audi', 'Vehicle Make': 'Audi', 'Weight Major': '3', 'Fits Vehicles': 'Audi | TT | 2008-2014' });
    expect(blank.Check).toContain('Price as for BU1-1002, the same number');
    expect(blank.Check).not.toContain('No eBay price');
  });

  it('asks to check a high price only one seller asks', () => {
    const one = { ...draft('BU1-1001', 3157.99), priceBasis: 'lowest price of 1 eBay seller of this used part, shipping included' };
    expect(cells(folder('8J0609721E', { stickerSkus: ['BU1-1001'], drafts: [one] }))[0].Check).toContain('Only one seller');
  });

  it('refuses a SKU that is in the sheet twice', () => {
    const header = ['Part Number', 'Price', 'Quantity', 'Vehicle Make', 'Description', 'Image URLs', 'SKU'];
    const rows = [
      ['#INFO', 'Image Drive sheet. Check every row'], header,
      ['1', 1, 1, 'Audi', 'x', '', 'BU1-1001'],
      ['2', 1, 1, 'Audi', 'x', '', 'bu1-1001 '],
      ['3', 1, 1, 'Audi', 'x', '', 'BU1-1002'],
    ];
    expect(repeatedDriveSheetSkus(rows)).toEqual(['BU1-1001']);
    // Another sheet: no notice row and none of our own headings.
    expect(repeatedDriveSheetSkus(rows.slice(1))).toEqual([]);
  });

  it('refuses rows nobody filled in, and leaves other sheets alone', () => {
    const rows = parsePipelineUploadRows(buildDriveSheet(driveSheetRows([folder('31357757')])));
    expect(unfilledDriveSheetRows(rows)).toEqual([expect.stringMatching(/^31357757 \(no .*Description\)$/)]);
    // Also without its notice row; a sheet with other headings is left alone.
    expect(unfilledDriveSheetRows(rows.slice(1))).toHaveLength(1);
    expect(unfilledDriveSheetRows([['Part Number', 'Price', 'SKU'], ['1', '', '']])).toEqual([]);
  });

  it('never cuts a character in half', () => {
    expect(cut('ab\u{1D42C}c', 3)).toBe('ab');
    expect(cut('ab\u{1D42C}c', 4)).toBe('ab\u{1D42C}');
    expect(cut(undefined, 3)).toBeUndefined();
  });

  it('reads a CSV as it was saved', () => {
    const [row] = driveSheetRows([
      folder('0014051121', { stickerSkus: ['BU1-1001'], drafts: [draft('BU1-1001')] }),
    ]);
    const issued = { ...row.cells, 'Part Number': '0014051121', 'Other Part Numbers': '08092-001', Brand: 'Röchling' };
    const xlsx = buildDriveSheet([{ ...row, cells: issued }]);
    const [read] = parseSheet(xlsx);
    for (const [separator, encoding] of [[',', 'utf8'], [';', 'utf8'], [',', 'latin1']] as const) {
      const text = parsePipelineUploadRows(xlsx)
        .map((cells) => cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(separator))
        .join('\r\n');
      const [csv] = parseSheet(Buffer.from(text, encoding));
      expect(csv.cells).toEqual(read.cells);
      expect(personCells(csv, issued)).toEqual({});
    }
  });

  it('understands the prices people type, and SKUs of another form', () => {
    expect(['$1,250.00', '1.250,00', '95,50', 'USD 95', '', 'ask'].map(amount)).toEqual([1250, 1250, 95.5, 95, 0, 0]);
    expect(typedSku({ sku: null, cells: { SKU: 'avp-7586 -xl' } })).toBe('AVP-7586-XL');
    expect(typedSku({ sku: null, cells: {} })).toBeNull();
  });
});

describe('an unclear sticker', () => {
  const fact = (sku: string | null, skuOptions: string[] = [], id = 'p1') =>
    ({ sku, skuOptions, photoIds: [id], stickerNumber: null, markedNumber: null, otherNumbers: [], features: [], problems: [] }) as unknown as PhotoFacts;
  const day = (...clear: number[]) =>
    clear.map((n) => folder(`clear${n}`, { facts: [fact(`BU1-${n}`, [], `c${n}`)] }));
  const unclear = (...options: string[]) => folder('8J0609721E', { facts: [{ ...fact(null, options), photoIds: ['p1', 'p2'] }], drafts: [draft(null)] });
  const settled = (folders: DriveSheetFolder[], used = [] as Parameters<typeof settleSkus>[1]) =>
    settleSkus(folders, used)[0].facts[0];

  it('gets the one free number in the SKUs of the day, with a note', () => {
    const folders = [unclear('BU1-22845', 'BU1-22846'), ...day(22844, 22845, 22847)];
    expect(settled(folders).sku).toBe('BU1-22846');
    const [row] = driveSheetRows([onlyDays(settleSkus(folders)[0], ['p1', 'p2'])]).map((r) => r.cells);
    expect(row).toMatchObject({ SKU: 'BU1-22846', 'eBay Category ID': '33563' });
    expect(row.Check).toContain('BU1-22846 is filled in because it is the free number');
  });

  it('stays blank when two numbers are free, or none fits the day', () => {
    const two = [unclear('BU1-22751', 'BU1-22781'), ...day(22750, 22752, 22780, 22782)];
    expect(settled(two).sku).toBeNull();
    const [row] = driveSheetRows([onlyDays(settleSkus(two)[0], ['p1', 'p2'])]).map((r) => r.cells);
    expect(row.SKU).toBe('');
    expect(row.Check).toContain('maybe BU1-22751 or BU1-22781');
    expect(row.Check).not.toContain('No SKU sticker found');
    expect(settled([unclear('BU1-31862'), ...day(22750, 22752)]).sku).toBeNull();
    expect(settled([unclear('BU1-22753'), ...day(22750, 22752)]).sku).toBeNull();
  });

  it('is named next to the other SKUs of its folder', () => {
    const both = folder('8J0609721E', {
      facts: [fact('BU1-1001'), { ...fact(null), photoIds: ['p3'] }],
      stickerSkus: ['BU1-1001'],
    });
    const [named, open] = driveSheetRows([both]).map((r) => r.cells);
    expect(named.Check).not.toContain('This folder also has');
    expect(open.Check).toContain('This folder also has BU1-1001: delete this row if it is the same item');
  });

  it('is not given to two parts, nor taken from another one', () => {
    const twins = settleSkus([unclear('BU1-22751'), unclear('BU1-22751'), ...day(22750, 22752)]);
    expect(twins.slice(0, 2).map((f) => f.facts[0].sku)).toEqual([null, null]);
    const used = (more: object) => [{ sku: 'BU1-22751', folderIds: [], numbers: [], ...more }];
    const run = [unclear('BU1-22751'), ...day(22750, 22752)];
    expect(settled(run, used({ folderIds: ['x'] })).sku).toBeNull();
    expect(settled(run, used({ numbers: ['51217202143'] })).sku).toBeNull();
    expect(settled([unclear('BU1-22751')], used({ numbers: ['8J0609721E'] })).sku).toBeNull();
  });
});
