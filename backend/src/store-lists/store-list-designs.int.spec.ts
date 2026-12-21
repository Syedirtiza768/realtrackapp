import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import { Organization } from '../auth/entities/organization.entity.js';
import { OrganizationMember } from '../auth/entities/organization-member.entity.js';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { StoreDesignsService } from '../channels/ebay/store-designs.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { UserStoreAssignment } from '../channels/entities/user-store-assignment.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { StorePriceRuleService } from '../integrations/ebay/services/store-price-rule.service.js';
import { StoreListDesignsService } from './store-list-designs.service.js';
import { StoreListEnrichService } from './store-list-enrich.service.js';
import { StoreListPricesService } from './store-list-prices.service.js';
import type { SaveDesignDto } from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Store listing designs with PostgreSQL', () => {
  let db: DataSource;
  let designs: StoreDesignsService;
  let manage: StoreListDesignsService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    viewer: randomUUID(),
    conn: randomUUID(),
    us: randomUUID(),
    de: randomUUID(),
    accUs: randomUUID(),
    accDe: randomUUID(),
    part: randomUUID(),
  };
  const t = org.slice(0, 8);
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const viewer = Object.assign(new User(), {
    id: id.viewer,
    storeAccessAll: false,
  });
  const scope = { organizationId: org };
  const putObject = jest.fn().mockResolvedValue(undefined);
  const design = (more: Partial<SaveDesignDto> = {}): SaveDesignDto => ({
    ...scope,
    name: 'Main',
    look: { accent: '#1d4ed8', font: 'Arial' },
    blocks: [{ type: 'title' }, { type: 'description' }, { type: 'returns' }],
    ...more,
  });
  const publish = (more: object = {}) =>
    designs.forPublish({ id: id.us, storeName: 'US' }, 'EBAY_MOTORS_US', {
      sku: `D-${t}`,
      title: 'Audi bumper',
      description: '<p>Good bumper</p>',
      categoryId: '33640',
      aspects: { Brand: ['Audi'] },
      imageUrls: [],
      ...more,
    });

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'SLD', $1::uuid::text)`,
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
       VALUES ($1, $3, $4, 'ebay', 'US', 'active', 'EBAY_MOTORS_US'), ($2, $3, $4, 'ebay', 'DE', 'active', 'EBAY_DE')`,
      [id.us, id.de, org, id.conn],
    );
    for (const [acc, store] of [
      [id.accUs, id.us],
      [id.accDe, id.de],
    ])
      await db.query(
        `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1::uuid, $2, $3, $4, $1::uuid::text, 'S', 'active')`,
        [acc, org, id.conn, store],
      );
    await db.query(
      `INSERT INTO ebay_account_marketplaces (ebay_account_id, marketplace_id, currency, locale, default_return_policy_id, default_fulfillment_policy_id)
       VALUES ($1, 'EBAY_MOTORS_US', 'USD', 'en_US', 'r30', 'f3')`,
      [id.accUs],
    );
    await db.query(
      `INSERT INTO ebay_business_policies (ebay_account_id, marketplace_id, policy_type, ebay_policy_id, name, raw_payload) VALUES
        ($1, 'EBAY_MOTORS_US', 'return', 'r30', 'Thirty days', '{"returnsAccepted":true,"returnPeriod":{"unit":"DAY","value":30},"returnShippingCostPayer":"BUYER"}'),
        ($1, 'EBAY_MOTORS_US', 'return', 'none', 'No returns', '{"returnsAccepted":false}'),
        ($1, 'EBAY_MOTORS_US', 'fulfillment', 'f3', 'Three days', '{"handlingTime":{"unit":"DAY","value":3}}')`,
      [id.accUs],
    );
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'view')`,
      [id.viewer, id.us],
    );
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, description, brand, mpn, organization_id, vertical, price, quantity, image_urls)
       VALUES ($1, $2, 'Audi bumper', '<p>Good bumper</p>', 'Audi', '8K0807105', $3, 'automotive', 100, 1, ARRAY['https://i.ebayimg.com/x.jpg'])`,
      [id.part, `D-${t}`, org],
    );
    await db.query(
      `INSERT INTO store_list_items (organization_id, store_id, catalog_product_id) VALUES ($1, $2, $3)`,
      [org, id.us, id.part],
    );

    const config = new ConfigService({});
    const lists = new StoreListsService(
      db,
      new AutomotiveAccessScopeService(
        new UserOrganizationService(
          db.getRepository(Organization),
          db.getRepository(OrganizationMember),
          db.getRepository(User),
        ),
        config,
      ),
      new StoreAccessService(
        db.getRepository(UserStoreAssignment),
        db.getRepository(Store),
      ),
      null as never,
      null as never,
      config,
      new EbayMarketplaceConfigService(),
    );
    const prices = new StoreListPricesService(
      db,
      lists,
      new StorePriceRuleService(db),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    designs = new StoreDesignsService(db);
    manage = new StoreListDesignsService(
      db,
      lists,
      new StoreListEnrichService(db, lists, prices, {} as never, {} as never),
      designs,
      { putObject, buildDurableKey: (p: string) => `mhn/${p}` } as never,
    );
  }, 60_000);

  beforeEach(() =>
    db.query(`DELETE FROM store_designs WHERE store_id = ANY($1::uuid[])`, [
      [id.us, id.de],
    ]),
  );

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(`DELETE FROM store_list_items WHERE organization_id = $1`, [
      org,
    ]);
    await db.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db.destroy();
  });

  it('publishes as before until a design is made the default', async () => {
    const saved = await manage.save(user, id.us, design());
    expect(await publish()).toBeNull();
    const { designs: list } = await manage.setDefault(
      user,
      org,
      id.us,
      saved!.id,
    );
    expect(list[0]).toMatchObject({ isDefault: true, version: 1 });
    const html = await publish();
    expect(html).toContain('Good bumper');
    expect(html).toContain('Audi bumper');
    await manage.setDefault(user, org, id.us, null);
    expect(await publish()).toBeNull();
  });

  it('takes the return terms from the policy the listing is published with', async () => {
    const saved = await manage.save(user, id.us, design());
    await manage.setDefault(user, org, id.us, saved!.id);
    expect(await publish()).toContain('within 30 days. Buyer pays');
    expect(await publish({ returnPolicyId: 'none' })).toContain(
      'Returns are not accepted.',
    );
    expect(
      await publish({ requestedReturnPolicyName: ' no returns ' }),
    ).toContain('Returns are not accepted.');
    expect(await publish({ returnPolicyId: 'unknown' })).toContain(
      'See the return policy of this listing.',
    );
    expect(await designs.terms(id.us, 'EBAY_MOTORS_US')).toMatchObject({
      handlingDays: 3,
    });
  });

  it('uses the design made for a category, and refuses two for one category', async () => {
    const main = await manage.save(user, id.us, design());
    await manage.setDefault(user, org, id.us, main!.id);
    await manage.save(
      user,
      id.us,
      design({
        name: 'Engines',
        categoryIds: ['33615'],
        blocks: [{ type: 'description', heading: 'About this engine' }],
      }),
    );
    expect(await publish({ categoryId: '33615' })).toContain(
      'About this engine',
    );
    expect(await publish()).not.toContain('About this engine');
    await expect(
      manage.save(
        user,
        id.us,
        design({ name: 'Other', categoryIds: ['1', '33615'] }),
      ),
    ).rejects.toThrow('already used for category 33615');
  });

  it('counts versions, keeps one default, and deletes', async () => {
    const one = await manage.save(user, id.us, design());
    const two = await manage.save(user, id.us, design({ name: 'Two' }));
    await manage.setDefault(user, org, id.us, one!.id);
    await manage.setDefault(user, org, id.us, two!.id);
    const changed = await manage.save(
      user,
      id.us,
      design({ name: 'Two b' }),
      two!.id,
    );
    expect(changed).toMatchObject({
      name: 'Two b',
      version: 2,
      isDefault: true,
    });
    const list = await designs.list(id.us);
    expect(list.map((d) => d.isDefault)).toEqual([true, false]);
    await manage.remove(user, org, id.us, two!.id);
    expect(await publish()).toBeNull();
  });

  it('refuses what eBay would refuse, and pictures from elsewhere', async () => {
    const description = { type: 'description' as const };
    for (const [blocks, reason] of [
      [[{ type: 'title' as const }], /Description block/],
      [
        [description, { type: 'html' as const, text: '<script>x</script>' }],
        /does not allow <script>/,
      ],
      [
        [
          description,
          { type: 'header' as const, imageUrl: 'https://other.example/x.png' },
        ],
        /Upload the image here/,
      ],
    ] as const)
      await expect(
        manage.save(user, id.us, design({ blocks: [...blocks] })),
      ).rejects.toThrow(reason);
    await expect(manage.save(viewer, id.us, design())).rejects.toThrow();
  });

  it('keeps an uploaded picture small, and only for its own store', async () => {
    const big = await sharp({
      create: { width: 3000, height: 600, channels: 3, background: '#0a0' },
    })
      .jpeg()
      .toBuffer();
    const { url: picture } = await manage.upload(user, org, id.us, big);
    expect(picture).toContain(
      `/api/storage/serve/mhn/store-design-images/${id.us}/`,
    );
    const stored = putObject.mock.calls.at(-1) as [string, Buffer, string];
    expect((await sharp(stored[1]).metadata()).width).toBe(1200);
    const blocks = [
      { type: 'header' as const, imageUrl: picture },
      { type: 'description' as const },
    ];
    const saved = await manage.save(user, id.us, design({ blocks }));
    await expect(manage.save(user, id.de, design({ blocks }))).rejects.toThrow(
      'Upload the image here',
    );
    // A copy leaves the logo behind and is not used until somebody says so.
    expect(await manage.copy(user, org, id.us, saved!.id, id.de)).toEqual({
      storeName: 'DE',
      withoutPictures: true,
    });
    const [copy] = await designs.list(id.de);
    expect(copy).toMatchObject({ isDefault: false, name: 'Main' });
    expect(copy.blocks[0]).toEqual({ type: 'header' });
    await expect(
      manage.upload(user, org, id.us, Buffer.from('not an image')),
    ).rejects.toThrow('could not be read');
  });

  it('previews an unsaved design on a real part, also for viewers', async () => {
    const shown = await manage.preview(viewer, id.us, design());
    expect(shown).toMatchObject({ sku: `D-${t}`, title: 'Audi bumper' });
    expect(shown.html).toContain('within 30 days');
    const found = await manage.preview(user, id.us, {
      ...design(),
      search: '8k0807',
    });
    expect(found.sku).toBe(`D-${t}`);
    await expect(
      manage.preview(user, id.us, { ...design(), search: 'nothing' }),
    ).rejects.toThrow('matches');
    expect(await designs.list(id.us)).toEqual([]);
  });

  it('never stops a publish when a stored design is broken', async () => {
    await db.query(
      `INSERT INTO store_designs (store_id, name, look, blocks, is_default) VALUES ($1, 'Broken', '{}', '[{"type":"header"}]', true)`,
      [id.us],
    );
    expect(await publish()).toBeNull();
  });
});
