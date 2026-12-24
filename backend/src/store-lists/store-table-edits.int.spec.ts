import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import type { TradingItemDetails } from '../channels/ebay/ebay-trading-get-item.util.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayIntegrationPermissionsService } from '../integrations/ebay/services/ebay-integration-permissions.service.js';
import { listingMarketplaceId } from '../published-listings/listing-site.util.js';
import { StoreLiveEbayService } from './store-live-ebay.service.js';
import { compareWithShown, StoreLiveService } from './store-live.service.js';
import { TableEditsDto, type TableEditDto } from './store-table-edits.dto.js';
import { StoreTableEditsService } from './store-table-edits.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

describe('listingMarketplaceId', () => {
  it.each([
    ['EBAY_MOTORS_US', 'US', 'EBAY_MOTORS_US'],
    ['EBAY_MOTORS_US', 'GB', 'EBAY_GB'],
    ['EBAY_US', null, 'EBAY_US'],
    ['EBAY_AU', 'US', 'EBAY_US'],
    ['EBAY_DE', 'DE', 'EBAY_DE'],
    ['EBAY_US', 'HongKong', 'EBAY_US'],
  ])('%s with a listing on %s uses %s', (store, site, want) => {
    expect(listingMarketplaceId(store, site)).toBe(want);
  });
});

describe('compareWithShown', () => {
  const live = {
    title: 'BMW  lamp',
    startPrice: 50,
    price: 45,
    quantity: 5,
    quantitySold: 2,
  } as TradingItemDetails;

  it('lets a change through when eBay still shows what the person saw', () => {
    const wanted = { title: 'BMW tail lamp', price: 60, quantity: 4 };
    expect(
      compareWithShown(
        live,
        { title: 'BMW lamp', price: 50, quantity: 3 },
        wanted,
      ),
    ).toEqual({ fields: wanted, moved: [] });
  });

  it('names every value that moved, and only for changed fields', () => {
    const { moved } = compareWithShown(
      live,
      { title: 'Other', price: 55, quantity: 4 },
      { price: 60, quantity: 9 },
    );
    expect(moved).toEqual([
      'the price is now 50.00, not 55.00',
      'the quantity is now 3, not 4',
    ]);
  });

  it('leaves out what eBay already has', () => {
    expect(
      compareWithShown(
        live,
        { price: 40, quantity: 1 },
        { price: 50, quantity: 3 },
      ),
    ).toEqual({ fields: {}, moved: [] });
  });
});

describe('TableEditsDto', () => {
  const errors = async (edit: object, more: object[] = []) =>
    (
      await validate(
        plainToInstance(TableEditsDto, {
          organizationId: randomUUID(),
          edits: [{ listingId: randomUUID(), shown: {}, ...edit }, ...more],
        }),
        { whitelist: true, forbidNonWhitelisted: true },
      )
    ).length;

  it('takes good rows and refuses bad values', async () => {
    expect(await errors({ title: 'A', price: 1.25, quantity: 0 })).toBe(0);
    for (const bad of [
      { title: ' ' },
      { title: 'x'.repeat(81) },
      { price: 0 },
      { price: 1.999 },
      { quantity: -1 },
      { quantity: 1.5 },
      { description: 'x' },
      { shown: undefined },
    ])
      expect(await errors(bad)).toBeGreaterThan(0);
  });

  it('refuses the same listing twice', async () => {
    const listingId = randomUUID();
    expect(
      await errors({ listingId, price: 1 }, [
        { listingId, price: 2, shown: {} },
      ]),
    ).toBe(1);
  });
});

suite('Published Listings table edits with PostgreSQL', () => {
  let db: DataSource;
  let edits: StoreTableEditsService;
  let live: StoreLiveService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    viewer: randomUUID(),
    outsider: randomUUID(),
    conn: randomUUID(),
    auto: randomUUID(),
    fashion: randomUUID(),
    expired: randomUUID(),
    accAuto: randomUUID(),
    accFashion: randomUUID(),
    accExpired: randomUUID(),
  };
  const person = (userId: string, storeAccessAll: boolean) =>
    Object.assign(new User(), { id: userId, storeAccessAll });
  const user = person(id.user, true);
  const viewer = person(id.viewer, false);
  const outsider = person(id.outsider, true);
  const base = 200_000_000_000 + Math.floor(Math.random() * 1e10);
  const item = (n: number) => String(base + n);
  const listing: Record<number, string> = {};

  type Fake = {
    title: string;
    price: number;
    qty: number;
    status: string;
    currency: string;
  };
  const ebay = new Map<string, Fake>();
  const sites: Array<string | undefined> = [];
  let refuse: string | null = null;
  const trading = {
    getItemDetails: jest.fn((_s: string, i: string, m?: string) => {
      sites.push(m);
      const l = ebay.get(i)!;
      return Promise.resolve({
        itemId: i,
        sku: `S-${i}`,
        title: l.title,
        description: '<p>Text</p>',
        startPrice: l.price,
        price: l.price,
        currency: l.currency,
        quantity: l.qty + 1,
        quantitySold: 1,
        listingStatus: l.status,
        imageUrls: ['https://i.example/1.jpg'],
        itemSpecifics: {},
        categoryId: '1',
        compatibility: null,
      });
    }),
    reviseFixedPriceItem: jest.fn(
      (
        _s: string,
        i: string,
        f: { title?: string; price?: number; quantity?: number },
        m?: string,
      ) => {
        sites.push(m);
        if (refuse) return Promise.reject(new Error(refuse));
        const l = ebay.get(i)!;
        if (f.title != null) l.title = f.title;
        if (f.price != null) l.price = f.price;
        if (f.quantity != null) l.qty = f.quantity;
        return Promise.resolve();
      },
    ),
  };
  const queued: string[] = [];
  const addBulk = jest.fn((jobs: Array<{ data: { changeId: string } }>) => {
    queued.push(...jobs.map((j) => j.data.changeId));
    return Promise.resolve([]);
  });
  const getPublishCapacity = jest.fn();

  const ask = (list: Array<Partial<TableEditDto>>, who = user) =>
    edits.request(who, {
      organizationId: org,
      edits: list.map((e) => ({ shown: {}, ...e })) as TableEditDto[],
    });
  /** Saves, runs the queue and gives the result per listing. */
  const save = async (list: Array<Partial<TableEditDto>>) => {
    const out = await ask(list);
    for (const c of queued.splice(0)) await live.run(c);
    const { rows, open } = await edits.progress(user, org, out.batchId);
    expect(open).toBe(0);
    return { ...out, by: new Map(rows.map((r) => [r.listingId, r])) };
  };

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    }).initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'TE', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) SELECT x, x::text || '@example.test', 'x', 'U' FROM unnest($1::uuid[]) x`,
      [[id.user, id.viewer, id.outsider]],
    );
    await db.query(
      `INSERT INTO organization_members (organization_id, user_id, role) SELECT $1, x, 'editor' FROM unnest($2::uuid[]) x`,
      [org, [id.user, id.viewer]],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [id.conn, id.user],
    );
    const stores = [
      [id.auto, 'Auto', '{}', id.accAuto, 'active'],
      [
        id.fashion,
        'Fashion',
        '{"ownerVertical":"fashion"}',
        id.accFashion,
        'active',
      ],
      [id.expired, 'Expired', '{}', id.accExpired, 'reconnect_required'],
    ];
    for (const [store, name, vertical, account, status] of stores) {
      await db.query(
        `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id, vertical_config)
         VALUES ($1, $2, $3, 'ebay', $4, 'active', 'EBAY_US', $5::jsonb)`,
        [store, org, id.conn, name, vertical],
      );
      await db.query(
        `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, $5, $6)`,
        [account, org, id.conn, store, name, status],
      );
    }
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'view')`,
      [id.viewer, id.auto],
    );

    const orgs = new UserOrganizationService(
      db.getRepository(Organization),
      db.getRepository(OrganizationMember),
      db.getRepository(User),
    );
    const adapter = new StoreLiveEbayService(trading as never, {} as never);
    live = new StoreLiveService(
      db,
      null as never,
      adapter,
      trading as never,
      null as never,
      null as never,
      { getPublishCapacity } as never,
      null as never,
      { addBulk } as never,
    );
    edits = new StoreTableEditsService(
      db,
      new EbayIntegrationPermissionsService(
        db.getRepository(OrganizationMember),
        null as never,
        orgs,
      ),
      new StoreAccessService(
        db.getRepository(UserStoreAssignment),
        db.getRepository(Store),
      ),
      live,
      { addBulk } as never,
    );
  }, 60_000);

  beforeEach(async () => {
    refuse = null;
    queued.length = 0;
    sites.length = 0;
    jest.clearAllMocks();
    getPublishCapacity.mockResolvedValue({
      remaining: 4000,
      limit: 5000,
      reset: new Date('2026-12-25T08:00:00Z'),
    });
    await db.query(
      `DELETE FROM store_live_changes WHERE organization_id = $1`,
      [org],
    );
    await db.query(
      `DELETE FROM ebay_published_listings WHERE organization_id = $1`,
      [org],
    );
    for (const [n, store, account, site, currency, status] of [
      [1, id.auto, id.accAuto, 'US', 'USD', 'active'],
      [2, id.fashion, id.accFashion, 'US', 'USD', 'active'],
      [3, id.auto, id.accAuto, 'GB', 'GBP', 'active'],
      [4, id.expired, id.accExpired, 'US', 'USD', 'active'],
      [5, id.auto, id.accAuto, 'US', 'USD', 'ended'],
    ] as const) {
      listing[n] = randomUUID();
      ebay.set(item(n), {
        title: `Listing ${n}`,
        price: 100,
        qty: 2,
        status: 'Active',
        currency,
      });
      await db.query(
        `INSERT INTO ebay_published_listings
           (id, organization_id, store_id, ebay_account_id, marketplace_id, listing_site, ebay_item_id, sku, title, price, currency, quantity_available, listing_status)
         VALUES ($1, $2, $3, $4, 'EBAY_US', $5, $6, $7, $8, 100, $9, 2, $10)`,
        [
          listing[n],
          org,
          store,
          account,
          site,
          item(n),
          `S-${n}`,
          `Listing ${n}`,
          currency,
          status,
        ],
      );
    }
  });

  afterAll(async () => {
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  const shown = { title: 'Listing 1', price: 100, quantity: 2 };

  it('sends each row its own values, for auto parts and fashion stores', async () => {
    const out = await save([
      { listingId: listing[1], title: ' New one ', price: 110, shown },
      {
        listingId: listing[2],
        quantity: 7,
        shown: { quantity: 2 },
      },
    ]);
    expect(out.refused).toEqual([]);
    expect(out.by.get(listing[1])).toMatchObject({
      status: 'done',
      title: 'New one',
      price: '110.00',
      quantity: 2,
    });
    expect(out.by.get(listing[2])).toMatchObject({
      status: 'done',
      title: 'Listing 2',
      price: '100.00',
      quantity: 7,
    });
    expect(ebay.get(item(1))).toMatchObject({ title: 'New one', price: 110 });
    expect(trading.reviseFixedPriceItem).toHaveBeenCalledTimes(2);
  });

  it('holds a row that changed on eBay, shows the new value, and takes it the second time', async () => {
    ebay.get(item(1))!.qty = 1; // one was sold
    const held = await save([
      { listingId: listing[1], quantity: 5, price: 120, shown },
    ]);
    const row = held.by.get(listing[1])!;
    expect(row).toMatchObject({ status: 'failed', quantity: 1 });
    expect(row.result).toMatch(/quantity is now 1, not 2/);
    expect(trading.reviseFixedPriceItem).not.toHaveBeenCalled();
    const again = await save([
      {
        listingId: listing[1],
        quantity: 5,
        price: 120,
        shown: { ...shown, quantity: 1 },
      },
    ]);
    expect(again.by.get(listing[1])).toMatchObject({
      status: 'done',
      quantity: 5,
      price: '120.00',
    });
  });

  it('asks before a big price drop and sends nothing when eBay has it already', async () => {
    const low = await save([{ listingId: listing[1], price: 60, shown }]);
    expect(low.by.get(listing[1])!.result).toMatch(/more than 30% below/);
    const yes = await save([
      { listingId: listing[1], price: 60, shown, confirmLow: true },
    ]);
    expect(yes.by.get(listing[1])).toMatchObject({
      status: 'done',
      price: '60.00',
    });
    trading.reviseFixedPriceItem.mockClear();
    const same = await save([{ listingId: listing[1], price: 60, shown }]);
    expect(same.by.get(listing[1])).toMatchObject({
      status: 'done',
      result: 'eBay already shows these values',
    });
    expect(trading.reviseFixedPriceItem).not.toHaveBeenCalled();
  });

  it('uses the site the listing is on', async () => {
    await save([
      { listingId: listing[3], price: 110, shown: { price: 100 } },
      { listingId: listing[1], price: 110, shown },
    ]);
    expect(sites).toEqual([
      ...Array<string>(3).fill('EBAY_GB'),
      ...Array<string>(3).fill('EBAY_US'),
    ]);
  });

  it('marks a listing set to zero as out of stock, and takes it back', async () => {
    const status = (out: Awaited<ReturnType<typeof save>>) =>
      out.by.get(listing[1])!.listingStatus;
    expect(
      status(await save([{ listingId: listing[1], quantity: 0, shown }])),
    ).toBe('out_of_stock');
    expect(
      status(
        await save([
          { listingId: listing[1], quantity: 3, shown: { quantity: 0 } },
        ]),
      ),
    ).toBe('active');
  });

  it('refuses single rows with a reason and still sends the others', async () => {
    const unknown = randomUUID();
    const out = await save([
      { listingId: listing[1], price: 101, shown },
      { listingId: listing[4], price: 101 },
      { listingId: listing[5], price: 101 },
      { listingId: listing[2] },
      { listingId: unknown, price: 101 },
    ]);
    expect(out.queued).toEqual([listing[1]]);
    expect(new Map(out.refused.map((r) => [r.listingId, r.reason]))).toEqual(
      new Map([
        [
          listing[4],
          'The eBay login of Expired has expired. Reconnect it first.',
        ],
        [listing[5], 'This listing has ended on eBay'],
        [listing[2], 'Nothing was changed'],
        [unknown, 'This listing was not found'],
      ]),
    );
  });

  it("keeps eBay's reason, and one refusal does not stop the rest", async () => {
    refuse = 'Title cannot be changed after a sale';
    const out = await save([
      { listingId: listing[1], title: 'X', shown },
      { listingId: listing[2], price: 101, shown: { price: 100 } },
    ]);
    expect([...out.by.values()].map((r) => [r.status, r.result])).toEqual([
      ['failed', refuse],
      ['failed', refuse],
    ]);
  });

  it('keeps people to their stores and workspace', async () => {
    const edit = [{ listingId: listing[1], price: 101, shown }];
    expect((await ask(edit, viewer)).refused[0].reason).toMatch(
      /can't change listings of Auto/,
    );
    await expect(ask(edit, outsider)).rejects.toThrow(/Not a member/);
    const { batchId } = await ask([
      ...edit,
      { listingId: listing[2], price: 101 },
    ]);
    // A viewer of one store sees that store's rows only.
    const seen = await edits.progress(viewer, org, batchId);
    expect(seen.rows.map((r) => r.listingId)).toEqual([listing[1]]);
    expect((await edits.history(viewer, org)).items).toHaveLength(1);
    expect((await edits.history(user, org)).items).toHaveLength(2);
  });

  it('lets one change per listing be open, and stops at a low allowance', async () => {
    await ask([{ listingId: listing[1], price: 101, shown }]);
    const second = await ask([{ listingId: listing[1], price: 102, shown }]);
    expect(second.queued).toEqual([]);
    expect(second.refused[0].reason).toMatch(/Another change/);
    getPublishCapacity.mockResolvedValue({
      remaining: 1502,
      limit: 5000,
      reset: new Date('2026-12-25T08:00:00Z'),
    });
    await expect(ask([{ listingId: listing[2], price: 101 }])).rejects.toThrow(
      /too few are left/,
    );
  });

  it('keeps who changed what, from which value', async () => {
    await save([{ listingId: listing[1], price: 110, shown }]);
    const [entry] = (await edits.history(user, org)).items;
    expect(entry).toMatchObject({
      store: 'Auto',
      by: 'U',
      status: 'done',
      currency: 'USD',
      wanted: { price: 110 },
      before: { title: 'Listing 1', price: 100, quantity: 2 },
    });
  });
});
