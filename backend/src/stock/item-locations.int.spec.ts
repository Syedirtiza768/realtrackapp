import { DataSource } from 'typeorm';
import { ItemLocationsService } from './item-locations.service.js';
import { StockAccessService, StockScope } from './stock-access.service.js';
import { CreateItemLocations1793900000000 } from '../migrations/1793900000000-CreateItemLocations.js';
import { WarehouseSheets1796100000000 } from '../migrations/1796100000000-WarehouseSheets.js';
import { createStockTestDb, STOCK_IT_URL } from './testing/stock-test-db.js';
import type { ImportLocationRowDto } from './dto/item-locations.dto.js';

const describeIt = STOCK_IT_URL ? describe : describe.skip;

const WH5 = '67153597-ad05-45d6-89e8-6cd3bce194c0';
const WH1 = '77154915-9738-446c-a1b5-4666ad17f45c';

const structure = {
  source: 'sellerpundit' as const,
  warehouses: [
    {
      id: WH5,
      warehouseCode: 'F5W5',
      warehouseName: 'Facility 5',
      warehouseAddress: 'SAJJAH, SHJ, UAE',
      isActive: true,
    },
    {
      id: WH1,
      warehouseCode: 'KAMRAN',
      warehouseName: 'Facility 1',
      isActive: true,
    },
  ],
  racks: [{ id: '2', rackCode: 'R1', warehouse_id: WH1 }],
  shelves: [{ id: '3', shelfCode: 'S3', rack_id: '2' }],
  bins: [{ id: '2', binCode: 'B1', shelf_id: '3', rack_id: '2' }],
};

const row = (o: Partial<ImportLocationRowDto>): ImportLocationRowDto => ({
  parentSku: 'P',
  ...o,
});

describeIt('ItemLocationsService (PostgreSQL integration)', () => {
  let ds: DataSource;
  let close: () => Promise<void>;
  let svc: ItemLocationsService;
  let org: string;
  let scope: StockScope;

  beforeAll(async () => {
    ({ ds, close } = await createStockTestDb());
    svc = new ItemLocationsService(ds, new StockAccessService(ds, {} as never));
    [{ id: org }] = await ds.query(
      `INSERT INTO organizations (name) VALUES ('Parts') RETURNING id`,
    );
    const [{ id: user }] = await ds.query(
      `INSERT INTO users (email) VALUES ('ops@example.test') RETURNING id`,
    );
    scope = { organizationId: org, userId: user, warehouseIds: null };
    await ds.query(
      `INSERT INTO warehouses (organization_id, code, name, is_default) VALUES ($1, 'MAIN', 'Main', true)`,
      [org],
    );
    await ds.query(
      `INSERT INTO catalog_products (sku, quantity, organization_id) VALUES ('BU2532', 3, $1)`,
      [org],
    );
    await ds.query(
      `INSERT INTO pim_products (sku) VALUES ('MER-BENZ-SLK-8667-DOOR-2-2')`,
    );
  }, 60_000);
  afterAll(async () => close?.());

  it('migration reverts and re-applies cleanly', async () => {
    const qr = ds.createQueryRunner();
    const m = new CreateItemLocations1793900000000();
    const sheets = new WarehouseSheets1796100000000();
    await qr.startTransaction();
    await sheets.down(qr);
    await m.down(qr);
    await m.up(qr);
    await m.up(qr); // IF NOT EXISTS everywhere
    await sheets.up(qr);
    await sheets.up(qr);
    await qr.commitTransaction();
    await qr.release();
    const [{ n }] = await ds.query(
      `SELECT count(*)::int n FROM information_schema.columns
        WHERE table_schema = current_schema() AND column_name = 'external_id'
          AND table_name IN ('warehouses','warehouse_locations','item_locations')`,
    );
    expect(n).toBe(3);
  });

  it('imports the storage structure: dry run writes nothing, a re-run changes nothing', async () => {
    const dry = await svc.importStructure(scope, {
      ...structure,
      dryRun: true,
    });
    expect(dry.warehouses.created).toBe(2);
    expect(dry.locations.created).toBe(3);
    const [{ n }] = await ds.query(
      `SELECT count(*)::int n FROM warehouses WHERE organization_id = $1`,
      [org],
    );
    expect(n).toBe(1);

    const real = await svc.importStructure(scope, {
      ...structure,
      dryRun: false,
    });
    expect(real).toMatchObject({
      warehouses: { created: 2 },
      locations: { created: 3 },
      skipped: [],
    });
    const locs = await ds.query(
      `SELECT code, rack, shelf, bin, external_id FROM warehouse_locations ORDER BY code`,
    );
    expect(locs.map((l: { code: string }) => l.code)).toEqual([
      'R1',
      'R1-S3',
      'R1-S3-B1',
    ]);
    expect(locs[2]).toMatchObject({
      rack: 'R1',
      shelf: 'S3',
      bin: 'B1',
      external_id: 'bin:2',
    });
    const [wh] = await ds.query(
      `SELECT is_default, address FROM warehouses WHERE code = 'F5W5'`,
    );
    expect(wh).toMatchObject({
      is_default: false,
      address: { raw: 'SAJJAH, SHJ, UAE' },
    });

    const again = await svc.importStructure(scope, {
      ...structure,
      dryRun: false,
    });
    expect(again.warehouses).toMatchObject({ created: 0, unchanged: 2 });
    expect(again.locations).toMatchObject({ created: 0, unchanged: 3 });
  });

  it('imports SKU rows without touching stock or product quantities', async () => {
    const rows = [
      row({
        parentSku: '0580000025',
        warehouseSku: 'BU2532',
        mappingId: '1',
        quantity: 1,
        warehouseId: WH1,
        warehouseCode: 'KAMRAN',
        batchNo: '13',
      }),
      row({
        parentSku: 'MER-BENZ-SLK-8667-DOOR-2-2',
        warehouseSku: 'MER-BENZ-SLK-8667-DOOR-2-2',
        mappingId: '2',
        quantity: 1,
        warehouseId: WH5,
        warehouseCode: 'F5W5',
      }),
      row({
        parentSku: '6700369820',
        warehouseSku: '6700369820',
        mappingId: '3',
        quantity: 2,
        warehouseId: WH1,
        warehouseCode: 'KAMRAN',
        rackId: '2',
        rackCode: 'R1',
        shelfId: '3',
        shelfCode: 'S3',
        binId: '2',
        binCode: 'B1',
      }),
      // Warehouse not in the structure file: created from the row's code and name.
      row({
        parentSku: 'X-9',
        warehouseSku: 'X-9\n',
        mappingId: '4',
        quantity: 0,
        warehouseId: 'f2-id',
        warehouseCode: 'F2W2',
        warehouseName: 'Facility 2',
      }),
      row({
        parentSku: '',
        warehouseSku: '',
        mappingId: '5',
        warehouseId: WH1,
      }),
    ];
    const dry = await svc.importRows(scope, {
      source: 'sellerpundit',
      rows,
      dryRun: true,
    });
    expect(dry).toMatchObject({
      created: 4,
      skipped: 1,
      knownInOmni: 2,
      warehousesCreated: 1,
    });
    expect(
      (await ds.query(`SELECT count(*)::int n FROM item_locations`))[0].n,
    ).toBe(0);

    const res = await svc.importRows(scope, {
      source: 'sellerpundit',
      rows,
      dryRun: false,
    });
    expect(res).toMatchObject({
      created: 4,
      skipped: 1,
      knownInOmni: 2,
      unknownSkuSamples: ['6700369820', 'X-9'],
    });
    const stored = await ds.query(
      `SELECT il.sku, il.parent_sku, w.code wh, l.code bin, il.batch_no, il.source_quantity
         FROM item_locations il JOIN warehouses w ON w.id = il.warehouse_id
         LEFT JOIN warehouse_locations l ON l.id = il.location_id ORDER BY il.sku`,
    );
    expect(stored).toEqual([
      {
        sku: '6700369820',
        parent_sku: null,
        wh: 'KAMRAN',
        bin: 'R1-S3-B1',
        batch_no: null,
        source_quantity: 2,
      },
      {
        sku: 'BU2532',
        parent_sku: '0580000025',
        wh: 'KAMRAN',
        bin: null,
        batch_no: '13',
        source_quantity: 1,
      },
      {
        sku: 'MER-BENZ-SLK-8667-DOOR-2-2',
        parent_sku: null,
        wh: 'F5W5',
        bin: null,
        batch_no: null,
        source_quantity: 1,
      },
      {
        sku: 'X-9',
        parent_sku: null,
        wh: 'F2W2',
        bin: null,
        batch_no: null,
        source_quantity: 0,
      },
    ]);
    // Nothing went through the stock ledger and no product quantity changed.
    const [counts] = await ds.query(
      `SELECT (SELECT count(*)::int FROM stock_levels) levels, (SELECT count(*)::int FROM stock_movements) movements,
              (SELECT count(*)::int FROM inventory_items) items, (SELECT quantity FROM catalog_products WHERE sku = 'BU2532') qty`,
    );
    expect(counts).toEqual({ levels: 0, movements: 0, items: 0, qty: 3 });
    expect(
      (
        await ds.query(
          `SELECT count(*)::int n FROM item_location_events WHERE event_type = 'imported'`,
        )
      )[0].n,
    ).toBe(4);

    const again = await svc.importRows(scope, {
      source: 'sellerpundit',
      rows,
      dryRun: false,
    });
    expect(again).toMatchObject({ created: 0, unchanged: 4, moved: 0 });
  });

  it('finds locations by stock label or parent SKU, lists and summarizes them', async () => {
    const { locations } = await svc.bySkus(scope, [
      '0580000025',
      'bu2532',
      'nope',
    ]);
    expect(locations['0580000025']).toHaveLength(1);
    expect(locations['BU2532']).toEqual(locations['0580000025']);
    expect(locations['NOPE']).toEqual([]);

    const list = await svc.list(scope, { q: 'merc' });
    expect(list.total).toBe(0);
    const search = await svc.list(scope, { q: 'BENZ' });
    expect(search.items.map((i: { sku: string }) => i.sku)).toEqual([
      'MER-BENZ-SLK-8667-DOOR-2-2',
    ]);
    const unbinned = await svc.list(scope, { filter: 'unbinned' });
    expect(unbinned.total).toBe(3);

    const summary = await svc.summary(scope);
    expect(summary).toMatchObject({
      total: 4,
      unbinned: 3,
      needsPush: 0,
      fromSellerPundit: 4,
    });
  });

  it('moves an item in Omni, records history, and keeps that edit on the next import', async () => {
    const [{ id }] = await ds.query(
      `SELECT id FROM item_locations WHERE sku = 'BU2532'`,
    );
    const [{ id: f5 }] = await ds.query(
      `SELECT id FROM warehouses WHERE code = 'F5W5'`,
    );
    const [{ id: bin }] = await ds.query(
      `SELECT id FROM warehouse_locations WHERE code = 'R1-S3-B1'`,
    );

    await expect(
      svc.update(scope, id, { warehouseId: f5, locationId: bin }),
    ).rejects.toThrow('different warehouse');

    const moved = await svc.update(scope, id, {
      warehouseId: f5,
      note: 'Moved to Facility 5',
    });
    expect(moved).toMatchObject({
      warehouseCode: 'F5W5',
      locationId: null,
      needsPush: true,
      updatedByEmail: 'ops@example.test',
    });
    const history = await svc.history(scope, id);
    expect(history[0]).toMatchObject({
      eventType: 'moved',
      fromWarehouseCode: 'KAMRAN',
      toWarehouseCode: 'F5W5',
      actorEmail: 'ops@example.test',
    });

    // Same import again: the source still says KAMRAN, the person's move wins.
    const rows = [
      row({
        parentSku: '0580000025',
        warehouseSku: 'BU2532',
        mappingId: '1',
        quantity: 4,
        warehouseId: WH1,
        warehouseCode: 'KAMRAN',
        batchNo: '13',
      }),
    ];
    const kept = await svc.importRows(scope, {
      source: 'sellerpundit',
      rows,
      dryRun: false,
    });
    expect(kept).toMatchObject({ keptOmniEdits: 1, updated: 1, moved: 0 });
    expect(await svc.get(scope, id)).toMatchObject({
      warehouseCode: 'F5W5',
      sourceQuantity: 4,
      needsPush: true,
    });

    const overwritten = await svc.importRows(scope, {
      source: 'sellerpundit',
      rows,
      dryRun: false,
      overwriteOmniEdits: true,
    });
    expect(overwritten).toMatchObject({ moved: 1 });
    expect(await svc.get(scope, id)).toMatchObject({
      warehouseCode: 'KAMRAN',
      needsPush: false,
      editedInOmniAt: null,
    });
  });

  it('creates an Omni-only location and refuses a duplicate in the same warehouse', async () => {
    const [{ id: main }] = await ds.query(
      `SELECT id FROM warehouses WHERE code = 'MAIN'`,
    );
    const created = await svc.create(scope, {
      sku: 'NEW-1',
      warehouseId: main,
      batchNo: 'B7',
    });
    expect(created).toMatchObject({
      source: 'omni',
      warehouseCode: 'MAIN',
      batchNo: 'B7',
      needsPush: false,
    });
    await expect(
      svc.create(scope, { sku: 'new-1', warehouseId: main }),
    ).rejects.toThrow('already has a location');
  });

  it('limits a warehouse-restricted user to their warehouses', async () => {
    const [{ id: main }] = await ds.query(
      `SELECT id FROM warehouses WHERE code = 'MAIN'`,
    );
    const restricted: StockScope = { ...scope, warehouseIds: [main] };
    const list = await svc.list(restricted, {});
    expect(list.items.map((i: { sku: string }) => i.sku)).toEqual(['NEW-1']);
    const [{ id: other }] = await ds.query(
      `SELECT id FROM item_locations WHERE sku = 'BU2532'`,
    );
    await expect(
      svc.update(restricted, other, { batchNo: 'x' }),
    ).rejects.toThrow('do not have access');
  });
});
