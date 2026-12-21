import { DataSource } from 'typeorm';
import { PimStockSourcesAndVendors1795000000000 } from '../migrations/1795000000000-PimStockSourcesAndVendors.js';
import { PimStockSourcesService } from './pim-stock-sources.service.js';
import { PimService } from './pim.service.js';

// Disposable PostgreSQL (docs/operations/TESTING.md). Works on a database with
// every migration applied, or on an empty one: then it makes a minimal
// pim_products table first.
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('PIM stock sources and vendors with PostgreSQL', () => {
  let db: DataSource;
  let service: PimStockSourcesService;
  const tag = `SSV${Date.now()}`;
  const sourceName = `Wholesale ${tag}`.slice(0, 40);
  const ids: string[] = [];

  const sourceOf = async (id: string) =>
    (
      await db.query<Array<{ stock_source: string | null; stock_vendor: string | null }>>(
        `SELECT stock_source, stock_vendor FROM pim_products WHERE id = $1`,
        [id],
      )
    )[0];

  beforeAll(async () => {
    db = new DataSource({ type: 'postgres', url });
    await db.initialize();
    await db.query(`
      CREATE TABLE IF NOT EXISTS pim_products (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        sku text NOT NULL, title text NOT NULL, brand text,
        stock_source varchar(40))`);
    await new PimStockSourcesAndVendors1795000000000().up(
      db.createQueryRunner(),
    );
    const pim = new PimService(db, {} as never);
    service = new PimStockSourcesService(db, pim);
    for (const [i, brand] of ['FEBEST', 'FEBEST', 'Bosch'].entries()) {
      const [row] = await db.query<Array<{ id: string }>>(
        `INSERT INTO pim_products (sku, title, brand) VALUES ($1, $2, $3) RETURNING id`,
        [`${tag}-${i}`, `${tag} part ${i}`, `${tag}${brand}`],
      );
      ids.push(String(row.id));
    }
  });

  afterAll(async () => {
    await db.query(`DELETE FROM pim_products WHERE sku LIKE $1`, [`${tag}-%`]);
    await db.query(
      `DELETE FROM pim_stock_vendors WHERE source_id IN (SELECT id FROM pim_stock_sources WHERE name = $1)`,
      [sourceName],
    );
    await db.query(`DELETE FROM pim_stock_sources WHERE name = $1`, [sourceName]);
    await db.destroy();
  });

  it('seeds the five built-in sources, Used vendor included, and the migration can run twice', async () => {
    await new PimStockSourcesAndVendors1795000000000().up(db.createQueryRunner());
    const names = (await service.list()).map((s) => s.name);
    for (const n of [
      'New vendor',
      'Used vendor',
      'AKAA Own Stock',
      'Blackline Owned Used',
      '600-car inventory',
    ])
      expect(names).toContain(n);
  });

  it('creates a source, rejects a duplicate in any case, and lists it with 0 products', async () => {
    await service.createSource(sourceName);
    await expect(service.createSource(sourceName.toUpperCase())).rejects.toThrow(
      /already exists/,
    );
    const row = (await service.list()).find((s) => s.name === sourceName)!;
    expect(row).toMatchObject({ products: 0, noVendor: 0, vendors: [], locked: false });
  });

  it('assigns ticked ids with a new vendor, then a filtered set that must match its count', async () => {
    const out = await service.assign({
      ids: [ids[2]],
      source: sourceName,
      vendor: 'Bosch Direct',
    });
    expect(out).toEqual({ updated: 1, source: sourceName, vendor: 'Bosch Direct' });
    expect(await sourceOf(ids[2])).toEqual({
      stock_source: sourceName,
      stock_vendor: 'Bosch Direct',
    });

    // The same vendor in another case is the existing vendor, not a second one.
    await service.assign({ ids: [ids[0]], source: sourceName, vendor: 'bosch direct' });
    expect((await sourceOf(ids[0])).stock_vendor).toBe('Bosch Direct');

    const filters = { brand: `${tag}FEBEST` };
    await expect(
      service.assign({ filters, expectedCount: 5, source: sourceName }),
    ).rejects.toThrow(/now match 2 products/);
    const done = await service.assign({
      filters,
      expectedCount: 2,
      source: sourceName,
      vendor: 'FEBEST',
    });
    expect(done.updated).toBe(2);
    const row = (await service.list()).find((s) => s.name === sourceName)!;
    expect(row.products).toBe(3);
    expect(row.vendors.map((v) => [v.name, v.products]).sort()).toEqual([
      ['Bosch Direct', 1],
      ['FEBEST', 2],
    ]);
  });

  it('renames a vendor and its products, and refuses to delete one still in use', async () => {
    const febest = (await service.list())
      .find((s) => s.name === sourceName)!
      .vendors.find((v) => v.name === 'FEBEST')!;
    await service.renameVendor(febest.id, 'FEBEST Europe');
    expect((await sourceOf(ids[0])).stock_vendor).toBe('FEBEST Europe');
    await expect(service.deleteVendor(febest.id)).rejects.toThrow(/still use/);
  });

  it('renames a custom source with its products, never a built-in one', async () => {
    const list = await service.list();
    const builtin = list.find((s) => s.name === 'New vendor')!;
    await expect(service.renameSource(builtin.id, 'X')).rejects.toThrow(/built in/);
    const mine = list.find((s) => s.name === sourceName)!;
    const renamed = `${sourceName}`.slice(0, 36) + ' v2';
    await service.renameSource(mine.id, renamed);
    expect((await sourceOf(ids[1])).stock_source).toBe(renamed);
    await service.renameSource(mine.id, sourceName);
    expect((await sourceOf(ids[1])).stock_source).toBe(sourceName);
  });

  it('clears the source and vendor, then lets the empty source be deleted', async () => {
    const out = await service.assign({ ids, source: null });
    expect(out.updated).toBe(3);
    expect(await sourceOf(ids[0])).toEqual({ stock_source: null, stock_vendor: null });
    const mine = (await service.list()).find((s) => s.name === sourceName)!;
    expect(await service.deleteSource(mine.id)).toEqual({ deleted: true });
    expect((await service.list()).some((s) => s.name === sourceName)).toBe(false);
  });
});
