import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import type { EbayInventoryApiService } from '../channels/ebay/ebay-inventory-api.service.js';
import type { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import type { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import type { EbayMultiStoreListingService } from '../integrations/ebay/services/ebay-multi-store-listing.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { RbacService } from '../rbac/rbac.service.js';
import { VirtualStorePublishGuard } from './virtual-store-publish.guard.js';
import { VirtualStoreUpkeepService } from './virtual-store-upkeep.service.js';
import { VirtualStoresService } from './virtual-stores.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Virtual stores with PostgreSQL', () => {
  let db: DataSource;
  let stores: VirtualStoresService;
  let upkeep: VirtualStoreUpkeepService;
  let guard: VirtualStorePublishGuard;
  const org = randomUUID();
  const ids = {
    a: randomUUID(),
    b: randomUUID(),
    manager: randomUUID(),
    s1: randomUUID(),
    s2: randomUUID(),
    s3: randomUUID(),
    acc1: randomUUID(),
    acc2: randomUUID(),
    acc3: randomUUID(),
    conn: randomUUID(),
    product: randomUUID(),
    blocked: randomUUID(),
  };
  const sku = `VS-${ids.product}`;
  const userA = Object.assign(new User(), { id: ids.a, storeAccessAll: false });
  const userB = Object.assign(new User(), { id: ids.b, storeAccessAll: false });
  const manager = Object.assign(new User(), {
    id: ids.manager,
    storeAccessAll: true,
  });
  const createPublishJob = jest.fn();
  const withdrawOffer = jest.fn().mockResolvedValue(undefined);
  const notify = jest.fn().mockResolvedValue({});

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'VS fixtures', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name, store_access_all)
       VALUES ($1::uuid, $1::uuid::text || '@example.test', 'x', 'Alice', false),
              ($2::uuid, $2::uuid::text || '@example.test', 'x', 'Bilal', false),
              ($3::uuid, $3::uuid::text || '@example.test', 'x', 'Manager', true)`,
      [ids.a, ids.b, ids.manager],
    );
    await db.query(
      `INSERT INTO organization_members (organization_id, user_id, role)
       VALUES ($1, $2, 'editor'), ($1, $3, 'editor'), ($1, $4, 'admin')`,
      [org, ids.a, ids.b, ids.manager],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [ids.conn, ids.manager],
    );
    await db.query(
      `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status)
       VALUES ($1, $4, $5, 'ebay', 'Store One', 'active'),
              ($2, $4, $5, 'ebay', 'Store Two', 'active'),
              ($3, $4, $5, 'ebay', 'Store Three', 'active')`,
      [ids.s1, ids.s2, ids.s3, org, ids.conn],
    );
    for (const [acc, store] of [
      [ids.acc1, ids.s1],
      [ids.acc2, ids.s2],
      [ids.acc3, ids.s3],
    ])
      await db.query(
        `INSERT INTO connected_ebay_accounts
           (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'Seller', 'active')`,
        [acc, org, ids.conn, store],
      );
    // Alice: stores 1 + 2. Bilal: store 2 (view only) and store 3.
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level)
       VALUES ($1, $3, 'operate'), ($1, $4, 'operate'), ($2, $4, 'view'), ($2, $5, 'operate')`,
      [ids.a, ids.b, ids.s1, ids.s2, ids.s3],
    );
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, organization_id, vertical, price, quantity, image_urls,
         pim_stock_source, pim_production_type, pim_review_state)
       VALUES ($1, $3, 'Brake caliper', $5, 'automotive', 50, 5, ARRAY['https://example.test/a.jpg'], 'owned_new', NULL, 'pending'),
              ($2, $4, 'Donor engine', $5, 'automotive', 900, 2, '{}', 'donor_600', NULL, 'pending')`,
      [ids.product, ids.blocked, sku, `VS-B-${ids.blocked}`, org],
    );

    const organizations = new UserOrganizationService(
      db.getRepository(Organization),
      db.getRepository(OrganizationMember),
      db.getRepository(User),
    );
    const automotive = new AutomotiveAccessScopeService(
      organizations,
      new ConfigService({}),
    );
    const storeAccess = new StoreAccessService(
      db.getRepository(UserStoreAssignment),
      db.getRepository(Store),
    );
    const rbac = {
      userHasPermission: jest.fn(
        async (userId: string) => userId === ids.manager,
      ),
    } as unknown as RbacService;
    const notifications = { create: notify } as unknown as NotificationsService;
    stores = new VirtualStoresService(
      db,
      automotive,
      storeAccess,
      rbac,
      { createPublishJob } as unknown as EbayMultiStoreListingService,
      { withdrawOffer } as unknown as EbayInventoryApiService,
      { endFixedPriceItem: jest.fn() } as unknown as EbayTradingApiService,
      notifications,
    );
    upkeep = new VirtualStoreUpkeepService(
      db,
      stores,
      notifications,
      { runIfLeader: jest.fn() } as unknown as SchedulerLeaderService,
    );
    guard = new VirtualStorePublishGuard(db, storeAccess);
  }, 30_000);

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(`DELETE FROM virtual_store_events WHERE organization_id = $1`, [org]);
    await db.query(`DELETE FROM virtual_store_claims WHERE organization_id = $1`, [org]);
    await db.destroy();
  });

  async function newJob(status: 'success' | 'failed', account: string) {
    const [job] = await db.query<Array<{ id: string }>>(
      `INSERT INTO ebay_listing_jobs (organization_id, job_type) VALUES ($1, 'publish') RETURNING id`,
      [org],
    );
    await db.query(
      `INSERT INTO ebay_listing_job_targets (listing_job_id, catalog_product_id, ebay_account_id, marketplace_id, status, error_payload)
       VALUES ($1, $2, $3, 'EBAY_US', $4, $5::jsonb)`,
      [
        job.id,
        ids.product,
        account,
        status,
        status === 'failed' ? JSON.stringify({ message: 'Category missing' }) : null,
      ],
    );
    return job.id;
  }

  it('shows each person only the stores they operate', async () => {
    const a = await stores.publishableStores(userA, org);
    expect(a.map((s) => s.storeName)).toEqual(['Store One', 'Store Two']);
    const b = await stores.publishableStores(userB, org);
    expect(b.map((s) => s.storeName)).toEqual(['Store Three']);
  });

  it('keeps claimed units exclusive (acceptance 1) and refuses blocked stock', async () => {
    const a = await stores.claim(userA, org, [
      { catalogProductId: ids.product, qty: 3 },
      { catalogProductId: ids.blocked, qty: 1 },
    ]);
    expect(a.results[0]).toMatchObject({ ok: true, qtyClaimed: 3 });
    expect(a.results[1]).toMatchObject({ ok: false });
    expect(a.results[1].error).toMatch(/offline sales/);

    const view = await stores.availability(userB, org, [ids.product]);
    expect(view.items[0]).toMatchObject({ quantity: 5, held: 3, available: 2, mine: 0 });

    const tooMany = await stores.claim(userB, org, [
      { catalogProductId: ids.product, qty: 3 },
    ]);
    expect(tooMany.results[0].error).toMatch(/Only 2 units/);
    // Two parallel requests for the last units: only one wins.
    const [x, y] = await Promise.all([
      stores.claim(userB, org, [{ catalogProductId: ids.product, qty: 2 }]),
      stores.claim(manager, org, [{ catalogProductId: ids.product, qty: 2 }]),
    ]);
    expect([x.results[0].ok, y.results[0].ok].filter(Boolean)).toHaveLength(1);
    const after = await stores.availability(userA, org, [ids.product]);
    expect(after.items[0]).toMatchObject({ held: 5, available: 0, mine: 3 });
    // Give the two units back so the next tests start from A=3, free=2.
    const winner = x.results[0].ok ? userB : manager;
    const page = await stores.list(manager, {
      organizationId: org,
      scope: 'all',
      userId: winner.id,
    });
    await stores.setQuantity(winner, org, page.items[0].id, 0);

    // Adding to an item you already hold grows the same claim.
    const more = await stores.claim(userA, org, [
      { catalogProductId: ids.product, qty: 1 },
    ]);
    expect(more.results[0]).toMatchObject({ ok: true, qtyClaimed: 4 });
    const mine = (await stores.list(userA, { organizationId: org })).items;
    expect(mine).toHaveLength(1);
    await stores.setQuantity(userA, org, mine[0].id, 3);
  });

  it('publishes within the claim and to assigned stores only (acceptance 2 and 3)', async () => {
    const [claim] = (await stores.list(userA, { organizationId: org })).items;
    createPublishJob.mockResolvedValueOnce({ job: { id: randomUUID() }, skipped: [] });
    await expect(
      stores.publish(userA, org, claim.id, [{ storeId: ids.s3, qty: 1 }]),
    ).rejects.toThrow(/not assigned/);
    await expect(
      stores.publish(userA, org, claim.id, [
        { storeId: ids.s1, qty: 3 },
        { storeId: ids.s2, qty: 1 },
      ]),
    ).rejects.toThrow(/would list 4 units/);

    const jobId = await newJob('success', ids.acc1);
    const failedJob = await newJob('failed', ids.acc2);
    createPublishJob.mockReset();
    createPublishJob.mockResolvedValueOnce({ job: { id: jobId }, skipped: [] });
    await stores.publish(userA, org, claim.id, [{ storeId: ids.s1, qty: 2, price: 55 }]);
    expect(createPublishJob).toHaveBeenCalledWith(
      expect.objectContaining({
        catalogProductId: ids.product,
        targets: [expect.objectContaining({ ebayAccountId: ids.acc1, marketplaceId: 'EBAY_US' })],
      }),
    );
    const [override] = await db.query(
      `SELECT quantity_override, price_override FROM listing_store_overrides WHERE catalog_product_id = $1 AND ebay_account_id = $2`,
      [ids.product, ids.acc1],
    );
    expect(override).toMatchObject({ quantity_override: 2, price_override: '55.00' });

    createPublishJob.mockResolvedValueOnce({ job: { id: failedJob }, skipped: [] });
    await stores.publish(userA, org, claim.id, [{ storeId: ids.s2, qty: 1 }]);
    await expect(
      stores.publish(userA, org, claim.id, [{ storeId: ids.s2, qty: 2 }]),
    ).rejects.toThrow(/still running/);

    const page = await stores.list(userA, { organizationId: org });
    const listings = page.items[0].listings;
    expect(listings.find((l) => l.storeId === ids.s1)).toMatchObject({ status: 'live', qtyListed: 2 });
    expect(listings.find((l) => l.storeId === ids.s2)).toMatchObject({ status: 'failed' });
    expect(listings.find((l) => l.storeId === ids.s2)!.lastError).toMatch(/Category missing/);
    expect(page.items[0].expiresAt).toBeNull();

    // Store Two failed, so its unit is free to publish again.
    const retryJob = await newJob('success', ids.acc2);
    createPublishJob.mockResolvedValueOnce({ job: { id: retryJob }, skipped: [] });
    await stores.publish(userA, org, claim.id, [{ storeId: ids.s2, qty: 1 }]);
    await stores.refreshPending(org);
    await expect(
      stores.setQuantity(userA, org, claim.id, 2),
    ).rejects.toThrow(/3 units are listed/);
  });

  it('blocks other publish routes once units are in virtual stores', async () => {
    await expect(
      guard.assertOutsideVirtualStore(manager, [ids.product]),
    ).rejects.toThrow(/held by Alice/);
    await expect(
      guard.assertOutsideVirtualStore(userB, [ids.product]),
    ).rejects.toThrow(/from My Store/);
    await expect(
      guard.assertAccounts(userA, org, [ids.acc3]),
    ).rejects.toThrow();
    await expect(guard.assertAccounts(userA, org, [ids.acc1])).resolves.toBeUndefined();
    await expect(guard.assertStores(userB, [ids.s2])).rejects.toThrow(/Insufficient/);
  });

  it('books a sale on the claim, listing and catalog once (acceptance 4)', async () => {
    const [order] = await db.query<Array<{ id: string }>>(
      `INSERT INTO orders (channel, store_id, status) VALUES ('ebay', $1, 'pending') RETURNING id`,
      [ids.s1],
    );
    await db.query(
      `INSERT INTO order_items (order_id, sku, title, quantity, unit_price, total_price)
       VALUES ($1, $2, 'Brake caliper', 1, 55, 55)`,
      [order.id, sku.toLowerCase()],
    );
    expect(await upkeep.applyOrder(order.id)).toBe(1);
    expect(await upkeep.applyOrder(order.id)).toBe(0);
    const [claim] = (await stores.list(userA, { organizationId: org })).items;
    expect(claim).toMatchObject({ qtyClaimed: 2, qtySold: 1, status: 'active' });
    expect(claim.listings.find((l) => l.storeId === ids.s1)).toMatchObject({ qtyListed: 1 });
    expect(claim.listings.find((l) => l.storeId === ids.s2 && l.status === 'live')).toMatchObject({ qtyListed: 1 });
    const [p] = await db.query(`SELECT quantity FROM catalog_products WHERE id = $1`, [ids.product]);
    expect(p.quantity).toBe(4);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ids.a, title: `Sold 1 × ${sku}` }));
  });

  it('takes units back newest-first when PIM stock drops', async () => {
    await stores.claim(userB, org, [{ catalogProductId: ids.product, qty: 2 }]);
    await db.query(`UPDATE catalog_products SET quantity = 3 WHERE id = $1`, [ids.product]);
    const result = await upkeep.run();
    expect(result.shrunk).toBe(1);
    // Bilal's claim is newest: 2 → 1. Alice keeps her 2 listed units.
    const b = (await stores.list(userB, { organizationId: org })).items;
    expect(b[0]).toMatchObject({ qtyClaimed: 1, status: 'active' });
    const a = (await stores.list(userA, { organizationId: org })).items;
    expect(a[0]).toMatchObject({ qtyClaimed: 2 });
  });

  it('lets a manager move and release items, ending live listings first (acceptance 6)', async () => {
    const [claim] = (await stores.list(userA, { organizationId: org })).items;
    await expect(stores.reassign(userA, org, claim.id, ids.b)).rejects.toThrow(/managers/);
    await expect(
      stores.release(manager, org, claim.id, {} as never),
    ).rejects.toThrow(/End the listings/);
    await db.query(
      `INSERT INTO ebay_listing_channels (organization_id, catalog_product_id, ebay_account_id, marketplace_id, offer_id, listing_status)
       VALUES ($1, $2, $3, 'EBAY_US', 'offer-1', 'published')`,
      [org, ids.product, ids.acc1],
    );
    const out = await stores.release(manager, org, claim.id, {
      organizationId: org,
      endListings: true,
    });
    expect(out.endedListings).toBe(2);
    expect(withdrawOffer).toHaveBeenCalledWith(ids.s1, 'offer-1');
    const free = await stores.availability(manager, org, [ids.product]);
    expect(free.items[0].available).toBe(free.items[0].quantity - free.items[0].held);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ recipientId: ids.a, title: 'Item removed from your store' }));
    const history = await stores.history(userA, org, claim.id);
    expect(history.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['claim', 'publish', 'sale', 'end_listing', 'release']),
    );
  });

  it('expires unlisted claims after the holding period', async () => {
    const [{ id }] = await db.query<Array<{ id: string }>>(
      `SELECT id FROM virtual_store_claims WHERE user_id = $1 AND status = 'active'`,
      [ids.b],
    );
    await db.query(
      `UPDATE virtual_store_claims SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    const result = await upkeep.run();
    expect(result.expired).toBe(1);
    const [row] = await db.query(`SELECT status FROM virtual_store_claims WHERE id = $1`, [id]);
    expect(row.status).toBe('expired');
  });
  it('records each store\'s own validation errors when every store fails', async () => {
    const out = await stores.claim(manager, org, [
      { catalogProductId: ids.product, qty: 1 },
    ]);
    expect(out.results[0].ok).toBe(true);
    createPublishJob.mockRejectedValueOnce(
      new BadRequestException({
        message: 'No targets passed validation — everything',
        failures: [
          { ebayAccountId: ids.acc3, marketplaceId: 'EBAY_US', errors: ['Store Three has no return policy'] },
        ],
      }),
    );
    await expect(
      stores.publish(manager, org, out.results[0].claimId!, [{ storeId: ids.s3, qty: 1 }]),
    ).rejects.toThrow(/No targets passed validation/);
    const [claim] = (await stores.list(manager, { organizationId: org })).items;
    expect(claim.listings[0]).toMatchObject({
      status: 'failed',
      lastError: 'Store Three has no return policy',
    });
    expect(claim.expiresAt).not.toBeNull();
  });
});
