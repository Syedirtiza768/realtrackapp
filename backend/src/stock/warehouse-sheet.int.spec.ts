import { DataSource } from 'typeorm';
import { ItemLocationsService } from './item-locations.service.js';
import { StockAccessService, StockScope } from './stock-access.service.js';
import { createStockTestDb, STOCK_IT_URL } from './testing/stock-test-db.js';
import { skuKey, skuKeySql } from './warehouse-sheet.util.js';

const describeIt = STOCK_IT_URL ? describe : describe.skip;

describeIt('Warehouse sheets (PostgreSQL integration)', () => {
  let ds: DataSource;
  let close: () => Promise<void>;
  let svc: ItemLocationsService;
  let scope: StockScope;
  let org: string;
  let store: string;
  let usId: string;
  let n = 0;

  const order = async (
    sku: string,
    status: string | null,
    o: { at?: string; fulfillment?: string; org?: string; qty?: number } = {},
  ) => {
    let storeId = store;
    if (o.org)
      [{ id: storeId }] = await ds.query(
        `INSERT INTO stores (organization_id) VALUES ($1) RETURNING id`,
        [o.org],
      );
    const [{ id }] = await ds.query(
      `INSERT INTO orders (store_id, external_order_id, buyer_username, channel_status, channel_status_detail, ordered_at)
       VALUES ($1, $2, 'a-buyer', $3, $4, COALESCE($5::timestamptz, now())) RETURNING id`,
      [
        storeId,
        `O-${++n}`,
        status,
        { fulfillment: o.fulfillment ?? 'NOT_STARTED' },
        o.at ?? null,
      ],
    );
    await ds.query(
      `INSERT INTO order_items (order_id, sku, quantity) VALUES ($1, $2, $3)`,
      [id, sku, o.qty ?? 1],
    );
    return id as string;
  };
  const row = async (sku: string, warehouse = 'US') => {
    const [r] = await ds.query(
      `SELECT il.id FROM item_locations il JOIN warehouses w ON w.id = il.warehouse_id WHERE il.sku = $1 AND w.code = $2`,
      [sku, warehouse],
    );
    return svc.get(scope, r.id);
  };
  const imp = (
    rows: Array<{ sku: string; box?: string; quantity?: number }>,
    more: object = {},
  ) =>
    svc.importSheet(scope, {
      warehouseId: usId,
      dryRun: false,
      rows,
      ...more,
    });

  beforeAll(async () => {
    ({ ds, close } = await createStockTestDb());
    svc = new ItemLocationsService(ds, new StockAccessService(ds, {} as never));
    [{ id: org }] = await ds.query(
      `INSERT INTO organizations (name) VALUES ('Fashion') RETURNING id`,
    );
    const [{ id: user }] = await ds.query(
      `INSERT INTO users (email) VALUES ('ops@example.test') RETURNING id`,
    );
    scope = { organizationId: org, userId: user, warehouseIds: null };
    [{ id: usId }] = await ds.query(
      `INSERT INTO warehouses (organization_id, code, name) VALUES ($1, 'US', 'US stock') RETURNING id`,
      [org],
    );
    [{ id: store }] = await ds.query(
      `INSERT INTO stores (organization_id, store_name) VALUES ($1, 'Shop') RETURNING id`,
      [org],
    );
    await ds.query(
      `INSERT INTO catalog_products (sku, title, organization_id) VALUES
        ('FA1-001', 'Shirt', $1), ('FA25 -5511', 'Old spelling', $1), ('FA25-5511', 'Jacket', $1),
        ('AV1-018-SU', 'Dress', $1), ('AV2-020-SU', 'Skirt', $1), ('AV2-020-SA', 'Skirt', $1),
        ('FA3-003', 'Jeans', $1), ('FA4-004', 'Coat', $1), ('FA5-005', 'Socks', $1)`,
      [org],
    );
  }, 60_000);
  afterAll(async () => close?.());

  it('writes the same SKU key in SQL and in code', async () => {
    const skus = ['FA25 -5511', ' av10--1424 ', 'AVP_MTH', '-x-', 'É-1', '  '];
    const [{ keys }] = await ds.query(
      `SELECT array_agg(${skuKeySql('x')} ORDER BY i) AS keys FROM unnest($1::text[]) WITH ORDINALITY t(x, i)`,
      [skus],
    );
    expect(keys).toEqual(skus.map(skuKey));
  });

  it('checks first: a dry run reports everything and saves nothing', async () => {
    const report = await svc.importSheet(scope, {
      newWarehouse: { code: 'kbs', name: 'KBS' },
      rows: [
        { sku: 'FA1-001', box: 'Box# 31' },
        { sku: 'AV1-018 ', box: 'Box# 31' },
        { sku: 'NEW-9', box: '0' },
      ],
    });
    expect(report).toMatchObject({
      dryRun: true,
      created: 3,
      knownInOmni: 2,
      locationsCreated: 1,
      warehouse: { code: 'KBS', created: true },
      unknownSkuSamples: ['NEW-9'],
      respelled: {
        count: 1,
        samples: [{ sheet: 'AV1-018', sku: 'AV1-018-SU' }],
      },
      states: { in_stock: 3 },
    });
    const [counts] = await ds.query(
      `SELECT (SELECT count(*)::int FROM item_locations) rows, (SELECT count(*)::int FROM warehouses) warehouses,
              (SELECT count(*)::int FROM warehouse_locations) boxes`,
    );
    expect(counts).toEqual({ rows: 0, warehouses: 1, boxes: 0 });
  });

  it('puts each item in its box under the catalogue spelling', async () => {
    const report = await imp([
      { sku: 'FA1-001', box: 'BOX-1 ' },
      { sku: 'FA25  -5511', box: 'B0X 23' },
      { sku: 'AV1-018', box: '7' },
      // Two catalogue items could be meant: the sheet's own spelling stays.
      { sku: 'AV2-020', box: '7' },
      { sku: 'FA3-003', box: 'K' },
      { sku: 'FA3 -003', box: 'S' },
      { sku: '--', box: 'S' },
      { sku: 'FA5-005', quantity: 3 },
    ]);
    expect(report).toMatchObject({ rows: 8, created: 6, skipped: 2 });
    expect(report.problems.map((p) => p.reason)).toEqual([
      'Listed twice: BOX-K and BOX-S. The first one is used.',
      'This is not a SKU',
    ]);
    const { items } = await svc.list(scope, {});
    expect(
      items.map((i: Record<string, unknown>) => [
        i.sku,
        i.locationCode,
        i.onHand,
        i.state,
        i.title,
      ]),
    ).toEqual([
      ['AV1-018-SU', 'BOX-7', 1, 'in_stock', 'Dress'],
      ['AV2-020', 'BOX-7', 1, 'in_stock', null],
      ['FA1-001', 'BOX-1', 1, 'in_stock', 'Shirt'],
      ['FA25-5511', 'BOX-23', 1, 'in_stock', 'Jacket'],
      ['FA3-003', 'BOX-K', 1, 'in_stock', 'Jeans'],
      ['FA5-005', null, 3, 'in_stock', 'Socks'],
    ]);
    // Nothing went near stock quantities.
    const [counts] = await ds.query(
      `SELECT (SELECT count(*)::int FROM stock_levels) levels, (SELECT count(*)::int FROM inventory_items) items`,
    );
    expect(counts).toEqual({ levels: 0, items: 0 });
  });

  it('reserves an item when it sells, takes it out when it ships, frees it when cancelled', async () => {
    // The order carries the catalogue's other spelling.
    const id = await order('FA25 -5511', 'awaiting_shipment');
    expect(await row('FA25-5511')).toMatchObject({
      state: 'reserved',
      onHand: 1,
      reserved: 1,
      orders: [{ store: 'Shop', status: 'awaiting_shipment' }],
    });
    expect(JSON.stringify(await row('FA25-5511'))).not.toContain('a-buyer');

    await ds.query(
      `UPDATE orders SET channel_status = 'shipped' WHERE id = $1`,
      [id],
    );
    expect(await row('FA25-5511')).toMatchObject({ state: 'sent', onHand: 0 });
    const shown = (await svc.list(scope, {})).items.map(
      (i: { sku: string }) => i.sku,
    );
    expect(shown).not.toContain('FA25-5511');
    const sent = await svc.list(scope, { filter: 'sent' });
    expect(sent.items.map((i: { sku: string }) => i.sku)).toEqual([
      'FA25-5511',
    ]);
    expect(await svc.summary(scope)).toMatchObject({
      total: 5,
      sent: 1,
      reserved: 0,
      followed: 6,
    });

    await ds.query(
      `UPDATE orders SET channel_status = 'cancelled' WHERE id = $1`,
      [id],
    );
    expect(await row('FA25-5511')).toMatchObject({
      state: 'in_stock',
      onHand: 1,
    });
  });

  it('knows a refund before shipping from one after it', async () => {
    const id = await order('FA1-001', 'refunded');
    expect((await row('FA1-001')).state).toBe('in_stock');
    await ds.query(
      `UPDATE orders SET channel_status_detail = '{"fulfillment":"FULFILLED"}' WHERE id = $1`,
      [id],
    );
    expect((await row('FA1-001')).state).toBe('sent');

    // It came back: earlier orders stop counting, a new sale counts again.
    const { id: rowId } = await row('FA1-001');
    const back = await svc.update(scope, rowId, { backInStock: true });
    expect(back).toMatchObject({
      state: 'in_stock',
      needsPush: false,
      editedInOmniAt: null,
      orders: [],
    });
    expect((await svc.history(scope, rowId))[0]).toMatchObject({
      eventType: 'updated',
      note: 'Back in stock',
    });
    // The next sheet doesn't undo it.
    await imp([{ sku: 'FA1-001', box: '1' }], { salesFrom: '2020-01-01' });
    expect((await row('FA1-001')).state).toBe('in_stock');
    await order('FA1-001', 'awaiting_shipment');
    expect((await row('FA1-001')).state).toBe('reserved');
  });

  it('counts pieces, and only orders of this workspace', async () => {
    const [{ id: other }] = await ds.query(
      `INSERT INTO organizations (name) VALUES ('Parts') RETURNING id`,
    );
    await order('FA5-005', 'shipped', { org: other, qty: 3 });
    await order('FA5-005', 'shipped');
    await order('FA5-005', 'awaiting_shipment');
    expect(await row('FA5-005')).toMatchObject({
      onHand: 2,
      reserved: 1,
      state: 'in_stock',
    });
  });

  it('can leave out orders from before the sheet', async () => {
    await order('FA3-003', 'shipped', { at: '2026-01-05' });
    expect((await row('FA3-003')).state).toBe('sent');
    await imp([{ sku: 'FA3-003', box: 'K' }], { salesFrom: '2026-02-01' });
    expect((await row('FA3-003')).state).toBe('in_stock');
  });

  it('asks a person when an item sits in two warehouses and one was sold', async () => {
    const two = {
      warehouseId: undefined,
      newWarehouse: { code: 'KBS', name: 'KBS' },
    };
    await imp([{ sku: 'FA4-004', box: '1' }]);
    await imp([{ sku: 'FA4-004', box: 'A5' }], two);
    expect(await row('FA4-004')).toMatchObject({
      state: 'in_stock',
      alsoIn: 'KBS',
    });
    await order('FA4-004', 'shipped');
    expect((await row('FA4-004')).state).toBe('check');
    expect((await row('FA4-004', 'KBS')).state).toBe('check');
    expect((await svc.list(scope, { filter: 'check' })).total).toBe(2);
    await order('FA4-004', 'shipped');
    expect((await row('FA4-004')).state).toBe('sent');

    await expect(imp([{ sku: 'X-1' }], two)).rejects.toThrow(
      'already a warehouse with the code KBS',
    );
    await expect(
      svc.importSheet(scope, { rows: [{ sku: 'X-1' }] }),
    ).rejects.toThrow('Choose the warehouse');
  });

  it('updates the same rows next time, and reports what is no longer listed', async () => {
    const moved = await row('AV1-018-SU');
    await svc.update(scope, moved.id, { batchNo: 'by hand' });
    const sheet = [
      { sku: 'AV1-018-SU', box: '8' },
      { sku: 'AV2-020', box: '9' },
    ];
    const before = (
      await ds.query(`SELECT count(*)::int n FROM item_locations`)
    )[0].n;
    const check = await imp(sheet, { dryRun: true, removeMissing: true });
    // The sheet now writes AV1-018 in full: another key, but the same catalogue item.
    expect(check).toMatchObject({ created: 0, moved: 1, keptOmniEdits: 1 });
    expect(check.missing).toMatchObject({ count: 5, removed: true });
    const real = await imp(sheet, { removeMissing: true });
    expect(real.missing.count).toBe(5);
    expect(
      (await ds.query(`SELECT count(*)::int n FROM item_locations`))[0].n,
    ).toBe(before);
    expect((await row('AV2-020')).locationCode).toBe('BOX-9');
    expect((await row('AV1-018-SU')).locationCode).toBe('BOX-7');
    expect((await row('FA5-005')).state).toBe('removed');
    expect((await row('FA4-004', 'KBS')).state).not.toBe('removed');
    // Listed again: it is back.
    await imp([...sheet, { sku: 'FA5-005', quantity: 3 }]);
    expect((await row('FA5-005')).onHand).toBe(2);
  });

  it('follows an item added by hand with a quantity from that moment on', async () => {
    await order('HAND-1', 'shipped', { at: '2026-01-05' });
    const made = await svc.create(scope, {
      sku: 'HAND-1',
      warehouseId: usId,
      quantity: 1,
    });
    expect(made).toMatchObject({ state: 'in_stock', onHand: 1 });
    await order('hand 1', 'awaiting_shipment');
    expect((await row('HAND-1')).state).toBe('reserved');
    const { locations } = await svc.bySkus(scope, ['hand 1', 'nope']);
    expect(locations['HAND 1']).toHaveLength(1);
    expect(locations['NOPE']).toEqual([]);
  });
});
