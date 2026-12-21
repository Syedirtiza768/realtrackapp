import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { PimService } from '../catalog-import/pim/pim.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import type { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import type { RbacService } from '../rbac/rbac.service.js';
import { TeamMember } from '../teams/entities/team-member.entity.js';
import { Team } from '../teams/entities/team.entity.js';
import { TeamsController } from '../teams/teams.controller.js';
import { TeamsService } from '../teams/teams.service.js';
import { StoreListsService } from './store-lists.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Store lists with PostgreSQL', () => {
  let db: DataSource;
  let lists: StoreListsService;
  let teams: TeamsController;
  const org = randomUUID();
  const otherOrg = randomUUID();
  const ids = {
    a: randomUUID(),
    b: randomUUID(),
    boss: randomUUID(),
    us: randomUUID(),
    au: randomUUID(),
    fashion: randomUUID(),
    accUs: randomUUID(),
    accAu: randomUUID(),
    conn: randomUUID(),
    team: randomUUID(),
    p1: randomUUID(),
    p2: randomUUID(),
    p3: randomUUID(),
    donor: randomUUID(),
    foreign: randomUUID(),
    listing: randomUUID(),
    orphan: randomUUID(),
  };
  const tag = org.slice(0, 8);
  const sku = (n: string) => `SL-${tag}-${n}`;
  const alice = Object.assign(new User(), { id: ids.a, storeAccessAll: false });
  const bilal = Object.assign(new User(), { id: ids.b, storeAccessAll: false });
  const boss = Object.assign(new User(), {
    id: ids.boss,
    storeAccessAll: true,
  });
  const scope = { organizationId: org };
  const mirror = (store: string, account: string, s: string, item: string) =>
    db.query(
      `INSERT INTO ebay_published_listings
         (organization_id, store_id, ebay_account_id, marketplace_id, ebay_item_id, sku, title, price, currency, listing_status)
       VALUES ($1, $2, $3, 'EBAY_US', $4, $5, 'T', 120, 'USD', 'active')`,
      [org, store, account, item, s],
    );

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug)
       VALUES ($1::uuid, 'SL', $1::uuid::text), ($2::uuid, 'Other', $2::uuid::text)`,
      [org, otherOrg],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name, store_access_all)
       SELECT x, x::text || '@example.test', 'x', n, all_stores
         FROM unnest($1::uuid[], $2::text[], $3::boolean[]) AS t(x, n, all_stores)`,
      [
        [ids.a, ids.b, ids.boss],
        ['Alice', 'Bilal', 'Boss'],
        [false, false, true],
      ],
    );
    await db.query(
      `INSERT INTO organization_members (organization_id, user_id, role)
       SELECT $1, x, 'editor' FROM unnest($2::uuid[]) x`,
      [org, [ids.a, ids.b, ids.boss]],
    );
    await db.query(
      `INSERT INTO channel_connections (id, channel, user_id, encrypted_tokens) VALUES ($1, 'ebay', $2, 'x')`,
      [ids.conn, ids.boss],
    );
    await db.query(
      `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, vertical_config)
       VALUES ($1, $4, $5, 'ebay', 'US store', 'active', NULL),
              ($2, $4, $5, 'ebay', 'AU store', 'active', NULL),
              ($3, $4, $5, 'ebay', 'Dresses', 'active', '{"ownerVertical":"fashion"}')`,
      [ids.us, ids.au, ids.fashion, org, ids.conn],
    );
    for (const [acc, store, status] of [
      [ids.accUs, ids.us, 'active'],
      [ids.accAu, ids.au, 'reconnect_required'],
    ])
      await db.query(
        `INSERT INTO connected_ebay_accounts
           (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'Seller', $5)`,
        [acc, org, ids.conn, store, status],
      );
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, organization_id, vertical, price, quantity, pim_stock_source)
       VALUES ($1, $6, 'Bumper', $11, 'automotive', 100, 1, 'blackline'),
              ($2, $7, 'Wiring', $11, 'automotive', 80, 2, 'blackline'),
              ($3, $8, 'Headlight', $11, 'automotive', 90, 0, 'blackline'),
              ($4, $9, 'Donor part', $11, 'automotive', 90, 1, 'donor_600'),
              ($5, $10, 'Not ours', $12, 'automotive', 90, 1, 'blackline')`,
      [
        ids.p1,
        ids.p2,
        ids.p3,
        ids.donor,
        ids.foreign,
        sku('1'),
        sku('2'),
        sku('3'),
        sku('D'),
        sku('F'),
        org,
        otherOrg,
      ],
    );
    await db.query(
      `INSERT INTO listing_records (id, "sourceFileName", "sourceFilePath", "sourceRowNumber", "customLabelSku", version, origin, organization_id)
       VALUES ($1, $3, 'x', 1, $4, 1, 'add_part', $6), ($2, $3, 'x', 2, $5, 1, 'add_part', $6)`,
      [ids.listing, ids.orphan, tag, sku('2'), sku('none'), org],
    );
    await db.query(`INSERT INTO teams (id, name) VALUES ($1, $2)`, [
      ids.team,
      `Team ${tag}`,
    ]);
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'view')`,
      [ids.b, ids.us],
    );

    const config = new ConfigService({});
    const userOrgs = new UserOrganizationService(
      db.getRepository(Organization),
      db.getRepository(OrganizationMember),
      db.getRepository(User),
    );
    const automotive = new AutomotiveAccessScopeService(userOrgs, config);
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
    const leader = {
      runIfLeader: async (_: string, __: number, fn: () => Promise<void>) => {
        await fn();
        return true;
      },
    } as unknown as SchedulerLeaderService;
    lists = new StoreListsService(
      db,
      automotive,
      access,
      pim,
      leader,
      config,
      new EbayMarketplaceConfigService(),
    );
    teams = new TeamsController(
      new TeamsService(db.getRepository(Team), db.getRepository(TeamMember)),
      {
        userHasPermission: () => Promise.resolve(true),
      } as unknown as RbacService,
      access,
    );
  }, 60_000);

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(
      `DELETE FROM ebay_published_listings WHERE organization_id = $1`,
      [org],
    );
    await db.query(`DELETE FROM listing_records WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(
      `DELETE FROM catalog_products WHERE organization_id = ANY($1::uuid[])`,
      [[org, otherOrg]],
    );
    await db.query(`DELETE FROM teams WHERE id = $1`, [ids.team]);
    await db.query(`DELETE FROM stores WHERE organization_id = $1`, [org]);
    await db.query(`DELETE FROM channel_connections WHERE id = $1`, [ids.conn]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [ids.a, ids.b, ids.boss],
    ]);
    await db.query(`DELETE FROM organizations WHERE id = ANY($1::uuid[])`, [
      [org, otherOrg],
    ]);
    await db.destroy();
  });

  it('gives a team its stores, and only its active members', async () => {
    expect((await lists.stores(alice, org)).stores).toEqual([]);
    // Someone who does not administer the store cannot hand it to a team.
    await expect(
      teams.setStores(ids.team, { storeIds: [ids.us] }, bilal),
    ).rejects.toThrow('Insufficient access level');
    await teams.setStores(ids.team, { storeIds: [ids.us] }, boss);
    await teams.setMembers(ids.team, { userIds: [ids.a] }, boss);
    // Joining the team would give access to the store, so it needs the same right.
    await expect(
      teams.setMembers(ids.team, { userIds: [ids.a, ids.b] }, bilal),
    ).rejects.toThrow('Insufficient access level');

    const mine = (await lists.stores(alice, org)).stores;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      storeName: 'US store',
      canEdit: true,
      connected: true,
      teams: [{ name: `Team ${tag}` }],
    });
    await db.query(`UPDATE teams SET active = false WHERE id = $1`, [ids.team]);
    expect((await lists.stores(alice, org)).stores).toEqual([]);
    await db.query(`UPDATE teams SET active = true WHERE id = $1`, [ids.team]);
    const { teams: rows } = await teams.list(boss);
    expect(rows.find((t) => t.id === ids.team)?.stores).toEqual([
      { id: ids.us, name: 'US store' },
    ]);
  });

  it('shows managers every connected auto parts store, names those with a lost eBay login, and keeps other verticals out', async () => {
    const { stores: all, disconnected } = await lists.stores(boss, org);
    expect(all.map((s) => s.storeName)).toEqual(['US store']);
    expect(disconnected.map((s) => s.storeName)).toEqual(['AU store']);
    await expect(
      lists.add(boss, ids.fashion, { ...scope, catalogProductIds: [ids.p1] }),
    ).rejects.toThrow('Store was not found');
  });

  it('adds parts once, refuses blocked ones with the reason, and ignores other workspaces', async () => {
    const first = await lists.add(alice, ids.us, {
      ...scope,
      catalogProductIds: [ids.p1, ids.donor, ids.foreign],
    });
    expect(first).toMatchObject({
      added: 1,
      alreadyInList: 0,
      blockedCount: 1,
      notFound: 1,
    });
    expect(first.blocked[0]).toMatchObject({ sku: sku('D') });
    const again = await lists.add(alice, ids.us, {
      ...scope,
      catalogProductIds: [ids.p1],
    });
    expect(again).toMatchObject({ added: 0, alreadyInList: 1 });
  });

  it('lists one part number once per store, whatever the SKU, and tells which one it matched', async () => {
    const [x1, x2, x3, x4] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, mpn_normalized, organization_id, vertical, price, quantity, pim_stock_source)
       VALUES ($1, $5, 'Duct', 'DK62611J00AC', $9, 'automotive', 50, 1, 'blackline'),
              ($2, $6, 'Duct', 'DK62611J00AC', $9, 'automotive', 50, 1, 'blackline'),
              ($3, $7, 'Short', 'A12', $9, 'automotive', 50, 1, 'blackline'),
              ($4, $8, 'Short', 'A12', $9, 'automotive', 50, 1, 'blackline')`,
      [x1, x2, x3, x4, sku('X1'), sku('X2'), sku('X3'), sku('X4'), org],
    );
    try {
      // Picked together: the first of the two stays.
      const first = await lists.add(alice, ids.us, {
        ...scope,
        catalogProductIds: [x1, x2, x3, x4],
      });
      expect(first).toMatchObject({ added: 3, samePartCount: 1 });
      expect(first.samePart).toEqual([{ sku: sku('X2'), sameAs: sku('X1') }]);
      // Later, under the other SKU: skipped for this store, named after the one listed.
      const later = await lists.add(alice, ids.us, { ...scope, catalogProductIds: [x2] });
      expect(later).toMatchObject({ added: 0, alreadyInList: 0, samePartCount: 1 });
      expect(later.samePart).toEqual([{ sku: sku('X2'), sameAs: sku('X1') }]);
      // The one already listed is "already in the list", not a duplicate of itself.
      const again = await lists.add(alice, ids.us, { ...scope, catalogProductIds: [x1] });
      expect(again).toMatchObject({ added: 0, alreadyInList: 1, samePartCount: 0 });
      // Another store has its own list.
      const other = await lists.add(boss, ids.au, { ...scope, catalogProductIds: [x2] });
      expect(other).toMatchObject({ added: 1, samePartCount: 0 });
    } finally {
      await db.query(`DELETE FROM store_list_events WHERE catalog_product_id = ANY($1::uuid[])`, [[x1, x2, x3, x4]]);
      await db.query(`DELETE FROM store_list_items WHERE catalog_product_id = ANY($1::uuid[])`, [[x1, x2, x3, x4]]);
      await db.query(`DELETE FROM catalog_products WHERE id = ANY($1::uuid[])`, [[x1, x2, x3, x4]]);
    }
  });

  it('adds Catalog rows by SKU and reports rows with no product', async () => {
    const out = await lists.add(alice, ids.us, {
      ...scope,
      listingIds: [ids.listing, ids.orphan],
    });
    expect(out).toMatchObject({ added: 1, notFound: 1 });
  });

  it('adds everything a filter matches', async () => {
    const out = await lists.add(boss, ids.au, {
      ...scope,
      filter: { ...scope, q: `SL-${tag}` },
    });
    expect(out).toMatchObject({ added: 3, blockedCount: 1 });
    await expect(
      lists.add(boss, ids.au, {
        ...scope,
        filter: { organizationId: otherOrg },
      }),
    ).rejects.toThrow('another workspace');
    await expect(lists.add(boss, ids.au, { ...scope })).rejects.toThrow(
      'Choose parts',
    );
  });

  it('keeps lists apart by store and access level', async () => {
    await expect(lists.items(alice, ids.au, scope)).rejects.toThrow(
      'do not have access',
    );
    const seen = await lists.items(bilal, ids.us, scope);
    expect(seen.total).toBe(2);
    await expect(
      lists.add(bilal, ids.us, { ...scope, catalogProductIds: [ids.p1] }),
    ).rejects.toThrow('Insufficient access level');
    await expect(
      lists.items(boss, ids.us, { organizationId: otherOrg }),
    ).rejects.toThrow();
  });

  it('lets the same part be in several lists and names the other stores', async () => {
    const { items, counts } = await lists.items(alice, ids.us, {
      ...scope,
      q: sku('1'),
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      stage: 'picked',
      addedBy: 'Alice',
      otherStores: [{ storeName: 'AU store', live: false }],
    });
    expect(counts).toEqual({ picked: 1 });
    const { items: products } = await lists.products(boss, org, [
      ids.p1,
      ids.donor,
    ]);
    expect(
      products.find((p) => p.catalogProductId === ids.p1)?.stores,
    ).toHaveLength(2);
    expect(
      products.find((p) => p.catalogProductId === ids.donor)?.blocked,
    ).toContain('offline');
  });

  it('follows eBay: live, then ended, and live parts cannot be removed', async () => {
    await mirror(ids.us, ids.accUs, sku('1'), `1${tag}`);
    const live = await lists.items(alice, ids.us, { ...scope, q: sku('1') });
    expect(live.items[0]).toMatchObject({
      stage: 'live',
      livePrice: '120.00',
      ebayItemId: `1${tag}`,
    });
    expect(live.counts).toEqual({ live: 1 });
    expect(await lists.remove(alice, org, ids.us, [ids.p1, ids.p2])).toEqual({
      removed: 1,
      stillLive: 1,
    });

    await db.query(
      `UPDATE ebay_published_listings SET listing_status = 'ended' WHERE store_id = $1`,
      [ids.us],
    );
    const ended = await lists.items(alice, ids.us, { ...scope, q: sku('1') });
    expect(ended.items[0]).toMatchObject({
      stage: 'ended',
      livePrice: null,
      ebayItemId: `1${tag}`,
    });
    // A second look changes nothing.
    expect(await lists.refreshLive(ids.us, [ids.p1])).toBe(0);
    expect(await lists.remove(alice, org, ids.us, [ids.p1])).toEqual({
      removed: 1,
      stillLive: 0,
    });
  });

  it('counts a part with no stock as sold out', async () => {
    const out = await lists.items(boss, ids.au, {
      ...scope,
      stage: 'sold_out',
    });
    expect(out.items.map((i) => i.catalogProductId)).toEqual([ids.p3]);
    expect(out.total).toBe(1);
    expect(out.counts).toEqual({ picked: 2, sold_out: 1 });
  });

  it('brings in parts already live, from the synced listings and from Omni publishes', async () => {
    await mirror(ids.us, ids.accUs, sku('2'), `2${tag}`);
    await mirror(ids.us, ids.accUs, sku('F'), `3${tag}`); // another workspace's product
    await db.query(
      `INSERT INTO ebay_listing_channels (organization_id, catalog_product_id, ebay_account_id, marketplace_id, listing_id, channel_price, listing_status, published_at)
       VALUES ($1, $2, $3, 'EBAY_US', $4, 77, 'published', now())`,
      [org, ids.p1, ids.accUs, `4${tag}`],
    );
    expect(await lists.syncStore(ids.us)).toEqual({ added: 2, changed: 2 });
    const { items } = await lists.items(alice, ids.us, {
      ...scope,
      addedAs: 'existing',
    });
    expect(items).toHaveLength(2);
    expect(items.every((i) => (i as { stage?: string }).stage === 'live')).toBe(
      true,
    );
    expect(await lists.syncStore(ids.us)).toEqual({ added: 0, changed: 0 });
    expect(await lists.syncStore(ids.fashion)).toEqual({
      added: 0,
      changed: 0,
    });
  });

  it('records who added and removed what', async () => {
    const rows = await db.query<Array<{ action: string; n: number }>>(
      `SELECT action, count(*)::int AS n FROM store_list_events WHERE store_id = $1 GROUP BY 1 ORDER BY 1`,
      [ids.us],
    );
    expect(rows).toEqual([
      { action: 'added', n: 2 },
      { action: 'removed', n: 2 },
    ]);
  });
});
