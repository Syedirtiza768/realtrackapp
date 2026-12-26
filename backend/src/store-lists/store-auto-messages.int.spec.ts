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
import { StoreAutoMessagesService } from './store-auto-messages.service.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreParcelsService } from './store-parcels.service.js';
import { inStoreVertical } from './store-vertical.scope.js';

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

const OK = '<R><Ack>Success</Ack></R>';
const refusal = (text: string) =>
  `<R><Ack>Failure</Ack><Errors><SeverityCode>Error</SeverityCode><LongMessage>${text}</LongMessage></Errors></R>`;

suite('Automatic messages with PostgreSQL', () => {
  let db: DataSource;
  let messages: StoreAutoMessagesService;
  let parcels: StoreParcelsService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    conn: randomUUID(),
    store: randomUUID(),
    second: randomUUID(),
    parts: randomUUID(),
  };
  const tag = org.slice(0, 8);
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const scope = { organizationId: org };
  const call = jest.fn<Promise<string>, [string, string, string, string]>();
  const fulfillments = jest.fn();
  let remaining = 4000;
  let serial = 0;
  const fashion = <T>(work: () => Promise<T>) =>
    inStoreVertical('fashion', work);

  async function addOrder(
    over: {
      status?: string;
      minutesAgo?: number;
      sku?: string;
      store?: string;
    } = {},
  ) {
    const number = `${tag}-${++serial}`;
    const [row] = await db.query<Array<{ id: string }>>(
      `INSERT INTO orders (channel, store_id, external_order_id, buyer_username, channel_status, ordered_at, channel_updated_at)
       VALUES ('ebay', $1, $2, $3, $4, now() - $5 * interval '1 minute', now()) RETURNING id`,
      [
        over.store ?? id.store,
        number,
        `buyer${serial}`,
        over.status ?? 'awaiting_shipment',
        over.minutesAgo ?? 0,
      ],
    );
    await db.query(
      `INSERT INTO order_items (order_id, title, sku, unit_price, total_price, external_listing_id) VALUES ($1, 'Wool coat', $2, 40, 40, $3)`,
      [row.id, over.sku ?? `NONE-${tag}`, `9${serial}`],
    );
    return { id: row.id, number, buyer: `buyer${serial}` };
  }
  const rule = (over: object = {}) =>
    fashion(() =>
      messages.saveRule(user, id.store, {
        ...scope,
        name: 'Thanks',
        trigger: 'sold',
        delayMinutes: 0,
        subject: 'Thank you',
        body: 'Hi {buyer}, thanks for {items}.',
        enabled: true,
        ...over,
      } as never),
    );
  const mode = (m: 'off' | 'test' | 'on') =>
    fashion(() => messages.setMode(user, id.store, { ...scope, mode: m }));
  const row = async (orderId: string) =>
    (
      await db.query<Array<Record<string, string>>>(
        `SELECT id, status, reason, body, wait_for FROM store_messages WHERE order_id = $1`,
        [orderId],
      )
    )[0];

  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'AM', $1::uuid::text)`,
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
    for (const [store, vertical] of [
      [id.store, 'fashion'],
      [id.second, 'fashion'],
      [id.parts, 'automotive'],
    ]) {
      await db.query(
        `INSERT INTO stores (id, organization_id, connection_id, channel, store_name, status, ebay_marketplace_id, vertical_config)
         VALUES ($1, $2, $3, 'ebay', 'Shop', 'active', 'EBAY_US', $4)`,
        [store, org, id.conn, { ownerVertical: vertical }],
      );
      await db.query(
        `INSERT INTO connected_ebay_accounts (organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
         VALUES ($1, $2, $3::uuid, $3::uuid::text, 'A', 'active')`,
        [org, id.conn, store],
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
    const lists = new StoreListsService(
      db,
      automotive,
      access,
      new PimService(db, automotive, null as never, null as never, access),
      null as never,
      config,
      new EbayMarketplaceConfigService(),
    );
    const quota = {
      getPublishCapacity: () =>
        Promise.resolve({ remaining, limit: 5000, reset: new Date() }),
    };
    messages = new StoreAutoMessagesService(
      db,
      lists,
      { call } as never,
      quota as never,
      null as never,
    );
    parcels = new StoreParcelsService(
      db,
      { getShippingFulfillments: fulfillments } as never,
      { call } as never,
      quota as never,
      null as never,
    );
  }, 60_000);

  afterAll(async () => {
    await db?.query(`DELETE FROM catalog_products WHERE organization_id = $1`, [
      org,
    ]);
    await db?.query(`DELETE FROM orders WHERE store_id = ANY($1)`, [
      [id.store, id.second, id.parts],
    ]);
    await db?.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db?.destroy();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    call.mockResolvedValue(OK);
    remaining = 4000;
    await db.query(
      `DELETE FROM store_message_rules WHERE organization_id = $1`,
      [org],
    );
    await db.query(
      `DELETE FROM store_message_settings WHERE organization_id = $1`,
      [org],
    );
    await db.query(`DELETE FROM orders WHERE store_id = ANY($1)`, [
      [id.store, id.second, id.parts],
    ]);
  });

  it('sends nothing until a store is switched on, and then only for new orders', async () => {
    await expect(mode('on')).rejects.toThrow(/no message to send/);
    await rule();
    const old = await addOrder();
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    await mode('on');
    const fresh = await addOrder();
    await messages.sweep();
    await messages.sweep();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][1]).toBe('AddMemberMessageAAQToPartner');
    expect(call.mock.calls[0][2]).toContain(
      `Hi ${fresh.buyer}, thanks for Wool coat.`,
    );
    expect(await row(old.id)).toBeUndefined();
    expect((await row(fresh.id)).status).toBe('sent');
  });

  it('sends a message once even when two servers run at the same moment', async () => {
    await rule();
    await mode('on');
    for (let i = 0; i < 5; i++) await addOrder();
    await Promise.all([messages.sweep(), messages.sweep(), messages.sweep()]);
    expect(call).toHaveBeenCalledTimes(5);
    expect(new Set(call.mock.calls.map((c) => c[2])).size).toBe(5);
  });

  it('waits for its time', async () => {
    await rule({ delayMinutes: 30 });
    await mode('on');
    const o = await addOrder();
    await messages.sweep();
    expect(await row(o.id)).toBeUndefined();
    const { upcoming } = await fashion(() =>
      messages.overview(user, org, id.store),
    );
    expect(upcoming).toEqual([
      expect.objectContaining({ orderNumber: o.number, message: 'Thanks' }),
    ]);
    await db.query(
      `UPDATE orders SET ordered_at = ordered_at - interval '31 minutes' WHERE id = $1`,
      [o.id],
    );
    await db.query(
      `UPDATE store_message_settings SET started_at = now() - interval '1 hour'`,
    );
    await db.query(
      `UPDATE store_message_rules SET active_from = now() - interval '1 hour'`,
    );
    await messages.sweep();
    expect((await row(o.id)).status).toBe('sent');
  });

  it('never writes to a buyer whose order is cancelled, refunded or unpaid', async () => {
    await rule();
    await mode('on');
    for (const status of [
      'cancelled',
      'refunded',
      'awaiting_payment',
      'cancel_requested',
      'payment_failed',
    ])
      await addOrder({ status });
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    // Cancelled after the message was planned, before it went out.
    remaining = 10;
    const late = await addOrder();
    await messages.sweep();
    expect((await row(late.id)).status).toBe('queued');
    await db.query(
      `UPDATE orders SET channel_status = 'cancelled' WHERE id = $1`,
      [late.id],
    );
    remaining = 4000;
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    expect(await row(late.id)).toMatchObject({
      status: 'skipped',
      reason: 'The order was cancelled.',
    });
  });

  it('only writes down what it would send in a test run', async () => {
    await rule();
    await mode('test');
    const o = await addOrder();
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    expect(await row(o.id)).toMatchObject({
      status: 'test',
      body: `Hi ${o.buyer}, thanks for Wool coat.`,
    });
    // Switching on starts again: the test order's buyer is left alone.
    await mode('on');
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
  });

  it('never repeats a message by itself when eBay did not answer', async () => {
    await rule();
    await mode('on');
    call.mockRejectedValue(
      Object.assign(new Error('timeout'), {
        isAxiosError: true,
        code: 'ECONNABORTED',
      }),
    );
    const o = await addOrder();
    await messages.sweep();
    await messages.sweep();
    expect(call).toHaveBeenCalledTimes(1);
    const { id: messageId, status } = await row(o.id);
    expect(status).toBe('unknown');
    // A person may send it again after looking.
    call.mockResolvedValue(OK);
    await fashion(() => messages.retry(user, org, id.store, messageId));
    await messages.sweep();
    expect((await row(o.id)).status).toBe('sent');
    await expect(
      fashion(() => messages.retry(user, org, id.store, messageId)),
    ).rejects.toThrow(/has changed/);
  });

  it('marks a message a restart cut off as not certain', async () => {
    await rule();
    await mode('on');
    remaining = 0;
    const o = await addOrder();
    await messages.sweep();
    await db.query(
      `UPDATE store_messages SET status = 'sending', updated_at = now() - interval '11 minutes' WHERE order_id = $1`,
      [o.id],
    );
    remaining = 4000;
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    expect((await row(o.id)).status).toBe('unknown');
  });

  it('keeps a message for later when the store cannot send at all, and stops at a real refusal', async () => {
    await rule();
    await mode('on');
    const a = await addOrder();
    const b = await addOrder();
    call.mockResolvedValue(
      refusal('You have exceeded your maximum call limit.'),
    );
    await messages.sweep();
    expect(call).toHaveBeenCalledTimes(1);
    expect((await row(a.id)).status).toBe('queued');
    expect((await row(b.id)).status).toBe('queued');
    call.mockResolvedValue(refusal('Buyer cannot be contacted.'));
    await messages.sweep();
    await messages.sweep();
    expect(call).toHaveBeenCalledTimes(3);
    expect(await row(a.id)).toMatchObject({
      status: 'failed',
      reason: 'Buyer cannot be contacted.',
    });
  });

  it('drops messages that are days late or were switched off', async () => {
    await rule();
    await mode('on');
    remaining = 0;
    const late = await addOrder();
    const off = await addOrder();
    await messages.sweep();
    await db.query(
      `UPDATE store_messages SET due_at = now() - interval '4 days' WHERE order_id = $1`,
      [late.id],
    );
    remaining = 4000;
    await db.query(
      `UPDATE store_message_rules SET enabled = false WHERE store_id = $1`,
      [id.store],
    );
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    expect((await row(late.id)).status).toBe('skipped');
    expect((await row(off.id)).reason).toBe('This message was switched off.');
  });

  it('holds the measurements message until a person fills them in', async () => {
    const sku = `COAT-${tag}`;
    await db.query(
      `INSERT INTO catalog_products (id, sku, title, organization_id, vertical, price, quantity, vertical_attributes)
       VALUES (gen_random_uuid(), $1, 'Coat', $2, 'fashion', 80, 1, '{"size":"L","brand":"X"}')`,
      [sku, org],
    );
    await rule({ body: 'Hi {buyer}\n{measurements}' });
    await mode('on');
    const o = await addOrder({ sku });
    const stranger = await addOrder();
    await messages.sweep();
    expect(call).not.toHaveBeenCalled();
    const { items } = await fashion(() =>
      messages.missingMeasurements(user, org, id.store),
    );
    expect(items).toHaveLength(2);
    const waiting = items.find((i) => i.orderNumber === o.number)!;
    expect(waiting.items[0]).toMatchObject({
      sku,
      inCatalogue: true,
      state: 'missing',
    });
    const save = (over: object) =>
      fashion(() =>
        messages.saveMeasurements(user, id.store, {
          ...scope,
          messageId: waiting.id,
          sku,
          unit: 'in',
          templateId: 'outerwear',
          values: { chestMeasurement: 22, bodyLengthMeasurement: 30 },
          ...over,
        }),
      );
    await expect(save({ sku: 'OTHER' })).rejects.toThrow(/no longer waits/);
    await expect(save({ values: { chestMeasurement: 22 } })).rejects.toThrow(
      /at least two/,
    );
    await save({});
    // Off the list at once, not only after the next run.
    expect(
      (await fashion(() => messages.missingMeasurements(user, org, id.store)))
        .items,
    ).toHaveLength(1);
    await messages.sweep();
    expect(call).toHaveBeenCalledTimes(1);
    expect((await row(o.id)).body).toContain(
      'Tag size: L\nChest (armpit to armpit): 22 inches',
    );
    const [{ a }] = await db.query<Array<{ a: Record<string, unknown> }>>(
      `SELECT vertical_attributes AS a FROM catalog_products WHERE sku = $1`,
      [sku],
    );
    expect(a).toMatchObject({ brand: 'X', chestMeasurement: '22' });
    // An item that is not in the catalogue can only be left out.
    const { id: other } = await row(stranger.id);
    await expect(
      save({ messageId: other, sku: `NONE-${tag}` }),
    ).rejects.toThrow(/not in the Fashion catalogue/);
    await fashion(() => messages.skip(user, org, id.store, other));
    expect((await row(stranger.id)).status).toBe('skipped');
  });

  it('keeps each store and each workspace to itself', async () => {
    await rule();
    await expect(
      fashion(() => messages.overview(user, org, id.parts)),
    ).rejects.toThrow('Store was not found');
    const { rules } = await fashion(() =>
      messages.overview(user, org, id.store),
    );
    await expect(
      fashion(() =>
        messages.saveRule(user, id.second, {
          ...scope,
          id: rules[0].id as string,
          name: 'Mine',
          trigger: 'sold',
          delayMinutes: 0,
          subject: 'Hi',
          body: 'Hello',
          enabled: true,
        }),
      ),
    ).rejects.toThrow('Message was not found');
    await expect(
      fashion(() => messages.copyable(user, org, id.second)),
    ).resolves.toEqual([{ storeId: id.store, storeName: 'Shop' }]);
    const copy = () =>
      fashion(() =>
        messages.copyFrom(user, id.second, {
          ...scope,
          fromStoreId: id.store,
        }),
      );
    expect((await copy()).rules).toHaveLength(1);
    await expect(copy()).rejects.toThrow(/already has messages/);
  });

  it('adds the suggested messages once and previews them with a real order', async () => {
    const add = () => fashion(() => messages.addSuggested(user, org, id.store));
    expect((await add()).rules).toHaveLength(5);
    await expect(add()).rejects.toThrow(/already has messages/);
    const o = await addOrder();
    const preview = (body: string) =>
      fashion(() =>
        messages.preview(user, id.store, {
          ...scope,
          trigger: 'sold',
          subject: 'Hi',
          body,
        }),
      );
    await expect(preview('Hi {buyer}')).resolves.toMatchObject({
      body: `Hi ${o.buyer}`,
      orderNumber: o.number,
    });
    // No order has measurements: made-up details, and it says so.
    await expect(preview('{measurements}')).resolves.toMatchObject({
      orderNumber: null,
    });
    await expect(preview('{nope}')).resolves.toMatchObject({
      problems: ['{nope} is not a known placeholder.'],
    });
    expect(call).not.toHaveBeenCalled();
  });

  it('lists what was sent', async () => {
    await rule();
    await mode('on');
    const o = await addOrder();
    await messages.sweep();
    const list = (view: string) =>
      fashion(() =>
        messages.messages(user, id.store, { ...scope, view } as never),
      );
    expect((await list('sent')).items).toEqual([
      expect.objectContaining({
        orderNumber: o.number,
        status: 'sent',
        title: 'Wool coat',
      }),
    ]);
    expect((await list('problems')).total).toBe(0);
  });

  it('reads tracking and delivery, then sends the messages that need them', async () => {
    // A minute ago: the database's clock may run a little behind this one.
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    await rule({
      name: 'Shipped',
      trigger: 'shipped',
      body: '{carrier} {tracking_number}',
    });
    await rule({
      name: 'Delivered',
      trigger: 'delivered',
      body: '{feedback_link}',
    });
    await mode('on');
    const o = await addOrder({ status: 'shipped' });
    const parts = await addOrder({ status: 'shipped', store: id.parts });
    fulfillments.mockResolvedValue([
      {
        shipmentTrackingNumber: 'TR1',
        shippingCarrierCode: 'USPS',
        shippedDate: minuteAgo,
      },
    ]);
    expect(await parcels.readShipments()).toBe(1);
    expect(fulfillments).toHaveBeenCalledWith(id.store, o.number);
    expect(await parcels.readShipments()).toBe(0);
    await messages.sweep();
    expect(call.mock.calls[0][2]).toContain('USPS TR1');

    call.mockResolvedValue(
      `<GetOrdersResponse><Ack>Success</Ack><OrderArray><Order><OrderID>${o.number}</OrderID><TransactionArray><Transaction><Item><ItemID>9${serial - 1}</ItemID></Item><TransactionID>555</TransactionID><ShippingServiceSelected><ShippingPackageInfo><ActualDeliveryTime>${minuteAgo}</ActualDeliveryTime></ShippingPackageInfo></ShippingServiceSelected></Transaction></TransactionArray></Order></OrderArray></GetOrdersResponse>`,
    );
    expect(await parcels.readDeliveries()).toBe(1);
    expect(await parcels.readDeliveries()).toBe(0);
    const [facts] = await db.query<Array<Record<string, unknown>>>(
      `SELECT status, delivered_at FROM orders WHERE id = $1`,
      [o.id],
    );
    expect(facts.delivered_at).not.toBeNull();
    expect(facts.status).toBe('pending'); // Omni's own status, and stock, stay as they were
    call.mockResolvedValue(OK);
    await messages.sweep();
    expect(call.mock.calls.at(-1)![2]).toContain('transaction_id=555');
    const [other] = await db.query<Array<Record<string, unknown>>>(
      `SELECT shipped_at FROM orders WHERE id = $1`,
      [parts.id],
    );
    expect(other.shipped_at).toBeNull();
  });

  it('leaves the daily eBay allowance alone when it runs low', async () => {
    await db.query(
      `UPDATE orders SET shipped_at = now(), tracking_number = 'x' WHERE id = $1`,
      [(await addOrder({ status: 'shipped' })).id],
    );
    remaining = 100;
    await parcels.readDeliveries();
    expect(call).not.toHaveBeenCalled();
  });
});
