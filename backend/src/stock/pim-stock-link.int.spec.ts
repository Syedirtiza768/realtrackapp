import { DataSource } from 'typeorm';
import { LinkInventoryItemsToPim1795400000000 } from '../migrations/1795400000000-LinkInventoryItemsToPim.js';
import { PimStockLinkService } from './pim-stock-link.service.js';
import { createStockTestDb, STOCK_IT_URL } from './testing/stock-test-db.js';

const describeIt = STOCK_IT_URL ? describe : describe.skip;

describeIt('PimStockLinkService (PostgreSQL integration)', () => {
  let ds: DataSource;
  let close: () => Promise<void>;
  let service: PimStockLinkService;

  beforeAll(async () => {
    ({ ds, close } = await createStockTestDb());
    service = new PimStockLinkService(ds);
  }, 60_000);
  afterAll(async () => close?.());

  async function org(name: string, items: Array<[string, string?, string?]>) {
    const [{ id }] = await ds.query(
      `INSERT INTO organizations (name) VALUES ($1) RETURNING id`,
      [name],
    );
    for (const [sku, vertical = 'automotive', status = 'active'] of items)
      await ds.query(
        `INSERT INTO inventory_items (organization_id, sku, vertical, status) VALUES ($1, $2, $3, $4)`,
        [id, sku, vertical, status],
      );
    return { organizationId: id as string, userId: null, warehouseIds: null };
  }
  const linkedSkus = async (organizationId: string) =>
    (
      await ds.query(
        `SELECT i.sku, p.sku AS pim FROM inventory_items i JOIN pim_products p ON p.id = i.pim_product_id
          WHERE i.organization_id = $1 ORDER BY i.sku`,
        [organizationId],
      )
    ).map((r: { sku: string; pim: string }) => [r.sku, r.pim]);

  it('links only certain matches, writes nothing on a dry run, and changes no stock', async () => {
    await ds.query(`INSERT INTO pim_products (sku, quantity, stock_source) VALUES
      ('AB-1', 5, 'vendor'), ('Dup-1', 1, 'vendor'), ('DUP-1', 1, 'vendor'), ('TWO-1', 1, 'csku'), ('LONELY', 7, 'febest'), ('BI-1', 1, NULL)`);
    const scope = await org('Shop', [
      [' ab-1 '],
      ['dup-1'],
      ['TWO-1'],
      ['two-1'],
      ['NOPE'],
      ['BI-1', 'business_industrial'],
      ['LONELY', 'automotive', 'archived'],
    ]);

    const dry = await service.link(scope, true);
    expect(dry).toMatchObject({
      dryRun: true,
      linkedNow: 0,
      items: {
        linkable: 1,
        duplicate_pim_sku: 1,
        duplicate_item_sku: 2,
        no_pim_product: 1,
      },
      quantities: { compared: 1, different: 1, pimUnits: 5, onHandUnits: 0 },
    });
    expect(dry.samples).toContainEqual({
      state: 'no_pim_product',
      sku: 'NOPE',
    });
    expect(dry.products).toContainEqual({
      stockSource: 'febest',
      products: 1,
      units: 7,
      withItem: 0,
    });
    expect(await linkedSkus(scope.organizationId)).toEqual([]);

    const done = await service.link(scope, false);
    expect(done).toMatchObject({ linkedNow: 1, items: { linked: 1 } });
    expect(await linkedSkus(scope.organizationId)).toEqual([
      [' ab-1 ', 'AB-1'],
    ]);
    expect((await service.link(scope, false)).linkedNow).toBe(0);

    const [{ n }] = await ds.query(
      `SELECT count(*)::int n FROM stock_movements`,
    );
    expect(n).toBe(0);
    const [{ units }] = await ds.query(
      `SELECT sum(quantity)::int units FROM pim_products`,
    );
    expect(units).toBe(16);
  });

  it('keeps workspaces apart and allows one item per product in each', async () => {
    const other = await org('Other', [['AB-1']]);
    expect((await service.link(other, false)).linkedNow).toBe(1);
    // Relabelled after linking: a second item now claims the same product.
    await ds.query(
      `UPDATE inventory_items SET sku = 'OLD' WHERE organization_id = $1`,
      [other.organizationId],
    );
    await ds.query(
      `INSERT INTO inventory_items (organization_id, sku) VALUES ($1, 'AB-1')`,
      [other.organizationId],
    );
    const again = await service.link(other, false);
    expect(again).toMatchObject({
      linkedNow: 0,
      items: { linked: 1, product_taken: 1 },
    });
  });

  it('keeps the item when its PIM product is removed, and the migration reverts', async () => {
    await ds.query(`DELETE FROM pim_products WHERE sku = 'AB-1'`);
    const [{ n }] = await ds.query(
      `SELECT count(*)::int n FROM inventory_items WHERE pim_product_id IS NOT NULL`,
    );
    expect(n).toBe(0);
    const qr = ds.createQueryRunner();
    const m = new LinkInventoryItemsToPim1795400000000();
    await m.down(qr);
    await m.up(qr);
    await m.up(qr);
    await qr.release();
  });
});
