import { randomUUID } from 'node:crypto';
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
import { StoreBuyersService } from './store-buyers.service.js';
import { StoreHealthService } from './store-health.service.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreLiveEbayService } from './store-live-ebay.service.js';
import { StoreLiveService } from './store-live.service.js';
import { StoreMarketingService } from './store-marketing.service.js';
import { StoreOrderActionsService } from './store-order-actions.service.js';
import { inStoreVertical } from './store-vertical.scope.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

const ALL = {
  view: true,
  listings: true,
  buyers: true,
  ship: true,
  answer: true,
  refund: true,
  promotions: true,
  money: true,
};
const LONG = 'A clear title with brand, model, size, colour and condition';

suite('Store workspace of every vertical with PostgreSQL', () => {
  let db: DataSource;
  let lists: StoreListsService;
  let actions: StoreOrderActionsService;
  let marketing: StoreMarketingService;
  let buyers: StoreBuyersService;
  let health: StoreHealthService;
  let live: StoreLiveService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    conn: randomUUID(),
    auto: randomUUID(),
    fashion: randomUUID(),
    accAuto: randomUUID(),
    accFashion: randomUUID(),
  };
  const tag = org.slice(0, 8);
  const sku = (n: number) => `SD-${tag}-${n}`;
  const base = 200_000_000_000 + Math.floor(Math.random() * 1e10);
  const item = (n: number) => String(base + n);
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const granted = new Set<string>();
  const rbac = {
    userHasPermission: (_u: string, key: string) =>
      Promise.resolve(granted.has(key)),
  };
  const call = jest.fn();
  const ebay = {
    createMarkdownSale: jest.fn(),
    createItemPromotion: jest.fn(),
    offerEligible: jest.fn(),
    sellingLimit: jest.fn(),
    funds: jest.fn(),
    payouts: jest.fn(),
  };
  const request = jest.fn();
  const days = (n: number) => new Date(Date.now() + n * 86_400_000);
  const inFashion = <T>(work: () => Promise<T>) =>
    inStoreVertical('fashion', work);

  /** One listing of the fashion store unless told otherwise. */
  async function listing(
    n: number,
    over: {
      store?: 'auto' | 'fashion';
      sku?: string | null;
      title?: string;
      price?: number;
      currency?: string;
      sold?: number;
      startedDaysAgo?: number;
      site?: string;
      syncedDaysAgo?: number;
      status?: string;
      photos?: number;
    } = {},
  ) {
    const fashion = (over.store ?? 'fashion') === 'fashion';
    await db.query(
      `INSERT INTO ebay_published_listings
         (organization_id, store_id, ebay_account_id, marketplace_id, ebay_item_id, sku, title, price, currency,
          quantity_available, quantity_sold, listing_status, image_urls, ebay_start_time, listing_site, last_synced_at)
       VALUES ($1, $2, $3, 'EBAY_US', $4, $5, $6, $7, $8, 1, $9, $10, $11::jsonb, $12, $13, $14)`,
      [
        org,
        fashion ? id.fashion : id.auto,
        fashion ? id.accFashion : id.accAuto,
        item(n),
        over.sku === undefined ? sku(n) : over.sku,
        over.title ?? `${LONG} ${n}`,
        over.price ?? 80,
        over.currency ?? 'USD',
        over.sold ?? 0,
        over.status ?? 'active',
        JSON.stringify(
          Array.from({ length: over.photos ?? 3 }, (_, i) => `https://x/${i}`),
        ),
        days(-(over.startedDaysAgo ?? 5)),
        over.site ?? 'US',
        days(-(over.syncedDaysAgo ?? 0)),
      ],
    );
  }

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'SD', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) VALUES ($1::uuid, $1::uuid::text || '@example.test', 'x', 'U')`,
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
    // The oldest auto parts stores carry no vertical at all.
    await db.query(
      `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id, vertical_config)
       VALUES ($1, $3, $4, 'ebay', 'Parts', 'active', 'EBAY_MOTORS_US', NULL),
              ($2, $3, $4, 'ebay', 'Clothes', 'active', 'EBAY_US', '{"ownerVertical":"fashion","defaultVertical":"fashion"}')`,
      [id.auto, id.fashion, org, id.conn],
    );
    await db.query(
      `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
       VALUES ($1::uuid, $3, $4, $5, $1::uuid::text, 'A', 'active'), ($2::uuid, $3, $4, $6, $2::uuid::text, 'F', 'active')`,
      [id.accAuto, id.accFashion, org, id.conn, id.auto, id.fashion],
    );
    // MergeKart prices: 65 for items 1 and 2, none for 3; item 9 is an auto part.
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, organization_id, vertical, price, quantity, vertical_attributes)
       VALUES (gen_random_uuid(), $1, 'Coat', $5, 'fashion', 80, 1, '{"_sellerpundit":{"Price":"65"}}'),
              (gen_random_uuid(), $2, 'Shirt', $5, 'fashion', 80, 1, '{"_sellerpundit":{"Price":"$65.00"}}'),
              (gen_random_uuid(), $3, 'Scarf', $5, 'fashion', 80, 1, '{"_sellerpundit":{"Price":"0"}}'),
              (gen_random_uuid(), $4, 'Bumper', $5, 'automotive', 80, 1, '{"_sellerpundit":{"Price":"500"}}')`,
      [sku(1), sku(2), sku(3), sku(9), org],
    );

    await listing(1, { price: 40, startedDaysAgo: 120 }); // under its floor, and stale
    await listing(2, { price: 80, title: 'Blue shirt' }); // short title
    await listing(3, { price: 20 }); // floor 0 = none
    await listing(4, { sku: null }); // no SKU
    await listing(5, { sku: sku(50), sold: 3 }); // twice on the US site, both read today
    await listing(6, { sku: sku(50) });
    await listing(7, { sku: sku(70), syncedDaysAgo: 3 }); // twice, not read lately
    await listing(8, { sku: sku(70), syncedDaysAgo: 3 });
    await listing(10, { sku: sku(100) }); // on two sites: not a duplicate
    await listing(11, { sku: sku(100), site: 'GB', currency: 'GBP' });
    await listing(12, { status: 'ended', sku: sku(50) }); // ended copies don't count
    await listing(13, { photos: 1 });
    await listing(9, { store: 'auto', price: 40 }); // an auto part far under "its" price

    const [late] = await db.query<Array<{ id: string }>>(
      `INSERT INTO orders (channel, store_id, external_order_id, buyer_username, channel_status, ship_by)
       VALUES ('ebay', $1, $2, 'Buyer_One', 'awaiting_shipment', now() - interval '2 days') RETURNING id`,
      [id.fashion, `O1-${tag}`],
    );
    await db.query(
      `INSERT INTO orders (channel, store_id, external_order_id, buyer_username, channel_status, ship_by)
       VALUES ('ebay', $1, $2, 'buyer_two', 'awaiting_shipment', now() + interval '5 hours'),
              ('ebay', $1, $3, 'buyer_three', 'shipped', now() - interval '9 days')`,
      [id.fashion, `O2-${tag}`, `O3-${tag}`],
    );
    await db.query(
      `INSERT INTO order_items (order_id, title, unit_price, total_price, external_listing_id) VALUES ($1, 'Coat', 40, 40, $2)`,
      [late.id, item(1)],
    );

    const config = { get: () => undefined } as unknown as ConfigService;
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
    lists = new StoreListsService(
      db,
      automotive,
      access,
      new PimService(db, automotive, null as never, null as never, access),
      null as never,
      config,
      new EbayMarketplaceConfigService(),
    );
    actions = new StoreOrderActionsService(db, lists, rbac as never);
    marketing = new StoreMarketingService(db, actions, ebay as never);
    buyers = new StoreBuyersService(
      db,
      actions,
      { call } as never,
      {
        getPublishCapacity: () =>
          Promise.resolve({ remaining: 4000, limit: 5000, reset: new Date() }),
      } as never,
    );
    live = new StoreLiveService(
      db,
      lists,
      new StoreLiveEbayService(null as never, null as never),
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
    );
    health = new StoreHealthService(
      db,
      actions,
      buyers,
      marketing,
      {
        list: () => Promise.resolve({ counts: { needsReply: 0 } }),
      } as never,
      { request } as never,
    );
  }, 60_000);

  afterAll(async () => {
    await db?.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    granted.clear();
    call.mockResolvedValue('<R><Ack>Success</Ack></R>');
    ebay.offerEligible.mockResolvedValue('');
    ebay.sellingLimit.mockResolvedValue({
      sellingLimit: {
        amount: { value: '100000', currency: 'USD' },
        quantity: 5000,
      },
    });
    ebay.funds.mockResolvedValue('');
    ebay.payouts.mockResolvedValue({ payouts: [] });
  });

  it("opens only the stores of the route's vertical", async () => {
    // Outside a scope: auto parts stores, exactly as before.
    await expect(
      lists.resolveStore(user, org, id.auto, 'view'),
    ).resolves.toMatchObject({ storeName: 'Parts', connected: true });
    await expect(
      lists.resolveStore(user, org, id.fashion, 'view'),
    ).rejects.toThrow('Store was not found');
    expect(
      (await lists.stores(user, org)).stores.map((s) => s.storeName),
    ).toEqual(['Parts']);

    await expect(
      inFashion(() => lists.resolveStore(user, org, id.fashion, 'operate')),
    ).resolves.toMatchObject({ storeName: 'Clothes', currency: 'USD' });
    await expect(
      inFashion(() => lists.resolveStore(user, org, id.auto, 'view')),
    ).rejects.toThrow('Store was not found');
    const fashion = await inFashion(() => lists.stores(user, org));
    expect(fashion.stores).toHaveLength(1);
    expect(fashion.stores[0]).toMatchObject({
      storeName: 'Clothes',
      toSend: 2,
      canEdit: true,
    });

    await expect(
      inStoreVertical('business_industrial', () => lists.stores(user, org)),
    ).resolves.toMatchObject({ stores: [], disconnected: [] });
  });

  it("asks for the vertical's own right to give money back", async () => {
    granted.add('orders.refund');
    await expect(actions.assertMayRefund(user)).resolves.toBeUndefined();
    // The Auto Parts key is worth nothing in the Fashion workspace.
    await expect(
      inFashion(() => actions.assertMayRefund(user)),
    ).rejects.toThrow('not allowed');
    granted.add('fashion.access');
    granted.add('store_workspace.orders.refund');
    await expect(
      inFashion(() => actions.assertMayRefund(user)),
    ).resolves.toBeUndefined();
  });

  it('counts what the store health view reports', async () => {
    const out = await inFashion(() =>
      health.health(user, org, id.fashion, ALL, true),
    );
    expect(out.unchecked).toEqual([]);
    expect(out.listings).toBe(11);
    const by = Object.fromEntries(out.findings.map((f) => [f.id, f]));
    expect(by.orders_late.count).toBe(1);
    expect(by.orders_today.count).toBe(1);
    expect(by.stale.count).toBe(1);
    expect(by.stale.examples[0].itemId).toBe(item(1));
    expect(by.short_titles.count).toBe(1);
    expect(by.short_titles.examples[0].label).toBe('Blue shirt');
    expect(by.no_sku.count).toBe(1);
    expect(by.one_photo.title).toContain(
      '1 listing has one photo or none (of 11',
    );
    expect(by.under_floor).toMatchObject({ count: 1 });
    expect(by.under_floor.examples[0]).toMatchObject({
      itemId: item(1),
      detail: '40.00 now, floor 65.00',
    });
    // Two SKUs are live twice on one site; the SKU on two sites is not counted.
    expect(by.duplicates.count).toBe(2);
    expect(by.duplicates.title).toContain(
      '(2 extra listings); 1 confirmed on eBay yet',
    );
    expect(by.duplicates.action?.id).toBe('check_duplicates');
    expect(out.score).toBeLessThan(100);
  });

  it('finds duplicates per eBay site and keeps the listing with the most sales', async () => {
    const found = await health.duplicates(id.fashion);
    expect(found.map((d) => [d.sku, d.keep, d.end, d.checked])).toEqual([
      [sku(50), item(5), [item(6)], true],
      [sku(70), item(7), [item(8)], false],
    ]);
  });

  it('ends only duplicates eBay confirmed, and checks the others first', async () => {
    request.mockResolvedValue({ batchId: 'b', queued: 1, skipped: 0 });
    await inFashion(() =>
      health.apply(user, org, id.fashion, 'end_duplicates'),
    );
    expect(request).toHaveBeenLastCalledWith(user, id.fashion, {
      organizationId: org,
      itemIds: [item(6)],
      action: 'end',
    });
    await inFashion(() =>
      health.apply(user, org, id.fashion, 'check_duplicates'),
    );
    expect(request).toHaveBeenLastCalledWith(user, id.fashion, {
      organizationId: org,
      itemIds: [item(7), item(8)],
      action: 'refresh',
    });
  });

  it('knows which fashion listings a discount would take under their MergeKart price', async () => {
    const ids = [1, 2, 3].map(item);
    const under = async (store: string, percent: number) =>
      [...(await marketing.underFloor(store, ids, percent))].sort();
    expect(await under(id.fashion, 0)).toEqual([item(1)]);
    expect(await under(id.fashion, 10)).toEqual([item(1)]); // 80 → 72
    expect(await under(id.fashion, 20)).toEqual([item(1), item(2)]); // 80 → 64
    // No floor (0), another currency, and stores of other verticals are left alone.
    expect(await marketing.underFloor(id.fashion, [item(11)], 90)).toEqual(
      new Set(),
    );
    expect(await marketing.underFloor(id.auto, [item(9)], 50)).toEqual(
      new Set(),
    );
  });

  it('creates a sale without the listings it would take under the floor', async () => {
    ebay.createMarkdownSale.mockResolvedValue('1@EBAY_US');
    const sale = {
      organizationId: org,
      name: 'Winter sale',
      endDate: days(7).toISOString(),
      itemIds: [item(1), item(2)],
    };
    const out = await inFashion(() =>
      marketing.createSale(user, id.fashion, { ...sale, percentOff: 10 }),
    );
    expect(out.leftOut).toEqual([item(1)]);
    const [, , sent] = ebay.createMarkdownSale.mock.calls[0] as [
      string,
      string,
      {
        selectedInventoryDiscounts: Array<{
          inventoryCriterion: { listingIds: string[] };
        }>;
      },
    ];
    expect(
      sent.selectedInventoryDiscounts[0].inventoryCriterion.listingIds,
    ).toEqual([item(2)]);
    await expect(
      inFashion(() =>
        marketing.createSale(user, id.fashion, { ...sale, percentOff: 20 }),
      ),
    ).rejects.toThrow('every chosen listing under its MergeKart price');
    // A listing of another store can't be put on sale from this one.
    await expect(
      inFashion(() =>
        marketing.createSale(user, id.fashion, {
          ...sale,
          percentOff: 10,
          itemIds: [item(9)],
        }),
      ),
    ).rejects.toThrow("not among this store's listings");
    // Only what reached eBay is in the store's log; refusals before that are not.
    const log = await inFashion(() => marketing.log(user, org, id.fashion));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'create_sale', status: 'done' });
  });

  it('never lowers a live fashion price under the floor, but lets it rise towards it', async () => {
    const floor = (
      store: string,
      n: number,
      now: number,
      next: number,
      currency = 'USD',
    ) =>
      (
        live as unknown as {
          assertFashionFloor(s: string, l: object, p: number): Promise<void>;
        }
      ).assertFashionFloor(
        store,
        { sku: sku(n), currency, startPrice: now, price: now },
        next,
      );
    await expect(floor(id.fashion, 2, 80, 60)).rejects.toThrow(
      "60.00 is under this item's MergeKart price of 65.00",
    );
    await expect(floor(id.fashion, 2, 80, 70)).resolves.toBeUndefined();
    await expect(floor(id.fashion, 1, 40, 50)).resolves.toBeUndefined(); // a raise
    await expect(floor(id.fashion, 1, 40, 30)).rejects.toThrow('MergeKart');
    await expect(floor(id.fashion, 3, 20, 5)).resolves.toBeUndefined(); // no floor
    await expect(floor(id.fashion, 2, 80, 60, 'GBP')).resolves.toBeUndefined();
    await expect(floor(id.auto, 9, 40, 10)).resolves.toBeUndefined();
  });

  it('writes only to the buyer of one of the store’s own orders, and logs it', async () => {
    const message = {
      organizationId: org,
      itemId: item(1),
      subject: 'Your parcel',
      body: 'It leaves tomorrow.',
    };
    await expect(
      inFashion(() =>
        buyers.messageBuyer(user, id.fashion, {
          ...message,
          buyer: 'stranger',
        }),
      ),
    ).rejects.toThrow('A message can only go to the buyer of an order');
    expect(call).not.toHaveBeenCalled();
    // eBay names are not case-sensitive.
    await expect(
      inFashion(() =>
        buyers.messageBuyer(user, id.fashion, {
          ...message,
          buyer: 'buyer_one',
        }),
      ),
    ).resolves.toEqual({ result: 'Message sent to the buyer' });
    expect((call.mock.calls[0] as string[])[1]).toBe(
      'AddMemberMessageAAQToPartner',
    );
    const log = await inFashion(() => buyers.log(user, org, id.fashion));
    expect(log[0]).toMatchObject({ action: 'message_buyer', status: 'done' });
  });

  it('shows what waits in every store without asking eBay', async () => {
    const waiting = await health.attention([id.fashion, id.auto], true);
    expect(waiting.get(id.fashion)).toMatchObject({
      late: 1,
      dueToday: 1,
      cancelRequests: 0,
      failedChanges: 0,
      uncertain: 0,
    });
    expect(waiting.get(id.auto)).toMatchObject({ late: 0, dueToday: 0 });
    // Order counts are not shown to someone who may not see buyers.
    const hidden = await health.attention([id.fashion], false);
    expect(hidden.get(id.fashion)).toMatchObject({ late: 0, dueToday: 0 });
    expect(await health.attention([], true)).toEqual(new Map());
    expect(call).not.toHaveBeenCalled();
  });

  it('counts what a whole-store discount would take under the floor', async () => {
    expect(await marketing.underFloorInStore(id.fashion, 0)).toBe(1);
    expect(await marketing.underFloorInStore(id.fashion, 20)).toBe(2);
    expect(await marketing.underFloorInStore(id.auto, 90)).toBe(0);
    await expect(
      inFashion(() =>
        marketing.createDiscount(user, id.fashion, {
          organizationId: org,
          kind: 'volume',
          name: 'Buy more',
          endDate: days(30).toISOString(),
          wholeStore: true,
          tiers: [{ quantity: 2, percentOff: 20 }],
        }),
      ),
    ).rejects.toThrow('2 listings would go under their MergeKart price');
  });

  it('creates an order discount with a banner photo that eBay hosts', async () => {
    const order = {
      organizationId: org,
      kind: 'order' as const,
      name: 'Buy 2, save 10%',
      endDate: days(30).toISOString(),
      itemIds: [item(2), item(3)],
      minQuantity: 2,
      percentOff: 10,
    };
    // The seeded photos are not on eBay's picture service.
    await expect(
      inFashion(() => marketing.createDiscount(user, id.fashion, order)),
    ).rejects.toThrow('eBay needs a picture for this promotion');
    await db.query(
      `UPDATE ebay_published_listings SET image_urls = '["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]'::jsonb
        WHERE store_id = $1 AND ebay_item_id = $2`,
      [id.fashion, item(3)],
    );
    ebay.createItemPromotion.mockResolvedValue('1100@EBAY_US');
    const out = await inFashion(() =>
      marketing.createDiscount(user, id.fashion, order),
    );
    expect(out).toMatchObject({ id: '1100@EBAY_US', leftOut: [] });
    const [, , sent] = ebay.createItemPromotion.mock.calls[0] as [
      string,
      string,
      { promotionImageUrl: string; marketplaceId: string },
    ];
    expect(sent.promotionImageUrl).toBe(
      'https://i.ebayimg.com/images/g/abc/s-l1600.jpg',
    );
    expect(sent.marketplaceId).toBe('EBAY_US');
  });

  it('shows the selling limit next to what is live', async () => {
    const out = await inFashion(() =>
      marketing.sellingLimit(user, org, id.fashion),
    );
    expect(out).toMatchObject({
      amount: { value: 100000, currency: 'USD' },
      quantity: 5000,
      activeListings: 11,
    });
    // Listing prices are added up as they are; eBay's limit is a rough guide.
    expect(out.activeValue).toBe(40 + 20 + 80 * 9);
  });
});
