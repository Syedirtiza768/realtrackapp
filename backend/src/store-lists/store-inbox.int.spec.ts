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
import { AnthropicBillingError } from '../common/anthropic/anthropic.service.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { StoreBuyersService } from './store-buyers.service.js';
import { StoreInboxService } from './store-inbox.service.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreOrderActionsService } from './store-order-actions.service.js';
import { inStoreVertical } from './store-vertical.scope.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

type Asked = {
  id: number;
  buyer: string;
  body: string;
  hoursAgo: number;
  answered?: boolean;
  item?: string;
};
const at = (hoursAgo: number) =>
  new Date(Date.now() - hoursAgo * 3600_000).toISOString();
const questionsXml = (list: Asked[]) =>
  `<R><Ack>Success</Ack><MemberMessage>${list
    .map(
      (q) =>
        `<MemberMessageExchange><Item><ItemID>${q.item ?? '110000000001'}</ItemID><Title>Coat</Title></Item><Question><QuestionType>General</QuestionType><SenderID>${q.buyer}</SenderID><Subject>s</Subject><Body>${q.body}</Body><MessageID>${q.id}</MessageID></Question><MessageStatus>${q.answered ? 'Answered' : 'Unanswered'}</MessageStatus><CreationDate>${at(q.hoursAgo)}</CreationDate></MemberMessageExchange>`,
    )
    .join(
      '',
    )}</MemberMessage><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages><TotalNumberOfEntries>${list.length}</TotalNumberOfEntries></PaginationResult></R>`;

suite('Inbox of every Fashion store with PostgreSQL', () => {
  let db: DataSource;
  let buyers: StoreBuyersService;
  let inbox: StoreInboxService;
  let actions: StoreOrderActionsService;
  let lists: StoreListsService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    conn: randomUUID(),
    one: randomUUID(),
    two: randomUUID(),
    parts: randomUUID(),
  };
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const claude = { create: jest.fn(), isConfigured: jest.fn() };
  const sku = `INB-${org.slice(0, 8)}`;
  /** What eBay holds, per store. */
  let ebay: Record<
    string,
    { questions: Asked[]; inbox: string; fail?: boolean }
  >;
  let calls: Array<{ call: string; store: string; inner: string }>;

  const reply = (over: object = {}) => ({
    stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '' },
      {
        type: 'text',
        text: JSON.stringify({
          topic: 'fit',
          needs_person: false,
          reason: '',
          answer: 'Hi, the chest is 21.5 inches.\nFirst',
          missing: '',
          translation: '',
          ...over,
        }),
      },
    ],
  });
  const fashion = <T>(work: () => Promise<T>) =>
    inStoreVertical('fashion', work);
  const list = (over: object = {}) =>
    fashion(() => inbox.list(user, { organizationId: org, ...over }));
  const draft = (messageId: number, again = false, store = id.one) =>
    fashion(() =>
      inbox.draft(user, store, {
        organizationId: org,
        messageId: String(messageId),
        again,
      }),
    );
  const switchOn = () =>
    fashion(() =>
      inbox.setDrafts(user, id.one, { organizationId: org, enabled: true }),
    );
  const prompt = () =>
    (
      claude.create.mock.calls.at(-1) as [
        { messages: Array<{ content: string }> },
      ]
    )[0].messages[0].content;

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'IN', $1::uuid::text)`,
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
    for (const [store, name, vertical] of [
      [id.one, 'First', 'fashion'],
      [id.two, 'Second', 'fashion'],
      [id.parts, 'Parts', 'automotive'],
    ]) {
      await db.query(
        `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id, vertical_config)
         VALUES ($1, $2, $3, 'ebay', $4, 'active', 'EBAY_US', jsonb_build_object('ownerVertical', $5::text, 'defaultVertical', $5::text))`,
        [store, org, id.conn, name, vertical],
      );
      await db.query(
        `INSERT INTO connected_ebay_accounts (organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1, $2, $3::uuid, $3::uuid::text, 'A', 'active')`,
        [org, id.conn, store],
      );
    }
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, organization_id, vertical, price, quantity, vertical_attributes)
       VALUES (gen_random_uuid(), $1, 'Coat', $2, 'fashion', 80, 1,
         '{"size":"L","sizeChartTemplate":"tshirt","measurementsUnit":"in","chestMeasurement":"21.5","bodyLengthMeasurement":"29","shoulderMeasurement":"18"}')`,
      [sku, org],
    );
    // The same buyer bought in the first store, and something else in the second.
    for (const [store, number, itemId, status] of [
      [id.one, 'A-1', '110000000001', 'shipped'],
      [id.two, 'B-1', '110000000099', 'awaiting_shipment'],
    ]) {
      const [order] = await db.query<Array<{ id: string }>>(
        `INSERT INTO orders (channel, store_id, external_order_id, buyer_username, buyer_name, channel_status, ordered_at, tracking_number, tracking_carrier)
         VALUES ('ebay', $1, $2, 'Buyer_One', 'Secret Name', $3, now() - interval '3 days', '1Z999', 'UPS') RETURNING id`,
        [store, `${number}-${org.slice(0, 8)}`, status],
      );
      await db.query(
        `INSERT INTO order_items (order_id, title, unit_price, total_price, external_listing_id, sku) VALUES ($1, 'Coat', 40, 40, $2, $3)`,
        [order.id, itemId, sku],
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
    lists = new StoreListsService(
      db,
      automotive,
      access,
      new PimService(db, automotive, null as never, null as never, access),
      null as never,
      config,
      new EbayMarketplaceConfigService(),
    );
    actions = new StoreOrderActionsService(db, lists, {
      userHasPermission: () => Promise.resolve(true),
    } as never);
  }, 60_000);

  afterAll(async () => {
    await db?.query(
      `DELETE FROM orders WHERE store_id IN (SELECT id FROM stores WHERE organization_id = $1)`,
      [org],
    );
    await db?.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  beforeEach(async () => {
    await db.query(
      `DELETE FROM store_message_settings WHERE organization_id = $1`,
      [org],
    );
    await db.query(
      `DELETE FROM store_reply_drafts WHERE organization_id = $1`,
      [org],
    );
    claude.create.mockReset().mockResolvedValue(reply());
    claude.isConfigured.mockReset().mockReturnValue(true);
    calls = [];
    ebay = {
      [id.one]: {
        questions: [
          {
            id: 5001,
            buyer: 'buyer_one',
            body: 'How wide is it?',
            hoursAgo: 5,
          },
          { id: 5002, buyer: 'other', body: 'Is it warm?', hoursAgo: 30 },
        ],
        inbox: `<R><Ack>Success</Ack><Messages><Message><MessageID>71</MessageID><ExternalMessageID>5002</ExternalMessageID><Replied>true</Replied></Message><Message><MessageID>72</MessageID><ExternalMessageID>5001</ExternalMessageID><Replied>false</Replied></Message></Messages></R>`,
      },
      [id.two]: {
        questions: [
          { id: 6001, buyer: 'buyer_one', body: 'Refund please', hoursAgo: 50 },
        ],
        inbox: '<R><Ack>Success</Ack></R>',
      },
    };
    // A new service each time: it keeps what it read for two minutes.
    const call = jest.fn((...args: unknown[]) => {
      const text = JSON.stringify(args);
      const store = [id.one, id.two].find((s) => text.includes(s)) ?? id.one;
      const name =
        /GetMemberMessages|GetMyMessages|GetItem|AddMemberMessageRTQ/.exec(
          text,
        )![0];
      calls.push({ call: name, store, inner: text });
      const e = ebay[store];
      if (e.fail) return Promise.reject(new Error('socket hang up'));
      if (name === 'GetMemberMessages')
        return Promise.resolve(
          questionsXml(
            e.questions.filter(
              (q) => !text.includes('>Unanswered<') || !q.answered,
            ),
          ),
        );
      if (name === 'GetItem')
        return Promise.resolve(
          `<R><Ack>Success</Ack><Item><Title>Wool coat</Title><SKU>${sku}</SKU><Quantity>1</Quantity><SellingStatus><CurrentPrice currencyID="USD">80.0</CurrentPrice><QuantitySold>0</QuantitySold><ListingStatus>Active</ListingStatus></SellingStatus></Item></R>`,
        );
      if (text.includes('ReturnMessages'))
        return Promise.resolve(
          `<R><Ack>Success</Ack><Messages><Message><MessageID>72</MessageID><Text>${'<div id="MessageHistory1"><p>Your previous message</p><div id="UserInputtedText1">It is lined</div></div>'.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</Text></Message></Messages></R>`,
        );
      if (name === 'GetMyMessages') return Promise.resolve(e.inbox);
      return Promise.resolve('<R><Ack>Success</Ack></R>');
    });
    buyers = new StoreBuyersService(
      db,
      actions,
      { call } as never,
      {
        getPublishCapacity: () =>
          Promise.resolve({ remaining: 4000, limit: 5000, reset: new Date() }),
      } as never,
    );
    inbox = new StoreInboxService(db, lists, buyers, claude as never);
  });

  it('puts every fashion store in one list, the longest waiting first', async () => {
    const out = await list();
    expect(out.items.map((q) => q.messageId)).toEqual(['6001', '5001', '5002']);
    expect(out.waiting).toBe(2);
    expect(out.stores.map((s) => [s.storeName, s.waiting, s.error])).toEqual(
      expect.arrayContaining([
        ['First', 1, null],
        ['Second', 1, null],
      ]),
    );
    expect(out.stores).toHaveLength(2); // never the auto parts store
    expect(out.items[2]).toMatchObject({ repliedOnEbay: true, order: null });
    // Each store shows its own order, and whether it is of this item.
    expect(out.items[0].order).toMatchObject({
      status: 'awaiting_shipment',
      sameItem: false,
    });
    expect(out.items[1].order).toMatchObject({
      status: 'shipped',
      sameItem: true,
    });
    expect(JSON.stringify(out)).not.toContain('Secret Name');
  });

  it('shows the other stores when one cannot be read', async () => {
    ebay[id.two].fail = true;
    const out = await list();
    expect(out.items.map((q) => q.messageId)).toEqual(['5001', '5002']);
    expect(out.stores.find((s) => s.storeId === id.two)?.error).toContain(
      'eBay could not be reached',
    );
  });

  it('writes nothing until drafts are switched on for the store', async () => {
    await expect(draft(5001)).rejects.toThrow('switched off');
    expect(claude.create).not.toHaveBeenCalled();
    expect((await list()).stores.every((s) => !s.drafts.on)).toBe(true);
    await switchOn();
    const out = await list();
    expect(out.stores.find((s) => s.storeId === id.one)?.drafts.on).toBe(true);
    expect(out.stores.find((s) => s.storeId === id.two)?.drafts.on).toBe(false);
  });

  it('keeps the automatic messages of the store as they are', async () => {
    await db.query(
      `INSERT INTO store_message_settings (store_id, organization_id, mode) VALUES ($1, $2, 'test')`,
      [id.one, org],
    );
    await switchOn();
    const [row] = await db.query<Array<{ mode: string }>>(
      `SELECT mode FROM store_message_settings WHERE store_id = $1`,
      [id.one],
    );
    expect(row.mode).toBe('test');
  });

  it('drafts from the listing, measurements, order and earlier messages', async () => {
    await switchOn();
    const made = await draft(5001);
    expect(made).toMatchObject({
      needsPerson: false,
      topic: 'fit',
      body: 'Hi, the chest is 21.5 inches.\nFirst',
      checkNumbers: [],
    });
    const text = prompt();
    for (const fact of [
      'Wool coat',
      '80.00 USD',
      '21.5',
      '1Z999',
      'It is lined',
      'How wide is it?',
    ])
      expect(text).toContain(fact);
    expect(text).not.toContain('Secret Name');
    expect(text.toLowerCase()).not.toContain('buyer_one');
    // Nothing was sent to the buyer.
    expect(calls.map((c) => c.call)).not.toContain('AddMemberMessageRTQ');

    // Opening it again shows the same draft; "Draft again" asks anew.
    expect((await draft(5001)).id).toBe(made.id);
    expect(claude.create).toHaveBeenCalledTimes(1);
    expect((await draft(5001, true)).id).not.toBe(made.id);
  });

  it('writes one draft when a page asks twice at once', async () => {
    await switchOn();
    const [a, b] = await Promise.all([draft(5001), draft(5001)]);
    expect(a.id).toBe(b.id);
    expect(claude.create).toHaveBeenCalledTimes(1);
  });

  it('gives a refund to a person without asking Claude', async () => {
    await switchOn();
    ebay[id.one].questions[0].body = 'I want a refund';
    expect(await draft(5001)).toMatchObject({
      needsPerson: true,
      topic: 'refund',
      body: null,
    });
    expect(claude.create).not.toHaveBeenCalled();
  });

  it("answers a buyer's waiting messages about one item together", async () => {
    await switchOn();
    ebay[id.one].questions.push({
      id: 5003,
      buyer: 'buyer_one',
      body: 'And I want to cancel',
      hoursAgo: 1,
    });
    // The second message needs a person, so the first gets no draft either.
    expect(await draft(5001)).toMatchObject({
      needsPerson: true,
      topic: 'cancellation',
    });
  });

  it('only drafts for a question the store really has', async () => {
    await switchOn();
    await expect(draft(6001)).rejects.toThrow('no longer lists this question');
    expect(claude.create).not.toHaveBeenCalled();
  });

  it('says in plain words why there is no draft', async () => {
    await switchOn();
    claude.create.mockRejectedValueOnce(
      Object.create(AnthropicBillingError.prototype) as Error,
    );
    await expect(draft(5001)).rejects.toThrow('out of credit');
    claude.create.mockResolvedValueOnce({
      ...reply(),
      stop_reason: 'max_tokens',
    });
    await expect(draft(5001)).rejects.toThrow('did not finish');
    claude.create.mockResolvedValueOnce({
      stop_reason: 'refusal',
      content: [],
    });
    expect(await draft(5001)).toMatchObject({ needsPerson: true, body: null });
    claude.isConfigured.mockReturnValue(false);
    await expect(draft(5001, true)).rejects.toThrow('Anthropic key');
  });

  it('keeps what a person sent next to the draft, and counts the unchanged ones', async () => {
    await switchOn();
    const answer = async (messageId: number, body: string) =>
      fashion(() =>
        buyers.answerQuestion(user, id.one, {
          organizationId: org,
          messageId: String(messageId),
          buyer: 'buyer_one',
          itemId: '110000000001',
          body,
        }),
      );
    const made = await draft(5001);
    await answer(5001, made.body!);
    await draft(5002);
    await answer(5002, 'Something else');
    expect(
      (await list({ status: 'all' })).stores.find((s) => s.storeId === id.one)
        ?.drafts,
    ).toEqual({ on: true, sent: 2, asIs: 1 });
    expect(calls.filter((c) => c.call === 'AddMemberMessageRTQ')).toHaveLength(
      2,
    );
  });

  it('reads what was said before a question', async () => {
    const read = (messageId: string) =>
      fashion(() =>
        inbox.conversation(user, id.one, { organizationId: org, messageId }),
      );
    await expect(read('5001')).resolves.toEqual({
      items: [{ from: 'us', text: 'It is lined' }],
    });
    await expect(read('9999')).resolves.toEqual({ items: [] });
  });
});
