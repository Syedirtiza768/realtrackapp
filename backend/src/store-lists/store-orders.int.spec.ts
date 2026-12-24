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
import { ConnectedEbayAccount } from '../integrations/ebay/entities/connected-ebay-account.entity.js';
import { EbayMarketplaceConfigService } from '../integrations/ebay/services/ebay-marketplace-config.service.js';
import { OrderItem } from '../orders/entities/order-item.entity.js';
import { Order } from '../orders/entities/order.entity.js';
import { EbayOrderImportService } from '../orders/order-import-ebay.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { StoreListsService } from './store-lists.service.js';
import {
  ebayMessage,
  isUnclear,
  StoreOrderActionsService,
} from './store-order-actions.service.js';
import type { AnswerReturnDto, RefundOrderDto } from './store-orders.dto.js';
import {
  cleanTracking,
  refundedSoFar,
  StoreOrdersService,
} from './store-orders.service.js';
import {
  checkRefund,
  returnActions,
  StoreReturnsService,
} from './store-returns.service.js';

/**
 * When an order has to be sent unless a test says otherwise: a week ahead, so
 * it is never "late". (A fixed date made this suite fail once that day passed.)
 */
const SHIP_BY = `${new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;

// Disposable PostgreSQL with the repository's migrations applied (docs/operations/TESTING.md).
const url = process.env.PIM_IT_DATABASE_URL;
const suite = url ? describe : describe.skip;

const refusedByEbay = (status: number, data: object) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data },
  });
const timeout = () =>
  Object.assign(new Error('timeout of 30000ms exceeded'), {
    isAxiosError: true,
    code: 'ECONNABORTED',
  });

describe('Order and return rules', () => {
  it('reads what eBay says from both error shapes', () => {
    expect(
      ebayMessage(
        refusedByEbay(400, { error: [{ message: 'Return is closed' }] }),
      ),
    ).toBe('Return is closed');
    expect(
      ebayMessage(
        refusedByEbay(400, {
          errorMessage: { error: [{ message: 'Invalid cancel id' }] },
        }),
      ),
    ).toBe('Invalid cancel id');
    expect(
      ebayMessage(
        refusedByEbay(400, {
          errors: [{ message: 'x', longMessage: 'Invalid carrier' }],
        }),
      ),
    ).toBe('Invalid carrier');
  });

  it('knows when eBay may have acted without answering', () => {
    expect(isUnclear(timeout())).toBe(true);
    expect(isUnclear(refusedByEbay(502, {}))).toBe(true);
    expect(isUnclear(refusedByEbay(400, {}))).toBe(false);
    expect(
      isUnclear(
        Object.assign(new Error('x'), {
          isAxiosError: true,
          code: 'ECONNREFUSED',
        }),
      ),
    ).toBe(false);
    expect(isUnclear(new Error('ours'))).toBe(false);
  });

  it('adds up order and line refunds, without failed ones', () => {
    const amount = (value: string, refundStatus = 'REFUNDED') => ({
      refundStatus,
      amount: { value, currency: 'USD' },
    });
    expect(
      refundedSoFar({
        paymentSummary: { refunds: [amount('10.10'), amount('99', 'FAILED')] },
        lineItems: [{ refunds: [amount('5.05')] }, {}],
      } as never),
    ).toBe(15.15);
  });

  it('keeps letters and digits of a tracking number', () => {
    expect(cleanTracking(' EE 123-456.789 AE ')).toBe('EE123456789AE');
  });

  it('offers only what eBay offers on a return', () => {
    const options = (...types: string[]) =>
      types.map((actionType) => ({ actionType }));
    expect(
      returnActions({
        returnId: '1',
        state: 'RETURN_REQUESTED',
        sellerAvailableOptions: options(
          'SELLER_APPROVE_REQUEST',
          'SELLER_DECLINE_REQUEST',
          'SELLER_VOID_LABEL',
        ),
      }),
    ).toEqual(['approve', 'decline', 'message']);
    expect(
      returnActions({
        returnId: '1',
        state: 'CLOSED',
        sellerAvailableOptions: options('SELLER_ISSUE_REFUND'),
      }),
    ).toEqual([]);
  });

  it('checks refund amounts against the parts eBay lists', () => {
    const expected = [
      { type: 'PURCHASE_PRICE', amount: 50, currency: 'USD', editable: true },
      {
        type: 'ORIGINAL_SHIPPING',
        amount: 8,
        currency: 'USD',
        editable: false,
      },
    ];
    const ask = (price: number, shipping: number) => [
      { type: 'PURCHASE_PRICE', amount: price },
      { type: 'ORIGINAL_SHIPPING', amount: shipping },
    ];
    expect(
      checkRefund(expected, ask(40, 8)).map((p) => p.amount.value),
    ).toEqual([40, 8]);
    expect(() => checkRefund(expected, ask(50.01, 8))).toThrow(/At most 50.00/);
    expect(() => checkRefund(expected, ask(50, 5))).toThrow(/not allow/);
    expect(() => checkRefund(expected, ask(50, 8).slice(0, 1))).toThrow(
      /changed on eBay/,
    );
    expect(() => checkRefund(expected, [ask(50, 8)[0], ask(50, 8)[0]])).toThrow(
      /changed on eBay/,
    );
    expect(() => checkRefund([], ask(50, 8))).toThrow(/no refund amounts/);
  });
});

suite('Store orders and returns with PostgreSQL', () => {
  let db: DataSource;
  let orders: StoreOrdersService;
  let returns: StoreReturnsService;
  const org = randomUUID();
  const id = {
    user: randomUUID(),
    viewer: randomUUID(),
    conn: randomUUID(),
    store: randomUUID(),
    other: randomUUID(),
    acc: randomUUID(),
    accOther: randomUUID(),
  };
  const tag = org.slice(0, 8);
  const user = Object.assign(new User(), { id: id.user, storeAccessAll: true });
  const viewer = Object.assign(new User(), {
    id: id.viewer,
    storeAccessAll: false,
  });
  let mayRefund = true;

  // ─── A stand-in for eBay ───
  type Line = { id: string; sent: boolean; quantity: number };
  type Fake = {
    lines: Line[];
    payment: string;
    cancel: string;
    refunds: number[];
    shipBy: string;
  };
  const ebay = new Map<string, Fake>();
  const sent: Array<{ order: string; body: Record<string, unknown> }> = [];
  let fail: Error | null = null;
  let readFails = false;
  const view = (number: string) => {
    const f = ebay.get(number)!;
    const done = f.lines.filter((l) => l.sent).length;
    return {
      orderId: number,
      creationDate: '2026-12-20T10:00:00.000Z',
      lastModifiedDate: new Date().toISOString(),
      orderFulfillmentStatus:
        done === 0
          ? 'NOT_STARTED'
          : done === f.lines.length
            ? 'FULFILLED'
            : 'IN_PROGRESS',
      orderPaymentStatus:
        f.refunds.reduce((a, b) => a + b, 0) >= 58
          ? 'FULLY_REFUNDED'
          : f.payment,
      cancelStatus: {
        cancelState: f.cancel,
        cancelRequests:
          f.cancel === 'IN_PROGRESS'
            ? [
                {
                  cancelRequestId: '5001',
                  cancelInitiator: 'Buyer',
                  cancelReason: 'ORDER_MISTAKE',
                },
              ]
            : [],
      },
      buyer: { username: 'buyer1' },
      buyerCheckoutNotes: 'Please pack well',
      pricingSummary: {
        total: { value: '58.00', currency: 'USD' },
        deliveryCost: { value: '8.00', currency: 'USD' },
      },
      paymentSummary: {
        totalDueSeller: { value: '51.00', currency: 'USD' },
        refunds: f.refunds.map((r) => ({
          refundStatus: 'REFUNDED',
          amount: { value: String(r), currency: 'USD' },
        })),
      },
      lineItems: f.lines.map((l) => ({
        lineItemId: l.id,
        title: 'Part',
        quantity: l.quantity,
        lineItemCost: { value: '25.00', currency: 'USD' },
        lineItemFulfillmentStatus: l.sent ? 'FULFILLED' : 'NOT_STARTED',
        lineItemFulfillmentInstructions: { shipByDate: f.shipBy },
      })),
    };
  };
  const fulfillment = {
    getOrder: jest.fn((_s: string, n: string) =>
      readFails ? Promise.reject(timeout()) : Promise.resolve(view(n)),
    ),
    getOrders: jest.fn(
      (_s: string, o: { filter?: string; orderIds?: string[] }) =>
        readFails
          ? Promise.reject(timeout())
          : Promise.resolve({
              orders: (o.orderIds ?? [...ebay.keys()])
                .filter((n) => ebay.has(n))
                .map(view)
                .filter(
                  (v) => o.orderIds || v.orderFulfillmentStatus !== 'FULFILLED',
                ),
            }),
    ),
    getShippingFulfillments: jest.fn(() => Promise.resolve([])),
    createShippingFulfillment: jest.fn(
      (
        _s: string,
        order: string,
        body: { lineItems: Array<{ lineItemId: string }> },
      ) => {
        if (fail) return Promise.reject(fail);
        sent.push({ order, body });
        for (const l of ebay.get(order)!.lines)
          if (body.lineItems.some((x) => x.lineItemId === l.id)) l.sent = true;
        return Promise.resolve({});
      },
    ),
    issueRefund: jest.fn(
      (
        _s: string,
        order: string,
        body: { orderLevelRefundAmount: { value: string } },
      ) => {
        if (fail) return Promise.reject(fail);
        sent.push({ order, body });
        ebay
          .get(order)!
          .refunds.push(Number(body.orderLevelRefundAmount.value));
        return Promise.resolve({ refundId: '1', refundStatus: 'PENDING' });
      },
    ),
  };
  const returnState = {
    options: ['SELLER_ISSUE_REFUND'],
    state: 'ITEM_DELIVERED',
  };
  const theReturn = () => ({
    returnId: '7001',
    orderId: number(1),
    buyerLoginName: 'buyer1',
    state: returnState.state,
    creationInfo: {
      item: { itemId: '3001' },
      reason: 'DEFECTIVE_ITEM',
      comments: { content: 'It is broken' },
      creationDate: { value: '2026-12-19T10:00:00.000Z' },
    },
    sellerResponseDue: { respondByDate: { value: '2026-12-25T10:00:00.000Z' } },
    sellerAvailableOptions: returnState.options.map((actionType) => ({
      actionType,
    })),
  });
  const cancellation = { state: 'APPROVAL_PENDING' };
  /** Seen on a real store: item and transaction number, not the order number. */
  const legacy = '3004-10086900191106';
  const postOrder = {
    canCancel: jest.fn(() =>
      Promise.resolve({ eligible: true, failureReason: [] as string[] }),
    ),
    cancelOrder: jest.fn((_s: string, _m: string, order: string) => {
      ebay.get(order)!.cancel = 'CANCELED';
      return Promise.resolve({ cancelId: '9' });
    }),
    returns: jest.fn((_s: string, _m: string, _d: Date, state?: string) =>
      Promise.resolve({
        members: state && state !== 'SELLER_ACTION_DUE' ? [] : [theReturn()],
        countSummary: [
          { type: 'SELLER_ACTION_DUE', count: 1 },
          { type: 'SELLER_ACTION_OVERDUE', count: 0 },
        ],
      }),
    ),
    cancellations: jest.fn(() =>
      Promise.resolve({
        cancellations: [
          {
            cancelId: '5001',
            legacyOrderId: legacy,
            requestorType: 'BUYER',
            cancelState: cancellation.state,
            cancelStatus: 'CANCEL_REQUESTED',
            sellerResponseDueDate: { value: '2026-12-22T10:00:00.000Z' },
            lineItems: [{ itemId: '3004', itemTitle: 'Cancelled part' }],
          },
        ],
      }),
    ),
    getCancellation: jest.fn(() =>
      Promise.resolve({
        cancelId: '5001',
        legacyOrderId: legacy,
        requestorType: 'BUYER',
        cancelState: cancellation.state,
        cancelStatus: 'CANCEL_REQUESTED',
      }),
    ),
    approveCancellation: jest.fn(() => {
      cancellation.state = 'CLOSED';
      ebay.get(number(4))!.cancel = 'CANCELED';
      return Promise.resolve();
    }),
    rejectCancellation: jest.fn(() => Promise.resolve()),
    inquiries: jest.fn(() =>
      Promise.resolve({
        members: [
          {
            inquiryId: 6001,
            itemId: 3001,
            buyer: 'buyer1',
            inquiryStatusEnum: 'WAITING_BUYER_RESPONSE',
          },
        ],
      }),
    ),
    getInquiry: jest.fn(() =>
      Promise.resolve({
        inquiryId: '6001',
        itemId: '3001',
        status: 'WAITING_SELLER_RESPONSE',
        claimAmount: { value: 58, currency: 'USD' },
      }),
    ),
    inquiryTracking: jest.fn(() => Promise.resolve()),
    refundInquiry: jest.fn(() =>
      Promise.resolve({ refundResult: { refundStatus: 'FAILED' } }),
    ),
    cases: jest.fn(
      (): Promise<unknown> => Promise.reject(new Error('cases are down')),
    ),
    getReturn: jest.fn(() =>
      Promise.resolve({
        summary: theReturn(),
        detail: {
          itemDetail: { itemTitle: 'Returned part' },
          refundInfo: {
            estimatedRefundDetail: {
              itemizedRefundDetails: [
                {
                  refundFeeType: 'PURCHASE_PRICE',
                  estimatedAmount: { value: 50, currency: 'USD' },
                  amountEditable: true,
                },
              ],
            },
          },
          files: [{ fileId: '1' }],
        },
      }),
    ),
    returnFiles: jest.fn(() =>
      Promise.resolve({
        files: [
          {
            fileId: '1',
            resizedFileData: 'QUJD',
            fileFormat: 'JPEG',
            submitter: 'BUYER',
            secureUrl: 'https://i.ebayimg.com/x.jpg',
          },
          { fileId: '2', resizedFileData: null },
        ],
      }),
    ),
    refundReturn: jest.fn(() => Promise.resolve({ refundStatus: 'SUCCESS' })),
    decideReturn: jest.fn(() => Promise.resolve()),
    returnReceived: jest.fn(() => Promise.resolve()),
    sendMessage: jest.fn(() => Promise.resolve()),
  };
  const events: Array<{ name: string; orderId: string }> = [];
  const emitter = {
    emit: (name: string, data: { orderId: string }) =>
      events.push({ name, orderId: data.orderId }),
  };

  const number = (n: number) => `${tag}-${n}`;
  const orderIds = new Map<number, string>();
  const scope = { organizationId: org };

  async function addOrder(n: number, lines = 1, patch: Partial<Fake> = {}) {
    ebay.set(number(n), {
      lines: Array.from({ length: lines }, (_, i) => ({
        id: `${n}${i + 1}`,
        sent: false,
        quantity: 2,
      })),
      payment: 'PAID',
      cancel: 'NONE_REQUESTED',
      refunds: [],
      shipBy: SHIP_BY,
      ...patch,
    });
    const [row] = await db.query<Array<{ id: string }>>(
      `INSERT INTO orders (channel, store_id, external_order_id, buyer_username, shipping_name, total_amount, currency, channel_status, ordered_at)
       VALUES ('ebay', $1, $2, 'buyer1', 'Ann Buyer', 58, 'USD', 'awaiting_shipment', '2026-12-20') RETURNING id`,
      [id.store, number(n)],
    );
    await db.query(
      `INSERT INTO order_items (order_id, external_item_id, external_listing_id, sku, title, quantity, unit_price, total_price)
       VALUES ($1, $2, $3, $4, 'Brake disc', 2, 25, 50)`,
      [row.id, `${n}1`, `300${n}`, `SO-${tag}-${n}`],
    );
    orderIds.set(n, row.id);
    return row.id;
  }
  const row = async (n: number) =>
    (
      await db.query<
        Array<{
          status: string;
          channel_status: string;
          tracking_number: string | null;
          refund_amount: string;
          ship_by: Date | null;
        }>
      >(
        `SELECT status, channel_status, tracking_number, refund_amount, ship_by FROM orders WHERE id = $1`,
        [orderIds.get(n)],
      )
    )[0];
  const log = (subject: string) =>
    db.query<Array<{ action: string; status: string; result: string }>>(
      `SELECT action, status, result FROM store_order_actions WHERE store_id = $1 AND subject = $2 ORDER BY created_at`,
      [id.store, subject],
    );
  /** Lets a second refund through, as if five minutes had passed. */
  const later = () =>
    db.query(
      `UPDATE store_order_actions SET created_at = created_at - interval '6 minutes' WHERE store_id = $1`,
      [id.store],
    );

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres',
      url,
      entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
    }).initialize();
    await db.query(
      `INSERT INTO organizations (id, name, slug) VALUES ($1, 'Store orders IT', $2)`,
      [org, `so-${tag}`],
    );
    await db.query(
      `INSERT INTO users (id, email, "passwordHash", name) SELECT x, x::text || '@example.test', 'x', 'Order Team' FROM unnest($1::uuid[]) x`,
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
       VALUES ($1, $3, $4, 'ebay', 'Orders', 'active', 'EBAY_US'), ($2, $3, $4, 'ebay', 'Other', 'active', 'EBAY_US')`,
      [id.store, id.other, org, id.conn],
    );
    await db.query(
      `INSERT INTO connected_ebay_accounts (id, organization_id, channel_connection_id, primary_store_id, ebay_user_id, account_display_name, connection_status)
       VALUES ($1::uuid, $3, $4, $5, $1::uuid::text, 'A', 'active'), ($2::uuid, $3, $4, $6, $2::uuid::text, 'B', 'active')`,
      [id.acc, id.accOther, org, id.conn, id.store, id.other],
    );
    await db.query(
      `INSERT INTO user_store_assignments (user_id, store_id, access_level) VALUES ($1, $2, 'view')`,
      [id.viewer, id.store],
    );

    const config = { get: () => undefined } as unknown as ConfigService;
    const access = new StoreAccessService(
      db.getRepository(UserStoreAssignment),
      db.getRepository(Store),
    );
    const automotive = new AutomotiveAccessScopeService(
      new UserOrganizationService(
        db.getRepository(Organization),
        db.getRepository(OrganizationMember),
        db.getRepository(User),
      ),
      config,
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
    const actions = new StoreOrderActionsService(db, lists, {
      userHasPermission: () => Promise.resolve(mayRefund),
    } as never);
    const orderService = new OrdersService(
      db.getRepository(Order),
      db.getRepository(OrderItem),
      emitter as never,
    );
    const importer = new EbayOrderImportService(
      db.getRepository(Store),
      db.getRepository(ConnectedEbayAccount),
      db.getRepository(Order),
      fulfillment as never,
      orderService,
    );
    orders = new StoreOrdersService(
      db,
      actions,
      fulfillment as never,
      postOrder as never,
      importer,
      orderService,
    );
    returns = new StoreReturnsService(db, actions, orders, postOrder as never);
    for (const n of [1, 3]) await addOrder(n);
    await addOrder(2, 2);
    await addOrder(4, 1, { cancel: 'IN_PROGRESS' });
    await addOrder(5, 1, { shipBy: '2026-12-01T00:00:00.000Z' });
  }, 60_000);

  afterAll(async () => {
    if (!db?.isInitialized) return;
    await db.query(`DELETE FROM orders WHERE store_id = ANY($1::uuid[])`, [
      [id.store, id.other],
    ]);
    await db.query(
      `DELETE FROM connected_ebay_accounts WHERE organization_id = $1`,
      [org],
    );
    await db.query(`DELETE FROM stores WHERE organization_id = $1`, [org]);
    await db.query(`DELETE FROM channel_connections WHERE id = $1`, [id.conn]);
    await db.query(`DELETE FROM organizations WHERE id = $1`, [org]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [id.user, id.viewer],
    ]);
    await db.destroy();
  });

  beforeEach(() => {
    fail = null;
    readFails = false;
    mayRefund = true;
    sent.length = 0;
    events.length = 0;
  });

  it('lists what must be sent, most urgent first, checked against eBay', async () => {
    // Shipped on eBay since the last poll.
    await addOrder(6);
    ebay.get(number(6))!.lines[0].sent = true;
    const page = await orders.list(user, id.store, scope);
    const listed = page.items.map((o) => o.orderId);
    expect(listed[0]).toBe(number(5));
    expect([...listed].sort()).toEqual([1, 2, 3, 5].map(number));
    expect(page.counts).toMatchObject({
      to_ship: 4,
      cancel_requested: 1,
      shipped: 1,
      all: 6,
      late: 1,
    });
    expect((await row(6)).channel_status).toBe('shipped');
    expect((await row(1)).ship_by?.toISOString()).toBe(SHIP_BY);
    expect(page.items[0]).toMatchObject({
      address: { name: 'Ann Buyer' },
      lines: [{ title: 'Brake disc', quantity: 2 }],
    });
  });

  it('searches by order, part, buyer and ignores wildcards', async () => {
    const find = async (q: string) =>
      (await orders.list(user, id.store, { ...scope, view: 'all', q })).total;
    expect(await find(`SO-${tag}-3`)).toBe(1);
    expect(await find(number(5))).toBe(1);
    expect(await find('ann buyer')).toBe(6);
    expect(await find('%')).toBe(0);
  });

  it('keeps other stores and view-only users out', async () => {
    const order = orderIds.get(1)!;
    await expect(orders.details(user, org, id.other, order)).rejects.toThrow(
      /not in this store/,
    );
    await expect(
      orders.ship(user, id.other, order, {
        ...scope,
        carrier: 'UPS',
        trackingNumber: '1Z1',
      }),
    ).rejects.toThrow(/not in this store/);
    expect(
      (await orders.list(viewer, id.store, { ...scope, view: 'all' })).total,
    ).toBe(6);
    await expect(
      orders.ship(viewer, id.store, order, {
        ...scope,
        carrier: 'UPS',
        trackingNumber: '1Z1',
      }),
    ).rejects.toThrow();
    await expect(orders.list(viewer, id.other, scope)).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  it('sends an order: eBay first, then Omni and its stock', async () => {
    const order = orderIds.get(1)!;
    await expect(
      orders.ship(user, id.store, order, { ...scope, carrier: 'UPS' }),
    ).rejects.toThrow(/tracking number/);
    await expect(
      orders.ship(user, id.store, order, {
        ...scope,
        carrier: 'UPS',
        trackingNumber: '1Z1',
        shippedDate: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).rejects.toThrow(/future/);
    const out = await orders.ship(user, id.store, order, {
      ...scope,
      carrier: 'Emirates Post',
      trackingNumber: 'EE 123 AE',
    });
    expect(out.result).toBe('Marked as sent with Emirates Post EE123AE');
    expect(sent[0].body).toMatchObject({
      shippingCarrierCode: 'Emirates Post',
      trackingNumber: 'EE123AE',
      lineItems: [{ lineItemId: '11', quantity: 2 }],
    });
    expect(await row(1)).toMatchObject({
      status: 'shipped',
      channel_status: 'shipped',
      tracking_number: 'EE123AE',
    });
    expect(events).toEqual([{ name: 'order.shipped', orderId: order }]);
    await expect(
      orders.ship(user, id.store, order, {
        ...scope,
        carrier: 'UPS',
        trackingNumber: '1Z2',
      }),
    ).rejects.toThrow(/already marked as sent/);
    expect(sent).toHaveLength(1);
  });

  it('sends part of an order and leaves the rest open', async () => {
    const order = orderIds.get(2)!;
    const out = await orders.ship(user, id.store, order, {
      ...scope,
      carrier: 'UPS',
      trackingNumber: '1Z3',
      lineItemIds: ['21'],
    });
    expect(out.result).toContain('1 of 2 open lines');
    expect(await row(2)).toMatchObject({
      status: 'pending',
      channel_status: 'partly_shipped',
    });
    expect(events).toHaveLength(0);
    await orders.ship(user, id.store, order, {
      ...scope,
      withoutTracking: true,
    });
    expect(sent[1].body).not.toHaveProperty('trackingNumber');
    expect(sent[1].body).toMatchObject({ lineItems: [{ lineItemId: '22' }] });
    expect((await row(2)).channel_status).toBe('shipped');
  });

  it('changes nothing in Omni when eBay refuses, and says why', async () => {
    fail = refusedByEbay(400, {
      errors: [{ longMessage: 'Invalid shipping carrier code' }],
    });
    await expect(
      orders.ship(user, id.store, orderIds.get(3)!, {
        ...scope,
        carrier: 'Nobody',
        trackingNumber: 'A1',
      }),
    ).rejects.toThrow(/Invalid shipping carrier code/);
    expect(await row(3)).toMatchObject({
      status: 'pending',
      channel_status: 'awaiting_shipment',
      tracking_number: null,
    });
    expect((await log(`order:${number(3)}`)).at(-1)).toMatchObject({
      action: 'ship',
      status: 'failed',
    });
  });

  it('does not send an order the buyer wants cancelled', async () => {
    await expect(
      orders.ship(user, id.store, orderIds.get(4)!, {
        ...scope,
        carrier: 'UPS',
        trackingNumber: '1Z4',
      }),
    ).rejects.toThrow(/asked to cancel/);
    const d = await orders.details(user, org, id.store, orderIds.get(4)!);
    expect(d.live?.cancelRequest).toMatchObject({ id: '5001' });
  });

  describe('refunds', () => {
    const refund = (over: Partial<RefundOrderDto> = {}) =>
      orders.refund(user, id.store, orderIds.get(3)!, {
        ...scope,
        amount: 10,
        reason: 'OTHER_ADJUSTMENT',
        refundedSoFar: 0,
        ...over,
      });

    it('needs the refund permission', async () => {
      mayRefund = false;
      await expect(refund()).rejects.toThrow(/not allowed/);
      expect(fulfillment.issueRefund).not.toHaveBeenCalled();
    });

    it('never pays twice', async () => {
      await expect(refund({ amount: 58.01 })).rejects.toThrow(/At most 58.00/);
      const both = await Promise.allSettled([refund(), refund()]);
      expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(ebay.get(number(3))!.refunds).toEqual([10]);
      expect((await row(3)).refund_amount).toBe('10.00');
      await expect(refund({ refundedSoFar: 10 })).rejects.toThrow(
        /last 5 minutes/,
      );
      await later();
      // The page was opened before the first refund.
      await expect(refund()).rejects.toThrow(/refunds changed/);
      await expect(refund({ amount: 48.5, refundedSoFar: 10 })).rejects.toThrow(
        /At most 48.00/,
      );
      expect(ebay.get(number(3))!.refunds).toEqual([10]);
    });

    it('does not call it uncertain when only reading the order failed', async () => {
      await later();
      readFails = true;
      await expect(refund({ refundedSoFar: 10 })).rejects.toThrow(
        /nothing was changed/,
      );
      expect((await log(`order:${number(3)}`)).at(-1)?.status).toBe('failed');
      expect(ebay.get(number(3))!.refunds).toEqual([10]);
    });

    it('treats a missing answer as unknown and blocks a quick retry', async () => {
      await later();
      fail = timeout();
      await expect(refund({ amount: 5, refundedSoFar: 10 })).rejects.toThrow(
        /not certain/,
      );
      fail = null;
      expect((await log(`order:${number(3)}`)).at(-1)?.status).toBe('unknown');
      await expect(refund({ amount: 5, refundedSoFar: 10 })).rejects.toThrow(
        /last 5 minutes/,
      );
      await later();
      expect((await refund({ amount: 48, refundedSoFar: 10 })).result).toBe(
        'Refunded 48.00 USD',
      );
      expect((await row(3)).channel_status).toBe('refunded');
      await later();
      await expect(refund({ amount: 1, refundedSoFar: 58 })).rejects.toThrow(
        /already refunded/,
      );
    });
  });

  it('cancels only when eBay allows it, and frees the stock', async () => {
    const order = orderIds.get(5)!;
    const cancel = () =>
      orders.cancel(user, id.store, order, {
        ...scope,
        reason: 'OUT_OF_STOCK_OR_CANNOT_FULFILL',
      });
    postOrder.canCancel.mockResolvedValueOnce({
      eligible: false,
      failureReason: ['CANCELLATION_EXIST'],
    });
    await expect(cancel()).rejects.toThrow(/cancellation already exists/);
    expect(postOrder.cancelOrder).not.toHaveBeenCalled();
    await cancel();
    expect(await row(5)).toMatchObject({
      status: 'cancelled',
      channel_status: 'cancelled',
    });
    expect(events).toEqual([{ name: 'order.cancelled', orderId: order }]);
  });

  it('reports a shipment as done even if eBay cannot be read afterwards', async () => {
    const order = await addOrder(7);
    fulfillment.createShippingFulfillment.mockImplementationOnce(() => {
      readFails = true;
      return Promise.resolve({});
    });
    const out = await orders.ship(user, id.store, order, {
      ...scope,
      carrier: 'UPS',
      trackingNumber: '1Z7',
    });
    expect(out.result).toContain('Marked as sent');
    expect((await row(7)).status).toBe('shipped');
    // eBay is still down: the saved order is shown, without live details.
    expect(await orders.details(user, org, id.store, order)).toMatchObject({
      live: null,
      trackingNumber: '1Z7',
    });
  });

  it('shows returns that wait for the seller first, and what could not be read', async () => {
    const list = await returns.list(user, id.store, scope);
    expect(list.items.map((r) => [r.kind, r.needsReply])).toEqual([
      ['cancellation', true],
      ['return', true],
      ['not_received', false],
    ]);
    expect(list.items[1]).toMatchObject({
      orderId: number(1),
      title: 'Brake disc',
      sku: `SO-${tag}-1`,
      comment: 'It is broken',
    });
    expect(list.items[0]).toMatchObject({
      buyer: 'buyer1',
      orderId: number(4),
    });
    expect(list.counts).toEqual({ needsReply: 2, open: 3, all: 3 });
    expect(list.problems).toEqual([expect.stringContaining('cases')]);
    const before = postOrder.returns.mock.calls.length;
    await returns.list(user, id.store, scope);
    expect(postOrder.returns.mock.calls).toHaveLength(before);
    await returns.list(user, id.store, { ...scope, refresh: 'yes' });
    expect(postOrder.returns.mock.calls.length).toBeGreaterThan(before);
  });

  it('refunds a return only as eBay allows', async () => {
    const answer = (dto: Omit<AnswerReturnDto, 'organizationId'>) =>
      returns.answer(user, id.store, 'return', '7001', { ...scope, ...dto });
    const d = await returns.details(user, org, id.store, 'return', '7001');
    expect(d).toMatchObject({
      actions: ['refund', 'message'],
      photoCount: 1,
      title: 'Brake disc',
    });
    await expect(answer({ action: 'approve' })).rejects.toThrow(
      /no longer allows/,
    );
    await expect(
      answer({
        action: 'refund',
        parts: [{ type: 'PURCHASE_PRICE', amount: 51 }],
      }),
    ).rejects.toThrow(/At most 50.00/);
    mayRefund = false;
    await expect(
      answer({
        action: 'refund',
        parts: [{ type: 'PURCHASE_PRICE', amount: 50 }],
      }),
    ).rejects.toThrow(/not allowed/);
    mayRefund = true;
    expect(postOrder.refundReturn).not.toHaveBeenCalled();
    const out = await answer({
      action: 'refund',
      parts: [{ type: 'PURCHASE_PRICE', amount: 45 }],
      message: 'Sorry about that',
    });
    expect(out.result).toBe('Refunded 45.00 USD');
    // The order page sees the same refund and won't pay it again.
    await expect(
      orders.refund(user, id.store, orderIds.get(1)!, {
        ...scope,
        amount: 5,
        reason: 'BUYER_RETURN',
        refundedSoFar: 0,
      }),
    ).rejects.toThrow(/last 5 minutes/);
    postOrder.getReturn.mockRejectedValueOnce(
      refusedByEbay(404, { error: [{ message: 'Return not found' }] }),
    );
    await expect(
      returns.details(user, org, id.store, 'return', '7001'),
    ).rejects.toThrow('Return not found');
    await expect(answer({ action: 'message' })).rejects.toThrow(/Write/);
    await answer({ action: 'message', message: 'On its way' });
    expect(postOrder.sendMessage).toHaveBeenCalledWith(
      id.store,
      'EBAY_US',
      'return',
      '7001',
      'On its way',
    );
  });

  it('accepts a new return and offers part of the money', async () => {
    returnState.options = [
      'SELLER_APPROVE_REQUEST',
      'SELLER_DECLINE_REQUEST',
      'SELLER_OFFER_PARTIAL_REFUND',
    ];
    await later();
    const answer = (dto: Omit<AnswerReturnDto, 'organizationId'>) =>
      returns.answer(user, id.store, 'return', '7001', { ...scope, ...dto });
    await expect(answer({ action: 'decline' })).rejects.toThrow(/why/);
    await expect(
      answer({ action: 'partial_refund', amount: 50 }),
    ).rejects.toThrow(/less than 50.00/);
    await answer({ action: 'partial_refund', amount: 20 });
    expect(postOrder.decideReturn).toHaveBeenLastCalledWith(
      id.store,
      'EBAY_US',
      '7001',
      {
        decision: 'OFFER_PARTIAL_REFUND',
        partialRefundAmount: { value: 20, currency: 'USD' },
      },
    );
    await answer({ action: 'approve' });
    expect((await log('return:7001')).map((l) => l.action)).toEqual(
      expect.arrayContaining([
        'refund_return',
        'partial_refund',
        'approve_return',
      ]),
    );
  });

  it('accepts a cancellation and frees the stock', async () => {
    mayRefund = false;
    const approve = () =>
      returns.answer(user, id.store, 'cancellation', '5001', {
        ...scope,
        action: 'approve',
      });
    await expect(approve()).rejects.toThrow(/not allowed/);
    mayRefund = true;
    await approve();
    expect(await row(4)).toMatchObject({
      status: 'cancelled',
      channel_status: 'cancelled',
    });
    await expect(approve()).rejects.toThrow(/no longer allows/);
  });

  it('answers an "item not received" request with tracking', async () => {
    const answer = (dto: Omit<AnswerReturnDto, 'organizationId'>) =>
      returns.answer(user, id.store, 'not_received', '6001', {
        ...scope,
        ...dto,
      });
    await expect(answer({ action: 'tracking' })).rejects.toThrow(/carrier/);
    await answer({
      action: 'tracking',
      carrier: 'UPS',
      trackingNumber: '1Z 9',
    });
    expect(postOrder.inquiryTracking).toHaveBeenCalledWith(
      id.store,
      'EBAY_US',
      '6001',
      expect.objectContaining({ carrier: 'UPS', trackingNumber: '1Z9' }),
    );
    await expect(answer({ action: 'refund' })).rejects.toThrow(
      /could not carry out/,
    );
    expect((await log('not_received:6001')).at(-1)?.status).toBe('failed');
  });

  it("shows the buyer's photos", async () => {
    const { photos } = await returns.photos(user, org, id.store, '7001');
    expect(photos).toEqual([
      {
        id: '1',
        by: 'BUYER',
        image: 'data:image/jpeg;base64,QUJD',
        url: 'https://i.ebayimg.com/x.jpg',
      },
    ]);
  });
});
