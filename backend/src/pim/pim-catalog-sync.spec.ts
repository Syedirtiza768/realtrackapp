import type { PimQuery } from './pim-analysis.js';
import {
  catalogCondition,
  catalogToRaw,
  normalizeCatalogRow,
  stockSourceFor,
} from './pim-catalog-sync.js';
import { CATALOG_ORIGIN } from './pim-rules.js';
import {
  refreshPimSources,
  refreshPimSourcesInChunks,
  type PimIdRange,
} from './pim-sources.js';
import { assertFreeDisk } from './pim.service.js';

const row = (over: Record<string, unknown> = {}) =>
  ({
    id: '00000000-0000-4000-8000-000000000001',
    sku: 'BMW-740-C576',
    pim_sku: null,
    title:
      '2009-2015 BMW F01 740Li Transmission Adapter Seal 24347588724 Used OEM',
    description:
      '<style>.x{color:red}</style><p>Genuine BMW adapter seal, part 24347588724.</p>',
    brand: 'BMW',
    mpn: '24347588724',
    part_type: 'Transmission Adapter Seal',
    placement: null,
    material: null,
    features: null,
    country_of_origin: 'Germany',
    oem_part_number: '24347588724',
    price: '59.99',
    quantity: 1,
    condition_id: '3000',
    condition_label: 'Used',
    category_id: '14769',
    category_name: 'Other Exterior Parts & Accessories',
    image_urls: [
      'https://solarrisebackupbucket-530142863136.s3.amazonaws.com/mhn/a/000.jpg',
      'ftp://nope/1.jpg',
      'https://cdn.example.com/2.jpg',
    ],
    source_file: 'blackline-intake.csv',
    created_at: '2026-07-06T23:12:50.000Z',
    updated_at: '2026-12-18T10:00:00.000Z',
    ...over,
  }) as unknown as Parameters<typeof catalogToRaw>[0];

const PATHS = new Map([
  [
    '14769',
    'eBay Motors:Parts & Accessories:Car & Truck Parts & Accessories:Exterior Parts & Accessories:Other Exterior Parts & Accessories',
  ],
]);
const BASE = 'https://app.example.com/api/storage/serve/';
const ctx = { boilerplate: new Set<string>(), partTypes: new Map() };

describe('catalogue → PIM sync mapping', () => {
  it('reads the catalogue condition as PIM stores it', () => {
    expect(catalogCondition('Used', '3000')).toBe('used');
    expect(catalogCondition('New Aftermarket', null)).toBe('new');
    expect(catalogCondition(null, '1000')).toBe('new');
    expect(catalogCondition('Remanufactured', '2500')).toBe('remanufactured');
    expect(catalogCondition(null, '2000')).toBe('remanufactured');
    expect(catalogCondition('For parts', '7000')).toBeNull();
    expect(catalogCondition(null, null)).toBeNull();
  });

  it('builds an export-shaped product: photos, category path, specifics', () => {
    const raw = catalogToRaw(row(), PATHS, BASE);
    expect(raw.images).toEqual([
      `${BASE}mhn/a/000.jpg`,
      'https://cdn.example.com/2.jpg',
    ]);
    expect(raw.category_name).toBe(PATHS.get('14769'));
    expect(raw.source).toBe('catalog-sync');
    expect(raw.currency).toBe('USD');
    expect(raw.item_specifics).toEqual(
      expect.arrayContaining([
        { Name: 'Brand', Value: 'BMW' },
        { Name: 'Manufacturer Part Number', Value: '24347588724' },
        { Name: 'Type', Value: 'Transmission Adapter Seal' },
        { Name: 'Country of Origin', Value: 'Germany' },
        { Name: 'OE/OEM Part Number', Value: '24347588724' },
      ]),
    );
    expect(raw.item_specifics).toHaveLength(5);
  });

  it('keeps the catalogue leaf name when no PIM product names the category', () => {
    const raw = catalogToRaw(row({ category_id: '99999' }), PATHS, BASE);
    expect(raw.category_name).toBe('Other Exterior Parts & Accessories');
  });

  it('writes to the PIM spelling of the SKU when PIM has it in another case', () => {
    const raw = catalogToRaw(row({ pim_sku: 'bmw-740-c576' }), PATHS, BASE);
    expect(raw.sku).toBe('bmw-740-c576');
  });

  it('normalizes like the file import, with the catalogue condition winning', () => {
    const p = normalizeCatalogRow(row(), ctx, PATHS, BASE);
    expect(p).not.toBeNull();
    expect(p!.itemCondition).toBe('used');
    expect(p!.conditionBasis).toBe('catalog');
    expect(p!.price).toBe(59.99);
    expect(p!.categoryLeaf).toBe('Other Exterior Parts & Accessories');
    expect(p!.categoryRoot).toBe('eBay Motors');
    expect(p!.primaryPartNumber).toBe('24347588724');
    expect(p!.descriptionKind).toBe('html');
    expect(p!.descriptionText).toContain('Genuine BMW adapter seal');
    expect(p!.descriptionText).not.toContain('color:red');
    expect(p!.yearFrom).toBe(2009);
    expect(p!.make).toBe('BMW');
  });

  it('falls back to the title condition when the catalogue has none', () => {
    const p = normalizeCatalogRow(
      row({ condition_id: null, condition_label: null }),
      ctx,
      PATHS,
      BASE,
    );
    expect(p!.itemCondition).toBe('used');
    expect(p!.conditionBasis).toBe('title');
  });

  it('puts new products in the stock bucket the 2026-12-14 rule would', () => {
    expect(stockSourceFor('FEBEST', 'new', null)).toBe('New vendor');
    expect(stockSourceFor('Toyota', 'used', 'superior_600_batch1.csv')).toBe(
      'New vendor',
    );
    expect(stockSourceFor('NAPA', 'new', null)).toBe('AKAA Own Stock');
    expect(stockSourceFor('NAPA', 'used', null)).toBe('Blackline Owned Used');
    expect(stockSourceFor('BMW', 'used', null)).toBe('Blackline Owned Used');
    expect(stockSourceFor('Dorman', 'new', null)).toBe('New vendor');
    expect(stockSourceFor('BMW', 'remanufactured', null)).toBeNull();
    expect(stockSourceFor(null, null, null)).toBeNull();
  });

  it('marks both the 2026-12-14 copy and the sync as catalogue products', () => {
    expect(CATALOG_ORIGIN('p')).toBe(
      "(p.source = 'catalog-sync' OR p.source LIKE 'catalog-db-%')",
    );
  });
});

/** A query fake that records SQL and answers table-existence checks. */
function recorder(answers: (sql: string) => unknown[] = () => []) {
  const seen: string[] = [];
  const query: PimQuery = (sql) => {
    seen.push(sql);
    if (sql.includes('to_regclass')) return Promise.resolve([{ ok: true }]);
    return Promise.resolve(answers(sql) as Record<string, unknown>[]);
  };
  return { seen, query };
}

describe('source refresh in slices', () => {
  it('limits every write of a slice to its products', async () => {
    const { seen, query } = recorder();
    const result = await refreshPimSources(query, undefined, {
      from: 100,
      to: 199,
    });
    expect(result).toBeNull();
    const writes = seen.filter((s) =>
      /^\s*(WITH|INSERT|UPDATE|DELETE)/i.test(s),
    );
    expect(writes.length).toBeGreaterThanOrEqual(10);
    for (const sql of writes) expect(sql).toMatch(/BETWEEN 100 AND 199/);
    // Per-slice runs leave statistics and totals to the end.
    expect(seen.some((s) => s.startsWith('ANALYZE'))).toBe(false);
  });

  it('copies same-part fitment only from products’ own sources', async () => {
    const { seen, query } = recorder();
    await refreshPimSources(query, undefined, { from: 1, to: 2 });
    const samePart = seen.find((s) => s.includes("'same_part'"))!;
    expect(samePart).toContain("x.source IN ('listing', 'catalog', 'record')");
    expect(samePart).toContain("f.source IN ('listing', 'catalog', 'record')");
  });

  it('without a range rebuilds everything, as before', async () => {
    const { seen, query } = recorder(() => [{ n: 0 }]);
    const result = await refreshPimSources(query);
    expect(result).not.toBeNull();
    expect(seen[0]).toBe('DELETE FROM pim_product_sources WHERE true');
    expect(seen.some((s) => s.startsWith('ANALYZE'))).toBe(true);
  });

  it('covers every id in contiguous slices, the last one open-ended', async () => {
    const ranges: PimIdRange[] = [];
    const ids = Array.from({ length: 25 }, (_, i) => ({
      id: String(i * 3 + 1),
    }));
    const inTx = async <T>(fn: (q: PimQuery) => Promise<T>): Promise<T> =>
      fn((sql) => {
        if (sql.startsWith('SELECT id FROM pim_products'))
          return Promise.resolve(ids);
        const m =
          /pim_product_sources WHERE product_id BETWEEN (\d+) AND (\d+)/.exec(
            sql,
          );
        if (m) ranges.push({ from: Number(m[1]), to: Number(m[2]) });
        if (sql.includes('to_regclass'))
          return Promise.resolve([{ ok: false }]);
        return Promise.resolve([{ n: 0 }]);
      });
    await refreshPimSourcesInChunks(inTx, { chunkSize: 10 });
    expect(ranges).toEqual([
      { from: 0, to: 30 },
      { from: 31, to: 60 },
      { from: 61, to: Number.MAX_SAFE_INTEGER },
    ]);
  });

  it('stops before a slice when told to', async () => {
    let slices = 0;
    const inTx = async <T>(fn: (q: PimQuery) => Promise<T>): Promise<T> =>
      fn((sql) => {
        if (sql.startsWith('SELECT id FROM pim_products'))
          return Promise.resolve([{ id: '1' }, { id: '2' }, { id: '3' }]);
        if (sql.startsWith('DELETE FROM pim_product_sources')) slices++;
        return Promise.resolve([{ ok: false, n: 0 }]);
      });
    let calls = 0;
    await expect(
      refreshPimSourcesInChunks(inTx, {
        chunkSize: 1,
        beforeChunk: () => {
          if (++calls === 2) throw new Error('disk low');
        },
      }),
    ).rejects.toThrow('disk low');
    expect(slices).toBe(1);
  });
});

describe('free disk guard', () => {
  const saved = process.env.PIM_MIN_FREE_DISK_GB;
  afterEach(() => {
    if (saved === undefined) delete process.env.PIM_MIN_FREE_DISK_GB;
    else process.env.PIM_MIN_FREE_DISK_GB = saved;
  });

  it('refuses when the disk has less free space than required', () => {
    process.env.PIM_MIN_FREE_DISK_GB = '1000000';
    expect(() => assertFreeDisk()).toThrow(/GB free on the server disk/);
  });

  it('is off when set to 0', () => {
    process.env.PIM_MIN_FREE_DISK_GB = '0';
    expect(() => assertFreeDisk()).not.toThrow();
  });
});
