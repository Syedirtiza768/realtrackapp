/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-base-to-string */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { PimService } from '../catalog-import/pim/pim.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { ItemLocationsService } from '../stock/item-locations.service.js';
import { StockAccessService } from '../stock/stock-access.service.js';
import { GoogleSheetsClient } from './google-sheets.client.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreOrderActionsService } from './store-order-actions.service.js';
import { StoreOrdersService } from './store-orders.service.js';
import {
  inStoreVertical,
  StoreWorkspaceAccess,
} from './store-vertical.scope.js';
import type { SheetMode } from './warehouse-orders.dto.js';
import { WarehouseOrdersService } from './warehouse-orders.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

const HEAD = [
  'S.No',
  'Order ID',
  'Item Name',
  'SKU',
  'Box#',
  'Customer Details',
  '',
  'Weight',
  'Tracking',
  'Carrier',
  'COST',
  'URL',
  'Status',
  'Reason',
];
const US = 'us-sheet-000000000000000000000';
const UK = 'uk-sheet-000000000000000000000';

/** A stand-in for Google: one tab per file, answering over fetch like the real one. */
class FakeGoogle {
  cells: Record<string, string[][]> = {};
  mime = 'application/vnd.google-apps.spreadsheet';
  canEdit = true;
  writes = 0;
  /** 'lost' = the row is written, but no answer comes. */
  next: 'ok' | 'refuse' | 'lost' | 'dead' = 'ok';
  beforeRead: (() => void) | null = null;

  fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const at = String(input);
    const json = (body: object, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));
    if (at.includes('oauth2'))
      return json({ access_token: 't', expires_in: 3600 });
    if (at.includes('/drive/'))
      return json({
        mimeType: this.mime,
        capabilities: { canEdit: this.canEdit },
      });
    const id = /spreadsheets\/([\w-]+)/.exec(at)![1];
    if (!this.cells[id])
      return json(
        { error: { message: 'The caller does not have permission' } },
        403,
      );
    if (at.includes(':batchUpdate'))
      return this.write(id, String(init?.body), json);
    if (at.includes('/values/')) {
      this.beforeRead?.();
      return json({ values: this.cells[id] });
    }
    return json({
      properties: { title: 'Test sheet', timeZone: 'America/New_York' },
      sheets: [
        {
          properties: {
            sheetId: 5,
            title: 'Orders',
            gridProperties: { rowCount: 500 },
          },
        },
      ],
    });
  });

  private write(
    id: string,
    body: string,
    json: (b: object, s?: number) => Promise<Response>,
  ) {
    const how = this.next;
    this.next = 'ok';
    if (how === 'refuse')
      return json({ error: { message: 'This range is protected' } }, 400);
    if (how === 'dead') return Promise.reject(new Error('socket hang up'));
    const { requests } = JSON.parse(body) as {
      requests: [
        {
          insertDimension: { range: { startIndex: number; endIndex: number } };
        },
        {
          updateCells: {
            start: { rowIndex: number };
            rows: Array<{
              values: Array<{ userEnteredValue?: Record<string, unknown> }>;
            }>;
          };
        },
      ];
    };
    const { startIndex, endIndex } = requests[0].insertDimension.range;
    const rows = this.cells[id];
    rows.splice(
      startIndex,
      0,
      ...Array.from({ length: endIndex - startIndex }, () => [] as string[]),
    );
    requests[1].updateCells.rows.forEach((r, i) => {
      rows[startIndex + i] = r.values.map((v) =>
        String(Object.values(v.userEnteredValue ?? {})[0] ?? ''),
      );
    });
    this.writes++;
    return how === 'lost' ? Promise.reject(new Error('timeout')) : json({});
  }

  row = (id: string, order: string) =>
    this.cells[id].filter((r) => r[1] === order);
  type(id: string, order: string, column: string, text: string) {
    this.row(id, order)[0][HEAD.indexOf(column)] = text;
  }
}

suite('Orders on the warehouse sheets with PostgreSQL', () => {
  let db: DataSource;
  let service: WarehouseOrdersService;
  let google: FakeGoogle;
  const realFetch = global.fetch;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    conn: randomUUID(),
    store: randomUUID(),
    parts: randomUUID(),
    us: randomUUID(),
    uk: randomUUID(),
    khi: randomUUID(),
  };
  const user = Object.assign(new User(), {
    id: id.user,
    storeAccessAll: true,
    name: 'Tester',
  });
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  let permissions: Set<string>;
  let n = 0;

  // ─── A stand-in for eBay ───
  let ebay: Map<
    string,
    { state: string; sent: Set<string>; lines: string[]; address: boolean }
  >;
  let sent: Array<{
    order: string;
    body: {
      lineItems: Array<{ lineItemId: string }>;
      trackingNumber?: string;
      shippingCarrierCode?: string;
    };
  }>;
  let shipFails: Error | null;
  const view = (number: string) => {
    const e = ebay.get(number)!;
    const done = e.lines.filter((l) => e.sent.has(l)).length;
    return {
      orderId: number,
      orderFulfillmentStatus:
        done === 0
          ? 'NOT_STARTED'
          : done === e.lines.length
            ? 'FULFILLED'
            : 'IN_PROGRESS',
      orderPaymentStatus: 'PAID',
      cancelStatus: { cancelState: e.state },
      lineItems: e.lines.map((l) => ({
        lineItemId: l,
        quantity: 1,
        lineItemFulfillmentStatus: e.sent.has(l) ? 'FULFILLED' : 'NOT_STARTED',
      })),
      fulfillmentStartInstructions: [
        {
          shippingStep: {
            shipTo: e.address
              ? {
                  fullName: 'Test Person',
                  contactAddress: {
                    addressLine1: '1 Test St',
                    city: 'Testville',
                    stateOrProvince: 'TX',
                    postalCode: '00000',
                    countryCode: 'US',
                  },
                  primaryPhone: { phoneNumber: '000' },
                }
              : {},
          },
        },
      ],
    };
  };
  const fulfillment = {
    getOrder: jest.fn((_s: string, number: string) =>
      Promise.resolve(view(number)),
    ),
    getShippingFulfillments: () => Promise.resolve([]),
    createShippingFulfillment: jest.fn(
      (_s: string, order: string, body: (typeof sent)[number]['body']) => {
        if (shipFails) return Promise.reject(shipFails);
        sent.push({ order, body });
        for (const l of body.lineItems) ebay.get(order)!.sent.add(l.lineItemId);
        return Promise.resolve({});
      },
    ),
  };

  const fashion = <T>(work: () => Promise<T>) =>
    inStoreVertical('fashion', work);
  const page = () => fashion(() => service.page(user, org));
  const lineOf = async (order: string) =>
    (await page()).lines.find((l) => l.orderNumber === order);
  const connect = (
    warehouseId: string,
    sheet: string,
    mode: SheetMode,
    autoTracking = false,
  ) =>
    fashion(() =>
      service.saveSheet(user, {
        organizationId: org,
        warehouseId,
        link: `https://docs.google.com/spreadsheets/d/${sheet}/edit#gid=0`,
        tab: 'Orders',
        mode,
        autoTracking,
      }),
    );
  const setState = (order: string, status: string) =>
    db.query(
      `UPDATE orders SET channel_status = $2 WHERE external_order_id = $1`,
      [order, status],
    );
  /** An order as the order poll saves it. */
  const order = async (
    skus: Array<string | null>,
    over: { store?: string; status?: string; at?: string } = {},
  ) => {
    const number = `10-${String(++n).padStart(5, '0')}-${org.slice(0, 5).replace(/\D/g, '7')}`;
    const lines = skus.map((_, i) => `${number}-L${i}`);
    ebay.set(number, {
      state: 'NONE_REQUESTED',
      sent: new Set(),
      lines,
      address: true,
    });
    const [o] = await db.query<Array<{ id: string }>>(
      `INSERT INTO orders (channel, store_id, external_order_id, channel_status, ordered_at, shipping_name, shipping_address_1, shipping_city, shipping_zip, shipping_country)
       VALUES ('ebay', $1, $2, $3, COALESCE($4::timestamptz, now() + interval '1 second'), 'Test Person', '1 Test St', 'Testville', '00000', 'US') RETURNING id`,
      [
        over.store ?? id.store,
        number,
        over.status ?? 'awaiting_shipment',
        over.at ?? null,
      ],
    );
    for (const [i, sku] of skus.entries())
      await db.query(
        `INSERT INTO order_items (order_id, title, sku, quantity, unit_price, total_price, external_item_id, external_listing_id) VALUES ($1, 'Coat', $2, 1, 40, 40, $3, '110000000001')`,
        [o.id, sku, lines[i]],
      );
    return number;
  };

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'WO', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) VALUES ($1::uuid, $1::uuid::text || '@example.test', 'x', 'Tester')`,
      [id.user],
    );
    await db.query(
      `INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'editor')`,
      [org, id.user],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [id.conn, id.user],
    );
    for (const [store, name, vertical] of [
      [id.store, 'Shop', 'fashion'],
      [id.parts, 'Parts', 'automotive'],
    ]) {
      await db.query(
        `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id, vertical_config)
         VALUES ($1, $2, $3, 'ebay', $4, 'active', 'EBAY_US', jsonb_build_object('ownerVertical', $5::text, 'defaultVertical', $5::text))`,
        [store, org, id.conn, name, vertical],
      );
      await db.query(
        `INSERT INTO connected_ebay_accounts (organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status) VALUES ($1, $2, $3::uuid, $3::uuid::text, 'A', 'active')`,
        [org, id.conn, store],
      );
    }
    for (const [w, code] of [
      [id.us, 'US1'],
      [id.uk, 'UK1'],
      [id.khi, 'KHI1'],
    ])
      await db.query(
        `INSERT INTO warehouses (id, organization_id, code, name) VALUES ($1, $2, $3, $3)`,
        [w, org, code],
      );
    const [bin] = await db.query<Array<{ id: string }>>(
      `INSERT INTO warehouse_locations (organization_id, warehouse_id, code) VALUES ($2, $1, 'BOX-21') RETURNING id`,
      [id.us, org],
    );
    for (const [sku, w, location] of [
      ['US-1', id.us, bin.id],
      ['US-2', id.us, bin.id],
      ['UK-1', id.uk, null],
      ['KHI-1', id.khi, null],
      ['TWO-1', id.us, null],
      ['TWO-1', id.uk, null],
    ])
      await db.query(
        `INSERT INTO item_locations (organization_id, sku, warehouse_id, location_id, source, source_quantity) VALUES ($1, $2, $3, $4, 'warehouse_sheet', 50)`,
        [org, sku, w, location],
      );
    global.fetch = ((...a: Parameters<typeof fetch>) =>
      google.fetch(...a)) as typeof fetch;
  }, 60_000);

  afterAll(async () => {
    global.fetch = realFetch;
    await db?.query(
      `DELETE FROM orders WHERE store_id IN (SELECT id FROM stores WHERE organization_id = $1)`,
      [org],
    );
    await db?.query(`DELETE FROM item_locations WHERE organization_id = $1`, [
      org,
    ]);
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  beforeEach(async () => {
    await db.query(
      `DELETE FROM orders WHERE store_id IN (SELECT id FROM stores WHERE organization_id = $1)`,
      [org],
    );
    await db.query(
      `DELETE FROM warehouse_order_sheets WHERE organization_id = $1`,
      [org],
    );
    google = new FakeGoogle();
    google.cells = {
      [US]: [
        ['', 'NEW'],
        [...HEAD],
        [
          '1 Dec Shop',
          '99-99999-99999',
          'x',
          'OLD',
          '3',
          'Someone',
          '',
          '',
          '9400111122223333444400',
          'USPS',
          '',
          '',
          'done',
        ],
      ],
      [UK]: [[...HEAD]],
    };
    ebay = new Map();
    sent = [];
    shipFails = null;
    permissions = new Set([
      'fashion.access',
      'store_workspace.orders.view',
      'store_workspace.orders.manage',
      'stock.warehouses.manage',
    ]);
    fulfillment.getOrder.mockClear();
    const rbac = {
      userHasPermission: (_u: string, k: string) =>
        Promise.resolve(permissions.has(k)),
      getPermissionKeysForUser: () => Promise.resolve(permissions),
    } as never;
    const config = {
      get: (k: string, d?: string) =>
        k === 'GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY'
          ? JSON.stringify({
              client_email: 'robot@example.test',
              private_key: privateKey,
            })
          : d,
    } as unknown as ConfigService;
    const automotive = new AutomotiveAccessScopeService(
      new UserOrganizationService(
        db.getRepository(Organization),
        db.getRepository(OrganizationMember),
        db.getRepository(User),
      ),
      config,
    );
    const access = new StoreAccessService(
      db.getRepository(UserStoreAssignment),
      db.getRepository(Store),
    );
    const lists = new StoreListsService(
      db,
      automotive,
      access,
      new PimService(db, automotive, null as never, null as never, access),
      null as never,
      config,
      new EbayMarketplaceConfigService(),
    );
    const orders = new StoreOrdersService(
      db,
      new StoreOrderActionsService(db, lists, rbac),
      fulfillment as never,
      null as never,
      {
        applyChannelStatus: (o: { id: string }, e: ReturnType<typeof view>) =>
          db.query(`UPDATE orders SET channel_status = $2 WHERE id = $1`, [
            o.id,
            e.orderFulfillmentStatus === 'FULFILLED'
              ? 'shipped'
              : 'partly_shipped',
          ]),
      } as never,
      { recordShipment: () => Promise.resolve() } as never,
    );
    const warehouses = new StockAccessService(db as never, null as never);
    service = new WarehouseOrdersService(
      db,
      new GoogleSheetsClient(config),
      new ItemLocationsService(db, warehouses),
      fulfillment as never,
      orders,
      lists,
      new StoreWorkspaceAccess(rbac),
      rbac,
      {
        runIfLeader: (_n: string, _t: number, f: () => Promise<void>) => f(),
      } as never,
    );
  });

  it('does nothing until a sheet is switched on', async () => {
    await order(['US-1']);
    await service.sweep();
    expect(google.fetch).not.toHaveBeenCalled();
    expect((await page()).lines).toEqual([]);
  });

  it('writes a new order once, below the last row, with box, link and address', async () => {
    await connect(id.us, US, 'on');
    const old = await order(['US-1'], { at: '2026-01-01' });
    const a = await order(['US-1']);
    await order(['US-1'], { store: id.parts }); // auto parts never
    await order(['KHI-1']); // no sheet for that warehouse
    await service.sweep();
    await service.sweep();
    await Promise.all([service.sweep(), service.sweep()]);
    expect(google.writes).toBe(1);
    expect(google.cells[US]).toHaveLength(4);
    expect(google.cells[US][3]).toEqual(
      [
        expect.stringMatching(/^\d+ \w+ - Shop$/),
        a,
        'https://www.ebay.com/itm/110000000001',
        'US-1',
        '21',
        'Test Person\n1 Test St\nTestville, TX 00000\nUnited States\n000',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ].slice(0, 14),
    );
    expect(await lineOf(old)).toBeUndefined();
    expect((await page()).lines).toHaveLength(1);
    expect(await lineOf(a)).toMatchObject({
      status: 'on_sheet',
      addedBy: 'omni',
      sheetRow: 4,
      preview: null,
    });
    const kept = await db.query<object[]>(
      `SELECT * FROM warehouse_order_lines WHERE organization_id = $1`,
      [org],
    );
    expect(JSON.stringify(kept)).not.toMatch(/Test Person|Test St/);
  });

  it('a test run writes nothing and shows what it would do', async () => {
    google.canEdit = false; // reading is enough
    await connect(id.us, US, 'test');
    const a = await order(['US-1']);
    await service.sweep();
    expect(google.writes).toBe(0);
    expect(await lineOf(a)).toMatchObject({
      status: 'test',
      box: 'BOX-21',
      sheetRow: null,
      preview: { sku: 'US-1', box: '21' },
    });
    google.cells[US].push(['', a, '', 'US-1']);
    await service.sweep();
    expect(await lineOf(a)).toMatchObject({
      status: 'test',
      sheetRow: 4,
      reason: null,
    });
    google.canEdit = true;
    await connect(id.us, US, 'on');
    expect(await lineOf(a)).toBeUndefined();
    await service.sweep();
    expect(google.writes).toBe(0); // orders of before stay with the team
  });

  it('follows an order that someone already typed, also a moment before the write', async () => {
    await connect(id.us, US, 'on');
    const a = await order(['US-1']);
    const b = await order(['US-2']);
    google.cells[US].push(['', a, '', 'us 1']);
    let reads = 0;
    google.beforeRead = () => {
      if (++reads === 2) google.cells[US].push(['', b, '', 'US-2']);
    };
    await service.sweep();
    await service.sweep();
    expect(google.writes).toBe(0);
    expect(await lineOf(a)).toMatchObject({
      status: 'on_sheet',
      addedBy: 'hand',
    });
    expect(await lineOf(b)).toMatchObject({
      status: 'on_sheet',
      addedBy: 'hand',
    });
  });

  it('never writes twice when the answer of Google gets lost', async () => {
    await connect(id.us, US, 'on');
    const a = await order(['US-1']);
    google.next = 'lost';
    await service.sweep();
    expect(await lineOf(a)).toMatchObject({ status: 'writing' });
    await service.sweep();
    expect(google.row(US, a)).toHaveLength(1);
    expect(await lineOf(a)).toMatchObject({
      status: 'on_sheet',
      addedBy: 'omni',
    });
    // Not arrived at all: tried again, but only after a while.
    const b = await order(['US-2']);
    google.next = 'dead';
    await service.sweep();
    await service.sweep();
    expect(google.row(US, b)).toHaveLength(0);
    await db.query(
      `UPDATE warehouse_order_lines SET updated_at = now() - interval '11 minutes' WHERE status = 'writing'`,
    );
    await service.sweep();
    expect(google.row(US, b)).toHaveLength(1);
  });

  it('says why a sheet can not be used and carries on with the others', async () => {
    await connect(id.us, US, 'on');
    await connect(id.uk, UK, 'on');
    const a = await order(['US-1']);
    const b = await order(['UK-1']);
    google.cells[US][1][3] = 'Item code'; // someone renamed a heading
    await service.sweep();
    expect(google.row(UK, b)).toHaveLength(1);
    expect(await lineOf(a)).toMatchObject({ status: 'queued' });
    const sheet = async () =>
      (await page()).sheets.find((s) => s.warehouseId === id.us);
    expect((await sheet())?.error).toContain('headings');
    google.cells[US][1][3] = 'SKU';
    google.next = 'refuse';
    await service.sweep();
    expect((await sheet())?.error).toContain('protected');
    expect(await lineOf(a)).toMatchObject({ status: 'queued' });
    await service.sweep();
    expect(google.row(US, a)).toHaveLength(1);
    expect((await sheet())?.error).toBeNull();
  });

  it('leaves unclear orders to a person', async () => {
    await connect(id.us, US, 'on');
    await connect(id.uk, UK, 'on');
    const none = await order(['NOWHERE']);
    const two = await order(['TWO-1']);
    const bare = await order([null]);
    await service.sweep();
    expect(google.writes).toBe(0);
    expect(await lineOf(none)).toMatchObject({
      status: 'choose',
      reason: expect.stringContaining('not on any'),
    });
    expect(await lineOf(two)).toMatchObject({
      status: 'choose',
      reason: expect.stringContaining('2 warehouses'),
    });
    expect(await lineOf(bare)).toMatchObject({ status: 'choose' });
    const choose = async (o: string, warehouseId?: string) => {
      const line = (await lineOf(o))!;
      return fashion(() =>
        service.choose(user, line.id, { organizationId: org, warehouseId }),
      );
    };
    await choose(two, id.uk);
    await choose(none);
    await expect(choose(bare, id.khi)).rejects.toThrow('switched off');
    await service.sweep();
    expect(google.row(UK, two)).toHaveLength(1);
    expect(google.row(US, two)).toHaveLength(0);
    expect(await lineOf(none)).toMatchObject({
      status: 'closed',
      reason: expect.stringContaining('Tester'),
    });
    await expect(choose(two, id.us)).rejects.toThrow('already has this order');
  });

  it('sends tracking to eBay only after a person confirmed it', async () => {
    await connect(id.us, US, 'on');
    const a = await order(['US-1', 'US-2']);
    await service.sweep();
    expect(google.row(US, a)).toHaveLength(2);
    google.type(US, a, 'Tracking', '9400 1111 2222 3333 4444 55\n');
    google.type(US, a, 'Carrier', 'usps');
    await service.sweep();
    await service.sweep();
    expect(sent).toEqual([]);
    const lines = (await page()).lines.filter((l) => l.orderNumber === a);
    expect(lines.map((l) => [l.status, l.trackingNumber, l.carrier])).toEqual([
      ['to_confirm', '9400111122223333444455', 'USPS'],
      ['to_confirm', '9400111122223333444455', 'USPS'],
    ]);
    // The number is on one row only, so the other one asks.
    expect(lines.filter((l) => l.reason)).toHaveLength(1);
    const confirm = () =>
      fashion(() =>
        service.confirm(user, {
          organizationId: org,
          lineIds: lines.map((l) => l.id),
          carrier: 'USPS',
          trackingNumber: '9400 1111 2222 3333 4444 55',
        }),
      );
    await confirm();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      order: a,
      body: {
        trackingNumber: '9400111122223333444455',
        shippingCarrierCode: 'USPS',
      },
    });
    expect(sent[0].body.lineItems).toHaveLength(2);
    expect(await lineOf(a)).toMatchObject({ status: 'sent', sentBy: 'Tester' });
    await expect(confirm()).rejects.toThrow('Load the list again');
    await service.sweep();
    expect(sent).toHaveLength(1);
  });

  it('keeps an order open when eBay refuses, and does not try again by itself', async () => {
    await connect(id.us, US, 'on', true);
    const a = await order(['US-1']);
    await service.sweep();
    google.type(US, a, 'Tracking', '1Z999AA10123456784');
    shipFails = new Error('Invalid tracking number');
    await service.sweep();
    expect(await lineOf(a)).toMatchObject({
      status: 'to_confirm',
      carrier: 'UPS',
      reason: expect.any(String),
    });
    fulfillment.createShippingFulfillment.mockClear();
    shipFails = null;
    await service.sweep();
    expect(fulfillment.createShippingFulfillment).not.toHaveBeenCalled();
    expect((await lineOf(a))?.status).toBe('to_confirm');
  });

  it('on automatic it sends clear numbers and leaves doubtful ones', async () => {
    await connect(id.us, US, 'on', true);
    const good = await order(['US-1']);
    const odd = await order(['US-2']);
    await service.sweep();
    google.type(US, good, 'Tracking', '1Z999AA10123456784');
    google.type(US, odd, 'Tracking', '9.40011E+21');
    google.type(US, odd, 'Carrier', 'USPS');
    permissions.delete('store_workspace.orders.manage');
    await service.sweep();
    expect(sent).toEqual([]); // the person who switched it on may not send any more
    permissions.add('store_workspace.orders.manage');
    await service.sweep();
    expect(sent.map((s) => s.order)).toEqual([good]);
    expect(await lineOf(odd)).toMatchObject({
      status: 'to_confirm',
      reason: expect.stringContaining('shortened'),
    });
    const line = (await lineOf(odd))!;
    await expect(
      fashion(() =>
        service.confirm(user, {
          organizationId: org,
          lineIds: [line.id],
          carrier: 'USPS',
          trackingNumber: line.trackingNumber!,
        }),
      ),
    ).rejects.toThrow('whole tracking number');
  });

  it('flags cancelled orders, refusals of the warehouse and rows that are gone', async () => {
    await connect(id.us, US, 'on');
    const early = await order(['US-1']);
    ebay.get(early)!.state = 'CANCELED'; // eBay knows it before the order poll
    const a = await order(['US-1']);
    const b = await order(['US-2']);
    const c = await order(['US-2']);
    await service.sweep();
    expect(google.row(US, early)).toHaveLength(0);
    await setState(early, 'cancelled');
    await setState(a, 'cancel_requested');
    google.type(US, b, 'Status', 'Canceled');
    google.type(US, b, 'Reason', 'Not Found');
    google.cells[US] = google.cells[US].filter((r) => r[1] !== c);
    await service.sweep();
    expect((await lineOf(early))?.status).toBe('closed');
    expect(await lineOf(a)).toMatchObject({ status: 'stop' });
    expect(await lineOf(b)).toMatchObject({
      status: 'problem',
      reason: 'The warehouse wrote: Canceled, Not Found',
    });
    expect(await lineOf(c)).toMatchObject({
      status: 'problem',
      reason: expect.stringContaining('any more'),
    });
    await service.sweep();
    expect(google.row(US, c)).toHaveLength(0); // never put back by itself
    // The request was turned down: back to normal, and the warehouse is told again.
    await fashion(async () =>
      service.told(user, {
        organizationId: org,
        lineIds: [(await lineOf(a))!.id],
      }),
    );
    await setState(a, 'awaiting_shipment');
    await service.sweep();
    expect(await lineOf(a)).toMatchObject({ status: 'on_sheet', toldAt: null });
    // Sent on another way: done, also when the sheet is off by then.
    await connect(id.us, US, 'off');
    await setState(a, 'shipped');
    await service.sweep();
    expect((await lineOf(a))?.status).toBe('sent');
  });

  it('checks a sheet before it can be used', async () => {
    const check = () => fashion(() => service.check(user, org, US));
    expect(await check()).toMatchObject({
      title: 'Test sheet',
      canEdit: true,
      tabs: [{ title: 'Orders', missing: [] }],
    });
    google.canEdit = false;
    await expect(connect(id.us, US, 'on')).rejects.toThrow(
      'robot@example.test as Editor',
    );
    google.canEdit = true;
    google.mime =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    await expect(connect(id.us, US, 'on')).rejects.toThrow(
      'Save as Google Sheets',
    );
    google.mime = 'application/vnd.google-apps.spreadsheet';
    google.cells[US][1] = ['Box', 'SKU'];
    await expect(connect(id.us, US, 'test')).rejects.toThrow('no headings');
    await expect(
      connect(id.us, 'not-shared-0000000000000000', 'test'),
    ).rejects.toThrow('Share it with');
    google.cells[US][1] = [...HEAD];
    await connect(id.us, US, 'on');
    await expect(connect(id.uk, US, 'on')).rejects.toThrow('another warehouse');
    delete google.cells[US];
    await connect(id.us, US, 'off'); // switching off always works
    permissions.delete('stock.warehouses.manage');
    await expect(check()).rejects.toThrow('may not connect');
    expect(await page()).toMatchObject({ maySetUp: false, shareWith: null });
  });

  it('refuses people without access to the store', async () => {
    await connect(id.us, US, 'on');
    const a = await order(['US-1']);
    await service.sweep();
    const line = (await lineOf(a))!;
    const other = Object.assign(new User(), {
      id: id.user,
      storeAccessAll: false,
    });
    expect((await fashion(() => service.page(other, org))).lines).toEqual([]);
    await expect(
      fashion(() =>
        service.told(other, { organizationId: org, lineIds: [line.id] }),
      ),
    ).rejects.toThrow('may not send');
    await expect(
      fashion(() =>
        service.told(user, { organizationId: org, lineIds: [randomUUID()] }),
      ),
    ).rejects.toThrow('not on the list');
  });
});
