import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import type { PimQuery } from './pim-analysis.js';
import { syncCatalogToPim } from './pim-catalog-sync.js';
import { importPimFile } from './pim-import.js';
import { refreshPimSources, refreshPimSourcesInChunks } from './pim-sources.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('catalogue → PIM sync with PostgreSQL', () => {
  let db: DataSource;
  const q: PimQuery = (sql, params) => db.query(sql, params);
  const inTx = async <T>(fn: (query: PimQuery) => Promise<T>): Promise<T> => {
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await runner.query(`SET LOCAL temp_file_limit = '1GB'`);
      const result = await fn((sql, params) => runner.query(sql, params));
      await runner.commitTransaction();
      return result;
    } catch (error) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  };

  const pim = async (cols: Record<string, unknown>) => {
    const names = Object.keys(cols);
    await q(
      `INSERT INTO pim_products (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      names.map((n) => cols[n]),
    );
  };
  const catalog = async (cols: Record<string, unknown>) => {
    const names = Object.keys(cols);
    await q(
      `INSERT INTO catalog_products (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      names.map((n) => cols[n]),
    );
  };
  const fit = (...rows: Array<[number, string, string]>) =>
    JSON.stringify(rows.map(([year, make, model]) => ({ year, make, model })));

  /** Sources and fitment as comparable text (sync time left out). */
  const snapshot = async () => {
    const sources = await q(
      `SELECT p.sku, s.source, s.ref, s.brand, s.mpn, s.item_condition, s.images::text, s.specifics::text,
              s.description_text, s.fitment_count
         FROM pim_product_sources s JOIN pim_products p ON p.id = s.product_id ORDER BY 1, 2`,
    );
    const fitments = await q(
      `SELECT p.sku, f.year_from, f.year_to, f.make, f.model, f.source
         FROM pim_product_fitments f JOIN pim_products p ON p.id = f.product_id ORDER BY 1, 2, 3, 4, 5, 6`,
    );
    const counts = await q(
      `SELECT sku, fitment_count, fitment_year_from, fitment_year_to FROM pim_products ORDER BY sku`,
    );
    return JSON.stringify({ sources, fitments, counts });
  };

  beforeAll(async () => {
    db = new DataSource({ type: 'postgres', url });
    await db.initialize();
    await q(`TRUNCATE pim_products, pim_import_batches CASCADE`);
    await q(`DELETE FROM catalog_products`);

    // Products of the PIM export file.
    await pim({
      sku: 'F-1',
      title: 'Front Brake Pad Set',
      brand: 'ACME',
      source: 'csku',
      primary_part_number: 'BP1000001',
    });
    await pim({
      sku: 'F-2',
      title: 'Water Pump',
      brand: 'PUMPCO',
      source: 'csku',
      primary_part_number: 'WP2000002',
    });
    await pim({
      sku: 'F-3',
      title: 'Oil Filter',
      brand: 'FILT',
      source: 'csku',
    });
    await pim({
      sku: 'F-4',
      title: 'File title kept',
      brand: 'ACME',
      source: 'csku',
      price: 10,
    });
    // Same brand and part number as F-2, no fitment of its own.
    await pim({
      sku: 'F-5',
      title: 'Water Pump (other SKU)',
      brand: 'PUMPCO',
      source: 'csku',
      primary_part_number: 'WP2000002',
    });
    await pim({
      sku: 'F-6',
      title: 'Radiator Cap',
      brand: 'CAPS',
      source: 'vendor',
    });
    // From the 2026-12-14 catalogue copy: a by-hand title fix, and a case variant.
    await pim({
      sku: 'C-OLD-1',
      title: 'Fixed title',
      brand: 'BMW',
      source: 'catalog-db-20261214',
      price: 5,
      enriched: JSON.stringify({ title: 'fix-20261214' }),
      imported_at: '2026-12-14T05:20:00Z',
    });
    await pim({
      sku: 'C-CASE-1',
      title: 'Old case title',
      source: 'catalog-db-20261214',
      stock_source: 'AKAA Own Stock',
      imported_at: '2026-12-14T05:20:00Z',
    });

    await catalog({
      sku: 'F-1',
      title: 'Front Brake Pad Set',
      brand: 'ACME',
      condition_label: 'New',
      fitment_rows: fit(
        [2015, 'Toyota', 'Camry'],
        [2016, 'Toyota', 'Camry'],
        [2018, 'Toyota', 'Camry'],
      ),
    });
    await catalog({
      sku: 'F-2',
      title: 'Water Pump',
      brand: 'PUMPCO',
      condition_label: 'Used',
      image_urls: ['https://solarrisebackupbucket.s3.amazonaws.com/x/1.jpg'],
      fitment_rows: fit([2010, 'Honda', 'Civic'], [2011, 'Honda', 'Civic']),
    });
    await catalog({
      sku: 'F-3',
      title: 'Oil Filter',
      brand: 'FILT',
      mpn: 'OF-77',
      part_type: 'Oil Filter',
    });
    await catalog({
      sku: 'F-4',
      title: 'Catalogue title must not reach a file product',
      brand: 'ACME',
      price: 99,
    });
    await catalog({
      sku: 'C-NEW-1',
      title: '2012-2014 Ford Focus Left Headlight Assembly OEM',
      brand: 'Ford',
      mpn: 'FL1234567',
      part_type: 'Headlight',
      price: 120.5,
      quantity: 2,
      condition_id: '3000',
      category_id: '33710',
      category_name: 'Headlights',
      image_urls: ['https://cdn.example.com/a.jpg'],
    });
    await catalog({
      sku: 'C-FASHION-1',
      title: 'Leather Jacket',
      vertical: 'fashion',
    });
    await catalog({
      sku: 'C-OLD-1',
      title: 'Catalogue title',
      brand: 'BMW',
      price: 77,
      condition_label: 'Used',
      updatedAt: '2026-12-18T00:00:00Z',
    });
    await catalog({
      sku: 'c-case-1 ',
      title: 'New case title',
      price: 3,
      condition_label: 'Used',
      updatedAt: '2026-12-18T00:00:00Z',
    });
    await catalog({ sku: ' ', title: 'No SKU' });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('adds new automotive SKUs and updates changed catalogue products only', async () => {
    const result = await syncCatalogToPim(q, inTx);
    expect(result).toMatchObject({ added: 1, updated: 2, skipped: 0 });

    const [added] = await q(`SELECT * FROM pim_products WHERE sku = 'C-NEW-1'`);
    expect(added).toMatchObject({
      source: 'catalog-sync',
      brand: 'Ford',
      item_condition: 'used',
      condition_basis: 'catalog',
      quantity: 2,
      stock_source: 'Blackline Owned Used',
      year_from: 2012,
      year_to: 2014,
      make: 'Ford',
      primary_part_number: 'FL1234567',
    });
    expect(Number(added.price)).toBe(120.5);
    expect(added.images).toEqual(['https://cdn.example.com/a.jpg']);
    const [numbers] = await q(
      `SELECT count(*)::int AS n FROM pim_product_part_numbers WHERE product_id = $1`,
      [added.id],
    );
    expect(numbers.n).toBeGreaterThan(0);

    const [old] = await q(
      `SELECT title, price, item_condition, source_updated_at, source FROM pim_products WHERE sku = 'C-OLD-1'`,
    );
    expect(old.source).toBe('catalog-db-20261214'); // the feed stays
    expect(old.title).toBe('Fixed title'); // enriched value kept
    expect(Number(old.price)).toBe(77);
    expect(old.item_condition).toBe('used');
    expect(old.source_updated_at).not.toBeNull();

    // Same product despite case and spaces; its stock bucket is not replaced.
    const cases = await q(
      `SELECT sku, title, stock_source FROM pim_products WHERE upper(sku) = 'C-CASE-1'`,
    );
    expect(cases).toEqual([
      {
        sku: 'C-CASE-1',
        title: 'New case title',
        stock_source: 'AKAA Own Stock',
      },
    ]);

    const [file] = await q(
      `SELECT title, price FROM pim_products WHERE sku = 'F-4'`,
    );
    expect(file.title).toBe('File title kept');
    expect(Number(file.price)).toBe(10);
    const fashion = await q(
      `SELECT 1 FROM pim_products WHERE sku = 'C-FASHION-1'`,
    );
    expect(fashion).toHaveLength(0);

    // Nothing changed since: the next run has nothing to do.
    const again = await syncCatalogToPim(q, inTx);
    expect(again).toMatchObject({ candidates: 0, added: 0, updated: 0 });
  });

  it('gives the same sources and fitment in slices as in one rebuild', async () => {
    await inTx((tx) => refreshPimSources(tx));
    const whole = await snapshot();
    // F-5 gets F-2's fitment through the same part number.
    expect(whole).toContain('"sku":"F-5"');
    expect(whole).toContain('same_part');
    expect(whole).toContain('Camry');

    for (const chunkSize of [1, 3]) {
      await q(`DELETE FROM pim_product_fitments`);
      await q(`DELETE FROM pim_product_sources`);
      const stats = await refreshPimSourcesInChunks(inTx, { chunkSize });
      expect(await snapshot()).toBe(whole);
      expect(stats.catalog).toBeGreaterThanOrEqual(6);
      expect(stats.samePartProducts).toBe(1);
    }
  });

  it('keeps catalogue products when a full file import prunes', async () => {
    const file = path.join(os.tmpdir(), `pim-prune-${Date.now()}.json`);
    fs.writeFileSync(
      file,
      [
        '[',
        JSON.stringify({
          sku: 'F-1',
          title: 'Front Brake Pad Set',
          brand: 'ACME',
        }),
        ']',
      ].join('\n'),
    );
    try {
      const result = await importPimFile(q, file, {
        prune: true,
        skipAnalysis: true,
      });
      expect(result.rowsUpserted).toBe(1);
      const left = await q(`SELECT sku FROM pim_products ORDER BY sku`);
      expect(left.map((r) => r.sku)).toEqual([
        'C-CASE-1',
        'C-NEW-1',
        'C-OLD-1',
        'F-1',
      ]);
    } finally {
      fs.unlinkSync(file);
    }
  });
});
