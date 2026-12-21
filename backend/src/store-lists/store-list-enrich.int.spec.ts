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
import { StoreListEnrichService } from './store-list-enrich.service.js';
import { StoreListSpecificsService } from './store-list-specifics.service.js';
import { StoreListPricesService } from './store-list-prices.service.js';
import type { ImportRowDto } from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

type Row = {
  id: string;
  sku: string;
  status: string;
  lowPrice: boolean;
  messages: string[];
  changes: Record<string, { before: string; after: string | null }>;
  outcome: string | null;
};

suite('Store list export and import with PostgreSQL', () => {
  let db: DataSource;
  let lists: StoreListsService;
  let prices: StoreListPricesService;
  let enrich: StoreListEnrichService;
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
    release: randomUUID(),
  };
  const t = org.slice(0, 8);
  const sku = { one: `E1-${t}`, two: `E2-${t}`, three: `E3-${t}` };
  // The vehicle list is shared by the whole database, so this make is the test's own.
  const make = `Make${t}`;
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const viewer = Object.assign(new User(), {
    id: id.viewer,
    storeAccessAll: false,
  });
  const scope = { organizationId: org };
  const getItemAspectsForCategory = jest.fn();
  const getCategorySubtree = jest.fn();

  const exported = async (storeId: string, productId: string) =>
    (
      await enrich.export(user, storeId, {
        ...scope,
        catalogProductIds: [productId],
      })
    ).rows[0];
  const row = (n: number, s: string, more: Partial<ImportRowDto> = {}) => ({
    row: n,
    sku: s,
    ...more,
  });
  const preview = (storeId: string, rows: ImportRowDto[], importId?: string) =>
    enrich.preview(user, storeId, {
      ...scope,
      importId,
      fileName: 'parts.xlsx',
      rows,
    });
  const rowsOf = async (storeId: string, importId: string) =>
    (await enrich.rows(user, storeId, importId, scope))
      .rows as unknown as Row[];
  const save = (storeId: string, importId: string, more: object = {}) =>
    enrich.apply(user, storeId, importId, { ...scope, ...more });

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'SLE', $1::uuid::text)`,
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
      `INSERT INTO catalog_products (id, sku, title, description, brand, mpn, part_type, category_id, condition_label, organization_id, vertical, price, quantity, image_urls, fitment_data)
       VALUES ($1, $4, 'Audi bumper 8K0807105', 'A used bumper', 'Audi', '8K0807105', 'Bumper', '33640', 'Used', $7, 'automotive', 100, 1,
               ARRAY['https://bucket-1.s3.amazonaws.com/mhn/a/000.jpg','https://i.ebayimg.com/x.jpg'], $8::jsonb),
              ($2, $5, 'Wiring', 'Loom', 'BMW', '12517567890', 'Wiring', '33640', 'Used', $7, 'automotive', 80, 1, NULL, NULL),
              ($3, $6, 'Lamp', 'Lamp', 'Toyota', '8115060K70', 'Lamp', '33710', 'Used', $7, 'automotive', 60, 1, NULL, NULL)`,
      [
        id.p1,
        id.p2,
        id.p3,
        sku.one,
        sku.two,
        sku.three,
        org,
        JSON.stringify([
          { Year: '2006', Make: make, Model: 'A6', MvlStatus: 'valid' },
          { Year: '2007', Make: make, Model: 'A6', MvlStatus: 'valid' },
        ]),
      ],
    );
    // Part 1 has its own Australian row, with its own title.
    await db.query(
      `INSERT INTO listing_records (id, "sourceFileName", "sourceFilePath", "sourceRowNumber", "customLabelSku", version, origin, organization_id, marketplace, "startPrice", title)
       VALUES (gen_random_uuid(), $1, 'x', 1, $2, 1, 'add_part', $3, 'AU', '170', 'Audi bumper for Australia'),
              (gen_random_uuid(), $1, 'x', 2, $2, 1, 'add_part', $3, 'US', '100', 'Audi bumper 8K0807105')`,
      [t, sku.one, org],
    );
    await db.query(
      `INSERT INTO store_list_items (organization_id, store_id, catalog_product_id) SELECT $1, s, p FROM unnest($2::uuid[]) s, unnest($3::uuid[]) p`,
      [org, [id.us, id.au], [id.p1, id.p2, id.p3]],
    );
    await db.query(
      `INSERT INTO ebay_mvl_releases (id, marketplace, version_label, file_name, file_sha256, status) VALUES ($1, 'US', 'test', 'test', repeat('0', 64), 'active')`,
      [id.release],
    );
    await db.query(
      `INSERT INTO ebay_mvl_entries (release_id, marketplace, make, model, year, trim, engine)
       SELECT $1, 'US', $2, 'A6', y, 'Base Sedan', '3.2L V6' FROM generate_series(2005, 2011) y`,
      [id.release, make],
    );
    await db.query(
      `INSERT INTO ebay_categories (ebay_category_id, tree_id, category_name, is_leaf) VALUES ($1, '100', 'Bumpers', true)`,
      [`9${parseInt(t, 16)}`.slice(0, 10)],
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
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const taxonomy = {
      getItemAspectsForCategory,
      getCategorySubtree,
    } as never;
    // Nothing is kept between tests: Redis always misses, then gives what was just set.
    const kept = new Map<string, string>();
    enrich = new StoreListEnrichService(
      db,
      lists,
      prices,
      taxonomy,
      new StoreListSpecificsService(
        db,
        taxonomy,
        null as never,
        {
          mget: (keys: string[]) => {
            const values = keys.map((k) => kept.get(k) ?? null);
            kept.clear();
            return Promise.resolve(values);
          },
          set: (k: string, v: string) => Promise.resolve(kept.set(k, v)),
        } as never,
      ),
    );
  }, 60_000);

  beforeEach(async () => {
    getItemAspectsForCategory.mockReset().mockResolvedValue([
      {
        localizedAspectName: 'Brand',
        aspectConstraint: { aspectRequired: true, aspectUsage: 'RECOMMENDED' },
      },
      {
        localizedAspectName: 'Color',
        aspectConstraint: { aspectRequired: false, aspectUsage: 'RECOMMENDED' },
      },
      {
        localizedAspectName: 'Warranty',
        aspectConstraint: { aspectRequired: false, aspectUsage: 'OPTIONAL' },
      },
    ]);
    getCategorySubtree.mockReset();
    await db.query(
      `DELETE FROM listing_store_overrides WHERE ebay_account_id = ANY($1::uuid[])`,
      [[id.accUs, id.accAu]],
    );
    await db.query(
      `DELETE FROM store_list_imports WHERE organization_id = $1`,
      [org],
    );
    await db.query(
      `UPDATE store_list_items SET price_set_against = NULL, check_status = NULL, check_errors = NULL, publish_status = 'none',
              publish_at = NULL, live_status = 'none' WHERE organization_id = $1`,
      [org],
    );
  });

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(`DELETE FROM store_list_items WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(`DELETE FROM ebay_mvl_releases WHERE id = $1`, [id.release]);
    await db.query(`DELETE FROM listing_records WHERE "sourceFileName" = $1`, [
      t,
    ]);
    await db.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db.destroy();
  });

  it('exports what the store would publish, with public photo links and what eBay asks for', async () => {
    const us = await exported(id.us, id.p1);
    expect(us).toMatchObject({
      sku: sku.one,
      brand: 'Audi',
      price: 100,
      category: '33640',
      requiredSpecifics: ['Brand'],
      recommendedSpecifics: ['Color'],
      vehicles: [{ year: '2006-2007', make, model: 'A6' }],
    });
    expect(us.photos[0]).toMatch(/\/api\/storage\/serve\/mhn\/a\/000\.jpg$/);
    expect(us.photos[1]).toBe('https://i.ebayimg.com/x.jpg');
    // The Australian store publishes the part's Australian row.
    const au = await exported(id.au, id.p1);
    expect(au).toMatchObject({
      title: 'Audi bumper for Australia',
      price: 170,
    });
    expect(au.version).not.toBe(us.version);
  });

  it('exports what the page shows, a page at a time, even when eBay does not answer', async () => {
    getItemAspectsForCategory.mockRejectedValue(new Error('429'));
    const all = await enrich.export(viewer, id.us, { ...scope, offset: 1 });
    expect(all.total).toBe(3);
    expect(all.rows).toHaveLength(2);
    expect(all.rows[0].requiredSpecifics).toEqual([]);
    expect(all.specificsWaiting).toBe(0);
    const some = await enrich.export(user, id.us, { ...scope, q: 'wiring' });
    expect(some.rows.map((r) => r.sku)).toEqual([sku.two]);
    const none = await enrich.export(user, id.us, { ...scope, stage: 'live' });
    expect(none).toMatchObject({ total: 0, rows: [] });
    // Every other page filter counts too, so the file holds what the page shows.
    const toyota = await enrich.export(user, id.us, {
      ...scope,
      brand: 'toyota',
      maxPrice: 70,
    });
    expect(toyota.total).toBe(1);
    expect(toyota.rows).toHaveLength(1);
  });

  it('saves nothing until confirmed, then changes this store only', async () => {
    const { version } = await exported(id.us, id.p1);
    const made = await preview(id.us, [
      row(2, sku.one, {
        version,
        title: 'Audi A6 Front Bumper 8K0807105',
        specifics: 'Brand: Audi\nColor: Black',
        conditionNote: 'Light scratches',
        price: '$120',
        vehicles: [
          { year: '2008-2009', make: make.toUpperCase(), model: 'a6' },
        ],
      }),
      row(3, sku.two, { title: 'Wiring' }),
    ]);
    expect(made.counts).toMatchObject({ total: 2, ok: 1, unchanged: 1 });
    const [first] = await rowsOf(id.us, made.id);
    expect(first.changes).toEqual({
      title: {
        before: 'Audi bumper 8K0807105',
        after: 'Audi A6 Front Bumper 8K0807105',
      },
      specifics: {
        before: expect.stringContaining('Brand: Audi') as string,
        after: expect.stringContaining('Color: Black') as string,
      },
      conditionNote: { before: 'Used', after: 'Light scratches' },
      price: { before: '100.00', after: '120.00' },
      vehicles: {
        before: `2006-2007 ${make} A6`,
        after: `2008-2009 ${make} A6`,
      },
    });
    expect((await exported(id.us, id.p1)).title).toBe('Audi bumper 8K0807105');

    const saved = await save(id.us, made.id);
    expect(saved).toMatchObject({
      status: 'applied',
      counts: { applied: 1, skipped: 0 },
    });
    expect(await exported(id.us, id.p1)).toMatchObject({
      title: 'Audi A6 Front Bumper 8K0807105',
      conditionNote: 'Light scratches',
      price: 120,
      vehicles: [{ year: '2008-2009', make, model: 'A6' }],
    });
    // Only what differs from the PIM is kept as the store's own.
    const [own] = await db.query(
      `SELECT aspect_overrides, fitment_override FROM listing_store_overrides WHERE catalog_product_id = $1`,
      [id.p1],
    );
    expect(own.aspect_overrides).toEqual({ Color: ['Black'] });
    expect(own.fitment_override[0]).toMatchObject({
      Year: '2008',
      Make: make,
      MvlStatus: 'valid',
    });
    // The other store and the PIM record are as they were.
    expect((await exported(id.au, id.p1)).title).toBe(
      'Audi bumper for Australia',
    );
    const [pim] = await db.query(
      `SELECT title, price FROM catalog_products WHERE id = $1`,
      [id.p1],
    );
    expect(pim.title).toBe('Audi bumper 8K0807105');
    const store = await lists.resolveStore(user, org, id.us, 'view');
    expect((await enrich.ownContent(store, [id.p1])).get(id.p1)).toEqual({
      title: 'Audi A6 Front Bumper 8K0807105',
      fields: ['title', 'specifics', 'conditionNote', 'vehicles'],
    });
    await expect(save(id.us, made.id)).rejects.toThrow('already saved');
  });

  it('refuses rows it cannot trust and says why', async () => {
    const one = await exported(id.us, id.p1);
    const au = await exported(id.au, id.p2);
    getCategorySubtree.mockImplementation((c: string) =>
      c === '6028'
        ? Promise.resolve({
            categorySubtreeNode: { category: { categoryName: 'Car Parts' } },
          })
        : Promise.reject(
            Object.assign(new Error('bad'), {
              response: { status: c === '7777' ? 503 : 404 },
            }),
          ),
    );
    const cases: Array<[Partial<ImportRowDto> & { sku?: string }, RegExp]> = [
      [{ sku: 'nope', title: 'x' }, /not in this store's list/],
      [{ title: 'y'.repeat(90) }, /90 characters/],
      [{ category: '6028' }, /categories below it/],
      [{ category: '8888' }, /not an eBay Motors category/],
      [{ category: '7777' }, /could not be checked/],
      [{ category: 'Bumpers' }, /not an eBay category number/],
      [{ price: 'about 100' }, /not a price/],
      [
        { vehicles: [{ year: '2009', make, model: 'A9' }] },
        /None of the new vehicles/,
      ],
      [{ vehicles: [{ year: 'all', make, model: 'A6' }] }, /needs a year/],
      [{ version: 'zzz', title: 'x' }, /Version code was changed/],
      [{ version: one.version, title: 'x' }, /different parts/],
      [{ version: au.version, title: 'x' }, /another store's list/],
    ];
    for (const [cells, reason] of cases) {
      const made = await preview(id.us, [row(2, sku.two, cells)]);
      const [r] = await rowsOf(id.us, made.id);
      expect([r.status, r.messages.join(' ')]).toEqual([
        'refused',
        expect.stringMatching(reason),
      ]);
    }
  });

  it('keeps the good vehicles and lists the ones eBay does not know', async () => {
    const made = await preview(id.us, [
      row(2, sku.two, {
        vehicles: [
          { year: '2010-2013', make, model: 'A6', trim: 'base sedan' },
          { year: '2010', make, model: 'A6', trim: 'Made Up' },
        ],
      }),
    ]);
    const [r] = await rowsOf(id.us, made.id);
    expect(r.status).toBe('ok');
    expect(r.changes.vehicles.after).toBe(
      `2010-2011 ${make} A6 Base Sedan\n2010 ${make} A6`,
    );
    expect(r.messages.join(' ')).toMatch(
      /2012-2013 .* A6 base sedan.*1 vehicle\(s\) kept without/,
    );
  });

  it('shows a part edited after the export as a conflict, saved only when asked', async () => {
    const { version } = await exported(id.us, id.p1);
    await db.query(
      `INSERT INTO listing_store_overrides (catalog_product_id, ebay_account_id, marketplace_id, title_override) VALUES ($1, $2, 'EBAY_MOTORS_US', 'Someone else''s title')`,
      [id.p1, id.accUs],
    );
    // Only the title moved, so a row that changes the note is no conflict.
    const note = await preview(id.us, [
      row(2, sku.one, { version, conditionNote: 'New note' }),
    ]);
    expect(note.counts.ok).toBe(1);
    const cells = [row(2, sku.one, { version, title: 'File title' })];
    const made = await preview(id.us, cells);
    expect(made.counts.conflict).toBe(1);
    expect((await rowsOf(id.us, made.id))[0].messages[0]).toBe(
      'Changed in Omni Core after the export: title',
    );
    expect((await save(id.us, made.id)).counts).toMatchObject({
      applied: 0,
      skipped: 1,
    });
    const again = await preview(id.us, cells);
    await save(id.us, again.id, { includeConflicts: true });
    expect((await exported(id.us, id.p1)).title).toBe('File title');
  });

  it('skips a part edited between the preview and saving', async () => {
    const made = await preview(id.us, [
      row(2, sku.one, { title: 'From file' }),
    ]);
    await db.query(
      `INSERT INTO listing_store_overrides (catalog_product_id, ebay_account_id, marketplace_id, title_override) VALUES ($1, $2, 'EBAY_MOTORS_US', 'Just now')`,
      [id.p1, id.accUs],
    );
    expect((await save(id.us, made.id)).counts).toMatchObject({
      applied: 0,
      skipped: 1,
    });
    expect((await exported(id.us, id.p1)).title).toBe('Just now');
  });

  it('asks before a price far below the PIM price, and leaves out unticked parts', async () => {
    const rows = [
      row(2, sku.one, { price: '50' }),
      row(3, sku.two, { price: '75' }),
      row(4, sku.three, { price: '58' }),
    ];
    const made = await preview(id.us, rows);
    expect(made.counts).toMatchObject({ ok: 3, lowPrice: 1 });
    const third = (await rowsOf(id.us, made.id))[2].id;
    expect(
      (await save(id.us, made.id, { leaveOut: [third] })).counts,
    ).toMatchObject({ applied: 1, skipped: 2 });
    const again = await preview(id.us, [rows[0]]);
    await save(id.us, again.id, { confirmLow: true });
    const price = async (p: string) => (await exported(id.us, p)).price;
    expect([
      await price(id.p1),
      await price(id.p2),
      await price(id.p3),
    ]).toEqual([50, 75, 60]);
  });

  it('goes back to the PIM value with CLEAR', async () => {
    const set = await preview(id.us, [
      row(2, sku.one, { title: 'Own title', price: '130' }),
    ]);
    await save(id.us, set.id);
    const clear = await preview(id.us, [
      row(2, sku.one, { title: 'CLEAR', price: 'CLEAR', description: 'CLEAR' }),
    ]);
    const [r] = await rowsOf(id.us, clear.id);
    expect(r.changes).toEqual({
      title: { before: 'Own title', after: null },
      price: { before: '130.00', after: null },
    });
    await save(id.us, clear.id);
    expect(await exported(id.us, id.p1)).toMatchObject({
      title: 'Audi bumper 8K0807105',
      price: 100,
    });
  });

  it('undoes an import, but keeps parts published or edited since', async () => {
    const before = await preview(id.us, [
      row(2, sku.one, { title: 'First title', price: '110' }),
    ]);
    await save(id.us, before.id);
    const made = await preview(id.us, [
      row(2, sku.one, {
        title: 'Second title',
        price: '115',
        specifics: 'Color: Red',
      }),
      row(3, sku.two, { title: 'Second wiring' }),
      row(4, sku.three, { title: 'Second lamp' }),
    ]);
    await save(id.us, made.id);
    await db.query(
      `UPDATE store_list_items SET publish_at = now() + interval '1 minute' WHERE store_id = $1 AND catalog_product_id = $2`,
      [id.us, id.p2],
    );
    await db.query(
      `UPDATE listing_store_overrides SET title_override = 'By hand' WHERE catalog_product_id = $1`,
      [id.p3],
    );
    const undone = await enrich.undo(user, org, id.us, made.id);
    expect(undone).toMatchObject({
      status: 'undone',
      counts: { applied: 3, undone: 1, kept: 2 },
    });
    const title = async (p: string) => (await exported(id.us, p)).title;
    expect([
      await title(id.p1),
      await title(id.p2),
      await title(id.p3),
    ]).toEqual(['First title', 'Second wiring', 'By hand']);
    const one = await exported(id.us, id.p1);
    expect(one.price).toBe(110);
    expect(one.specifics).not.toContain('Color');
    await expect(enrich.undo(user, org, id.us, made.id)).rejects.toThrow(
      'already saved or undone',
    );
    const { imports } = await enrich.imports(viewer, org, id.us);
    expect(imports.map((i) => i.status)).toEqual(['undone', 'applied']);
  });

  it('makes a checked part need a new check', async () => {
    await db.query(
      `UPDATE store_list_items SET check_status = 'blocked', check_errors = '["No title"]' WHERE store_id = $1 AND catalog_product_id = $2`,
      [id.us, id.p1],
    );
    const made = await preview(id.us, [row(2, sku.one, { title: 'Fixed' })]);
    await save(id.us, made.id);
    const { items } = await lists.items(user, id.us, scope);
    expect(
      (
        items as unknown as Array<{ catalogProductId: string; stage: string }>
      ).find((i) => i.catalogProductId === id.p1)?.stage,
    ).toBe('picked');
  });

  it('takes a large file in several calls and refuses a repeated SKU', async () => {
    const made = await preview(id.us, [row(2, sku.one, { title: 'A' })]);
    const more = await preview(
      id.us,
      [row(3, sku.one, { title: 'B' }), row(4, sku.two, { title: 'C' })],
      made.id,
    );
    expect(more).toMatchObject({
      id: made.id,
      counts: { total: 3, ok: 2, refused: 1 },
    });
    expect((await rowsOf(id.us, made.id))[1].messages[0]).toMatch(
      /more than once/,
    );
  });

  it('warns about a part number that is not on the record', async () => {
    const made = await preview(id.us, [
      row(2, sku.one, { title: 'Audi bumper 8K0807999' }),
    ]);
    expect((await rowsOf(id.us, made.id))[0].messages.join(' ')).toMatch(
      /Check this number.*8K0807999/,
    );
  });

  it('lets a viewer export but not import, and keeps stores apart', async () => {
    await expect(
      enrich.preview(viewer, id.us, {
        ...scope,
        fileName: 'x',
        rows: [row(2, sku.one, { title: 'x' })],
      }),
    ).rejects.toThrow();
    await expect(enrich.export(viewer, id.au, scope)).rejects.toThrow();
    const made = await preview(id.us, [row(2, sku.one, { title: 'x' })]);
    await expect(save(id.au, made.id)).rejects.toThrow('not found');
    await expect(enrich.undo(user, org, id.us, made.id)).rejects.toThrow();
  });
});
