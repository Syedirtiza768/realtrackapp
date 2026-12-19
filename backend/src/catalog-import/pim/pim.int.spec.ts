import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../../auth/automotive-access-scope.service.js';
import { Organization } from '../../auth/entities/organization.entity.js';
import { OrganizationMember } from '../../auth/entities/organization-member.entity.js';
import { User } from '../../auth/entities/user.entity.js';
import { UserOrganizationService } from '../../auth/user-organization.service.js';
import { ChannelWebhookLog } from '../../channels/entities/channel-webhook-log.entity.js';
import { Store } from '../../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../../channels/store-access.service.js';
import type { VinDecodeService } from '../../fitment/vin-decode.service.js';
import { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import { EbayPublishedListingSyncLog } from '../../published-listings/entities/ebay-published-listing-sync-log.entity.js';
import { EbayPublishedListing } from '../../published-listings/entities/ebay-published-listing.entity.js';
import type { PublishedListingsEnrichmentService } from '../../published-listings/services/published-listings-enrichment.service.js';
import type { PublishedListingsHealthService } from '../../published-listings/services/published-listings-health.service.js';
import { PublishedListingsService } from '../../published-listings/services/published-listings.service.js';
import { StockAccessService } from '../../stock/stock-access.service.js';
import { CatalogProduct } from '../entities/catalog-product.entity.js';
import { PimService } from './pim.service.js';

// Use a disposable PostgreSQL database with the repository's migrations applied.
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Auto Parts PIM with PostgreSQL', () => {
  let db: DataSource;
  let pim: PimService;
  let published: PublishedListingsService;
  const org = randomUUID();
  const otherOrg = randomUUID();
  const inspectorId = randomUUID();
  const ownerId = randomUUID();
  const storeId = randomUUID();
  const otherStore = randomUUID();
  const connectionId = randomUUID();
  const accountId = randomUUID();
  const visibleWarehouse = randomUUID();
  const hiddenWarehouse = randomUUID();
  const engineId = randomUUID();
  const bushId = randomUUID();
  const vendorId = randomUUID();
  const foreignId = randomUUID();
  const itemId = randomUUID();
  const engineSku = `BLA-${engineId}`;
  const vendorSku = `Vendor-${vendorId}`;
  const inspector = Object.assign(new User(), {
    id: inspectorId,
    storeAccessAll: false,
  });
  const owner = Object.assign(new User(), {
    id: ownerId,
    storeAccessAll: true,
  });

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `
      INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'PIM fixtures', $1::uuid::text), ($2::uuid, 'Other fixtures', $2::uuid::text)
    `,
      [org, otherOrg],
    );
    await db.query(
      `
      INSERT INTO users (id, email, "passwordHash") VALUES ($1::uuid, $1::uuid::text || '@example.test', 'fixture'), ($2::uuid, $2::uuid::text || '@example.test', 'fixture')
    `,
      [inspectorId, ownerId],
    );
    await db.query(
      'INSERT INTO organization_members (organization_id, user_id) VALUES ($1, $2), ($1, $3)',
      [org, inspectorId, ownerId],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'fixture')`,
      [connectionId, ownerId],
    );
    await db.query(
      `
      INSERT INTO stores (id, organization_id, connection_id, channel, store_name)
      VALUES ($1, $3, $4, 'ebay', 'PIM Fixture Store'), ($2, $3, $4, 'ebay', 'Restricted Fixture Store')
    `,
      [storeId, otherStore, org, connectionId],
    );
    await db.query(
      'INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, $3)',
      [inspectorId, storeId, 'operate'],
    );
    await db.query(
      `
      INSERT INTO connected_ebay_accounts
        (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name)
      VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'Fixture seller')
    `,
      [accountId, org, connectionId, storeId],
    );
    await db.query(
      `
      INSERT INTO catalog_products
        (id, sku, title, mpn, organization_id, vertical, part_type, price, quantity, fitment_data, image_urls,
          pim_stock_source, pim_production_type, pim_produced_on, pim_stocked_on)
      VALUES
        ($1, $5, 'Audi Engine Assembly', '06H-123', $8, 'automotive', 'Engine Assembly', 93.99, 6,
          '[{"Make":"Audi","Model":"A4","Year":"2020"}]', ARRAY['https://example.test/engine.jpg'],
          'blackline', 'catalog', (now() AT TIME ZONE 'Asia/Karachi')::date, '2026-12-11'),
        ($2, $6, 'Audi engine bush', '06H-124', $8, 'automotive', 'Engine Bush', 30, 1,
          NULL, '{}', 'blackline', 'studio', (now() AT TIME ZONE 'Asia/Karachi')::date, '2026-12-12'),
        ($3, $7, 'Vendor engine', '06H123', $8, 'automotive', 'Engine Assembly', 150, 4,
          '[{"Make":"Audi","Model":"A4","Year":"2019"},{"Make":"Audi","Model":"A6","Year":"2020"}]',
          '{}', 'new_vendor', NULL, NULL, NULL),
        ($4, $9::text, 'Other tenant engine', '06H123', $10, 'automotive', 'Engine Assembly', 80, 5,
          NULL, '{}', 'blackline', NULL, NULL, NULL)
    `,
      [
        engineId,
        bushId,
        vendorId,
        foreignId,
        engineSku,
        `Bush-${bushId}`,
        vendorSku,
        org,
        `Foreign-${foreignId}`,
        otherOrg,
      ],
    );
    await db.query(
      `
      INSERT INTO warehouses (id, organization_id, code, name)
      VALUES ($1, $3, 'BLA', 'Blackline'), ($2, $3, 'HIDDEN', 'Restricted')
    `,
      [visibleWarehouse, hiddenWarehouse, org],
    );
    await db.query(
      'INSERT INTO user_warehouse_assignments (organization_id, user_id, warehouse_id) VALUES ($1, $2, $3)',
      [org, inspectorId, visibleWarehouse],
    );
    await db.query(
      'INSERT INTO inventory_items (id, organization_id, sku, catalog_product_id) VALUES ($1, $2, $3, $4)',
      [itemId, org, engineSku, engineId],
    );
    await db.query(
      `
      INSERT INTO stock_levels (organization_id, inventory_item_id, warehouse_id, on_hand, reserved)
      VALUES ($1, $2, $3, 3, 1), ($1, $2, $4, 5, 0)
    `,
      [org, itemId, visibleWarehouse, hiddenWarehouse],
    );
    // Item locations (SellerPundit import): one in the inspector's warehouse, one outside it.
    await db.query(
      `
      INSERT INTO item_locations (organization_id, sku, parent_sku, warehouse_id, batch_no, source_quantity, source, external_id)
      VALUES ($1, 'LABEL-1', $2, $3, '13', 1, 'sellerpundit', '1'), ($1, $2, NULL, $4, NULL, 2, 'sellerpundit', '2')
    `,
      [org, engineSku, visibleWarehouse, hiddenWarehouse],
    );
    await db.query(
      `
      INSERT INTO ebay_published_listings (organization_id, ebay_account_id, store_id, marketplace_id, title, sku, ebay_item_id, listing_status, price)
      VALUES ($1, $2, $3, 'EBAY_US', 'Engine', $5, $6, 'active', 95),
             ($1, $2, $3, 'EBAY_US', 'Former part', 'Legacy-only', $7, 'ended', 30),
             ($1, $2, $4, 'EBAY_US', 'Other store engine', $5, $8, 'active', 120)
    `,
      [
        org,
        accountId,
        storeId,
        otherStore,
        engineSku,
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ],
    );

    const organizations = new UserOrganizationService(
      db.getRepository(Organization),
      db.getRepository(OrganizationMember),
      db.getRepository(User),
    );
    const automotive = new AutomotiveAccessScopeService(
      organizations,
      new ConfigService({ LEGACY_AUTOMOTIVE_ORGANIZATION_ID: org }),
    );
    const storeAccess = new StoreAccessService(
      db.getRepository(UserStoreAssignment),
      db.getRepository(Store),
    );
    const vin = {
      decode: jest
        .fn()
        .mockResolvedValue({ make: 'Audi', model: 'A4', year: '2020' }),
    } as unknown as VinDecodeService;
    pim = new PimService(
      db,
      automotive,
      new StockAccessService(db, organizations),
      vin,
      storeAccess,
    );
    published = new PublishedListingsService(
      db.getRepository(EbayPublishedListing),
      db.getRepository(CatalogProduct),
      db.getRepository(ChannelWebhookLog),
      db.getRepository(Store),
      db.getRepository(ConnectedEbayAccount),
      db.getRepository(EbayPublishedListingSyncLog),
      storeAccess,
      {} as PublishedListingsEnrichmentService,
      {} as PublishedListingsHealthService,
    );
  }, 30_000);

  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
  });

  it('finds populated automotive workspaces without including another tenant', async () => {
    await expect(pim.workspaces(inspector)).resolves.toEqual({
      organizationIds: [org],
    });
    const legacyId = randomUUID();
    await db.query(
      "INSERT INTO catalog_products (id, sku, title) VALUES ($1::uuid, $1::uuid::text, 'Legacy automotive part')",
      [legacyId],
    );
    try {
      const results = await pim.workspaces(inspector);
      expect(results.organizationIds).toEqual([org]);
      const legacy = await pim.list(inspector, {
        organizationId: org,
        q: legacyId,
      });
      expect(legacy.items.map(({ id }) => id)).toEqual([legacyId]);
    } finally {
      await db.query('DELETE FROM catalog_products WHERE id = $1', [legacyId]);
    }
  });

  it('combines catalog filters, reports dates, and scopes products by organization', async () => {
    const result = await pim.list(inspector, {
      organizationId: org,
      q: 'Audi',
      partClass: 'engine',
      make: 'AUDI',
      production: 'catalog',
      minPrice: 93.99,
      maxPrice: 93.99,
      stockedFrom: '2026-12-11',
      stockedTo: '2026-12-11',
    });
    expect(result.items.map((item) => item.id)).toEqual([engineId]);
    const engines = await pim.list(inspector, {
      organizationId: org,
      partClass: 'engine',
    });
    expect(engines.items.map((item) => item.id).sort()).toEqual(
      [engineId, vendorId].sort(),
    );
    await expect(
      pim.list(inspector, { organizationId: otherOrg }),
    ).rejects.toThrow('Not a member');
    await expect(pim.production(inspector, org)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'blackline',
          production: 'catalog',
          count: 1,
        }),
        expect.objectContaining({
          source: 'blackline',
          production: 'studio',
          count: 1,
        }),
      ]),
    );
  });

  it('uses exact part numbers, same-row fitment and assigned pickable stock', async () => {
    const direct = await pim.lookupRequest(inspector, org, '06H 123');
    expect(direct.matches.map((item) => item.id).sort()).toEqual(
      [engineId, vendorId].sort(),
    );
    expect(
      direct.matches.find((item) => item.id === vendorId)
        ?.vendorReportedQuantity,
    ).toBe(4);
    const filtered = await pim.lookupRequest(
      inspector,
      org,
      '06H123',
      'WAUZZZF48LA000001',
    );
    expect(filtered.matches).toEqual([
      expect.objectContaining({
        id: engineId,
        bins: [expect.objectContaining({ warehouse: 'BLA', available: 2 })],
        locations: [
          expect.objectContaining({
            sku: 'LABEL-1',
            warehouse: 'BLA',
            batchNo: '13',
            sourceQuantity: 1,
          }),
        ],
      }),
    ]);
    await expect(
      pim.lookupRequest(inspector, org, '06H12'),
    ).resolves.toMatchObject({ matches: [] });
  });

  it('deduplicates repeated connector deliveries and rejects changed identity', async () => {
    const inquiry = {
      eventId: randomUUID(),
      partNumber: '06H 123',
      vin: 'WAUZZZF48LA000001',
    };
    await Promise.all([
      pim.receive(inspector, org, inquiry),
      pim.receive(inspector, org, inquiry),
    ]);
    const stored = await pim.inquiries(inspector, org);
    expect(
      stored.filter((row) => row.eventId === inquiry.eventId),
    ).toHaveLength(1);
    await expect(
      pim.receive(inspector, org, { ...inquiry, partNumber: '06H 124' }),
    ).rejects.toThrow('different lookup');
    await expect(
      pim.inquiryMatches(inspector, org, inquiry.eventId),
    ).resolves.toMatchObject({
      matches: [expect.objectContaining({ id: engineId })],
    });
  });

  it('requires separate approval and reopens an inspection when evidence changes', async () => {
    await pim.patch(inspector, org, engineId, {
      pimPartClass: 'engine',
      pimEngineCondition: 'ENG OK',
    });
    await pim.review(
      inspector,
      org,
      engineId,
      'Compared the photos to the physical engine',
    );
    await expect(pim.review(inspector, org, engineId)).rejects.toThrow(
      'another account',
    );
    await expect(pim.review(owner, org, engineId)).resolves.toMatchObject({
      review: 'approved',
    });
    await db.getRepository(CatalogProduct).update(engineId, { price: 94.5 });
    await expect(
      db.getRepository(CatalogProduct).findOneByOrFail({ id: engineId }),
    ).resolves.toMatchObject({ pimReviewState: 'approved' });
    await db
      .getRepository(CatalogProduct)
      .update(engineId, { title: 'Audi Engine Assembly revised' });
    await expect(
      db.getRepository(CatalogProduct).findOneByOrFail({ id: engineId }),
    ).resolves.toMatchObject({
      pimReviewState: 'pending',
      pimReviewEvidence: {},
    });
  });

  it('reconciles within the selected store and idempotently stages reviewable drafts', async () => {
    const comparison = await published.reconcilePim(org, inspector, storeId, [
      engineSku,
      ` ${engineSku} `,
      '00005',
    ]);
    expect(comparison).toMatchObject({
      mirrored: 2,
      mirrorRowsWithoutIncomingSku: 1,
      overlappingSkus: 1,
      uniqueIncoming: 2,
    });
    expect(comparison.rows[0]).toMatchObject({
      sku: engineSku,
      incomingCount: 2,
      matches: [{ status: 'active', price: '95.00' }],
    });
    await expect(
      published.reconcilePim(org, inspector, otherStore, [engineSku]),
    ).rejects.toThrow('store was not found');
    const [batch, retry] = await Promise.all([
      pim.stageDrafts(inspector, org, storeId, [engineSku, '00005']),
      pim.stageDrafts(inspector, org, storeId, ['00005', engineSku, engineSku]),
    ]);
    expect(batch).toEqual(retry);
    expect(batch.stagedCount).toBe(1);
    await expect(pim.draftBatches(inspector, org, otherStore)).rejects.toThrow(
      'store was not found',
    );
    const query = { organizationId: org };
    const drafts = await pim.draftRows(inspector, storeId, batch.id, query);
    const version: string = drafts.items[0].version;
    await pim.reviewDraft(inspector, org, storeId, batch.id, engineId, {
      disposition: 'reviewed',
      note: 'Checked first photo',
      version,
    });
    await expect(
      pim.draftRows(inspector, storeId, batch.id, {
        ...query,
        disposition: 'reviewed',
      }),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ id: engineId })],
    });
    await db.getRepository(CatalogProduct).update(engineId, { price: 95.99 });
    await expect(
      pim.draftRows(inspector, storeId, batch.id, {
        ...query,
        disposition: 'pending',
      }),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ id: engineId })],
    });
    await expect(
      pim.reviewDraft(inspector, org, storeId, batch.id, engineId, {
        disposition: 'reviewed',
        note: 'Stale review',
        version,
      }),
    ).rejects.toThrow('draft changed');
  });

  it('summarizes qualifying store sales by currency without including unrelated orders', async () => {
    const batch = await pim.stageDrafts(inspector, org, storeId, [engineSku]);
    await db.query(
      `
      WITH fixtures(store_id, currency, status, quantity, price, age_days, refund, sku) AS (
        VALUES ($1::uuid, 'USD', 'shipped', 1, 80, 1, 0, $3::text),
          ($1, 'USD', 'delivered', 1, 100, 2, 0, $3),
          ($1, 'CAD', 'completed', 1, 130, 3, 0, $3),
          ($1, 'USD', 'pending', 1, 800, 1, 0, $3),
          ($1, 'USD', 'shipped', 2, 800, 1, 0, $3),
          ($1, 'USD', 'shipped', 1, 800, 1, 20, $3),
          ($1, 'USD', 'refunded', 1, 800, 1, 0, $3),
          ($1, 'USD', 'cancelled', 1, 800, 1, 0, $3),
          ($1, 'USD', 'shipped', 1, 800, 390, 0, $3),
          ($2::uuid, 'USD', 'shipped', 1, 800, 1, 0, $3),
          ($1, 'USD', 'shipped', 1, 800, 1, 0, $4::text)
      ), orders_for_fixtures AS (
        SELECT gen_random_uuid() AS id, * FROM fixtures
      ), created AS (
        INSERT INTO orders (id, channel, store_id, currency, status, ordered_at, refund_amount)
        SELECT id, 'ebay', store_id, currency, status, now() - make_interval(days => age_days), refund
        FROM orders_for_fixtures RETURNING id
      )
      INSERT INTO order_items (order_id, sku, title, quantity, unit_price, total_price)
        SELECT f.id, f.sku, 'Fixture item', f.quantity, f.price, f.price * f.quantity
        FROM orders_for_fixtures f JOIN created c ON c.id = f.id
      `,
      [storeId, otherStore, engineSku, vendorSku],
    );
    const result = await pim.draftSales(
      inspector,
      org,
      storeId,
      batch.id,
      engineId,
    );
    expect(result).toMatchObject({
      sku: engineSku,
      rows: [
        {
          currency: 'CAD',
          observations: 1,
          min: '130.00',
          median: '130.00',
          max: '130.00',
        },
        {
          currency: 'USD',
          observations: 2,
          min: '80.00',
          median: '90.00',
          max: '100.00',
        },
      ],
    });
    await expect(
      pim.draftSales(inspector, org, otherStore, batch.id, engineId),
    ).rejects.toThrow('store was not found');
    await expect(
      pim.draftSales(inspector, org, storeId, batch.id, vendorId),
    ).rejects.toThrow('draft SKU was not found');
  });
});
