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
import { StoreAccessService } from '../channels/store-access.service.js';
import {
  SEE_EVERYONE,
  StoreListOverviewService,
  type OverviewRow,
} from './store-list-overview.service.js';
import { StoreListsService } from './store-lists.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Store lists overview with PostgreSQL', () => {
  let db: DataSource;
  let access: StoreAccessService;
  let service: StoreListOverviewService;
  const org = randomUUID();
  const id = {
    ann: randomUUID(),
    ben: randomUUID(),
    conn: randomUUID(),
    us: randomUUID(),
    de: randomUUID(),
    fashion: randomUUID(),
    accUs: randomUUID(),
    accDe: randomUUID(),
    accFashion: randomUUID(),
    p1: randomUUID(),
    p2: randomUUID(),
    p3: randomUUID(),
  };
  const sku = (n: number) => `OV${n}-${org.slice(0, 8)}`;
  const ann = Object.assign(new User(), { id: id.ann, storeAccessAll: true });
  const ben = Object.assign(new User(), { id: id.ben, storeAccessAll: false });
  const keys = jest.fn();

  const publish = async (
    by: string | null,
    account: string,
    product: string,
    status: string,
    daysAgo = 1,
  ) => {
    const [job] = await db.query<Array<{ id: string }>>(
      `INSERT INTO ebay_listing_jobs (organization_id, requested_by_user_id, job_type, status, created_at)
       VALUES ($1, $2, 'publish', 'completed', now() - make_interval(days => $3)) RETURNING id`,
      [org, by, daysAgo],
    );
    await db.query(
      `INSERT INTO ebay_listing_job_targets (listing_job_id, catalog_product_id, ebay_account_id, marketplace_id, status, vertical, created_at)
       VALUES ($1, $2, $3, 'EBAY_US', $4, 'automotive', now() - make_interval(days => $5))`,
      [job.id, product, account, status, daysAgo],
    );
  };
  const event = (
    by: string,
    store: string,
    action: string,
    products: string[],
  ) =>
    db.query(
      `INSERT INTO store_list_events (organization_id, store_id, catalog_product_id, actor_user_id, action)
       SELECT $1, $2, x, $3, $4 FROM unnest($5::uuid[]) x`,
      [org, store, by, action, products],
    );
  const order = async (
    store: string,
    soldSku: string,
    quantity: number,
    channelStatus: string | null = null,
    status = 'pending',
  ) => {
    const [o] = await db.query<Array<{ id: string }>>(
      `INSERT INTO orders (channel, store_id, external_order_id, status, channel_status, ordered_at)
       VALUES ('ebay', $1, $2, $3, $4, now() - interval '2 hours') RETURNING id`,
      [store, randomUUID(), status, channelStatus],
    );
    await db.query(
      `INSERT INTO order_items (order_id, sku, title, quantity, unit_price, total_price) VALUES ($1, $2, 'T', $3, 1, 1)`,
      [o.id, soldSku, quantity],
    );
  };
  const find = (rows: OverviewRow[], storeId: string, who: string | null) =>
    rows.find(
      (r) =>
        r.storeId === storeId &&
        (who === null
          ? r.who === 'unknown'
          : r.userId === who || r.who === who),
    );

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'OV', $1::uuid::text)`,
      [org],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) VALUES ($1::uuid, $1::uuid::text || '@example.test', 'x', 'Ann'), ($2::uuid, $2::uuid::text || '@example.test', 'x', ' ')`,
      [id.ann, id.ben],
    );
    await db.query(
      `INSERT INTO organization_members (organization_id, user_id, role) SELECT $1, x, 'editor' FROM unnest($2::uuid[]) x`,
      [org, [id.ann, id.ben]],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [id.conn, id.ann],
    );
    await db.query(
      `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id, vertical_config)
       VALUES ($1, $4, $5, 'ebay', 'US', 'active', 'EBAY_US', '{}'), ($2, $4, $5, 'ebay', 'DE', 'active', 'EBAY_DE', '{}'),
              ($3, $4, $5, 'ebay', 'Fashion', 'active', 'EBAY_US', '{"ownerVertical":"fashion"}')`,
      [id.us, id.de, id.fashion, org, id.conn],
    );
    for (const [acc, store] of [
      [id.accUs, id.us],
      [id.accDe, id.de],
      [id.accFashion, id.fashion],
    ])
      await db.query(
        `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'S', 'active')`,
        [acc, org, id.conn, store],
      );
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'operate')`,
      [id.ben, id.us],
    );
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, organization_id, vertical, quantity)
       SELECT * FROM unnest($1::uuid[], $2::text[], $2::text[], array_fill($3::uuid, ARRAY[3]), array_fill('automotive'::text, ARRAY[3]), ARRAY[1,1,1])`,
      [[id.p1, id.p2, id.p3], [sku(1), sku(2), sku(3)], org],
    );

    const config = new ConfigService({});
    const userOrgs = new UserOrganizationService(
      db.getRepository(Organization),
      db.getRepository(OrganizationMember),
      db.getRepository(User),
    );
    access = new StoreAccessService(
      db.getRepository(UserStoreAssignment),
      db.getRepository(Store),
    );
    const lists = new StoreListsService(
      db,
      new AutomotiveAccessScopeService(userOrgs, config),
      access,
      {} as never,
      {} as never,
      config,
      {} as never,
    );
    service = new StoreListOverviewService(db, lists, {
      getPermissionKeysForUser: keys,
    } as never);

    await event(id.ann, id.us, 'added', [id.p1, id.p2]);
    await event(id.ann, id.us, 'added', [id.p1]); // again: still two parts
    await event(id.ben, id.us, 'price_set', [id.p1]);
    await event(id.ben, id.us, 'price_sent', [id.p1]); // the same part, priced once
    await event(id.ben, id.us, 'import', [id.p2]);
    await event(id.ben, id.us, 'removed', [id.p2]); // not counted
    await publish(id.ann, id.accUs, id.p1, 'failed');
    await publish(id.ben, id.accUs, id.p1, 'success'); // so Ann's failure is settled
    await publish(id.ann, id.accUs, id.p2, 'failed');
    await publish(id.ann, id.accUs, id.p2, 'skipped');
    await publish(null, id.accDe, id.p1, 'success');
    await publish(id.ann, id.accUs, id.p3, 'success', 40); // before the period
    await publish(id.ann, id.accFashion, id.p3, 'success'); // not an auto parts store
    await order(id.us, sku(1), 2); // Ben published it last
    await order(id.us, sku(3), 1); // Ann did, before the period
    await order(id.us, 'elsewhere', 3);
    await order(id.us, sku(1), 5, 'cancelled');
    await order(id.us, sku(1), 5, 'shipped', 'refunded');
    for (const [action, status, item] of [
      ['price', 'done', '1'],
      ['photos', 'done', '1'],
      ['refresh', 'done', '2'],
      ['edit', 'failed', '3'],
      ['end', 'done', '4'],
    ])
      await db.query(
        `INSERT INTO store_live_changes (batch_id, organization_id, store_id, ebay_item_id, action, status, requested_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
        [org, id.us, item, action, status, id.ben],
      );
    for (const [subject, status] of [
      ['order:1', 'done'],
      ['order:1', 'done'],
      ['order:2', 'failed'],
    ])
      await db.query(
        `INSERT INTO store_order_actions (organization_id, store_id, subject, action, status, requested_by) VALUES ($1, $2, $3, 'ship', $4, $5)`,
        [org, id.us, subject, status, id.ann],
      );
  }, 60_000);

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(`DELETE FROM orders WHERE store_id = ANY($1::uuid[])`, [
      [id.us, id.de, id.fashion],
    ]);
    await db.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [id.ann, id.ben],
    ]);
    await db.destroy();
  });

  it('counts each part once and credits the right person', async () => {
    keys.mockResolvedValue(new Set([SEE_EVERYONE]));
    const { rows, seesEveryone } = await service.overview(ann, org, 30);
    expect(seesEveryone).toBe(true);
    const { storeId, who, userId, name, email, ...annDid } = find(
      rows,
      id.us,
      id.ann,
    )!;
    expect({ storeId, who, userId, name }).toEqual({
      storeId: id.us,
      who: 'person',
      userId: id.ann,
      name: 'Ann',
    });
    expect(email).toContain('@example.test');
    expect(annDid).toEqual({ added: 2, failed: 1, orders: 1, sold: 1 });
    expect(find(rows, id.us, id.ben)).toMatchObject({
      name: `${id.ben}@example.test`,
      priced: 1,
      improved: 1,
      published: 1,
      sold: 2,
      changed: 1,
      ended: 1,
    });
    expect(find(rows, id.us, id.ben)).not.toHaveProperty('failed');
    expect(find(rows, id.us, null)).toMatchObject({ sold: 3, name: null });
    expect(find(rows, id.de, null)).toMatchObject({ published: 1 });
    expect(rows.some((r) => r.storeId === id.fashion)).toBe(false);

    const wide = await service.overview(ann, org, 90);
    expect(find(wide.rows, id.us, id.ann)).toMatchObject({ published: 1 });
  });

  it('shows others only as a total, and only stores the person may open', async () => {
    keys.mockResolvedValue(new Set(['pim.claim']));
    const { rows, seesEveryone } = await service.overview(ben, org, 30);
    expect(seesEveryone).toBe(false);
    expect(new Set(rows.map((r) => r.storeId))).toEqual(new Set([id.us]));
    expect(find(rows, id.us, 'others')).toMatchObject({
      userId: null,
      name: null,
      email: null,
      added: 2,
      failed: 1,
    });
    expect(find(rows, id.us, id.ben)).toMatchObject({ published: 1 });
    expect(JSON.stringify(rows)).not.toContain(id.ann);
    await expect(
      service.overview(
        Object.assign(new User(), { id: randomUUID(), storeAccessAll: true }),
        org,
        30,
      ),
    ).rejects.toThrow();
  });

  it('lets people publish only to stores they may operate', async () => {
    await expect(
      access.assertStores(ben, [id.us, id.us]),
    ).resolves.toBeUndefined();
    await expect(access.assertStores(ben, [id.us, id.de])).rejects.toThrow(
      'access',
    );
    await expect(
      access.assertAccounts(ben, org, [id.accUs]),
    ).resolves.toBeUndefined();
    await expect(access.assertAccounts(ben, org, [id.accDe])).rejects.toThrow(
      'access',
    );
    await expect(
      access.assertAccounts(ben, org, [randomUUID()]),
    ).rejects.toThrow('eBay account');
    await expect(access.assertStores(ann, [id.de])).resolves.toBeUndefined();
  });
});
