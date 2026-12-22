/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- mocks and supertest bodies */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Store } from '../../channels/entities/store.entity';
import { CrossStoreSaleSyncService } from '../../orders/cross-store-sale-sync.service';
import { Order } from '../../orders/entities/order.entity';
import { OrdersService } from '../../orders/orders.service';
import { PartsbazarOrdersController } from './partsbazar-orders.controller';
import { PartsbazarOrdersGuard } from './partsbazar-orders.guard';
import { PartsbazarOrdersService } from './partsbazar-orders.service';

const KEY = 'k'.repeat(40);
/** The body PartsBazar360 sends for a cash-on-delivery order in the UAE. */
const body = {
  orderId: 'so-1',
  orderNumber: '1110',
  sellerId: 'seller-1',
  paymentMethod: 'cod',
  paidAt: '2026-12-22T08:00:00.000Z',
  currency: 'AED',
  shipTo: { fullName: 'Jane Buyer', city: 'Dubai', countryCode: 'AE' },
  items: [
    {
      lineItemId: 'i1',
      sku: ' A1 ',
      quantity: 1,
      unitPrice: 120.5,
      title: 'Bumper',
    },
    { lineItemId: 'i2', quantity: 1, unitPrice: 5 },
  ],
  totals: { items: 125.5, shipping: 15, tax: 0, total: 140.5 },
};

describe('PartsBazar360 orders API', () => {
  let app: INestApplication<App>;
  let saved: Record<string, unknown> | null;
  let key: string | undefined;
  const orders = { findOne: jest.fn(async () => saved) };
  const stores = {
    findOne: jest.fn(async () => ({ id: 'store-1', connectionId: 'conn-1' })),
  };
  const ordersService = {
    importOrder: jest.fn(
      async () => (saved = { id: 'o-1', status: 'pending' }),
    ),
    transitionStatus: jest.fn(async () => undefined),
  };
  const sync = { enabled: jest.fn(async () => true), enqueue: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    sync.enqueue.mockResolvedValue(undefined);
    saved = null;
    key = KEY;
    const module = await Test.createTestingModule({
      controllers: [PartsbazarOrdersController],
      providers: [
        PartsbazarOrdersService,
        PartsbazarOrdersGuard,
        { provide: ConfigService, useValue: { get: () => key } },
        { provide: getRepositoryToken(Order), useValue: orders },
        { provide: getRepositoryToken(Store), useValue: stores },
        { provide: OrdersService, useValue: ordersService },
        { provide: CrossStoreSaleSyncService, useValue: sync },
      ],
    }).compile();
    app = module.createNestApplication();
    // Same options as main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  afterEach(() => app.close());

  const post = (path = '', data: object = body, apiKey = KEY) =>
    request(app.getHttpServer())
      .post(`/partsbazar/orders${path}`)
      .set('x-api-key', apiKey)
      .send(data);

  it('saves the order and queues the eBay ending', async () => {
    const res = await post().expect(201);
    expect(res.body).toEqual({
      success: true,
      data: { internalId: 'o-1', idempotent: false },
    });
    expect(ordersService.importOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'partsbazar360',
        storeId: 'store-1',
        externalOrderId: 'so-1',
        financials: expect.objectContaining({
          total: '140.50',
          currency: 'AED',
        }),
        items: [
          {
            externalItemId: 'i1',
            sku: 'A1',
            title: 'Bumper',
            quantity: 1,
            unitPrice: '120.50',
          },
          {
            externalItemId: 'i2',
            sku: undefined,
            title: 'PartsBazar360 item',
            quantity: 1,
            unitPrice: '5.00',
          },
        ],
      }),
    );
    expect(sync.enqueue).toHaveBeenCalledWith('o-1', 0);
  });

  it('answers a repeat with 200 and queues again without a second order', async () => {
    saved = { id: 'o-1', status: 'pending' };
    const res = await post().expect(200);
    expect(res.body.data).toEqual({ internalId: 'o-1', idempotent: true });
    expect(ordersService.importOrder).not.toHaveBeenCalled();
    expect(sync.enqueue).toHaveBeenCalledTimes(1);
  });

  it('fails the request when the ending cannot be queued, so it is sent again', async () => {
    sync.enqueue.mockRejectedValueOnce(new Error('redis down'));
    await post().expect(500);
    await post().expect(200);
    expect(sync.enqueue).toHaveBeenCalledTimes(2);
  });

  it('returns the other order when two sends race', async () => {
    ordersService.importOrder.mockImplementationOnce(async () => {
      saved = { id: 'o-1', status: 'pending' };
      throw Object.assign(new Error('duplicate'), { code: '23505' });
    });
    const res = await post().expect(201);
    expect(res.body.data.internalId).toBe('o-1');
  });

  it('refuses a wrong key, and everything while no long key is set', async () => {
    await post('', body, 'wrong').expect(401);
    key = undefined;
    await post('', body, '').expect(401);
    key = 'short';
    await post('', body, 'short').expect(401);
    expect(ordersService.importOrder).not.toHaveBeenCalled();
  });

  it('refuses a body without items', async () => {
    await post('', { ...body, items: [] }).expect(400);
  });

  it('cancels, repeats harmlessly, and refuses a shipped order', async () => {
    await post('/so-1/cancel', {}).expect(404);
    saved = { id: 'o-1', status: 'pending' };
    await post('/so-1/cancel', {}).expect(200);
    expect(ordersService.transitionStatus).toHaveBeenCalledWith(
      'o-1',
      'cancelled',
      'Cancelled on PartsBazar360',
    );
    saved = { id: 'o-1', status: 'cancelled' };
    await post('/so-1/cancel', {}).expect(200);
    expect(ordersService.transitionStatus).toHaveBeenCalledTimes(1);
    saved = { id: 'o-1', status: 'shipped' };
    await post('/so-1/cancel', {}).expect(409);
  });
});
