import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { PimService } from '../catalog-import/pim/pim.service.js';
import {
  listingKey,
  StorePhotosService,
} from '../channels/ebay/store-photos.service.js';
import { resolveMarketplaceId } from '../channels/ebay/ebay-marketplace-headers.util.js';
import { EbayPublishedCopyService } from '../channels/ebay/ebay-published-copy.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { ConnectedEbayAccount } from '../integrations/ebay/entities/connected-ebay-account.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import type { LiveChangesDto } from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreLiveEbayService } from './store-live-ebay.service.js';
import { nextPrice, StoreLiveService } from './store-live.service.js';
import { StorePhotoTemplatesService } from './store-photo-templates.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

describe('nextPrice', () => {
  it('sets, or changes the price eBay shows now', () => {
    expect(nextPrice(50, { mode: 'set', value: 60 })).toBe(60);
    expect(nextPrice(50, { mode: 'percent', value: -10 })).toBe(45);
    expect(nextPrice(50.1, { mode: 'amount', value: 2.25 })).toBe(52.35);
    expect(() => nextPrice(null, { mode: 'percent', value: 5 })).toThrow();
  });
});

suite('Store workspace with PostgreSQL', () => {
  let db: DataSource;
  let lists: StoreListsService;
  let live: StoreLiveService;
  let photos: StorePhotosService;
  let templates: StorePhotoTemplatesService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    viewer: randomUUID(),
    conn: randomUUID(),
    store: randomUUID(),
    expired: randomUUID(),
    acc: randomUUID(),
    accExpired: randomUUID(),
    p1: randomUUID(),
    p2: randomUUID(),
    p3: randomUUID(),
    p4: randomUUID(),
  };
  const tag = org.slice(0, 8);
  const sku = (n: number) => `SW-${tag}-${n}`;
  const base = 100_000_000_000 + Math.floor(Math.random() * 1e10);
  const item = (n: number) => String(base + n);
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const viewer = Object.assign(new User(), {
    id: id.viewer,
    storeAccessAll: false,
  });

  // ─── A stand-in for eBay ───
  type Fake = {
    title: string;
    price: number;
    qty: number;
    images: string[];
    status: string;
    sku: string;
  };
  const ebay = new Map<string, Fake>();
  const calls: string[] = [];
  /** Error to throw on the next revise, and fields eBay silently ignores. */
  let refuse: Error | null = null;
  let ignore = false;
  const trading = {
    getItemDetails: jest.fn((_s: string, i: string) => {
      const l = ebay.get(i);
      if (!l) return Promise.reject(new Error('Item not found'));
      return Promise.resolve({
        itemId: i,
        sku: l.sku,
        title: l.title,
        description: '<p>Old text</p>',
        startPrice: l.price,
        price: l.price,
        currency: 'USD',
        quantity: l.qty + 1,
        quantitySold: 1,
        listingStatus: l.status,
        imageUrls: [...l.images],
        itemSpecifics: { Brand: ['BMW'] },
        categoryId: '33563',
        shippingProfileId: '11',
        returnProfileId: '22',
        paymentProfileId: '33',
        compatibility: null,
      });
    }),
    reviseFixedPriceItem: jest.fn(
      (
        _s: string,
        i: string,
        f: {
          title?: string;
          price?: number;
          quantity?: number;
          imageUrls?: string[];
        },
      ) => {
        calls.push(`revise ${i}`);
        if (refuse) return Promise.reject(refuse);
        if (ignore) return Promise.resolve();
        const l = ebay.get(i)!;
        if (f.title != null) l.title = f.title;
        if (f.price != null) l.price = f.price;
        if (f.quantity != null) l.qty = f.quantity;
        if (f.imageUrls) l.images = f.imageUrls;
        return Promise.resolve();
      },
    ),
    endFixedPriceItem: jest.fn((_s: string, i: string) => {
      ebay.get(i)!.status = 'Completed';
      return Promise.resolve();
    }),
    relistFixedPriceItem: jest.fn((_s: string, i: string) => {
      const next = item(900);
      ebay.set(next, { ...ebay.get(i)!, status: 'Active' });
      return Promise.resolve({ itemId: next });
    }),
  };
  const inventory = {
    getOffersBySku: jest.fn(),
    getItem: jest.fn().mockResolvedValue({ product: { title: 'x' } }),
    createOrReplaceItem: jest.fn(),
    getOffer: jest.fn(),
    updateOffer: jest.fn(),
    bulkUpdatePriceQuantity: jest.fn(),
    withdrawOffer: jest.fn(),
    publishOffer: jest.fn(),
  };
  const media = {
    hostImages: jest.fn((_s: string, urls: string[]) =>
      Promise.resolve(urls.map((u) => `hosted:${u}`)),
    ),
  };
  const files = new Map<string, Buffer>();
  const BUCKET = 'https://bucket.s3.amazonaws.com/';
  const storage = {
    keyFromUrl: (u: string) =>
      u.startsWith(BUCKET) ? u.slice(BUCKET.length) : null,
    getCdnUrl: (k: string) => BUCKET + k,
    buildDurableKey: (k: string) => `mhn/${k}`,
    objectExists: (k: string) => Promise.resolve(files.has(k)),
    getObjectBuffer: (k: string) =>
      files.has(k)
        ? Promise.resolve(files.get(k)!)
        : Promise.reject(new Error('not found')),
    putObject: (k: string, b: Buffer) => {
      files.set(k, b);
      return Promise.resolve();
    },
  };
  const getPublishCapacity = jest.fn();
  const enqueueSync = jest.fn().mockResolvedValue({});
  const isBeingRead = jest.fn();
  const queued: string[] = [];
  const addBulk = jest.fn((jobs: Array<{ data: { changeId: string } }>) => {
    queued.push(...jobs.map((j) => j.data.changeId));
    return Promise.resolve();
  });

  const picture = (r: number) =>
    sharp({
      create: {
        width: 900,
        height: 900,
        channels: 3,
        background: { r, g: 90, b: 90 },
      },
    })
      .png()
      .toBuffer();
  const photoUrl = (n: number) => `${BUCKET}mhn/photos/${tag}-${n}.png`;

  const ask = (dto: Partial<LiveChangesDto> & { itemIds: string[] }) =>
    live.request(user, id.store, {
      organizationId: org,
      ...dto,
    } as LiveChangesDto);
  /** Queues a change, runs it as the worker would, and returns its record. */
  async function change(dto: Partial<LiveChangesDto> & { itemIds: string[] }) {
    const out = await ask(dto);
    for (const c of queued.splice(0)) await live.run(c);
    return (await live.changes(user, org, id.store, out.batchId)).items[0];
  }
  const page = (q: object = {}) =>
    lists.items(user, id.store, { organizationId: org, ...q });
  const skus = (rows: unknown[]) =>
    (rows as Array<{ sku: string }>).map((r) => r.sku).sort();

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'SW', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) SELECT x, x::text || '@example.test', 'x', 'U' FROM unnest($1::uuid[]) x`,
      [[id.user, id.viewer]],
    );
    await db.query(
      `INSERT INTO organization_members (organization_id, user_id, role) SELECT $1, x, 'editor' FROM unnest($2::uuid[]) x`,
      [org, [id.user, id.viewer]],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [id.conn, id.user],
    );
    await db.query(
      `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id)
       VALUES ($1, $3, $4, 'ebay', 'Open', 'active', 'EBAY_MOTORS_US'), ($2, $3, $4, 'ebay', 'Expired', 'active', 'EBAY_US')`,
      [id.store, id.expired, org, id.conn],
    );
    await db.query(
      `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
       VALUES ($1::uuid, $3, $4, $5, $1::uuid::text, 'A', 'active'), ($2::uuid, $3, $4, $6, $2::uuid::text, 'B', 'reconnect_required')`,
      [id.acc, id.accExpired, org, id.conn, id.store, id.expired],
    );
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'view')`,
      [id.viewer, id.store],
    );
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, mpn, brand, part_type, category_name, donor_make, condition_id, organization_id, vertical, price, quantity, image_urls)
       VALUES ($1, $5, 'BMW front bumper', '511', 'BMW', 'Bumper', 'Bumpers', 'BMW', '3000', $9, 'automotive', 100, 1, $10),
              ($2, $6, 'Audi tail lamp', '8K0', 'Audi', 'Tail Light', 'Lights', 'Audi', '1000', $9, 'automotive', 60, 5, $10),
              ($3, $7, 'Audi mirror', '8K1', 'AUDI', 'Mirror', 'Mirrors', 'Audi', '3000', $9, 'automotive', 40, 2, '{}'),
              ($4, $8, 'BMW hose', '117', 'BMW', 'Hose', 'Hoses', 'BMW', '3000', $9, 'automotive', 20, 0, '{}')`,
      [
        id.p1,
        id.p2,
        id.p3,
        id.p4,
        sku(1),
        sku(2),
        sku(3),
        sku(4),
        org,
        [1, 2, 3, 4].map(photoUrl),
      ],
    );
    for (const n of [1, 2, 3, 4])
      files.set(`mhn/photos/${tag}-${n}.png`, await picture(n * 40));
    // Listing 1 is part 1; listing 2 is on eBay only, unknown to the catalogue.
    for (const [n, s] of [
      [1, sku(1)],
      [2, `OLD-${tag}`],
    ] as const) {
      const images = [1, 2, 3, 4].map(photoUrl);
      ebay.set(item(n), {
        title: `Listing ${n}`,
        price: 120,
        qty: 1,
        images,
        status: 'Active',
        sku: s,
      });
      await db.query(
        `INSERT INTO ebay_published_listings
           (organization_id, store_id, ebay_account_id, marketplace_id, ebay_item_id, sku, title, price, currency, quantity_available, listing_status, image_urls)
         VALUES ($1, $2, $3, 'EBAY_MOTORS_US', $4, $5, $6, 120, 'USD', 1, 'active', $7::jsonb)`,
        [
          org,
          id.store,
          id.acc,
          item(n),
          s,
          `Listing ${n}`,
          JSON.stringify(images),
        ],
      );
    }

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
    const pim = new PimService(
      db,
      automotive,
      null as never,
      null as never,
      access,
    );
    lists = new StoreListsService(
      db,
      automotive,
      access,
      pim,
      null as never,
      config,
      new EbayMarketplaceConfigService(),
    );
    photos = new StorePhotosService(db, storage as never);
    templates = new StorePhotoTemplatesService(db, lists, photos);
    const adapter = new StoreLiveEbayService(
      trading as never,
      inventory as never,
    );
    adapter.sleep = () => Promise.resolve();
    live = new StoreLiveService(
      db,
      lists,
      adapter,
      trading as never,
      media as never,
      photos,
      { getPublishCapacity } as never,
      { enqueueSync, isBeingRead } as never,
      { addBulk } as never,
    );
    await lists.syncStore(id.store);
  }, 60_000);

  beforeEach(() => {
    refuse = null;
    ignore = false;
    calls.length = 0;
    jest.clearAllMocks();
    getPublishCapacity.mockResolvedValue({
      remaining: 4000,
      limit: 5000,
      reset: new Date('2026-12-22T08:00:00Z'),
    });
  });

  afterAll(async () => {
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  it('shows connected stores only and names the others', async () => {
    const out = await lists.stores(user, org);
    expect(out.stores.map((s) => s.storeName)).toEqual(['Open']);
    expect(out.disconnected.map((s) => s.storeName)).toEqual(['Expired']);
  });

  it('separates the list, what is not live yet, and everything on eBay', async () => {
    expect(skus((await page()).items)).toEqual([sku(1)]);
    const notLive = await page({ view: 'not_live' });
    expect(skus(notLive.items)).toEqual([sku(2), sku(3), sku(4)]);
    expect(notLive.counts).toEqual({ not_added: 2, sold_out: 1 });
    const all = await live.list(user, id.store, { organizationId: org });
    expect(all.total).toBe(2);
    expect(all.items.map((l) => [l.itemId, l.catalogProductId]).sort()).toEqual(
      [
        [item(1), id.p1],
        [item(2), null],
      ],
    );
    const unknown = await live.list(user, id.store, {
      organizationId: org,
      inCatalog: 'no',
    });
    expect(unknown.items.map((l) => l.itemId)).toEqual([item(2)]);
  });

  it.each([
    [{ brand: 'audi' }, [2, 3]],
    [{ make: 'Audi', maxPrice: 50 }, [3]],
    [{ q: 'lamp' }, [2]],
    [{ partType: 'Mirror' }, [3]],
    [{ category: 'light' }, [2]],
    [{ condition: 'new' as const }, [2]],
    [{ stock: 'low_stock' as const }, [3]],
    [{ stock: 'out_of_stock' as const }, [4]],
    [{ photos: 'no' as const }, [3, 4]],
    [{ fitment: 'yes' as const }, []],
    [{ stage: 'sold_out' as const }, [4]],
    [{ sku: `${'SW'}-`, mpn: '8K' }, [2, 3]],
    [{ elsewhere: 'yes' as const }, []],
    [{ ebayStatus: 'ready' }, []],
  ])('filters what is not live by %j', async (filter, want) => {
    const out = await page({ view: 'not_live', ...filter });
    expect(skus(out.items)).toEqual(want.map(sku));
    expect(out.total).toBe(want.length);
  });

  it('filters and sorts live listings', async () => {
    const find = async (q: object) =>
      (await live.list(user, id.store, { organizationId: org, ...q })).items
        .map((l) => l.itemId)
        .sort();
    expect(await find({ q: item(2) })).toEqual([item(2)]);
    expect(await find({ brand: 'bmw' })).toEqual([item(1)]);
    expect(await find({ minPrice: 121 })).toEqual([]);
    expect(await find({ hasSales: 'no', sort: 'newest' })).toHaveLength(2);
    expect(await find({ status: 'ended' })).toEqual([]);
  });

  it('suggests filter values once, whatever their capitals', async () => {
    const f = await lists.facets(user, id.store, {
      organizationId: org,
      view: 'not_live',
    });
    expect(f.brand).toEqual([
      expect.objectContaining({ n: 2 }),
      { value: 'BMW', n: 1 },
    ]);
  });

  it('edits a listing that is not in the catalogue and keeps the old values', async () => {
    const out = await change({
      itemIds: [item(2)],
      action: 'edit',
      fields: { title: 'Better title', quantity: 3 },
    });
    expect(out).toMatchObject({ status: 'done' });
    const [row] = await db.query<Array<Record<string, unknown>>>(
      `SELECT l.title, l.quantity_available AS qty, c.before->>'title' AS old
         FROM ebay_published_listings l JOIN store_live_changes c ON c.ebay_item_id = l.ebay_item_id
        WHERE l.ebay_item_id = $1 ORDER BY c.created_at DESC LIMIT 1`,
      [item(2)],
    );
    expect(row).toEqual({ title: 'Better title', qty: 3, old: 'Listing 2' });
  });

  it('changes a price, keeps it as the store price, and asks before a big drop', async () => {
    const low = await change({
      itemIds: [item(1)],
      action: 'price',
      mode: 'percent',
      value: -50,
    });
    expect(low).toMatchObject({ status: 'failed' });
    expect(low.result).toMatch(/30% below/);
    expect(calls).toEqual([]);
    const ok = await change({
      itemIds: [item(1)],
      action: 'price',
      mode: 'percent',
      value: -10,
    });
    expect(ok.status).toBe('done');
    const [row] = await db.query<Array<{ typed: string; live: string }>>(
      `SELECT o.price_override AS typed, i.live_price AS live FROM listing_store_overrides o
         JOIN store_list_items i ON i.catalog_product_id = o.catalog_product_id WHERE o.catalog_product_id = $1`,
      [id.p1],
    );
    expect([Number(row.typed), Number(row.live)]).toEqual([108, 108]);
    const differs = await page({ priceDiffers: 'yes' });
    expect(differs.total).toBe(0);
  });

  it('says so when eBay refuses, or accepts but shows the old value', async () => {
    refuse = new Error('eBay says no');
    expect(
      await change({
        itemIds: [item(2)],
        action: 'edit',
        fields: { title: 'X' },
      }),
    ).toMatchObject({ status: 'failed', result: 'eBay says no' });
    refuse = null;
    ignore = true;
    const out = await change({
      itemIds: [item(2)],
      action: 'edit',
      fields: { title: 'Y' },
    });
    expect(out.status).toBe('failed');
    expect(out.result).toMatch(/still shows the old title/);
  });

  it('goes through the offer when eBay requires it, without moving the price', async () => {
    refuse = new Error('ReviseFixedPriceItem failed (21919474): use the API');
    inventory.getOffersBySku.mockResolvedValue({
      offers: [{ offerId: 'O1', listing: { listingId: item(2) } }],
    });
    inventory.getOffer.mockResolvedValue({
      offerId: 'O1',
      status: 'PUBLISHED',
      pricingSummary: { price: { value: '99.00', currency: 'USD' } },
      listingPolicies: { returnPolicyId: '22', paymentPolicyId: '33' },
    });
    const blocked = await change({
      itemIds: [item(2)],
      action: 'policies',
      fields: { shippingPolicyId: '44' },
    });
    expect(blocked.result).toMatch(/would move the price/);
    expect(inventory.updateOffer).not.toHaveBeenCalled();

    inventory.getOffer.mockResolvedValue({
      offerId: 'O1',
      status: 'PUBLISHED',
      pricingSummary: { price: { value: '120.00', currency: 'USD' } },
      listingPolicies: { returnPolicyId: '22', paymentPolicyId: '33' },
    });
    await change({
      itemIds: [item(2)],
      action: 'policies',
      fields: { shippingPolicyId: '44' },
    });
    expect(inventory.updateOffer).toHaveBeenCalledWith(id.store, 'O1', {
      pricingSummary: { price: { value: '120.00', currency: 'USD' } },
      listingPolicies: {
        returnPolicyId: '22',
        paymentPolicyId: '33',
        fulfillmentPolicyId: '44',
      },
      availableQuantity: 3,
    });
  });

  it('refuses other stores, viewers, expired logins, foreign items and a low allowance', async () => {
    const edit = {
      organizationId: org,
      itemIds: [item(1)],
      action: 'end',
    } as LiveChangesDto;
    await expect(live.request(viewer, id.store, edit)).rejects.toThrow();
    await expect(live.request(user, id.expired, edit)).rejects.toThrow(
      /expired/,
    );
    await expect(
      ask({ itemIds: ['999999999999'], action: 'end' }),
    ).rejects.toThrow(/not in this store/);
    await expect(
      ask({ itemIds: [item(1), item(2)], action: 'edit', fields: {} }),
    ).rejects.toThrow(/one listing/);
    getPublishCapacity.mockResolvedValue({
      remaining: 1502,
      limit: 5000,
      reset: new Date('2026-12-22T08:00:00Z'),
    });
    await expect(ask({ itemIds: [item(1)], action: 'end' })).rejects.toThrow(
      /too few are left/,
    );
    expect(addBulk).not.toHaveBeenCalled();
  });

  it('shows a part right after it is published, once', async () => {
    const store = await db.getRepository(Store).findOneByOrFail({
      id: id.store,
    });
    const account = await db
      .getRepository(ConnectedEbayAccount)
      .findOneByOrFail({ id: id.acc });
    const copy = new EbayPublishedCopyService(db);
    const sent = {
      item: item(70),
      sku: sku(3),
      sourceId: id.p3,
      title: 'Just published',
      categoryId: '33563',
      price: 45.5,
      currency: 'USD',
      quantity: 2,
      imageUrls: [photoUrl(3)],
      itemSpecifics: { Brand: ['Audi'] },
    };
    const found = async () =>
      (
        await live.list(user, id.store, {
          organizationId: org,
          q: item(70),
        })
      ).items;
    await copy.record(store, account, sent);
    expect(await found()).toMatchObject([
      { title: 'Just published', quantity: 2, catalogProductId: id.p3 },
    ]);
    // The store read files listings under the store's marketplace; the same
    // key means it updates this row instead of adding another.
    const [row] = await db.query<Array<{ marketplace_id: string }>>(
      `SELECT marketplace_id FROM ebay_published_listings WHERE ebay_item_id = $1`,
      [item(70)],
    );
    expect(row.marketplace_id).toBe(resolveMarketplaceId(store));
    // Published again: changed, not doubled.
    await copy.record(store, account, {
      ...sent,
      title: 'New title',
      price: 50,
    });
    const again = await found();
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ title: 'New title', price: '50.00' });
    // A problem here never breaks a publish that already succeeded.
    await expect(
      copy.record({ ...store, id: 'not-a-uuid' } as Store, account, sent),
    ).resolves.toBeUndefined();
    await db.query(
      `DELETE FROM ebay_published_listings WHERE ebay_item_id = $1`,
      [item(70)],
    );
  });

  it('lets one change per listing be open at a time', async () => {
    const first = await ask({ itemIds: [item(2)], action: 'refresh' });
    const second = await ask({
      itemIds: [item(1), item(2)],
      action: 'refresh',
    });
    expect([first.queued, second.queued, second.skipped]).toEqual([1, 1, 1]);
    for (const c of queued.splice(0)) await live.run(c);
    expect((await live.changes(user, org, id.store, second.batchId)).done).toBe(
      1,
    );
  });

  describe('photo templates', () => {
    let templateId: string;
    let closingUrl: string;

    it('reads a sample, saves it and refuses pictures from elsewhere', async () => {
      const window = await sharp({
        create: {
          width: 1000,
          height: 1000,
          channels: 3,
          background: { r: 10, g: 20, b: 120 },
        },
      })
        .composite([
          {
            input: {
              create: {
                width: 800,
                height: 700,
                channels: 3,
                background: '#ffffff',
              },
            },
            left: 100,
            top: 100,
          },
        ])
        .png()
        .toBuffer();
      const sample = await templates.upload(
        user,
        org,
        id.store,
        window,
        'template',
      );
      expect(sample).toMatchObject({ found: true, layer: 'over' });
      closingUrl = (
        await templates.upload(user, org, id.store, window, 'closing')
      ).url;
      const dto = {
        organizationId: org,
        name: 'Frame',
        imageUrl: sample.url,
        area: sample.area,
        layer: sample.layer,
        fit: 'contain' as const,
        positions: [5, 3, 2, 3],
      };
      const saved = await templates.save(user, id.store, dto);
      templateId = saved!.id;
      expect(saved!.positions).toEqual([2, 3, 5]);
      await expect(
        templates.save(user, id.store, {
          ...dto,
          imageUrl: 'https://evil.example/a.png',
        }),
      ).rejects.toThrow(/Upload/);
      await expect(templates.save(viewer, id.store, dto)).rejects.toThrow();
      await expect(
        templates.upload(
          user,
          org,
          id.store,
          await sharp(window).resize(300).png().toBuffer(),
          'template',
        ),
      ).rejects.toThrow(/at least 800/);
      await expect(
        templates.upload(user, org, id.store, Buffer.from('no'), 'template'),
      ).rejects.toThrow(/could not be read/);
    });

    it('leaves a store without settings alone', async () => {
      expect(
        await photos.forPublish(id.store, sku(1), [photoUrl(1)]),
      ).toBeNull();
    });

    it('puts the design on the chosen photos and closing photos last', async () => {
      await templates.saveSettings(user, id.store, {
        organizationId: org,
        defaultTemplateId: templateId,
        closingImages: [{ url: closingUrl, name: 'Thanks' }],
      });
      const own = [1, 2, 3, 4].map(photoUrl);
      const out = await photos.forPublish(id.store, sku(1), own);
      expect(out!.designed).toEqual([2, 3]); // there is no 5th photo
      expect(out!.photos[0]).toBe(own[0]);
      expect(out!.photos[3]).toBe(own[3]);
      expect(out!.photos[1]).toMatch(/store-photo-renders/);
      expect(out!.closing).toEqual([closingUrl]);

      const many = Array.from(
        { length: 24 },
        (_, i) => `https://x.example/${i}.jpg`,
      );
      const full = await photos.compose(id.store, many, 'none');
      expect(full.photos).toHaveLength(23);
      expect(full.warnings[0]).toMatch(/last 1/);
    });

    it('follows a part that chose its own design or none', async () => {
      await templates.choose(user, org, id.store, [id.p1], 'none');
      const out = await photos.forPublish(id.store, sku(1), [
        photoUrl(1),
        photoUrl(2),
      ]);
      expect(out!.designed).toEqual([]);
      expect(out!.closing).toHaveLength(1);
      await templates.choose(user, org, id.store, [id.p1], 'default');
    });

    it('previews a part as it would be published', async () => {
      const out = await templates.preview(
        user,
        org,
        id.store,
        id.p1,
        'default',
      );
      expect(out.pictures.map((p) => p.kind)).toEqual([
        'photo',
        'designed',
        'designed',
        'photo',
        'closing',
      ]);
      expect(out.pictures[1].image).toMatch(/^data:image\/jpeg/);
    });

    it('restyles a live listing once, never twice, and can undo it', async () => {
      const own = [1, 2, 3, 4].map(photoUrl);
      ebay.get(item(2))!.images = own;
      const key = listingKey(`OLD-${tag}`);
      expect(
        (await change({ itemIds: [item(2)], action: 'photos' })).result,
      ).toMatch(/Template on 2 photos, 1 closing photo/);
      expect(ebay.get(item(2))!.images).toHaveLength(5);
      expect(await photos.originals(id.store, key)).toEqual(own);

      // Again: starts from the kept photos, not from the styled ones.
      await change({ itemIds: [item(2)], action: 'photos' });
      expect(ebay.get(item(2))!.images).toHaveLength(5);
      expect(await photos.originals(id.store, key)).toEqual(own);

      const undone = await change({
        itemIds: [item(2)],
        action: 'restore_photos',
      });
      expect(undone.status).toBe('done');
      expect(ebay.get(item(2))!.images).toEqual(own.map((u) => `hosted:${u}`));
      expect(await photos.originals(id.store, key)).toBeNull();
    });

    it('goes back to plain photos when a template is removed', async () => {
      await templates.choose(user, org, id.store, [id.p1], templateId);
      await templates.remove(user, org, id.store, templateId);
      const o = await templates.overview(user, org, id.store);
      expect(o).toMatchObject({
        templates: [],
        defaultTemplateId: null,
        partsWithOwnChoice: {},
      });
    });
  });

  it('ends a listing, then relists it under its new number', async () => {
    expect(await change({ itemIds: [item(1)], action: 'end' })).toMatchObject({
      status: 'done',
      result: 'Listing ended',
    });
    expect((await page({ stage: 'ended' })).total).toBe(1);
    expect(
      skus((await page({ view: 'not_live', stage: 'ended' })).items),
    ).toEqual([sku(1)]);

    await db.query(`UPDATE catalog_products SET quantity = 0 WHERE id = $1`, [
      id.p1,
    ]);
    expect(
      (await change({ itemIds: [item(1)], action: 'relist' })).result,
    ).toMatch(/sold out/);
    await db.query(`UPDATE catalog_products SET quantity = 1 WHERE id = $1`, [
      id.p1,
    ]);
    expect(
      (await change({ itemIds: [item(1)], action: 'relist' })).result,
    ).toBe(`Relisted as item ${item(900)}`);
    const [row] = (await page()).items as unknown as Array<{
      ebayItemId: string;
      stage: string;
    }>;
    expect(row).toMatchObject({ ebayItemId: item(900), stage: 'live' });
  });

  it('reads the whole store again only when the allowance permits', async () => {
    await live.refreshStore(user, org, id.store);
    expect(enqueueSync).toHaveBeenCalledWith(
      expect.objectContaining({ ebayAccountId: id.acc, syncMode: 'full' }),
    );
    isBeingRead.mockResolvedValueOnce(true);
    await expect(live.refreshStore(user, org, id.store)).rejects.toThrow(
      /already being read/,
    );
    getPublishCapacity.mockResolvedValue({
      remaining: 1510,
      limit: 5000,
      reset: new Date(),
    });
    await expect(live.refreshStore(user, org, id.store)).rejects.toThrow(
      /too few are left/,
    );
  });
});
