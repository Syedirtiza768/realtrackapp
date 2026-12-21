import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { PimService } from '../catalog-import/pim/pim.service.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { StorePriceRuleService } from '../integrations/ebay/services/store-price-rule.service.js';
import { VirtualStorePublishGuard } from '../virtual-stores/virtual-store-publish.guard.js';
import { StoreListPricesService } from './store-list-prices.service.js';
import { StoreListPublishService } from './store-list-publish.service.js';
import { StoreListsService } from './store-lists.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Store list prices and publishing with PostgreSQL', () => {
  let db: DataSource;
  let lists: StoreListsService;
  let prices: StoreListPricesService;
  let selling: StoreListPublishService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    viewer: randomUUID(),
    conn: randomUUID(),
    us: randomUUID(),
    au: randomUUID(),
    accUs: randomUUID(),
    accAu: randomUUID(),
    p1: randomUUID(),
    p2: randomUUID(),
    p3: randomUUID(),
    row1: randomUUID(),
    row1au: randomUUID(),
  };
  const tag = org.slice(0, 8);
  const all = [id.p1, id.p2, id.p3];
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const viewer = Object.assign(new User(), {
    id: id.viewer,
    storeAccessAll: false,
  });
  const scope = { organizationId: org };

  const checkListingForStores = jest.fn();
  const createBulkPublishJob = jest.fn();
  const getPublishCapacity = jest.fn();
  const addBulk = jest.fn().mockResolvedValue([]);
  const getItemDetails = jest.fn();
  const reviseListingPrice = jest.fn();
  const inventory = {
    getOffersBySku: jest.fn(),
    bulkUpdatePriceQuantity: jest.fn(),
    getOffer: jest.fn(),
    updateOffer: jest.fn(),
  };

  const priceOf = async (storeId: string, productId: string) => {
    const store = await lists.resolveStore(user, org, storeId, 'view');
    return (await prices.pricesFor(store, [productId])).get(productId);
  };
  const stage = async (storeId: string, productId: string) => {
    const { items } = await lists.items(user, storeId, scope);
    return items.find((i) => i.catalogProductId === productId) as unknown as {
      stage: string;
      livePrice: string | null;
      publishError: string | null;
      checkErrors: string[] | null;
      priceSendStatus: string;
      priceSendError: string | null;
    };
  };

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'SLP', $1::uuid::text)`,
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
       VALUES ($1, $3, $4, 'ebay', 'US', 'active', 'EBAY_MOTORS_US'), ($2, $3, $4, 'ebay', 'AU', 'active', 'EBAY_AU')`,
      [id.us, id.au, org, id.conn],
    );
    for (const [acc, store] of [
      [id.accUs, id.us],
      [id.accAu, id.au],
    ])
      await db.query(
        `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'S', 'active')`,
        [acc, org, id.conn, store],
      );
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'view')`,
      [id.viewer, id.us],
    );
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, mpn, organization_id, vertical, price, quantity)
       VALUES ($1, $4, 'Bumper', '8K0807105', $7, 'automotive', 100, 1),
              ($2, $5, 'Wiring', '12517567890', $7, 'automotive', 80, 1),
              ($3, $6, 'Lamp', '8115060K70', $7, 'automotive', 60, 1)`,
      [...all, `S1-${tag}`, `S2-${tag}`, `S3-${tag}`, org],
    );
    // Part 1 has a US row and its own AU row at a hand-set AUD price.
    await db.query(
      `INSERT INTO listing_records (id, "sourceFileName", "sourceFilePath", "sourceRowNumber", "customLabelSku", version, origin, organization_id, marketplace, "startPrice")
       VALUES ($1, $3, 'x', 1, $4, 1, 'add_part', $5, 'US', '100'), ($2, $3, 'x', 2, $4, 1, 'add_part', $5, 'AU', '170')`,
      [id.row1, id.row1au, tag, `S1-${tag}`, org],
    );
    await db.query(
      `INSERT INTO store_list_items (organization_id, store_id, catalog_product_id) SELECT $1, s, p FROM unnest($2::uuid[]) s, unnest($3::uuid[]) p`,
      [org, [id.us, id.au], all],
    );

    const config = new ConfigService({});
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
    prices = new StoreListPricesService(
      db,
      lists,
      new StorePriceRuleService(db),
      { getPublishCapacity } as never,
      { getItemDetails, reviseListingPrice } as never,
      inventory as never,
      { addBulk } as never,
    );
    prices.sleep = () => Promise.resolve();
    selling = new StoreListPublishService(
      db,
      lists,
      prices,
      { checkListingForStores, createBulkPublishJob } as never,
      new VirtualStorePublishGuard(db, access),
    );
  }, 60_000);

  beforeEach(() => {
    jest.clearAllMocks();
    getPublishCapacity.mockResolvedValue({
      remaining: 4000,
      limit: 5000,
      reset: new Date(),
    });
    checkListingForStores.mockImplementation(
      ({ storeIds }: { storeIds: string[] }) =>
        Promise.resolve({ results: [{ storeId: storeIds[0], errors: [] }] }),
    );
  });

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(
      `DELETE FROM ebay_published_listings WHERE organization_id = $1`,
      [org],
    );
    await db.query(`DELETE FROM ebay_listing_jobs WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(`DELETE FROM listing_records WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(`DELETE FROM stores WHERE organization_id = $1`, [org]);
    await db.query(`DELETE FROM channel_connections WHERE id = $1`, [id.conn]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [id.user, id.viewer],
    ]);
    await db.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db.destroy();
  });

  it('shows the PIM price in the store currency, using the AU row when there is one', async () => {
    expect(await priceOf(id.us, id.p1)).toMatchObject({
      pimPrice: 100,
      storePrice: 100,
      priceSource: 'pim',
      sourceId: id.row1,
    });
    expect(await priceOf(id.au, id.p1)).toMatchObject({
      pimPrice: 170,
      sourceId: id.row1au,
    });
    expect(await priceOf(id.au, id.p2)).toMatchObject({
      pimPrice: 124,
      sourceId: null,
    });
  });

  it('applies a store rule to that store only, and a typed price wins', async () => {
    await prices.setRule(user, org, id.us, {
      percent: 10,
      amount: 0,
      rounding: '0.99',
      minimum: null,
    });
    expect(await priceOf(id.us, id.p1)).toMatchObject({
      pimPrice: 100,
      storePrice: 110.99,
      priceSource: 'rule',
    });
    expect((await priceOf(id.au, id.p1))?.storePrice).toBe(170);

    const out = await prices.setPrices(user, id.us, {
      ...scope,
      catalogProductIds: [id.p1],
      action: 'set',
      value: 125.5,
    });
    expect(out).toMatchObject({ changed: 1, needsConfirmation: false });
    expect(await priceOf(id.us, id.p1)).toMatchObject({
      storePrice: 125.5,
      priceSource: 'typed',
      pimPriceMoved: false,
    });
    // The PIM price is untouched, and a later change to it is flagged.
    await db.query(
      `UPDATE listing_records SET "startPrice" = '90' WHERE id = $1`,
      [id.row1],
    );
    expect(await priceOf(id.us, id.p1)).toMatchObject({
      pimPrice: 90,
      storePrice: 125.5,
      pimPriceMoved: true,
    });
    await db.query(
      `UPDATE listing_records SET "startPrice" = '100' WHERE id = $1`,
      [id.row1],
    );
  });

  it('changes several parts by a percentage of the PIM price, however often it is applied', async () => {
    for (let i = 0; i < 2; i++)
      await prices.setPrices(user, id.us, {
        ...scope,
        catalogProductIds: [id.p2, id.p3],
        action: 'percent',
        value: 25,
      });
    expect((await priceOf(id.us, id.p2))?.storePrice).toBe(100);
    expect((await priceOf(id.us, id.p3))?.storePrice).toBe(75);
    await prices.setPrices(user, id.us, {
      ...scope,
      catalogProductIds: all,
      action: 'reset',
    });
    expect((await priceOf(id.us, id.p2))?.priceSource).toBe('rule');
  });

  it('asks before a price more than 30% under the PIM price, and refuses zero', async () => {
    const dto = {
      ...scope,
      catalogProductIds: [id.p1],
      action: 'set' as const,
      value: 60,
    };
    const ask = await prices.setPrices(user, id.us, dto);
    expect(ask).toMatchObject({
      changed: 0,
      needsConfirmation: true,
      lowCount: 1,
    });
    expect((await priceOf(id.us, id.p1))?.priceSource).toBe('rule');
    expect(
      await prices.setPrices(user, id.us, { ...dto, confirmLow: true }),
    ).toMatchObject({ changed: 1 });
    await expect(
      prices.setPrices(user, id.us, {
        ...dto,
        action: 'amount',
        value: -500,
        confirmLow: true,
      }),
    ).rejects.toThrow('above zero');
    await prices.setPrices(user, id.us, { ...dto, action: 'reset' });
  });

  it('lets people with view access look but not change anything', async () => {
    await expect(
      prices.setPrices(viewer, id.us, {
        ...scope,
        catalogProductIds: [id.p1],
        action: 'set',
        value: 99,
      }),
    ).rejects.toThrow('Insufficient access');
    await expect(selling.publish(viewer, org, id.us, [id.p1])).rejects.toThrow(
      'Insufficient access',
    );
    expect((await prices.rule(viewer, org, id.us)).rule).toMatchObject({
      percent: 10,
    });
  });

  it('holds back parts that are not ready and publishes the rest once', async () => {
    checkListingForStores.mockImplementation(
      ({ listingId, storeIds }: { listingId: string; storeIds: string[] }) =>
        Promise.resolve({
          results: [
            {
              storeId: storeIds[0],
              errors:
                listingId === id.p2 ? ['At least one image is required'] : [],
            },
          ],
        }),
    );
    const jobId = randomUUID();
    createBulkPublishJob.mockImplementation(async () => {
      await db.query(
        `INSERT INTO ebay_listing_jobs (id, organization_id, requested_by_user_id, job_type, status) VALUES ($1, $2, $3, 'publish', 'pending')`,
        [jobId, org, id.user],
      );
      await db.query(
        `INSERT INTO ebay_listing_job_targets (listing_job_id, catalog_product_id, ebay_account_id, marketplace_id, status)
         VALUES ($1, $2, $4, 'EBAY_MOTORS_US', 'pending'), ($1, $3, $4, 'EBAY_MOTORS_US', 'pending')`,
        [jobId, id.p1, id.p3, id.accUs],
      );
      return { job: { id: jobId }, skipped: [] };
    });
    const out = await selling.publish(user, org, id.us, all);
    expect(out).toMatchObject({ queued: 2, jobId, alreadyLive: 0 });
    expect(out.held).toEqual([
      {
        catalogProductId: id.p2,
        sku: `S2-${tag}`,
        reasons: ['At least one image is required'],
      },
    ]);
    // Same source row as the Catalog's Publish dialog; the product when there is no row.
    const [[call]] = createBulkPublishJob.mock.calls as [
      [{ listingIds: string[] }],
    ];
    expect(call.listingIds.sort()).toEqual([id.row1, id.p3].sort());
    expect((await stage(id.us, id.p1)).stage).toBe('publishing');
    expect(await stage(id.us, id.p2)).toMatchObject({
      stage: 'needs_work',
      checkErrors: ['At least one image is required'],
    });
    // The AU list is not affected.
    expect((await stage(id.au, id.p1)).stage).toBe('picked');

    createBulkPublishJob.mockClear();
    expect(await selling.publish(user, org, id.us, [id.p1])).toMatchObject({
      queued: 0,
      publishing: 1,
    });
    expect(createBulkPublishJob).not.toHaveBeenCalled();
    // A part being published cannot be taken off the list.
    expect(await lists.remove(user, org, id.us, [id.p1])).toEqual({
      removed: 0,
      stillLive: 1,
    });

    await db.query(
      `UPDATE ebay_listing_job_targets SET status = 'success' WHERE listing_job_id = $1 AND catalog_product_id = $2`,
      [jobId, id.p1],
    );
    await db.query(
      `UPDATE ebay_listing_job_targets SET status = 'failed', error_payload = '{"source":"internal","message":"Listing build failed","errors":["No category","No photo"]}'
        WHERE listing_job_id = $1 AND catalog_product_id = $2`,
      [jobId, id.p3],
    );
    await db.query(
      `INSERT INTO ebay_listing_channels (organization_id, catalog_product_id, ebay_account_id, marketplace_id, listing_id, channel_price, listing_status, published_at)
       VALUES ($1, $2, $3, 'EBAY_MOTORS_US', '306000000009', 110.99, 'published', now())`,
      [org, id.p1, id.accUs],
    );
    expect(await stage(id.us, id.p1)).toMatchObject({
      stage: 'live',
      livePrice: '110.99',
    });
    expect(await stage(id.us, id.p3)).toMatchObject({
      stage: 'failed',
      publishError: 'No category; No photo',
    });
  });

  it('puts parts back when the job cannot be created', async () => {
    createBulkPublishJob.mockRejectedValue(
      new Error('Daily eBay publish limit exceeded'),
    );
    await expect(selling.publish(user, org, id.us, [id.p3])).rejects.toThrow(
      'Daily',
    );
    expect((await stage(id.us, id.p3)).stage).toBe('ready');
  });

  it('never publishes a part that is already live, sold out, or in a store with no eBay login', async () => {
    await db.query(`UPDATE catalog_products SET quantity = 0 WHERE id = $1`, [
      id.p3,
    ]);
    expect(
      await selling.publish(user, org, id.us, [id.p1, id.p3]),
    ).toMatchObject({
      queued: 0,
      alreadyLive: 1,
      soldOut: 1,
    });
    await db.query(`UPDATE catalog_products SET quantity = 1 WHERE id = $1`, [
      id.p3,
    ]);
    await db.query(
      `UPDATE connected_ebay_accounts SET connection_status = 'reconnect_required' WHERE id = $1`,
      [id.accAu],
    );
    await expect(selling.check(user, org, id.au, [id.p1])).rejects.toThrow(
      'login has expired',
    );
    await db.query(
      `UPDATE connected_ebay_accounts SET connection_status = 'active' WHERE id = $1`,
      [id.accAu],
    );
  });

  describe('sending a price to a live listing', () => {
    const live = (startPrice: number, over = {}) => ({
      listingStatus: 'Active',
      currency: 'USD',
      startPrice,
      title: 'Audi Bumper 8K0807105',
      quantity: 1,
      quantitySold: 0,
      ...over,
    });
    const send = async (price: number) => {
      const out = await prices.send(user, id.us, {
        ...scope,
        items: [{ catalogProductId: id.p1, price }],
      });
      const [[jobs]] = addBulk.mock.calls as [[Array<{ data: never }>]];
      for (const j of jobs) await prices.sendOne(j.data);
      return out;
    };

    it('sends only the confirmed price, only for live parts, and only when it differs', async () => {
      await prices.setPrices(user, id.us, {
        ...scope,
        catalogProductIds: [id.p1],
        action: 'set',
        value: 130,
      });
      expect(
        await prices.send(user, id.us, {
          ...scope,
          items: [
            { catalogProductId: id.p1, price: 129 },
            { catalogProductId: id.p3, price: 66.99 },
          ],
        }),
      ).toEqual({ queued: 0, skipped: 2 });
    });

    it('keeps an eBay call reserve', async () => {
      getPublishCapacity.mockResolvedValue({
        remaining: 1502,
        limit: 5000,
        reset: new Date(),
      });
      await expect(send(130)).rejects.toThrow('call allowance');
    });

    it('changes a Trading listing and reads it back', async () => {
      getItemDetails
        .mockResolvedValueOnce(live(110.99))
        .mockResolvedValueOnce(live(130));
      expect(await send(130)).toEqual({ queued: 1, skipped: 0 });
      expect(reviseListingPrice).toHaveBeenCalledWith(
        id.us,
        '306000000009',
        { value: '130.00', currency: 'USD' },
        'EBAY_MOTORS_US',
      );
      expect(await stage(id.us, id.p1)).toMatchObject({
        livePrice: '130.00',
        priceSendStatus: 'none',
      });
    });

    it('uses the offer when eBay says the listing belongs to the Inventory API', async () => {
      await prices.setPrices(user, id.us, {
        ...scope,
        catalogProductIds: [id.p1],
        action: 'set',
        value: 140,
      });
      reviseListingPrice.mockRejectedValueOnce(
        new Error('ReviseFixedPriceItem failed (21919474): inventory'),
      );
      inventory.getOffersBySku.mockResolvedValue({
        offers: [{ offerId: 'o1', listing: { listingId: '306000000009' } }],
      });
      inventory.bulkUpdatePriceQuantity.mockResolvedValue({
        responses: [{ offerId: 'o1', statusCode: 200 }],
      });
      getItemDetails
        .mockResolvedValueOnce(live(130))
        .mockResolvedValue(live(140));
      await send(140);
      expect(inventory.bulkUpdatePriceQuantity).toHaveBeenCalledTimes(1);
      expect(await stage(id.us, id.p1)).toMatchObject({
        livePrice: '140.00',
        priceSendStatus: 'none',
      });
    });

    it('keeps the reason when eBay refuses, and leaves the shown price alone', async () => {
      await prices.setPrices(user, id.us, {
        ...scope,
        catalogProductIds: [id.p1],
        action: 'set',
        value: 150,
      });
      getItemDetails.mockResolvedValue(live(140));
      reviseListingPrice.mockRejectedValueOnce(
        new Error('On sale, price cannot be raised'),
      );
      await send(150);
      expect(await stage(id.us, id.p1)).toMatchObject({
        livePrice: '140.00',
        priceSendStatus: 'failed',
        priceSendError: 'On sale, price cannot be raised',
      });
    });

    it('does not touch a listing that Omni did not create and that looks like another part', async () => {
      await db.query(
        `DELETE FROM ebay_listing_channels WHERE organization_id = $1`,
        [org],
      );
      await db.query(
        `INSERT INTO ebay_published_listings (organization_id, store_id, ebay_account_id, marketplace_id, ebay_item_id, sku, title, price, currency, listing_status)
         VALUES ($1, $2, $3, 'EBAY_MOTORS_US', '306000000010', $4, 'T', 88, 'USD', 'active')`,
        [org, id.us, id.accUs, `S1-${tag}`],
      );
      await lists.refreshLive(id.us, [id.p1]);
      getItemDetails.mockResolvedValue(
        live(88, { title: 'Honda door mirror' }),
      );
      await send(150);
      expect(reviseListingPrice).not.toHaveBeenCalled();
      expect((await stage(id.us, id.p1)).priceSendError).toContain(
        'different part',
      );
    });
  });
});
