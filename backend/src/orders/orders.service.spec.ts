/* ─── Phase 0: Orders Service Regression Tests ─────────────
 *  Baseline tests BEFORE multi-store changes.
 *  Ensures import, query, state transitions still work.
 * ────────────────────────────────────────────────────────── */

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OrdersService, orderInScope } from './orders.service';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';

const mockOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    id: 'order-1',
    channel: 'ebay',
    connectionId: 'conn-1',
    externalOrderId: 'EXT-001',
    status: 'pending',
    buyerEmail: 'buyer@test.com',
    buyerName: 'Test Buyer',
    subtotal: '100.00',
    shippingCost: '10.00',
    taxAmount: '5.00',
    totalAmount: '115.00',
    currency: 'USD',
    marketplaceFee: '11.50',
    refundAmount: '0',
    orderedAt: new Date('2026-01-15'),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }) as Order;

describe('OrdersService (regression)', () => {
  let service: OrdersService;
  let orderRepo: Record<string, jest.Mock>;
  let itemRepo: Record<string, jest.Mock>;
  let events: { emit: jest.Mock };

  beforeEach(async () => {
    events = { emit: jest.fn() };
    orderRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      findOneBy: jest.fn(),
      create: jest.fn((d) => ({ ...d })),
      save: jest.fn((o) => Promise.resolve({ id: 'order-new', ...o })),
      // importOrder writes the order and its lines inside one transaction.
      manager: {
        transaction: jest.fn((cb: (em: unknown) => Promise<unknown>) =>
          cb({
            getRepository: (e: unknown) => (e === Order ? orderRepo : itemRepo),
          }),
        ),
      } as never,
      createQueryBuilder: jest.fn(() => ({
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
        getRawMany: jest.fn().mockResolvedValue([]),
      })),
    };

    itemRepo = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((d) => ({ ...d })),
      save: jest.fn((o) => Promise.resolve({ id: 'item-new', ...o })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        { provide: getRepositoryToken(Order), useValue: orderRepo },
        { provide: getRepositoryToken(OrderItem), useValue: itemRepo },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();

    service = module.get(OrdersService);
  });

  /* ─── findAll ─── */

  it('findAll returns paginated result with default params', async () => {
    const result = await service.findAll({});
    expect(result).toEqual({ orders: [], total: 0 });
  });

  it('findAll applies status filter', async () => {
    await service.findAll({ status: 'shipped' });
    const qb = orderRepo.createQueryBuilder();
    expect(orderRepo.createQueryBuilder).toHaveBeenCalled();
  });

  /* ─── findOne ─── */

  it('findOne returns order + items', async () => {
    const order = mockOrder();
    orderRepo.findOne.mockResolvedValue(order);
    itemRepo.find.mockResolvedValue([
      { id: 'item-1', orderId: 'order-1', title: 'Part' },
    ]);
    const result = await service.findOne('order-1');
    expect(result.order.id).toBe('order-1');
    expect(result.items).toHaveLength(1);
  });

  /* ─── Store scope ─── */

  it('findAll limits a scoped user to their stores', async () => {
    await service.findAll({}, { storeIds: ['s1'] });
    const qb = orderRepo.createQueryBuilder.mock.results[0].value;
    expect(qb.andWhere).toHaveBeenCalledWith(
      'o.store_id IN (:...scopeStoreIds)',
      { scopeStoreIds: ['s1'] },
    );
  });

  it('findAll and getStats match nothing for a user with no stores', async () => {
    await service.findAll({}, { storeIds: [] });
    await service.getStats({ storeIds: [] });
    for (const r of orderRepo.createQueryBuilder.mock.results) {
      expect(r.value.andWhere).toHaveBeenCalledWith('1 = 0');
    }
  });

  it('findAll adds no store filter for users with every store', async () => {
    await service.findAll({}, { storeIds: undefined });
    const qb = orderRepo.createQueryBuilder.mock.results[0].value;
    expect(qb.andWhere).not.toHaveBeenCalled();
  });

  it('findOne hides orders outside the scope as not found', async () => {
    orderRepo.findOne.mockResolvedValue(mockOrder({ storeId: 's2' }));
    await expect(
      service.findOne('order-1', { storeIds: ['s1'] }),
    ).rejects.toThrow('not found');
    orderRepo.findOne.mockResolvedValue(mockOrder({ storeId: null }));
    await expect(
      service.findOne('order-1', { storeIds: ['s1'] }),
    ).rejects.toThrow('not found');
  });

  it('orderInScope allows everything without a store list', () => {
    expect(orderInScope({ storeId: null })).toBe(true);
    expect(orderInScope({ storeId: 's1' }, { storeIds: ['s1'] })).toBe(true);
    expect(orderInScope({ storeId: null }, { storeIds: ['s1'] })).toBe(false);
  });

  it('findOne throws for missing order', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    await expect(service.findOne('nope')).rejects.toThrow('not found');
  });

  /* ─── Status transitions ─── */

  it('transitions pending → confirmed', async () => {
    const order = mockOrder({ status: 'pending' });
    orderRepo.findOneBy.mockResolvedValue(order);
    orderRepo.save.mockResolvedValue({ ...order, status: 'confirmed' });
    const result = await service.transitionStatus('order-1', 'confirmed');
    expect(result.status).toBe('confirmed');
  });

  it('rejects invalid transition', async () => {
    const order = mockOrder({ status: 'delivered' });
    orderRepo.findOneBy.mockResolvedValue(order);
    await expect(
      service.transitionStatus('order-1', 'pending'),
    ).rejects.toThrow();
  });

  /* ─── Import idempotency ─── */

  it('importOrder skips duplicate', async () => {
    orderRepo.findOne.mockResolvedValue(mockOrder());
    const result = await service.importOrder({
      channel: 'ebay',
      externalOrderId: 'EXT-001',
      financials: { subtotal: '100', total: '115' },
      items: [{ title: 'Part', quantity: 1, unitPrice: '100' }],
    });
    expect(result.id).toBe('order-1');
    expect(orderRepo.create).not.toHaveBeenCalled();
  });

  it('importOrder creates new order with items', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    const result = await service.importOrder({
      channel: 'shopify',
      externalOrderId: 'SHOP-001',
      financials: { subtotal: '50', total: '60' },
      items: [{ title: 'Part A', quantity: 2, unitPrice: '25' }],
    });
    expect(orderRepo.create).toHaveBeenCalled();
    expect(itemRepo.save).toHaveBeenCalledTimes(1);
    // Stock allocation (StockModule) listens for this on every new order.
    expect(events.emit).toHaveBeenCalledWith(
      'order.new',
      expect.objectContaining({ orderId: result.id, channel: 'shopify' }),
    );
  });

  it('importOrder saves a past order without starting stock allocation or sale sync', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    await service.importOrder({
      channel: 'ebay',
      externalOrderId: 'EB-OLD',
      financials: { subtotal: '50', total: '60' },
      items: [{ title: 'Part A', quantity: 1, unitPrice: '50' }],
      historical: true,
    });
    expect(orderRepo.create).toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalledWith(
      'order.new',
      expect.anything(),
    );
  });

  it('importOrder saves the order and its lines in one transaction, with the eBay item number', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    await service.importOrder({
      channel: 'ebay',
      externalOrderId: 'EBAY-9',
      financials: { subtotal: '40', total: '40' },
      items: [
        {
          externalItemId: 'LI-1',
          externalListingId: '316000000001',
          sku: 'SKU-1',
          title: 'A',
          quantity: 1,
          unitPrice: '15',
        },
        {
          externalItemId: 'LI-2',
          externalListingId: '316000000002',
          title: 'B',
          quantity: 1,
          unitPrice: '25',
        },
      ],
    });
    const { transaction } = orderRepo.manager as unknown as {
      transaction: jest.Mock;
    };
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(itemRepo.save).toHaveBeenCalledTimes(1);
    const [[savedLines]] = itemRepo.save.mock.calls as unknown[][];
    expect(savedLines).toEqual([
      expect.objectContaining({
        orderId: 'order-new',
        externalItemId: 'LI-1',
        externalListingId: '316000000001',
        totalPrice: '15.00',
      }),
      expect.objectContaining({
        orderId: 'order-new',
        externalItemId: 'LI-2',
        externalListingId: '316000000002',
        sku: null,
      }),
    ]);
  });

  it('importOrder does not emit order.new when saving the lines fails', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    itemRepo.save.mockRejectedValueOnce(new Error('value too long'));
    await expect(
      service.importOrder({
        channel: 'ebay',
        externalOrderId: 'EBAY-10',
        financials: { subtotal: '10', total: '10' },
        items: [{ title: 'A', quantity: 1, unitPrice: '10' }],
      }),
    ).rejects.toThrow('value too long');
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('importOrder does not emit order.new for a duplicate', async () => {
    orderRepo.findOne.mockResolvedValue(mockOrder());
    await service.importOrder({
      channel: 'ebay',
      externalOrderId: 'EXT-001',
      financials: { subtotal: '50', total: '60' },
      items: [],
    });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('emits order.cancelled when an order is cancelled', async () => {
    const order = mockOrder({ status: 'pending' });
    orderRepo.findOneBy.mockResolvedValue(order);
    orderRepo.save.mockImplementation((o) => Promise.resolve(o));
    await service.transitionStatus('order-1', 'cancelled', 'buyer asked');
    expect(events.emit).toHaveBeenCalledWith('order.cancelled', {
      orderId: 'order-1',
      channel: 'ebay',
      reason: 'buyer asked',
    });
  });

  /* ─── Shipping ─── */

  it('updateShipping auto-transitions processing to shipped', async () => {
    const order = mockOrder({ status: 'processing' });
    orderRepo.findOneBy.mockResolvedValue(order);
    orderRepo.save.mockImplementation((o) => Promise.resolve(o));
    const result = await service.updateShipping('order-1', {
      trackingNumber: 'TRACK123',
    });
    expect(result.status).toBe('shipped');
    expect(result.trackingNumber).toBe('TRACK123');
  });

  /* ─── Refund ─── */

  it('processRefund rejects amount > total', async () => {
    const order = mockOrder({
      status: 'refund_requested',
      totalAmount: '100.00',
    });
    orderRepo.findOneBy.mockResolvedValue(order);
    await expect(
      service.processRefund('order-1', { amount: '200.00' }),
    ).rejects.toThrow('exceeds');
  });

  /* ─── Multi-Store: findAll storeId filter ─── */

  it('findAll applies storeId filter when provided', async () => {
    const mockQb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      getManyAndCount: jest
        .fn()
        .mockResolvedValue([[mockOrder({ storeId: 'store-1' })], 1]),
    };
    orderRepo.createQueryBuilder.mockReturnValue(mockQb);

    const result = await service.findAll({ storeId: 'store-1' });
    expect(result.total).toBe(1);
    expect(mockQb.andWhere).toHaveBeenCalledWith('o.store_id = :storeId', {
      storeId: 'store-1',
    });
  });

  it('findAll omits storeId filter when not provided', async () => {
    const mockQb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    orderRepo.createQueryBuilder.mockReturnValue(mockQb);

    await service.findAll({});
    // andWhere should NOT be called with storeId
    const storeIdCalls = mockQb.andWhere.mock.calls.filter(
      (call: any[]) =>
        typeof call[0] === 'string' && call[0].includes('store_id'),
    );
    expect(storeIdCalls).toHaveLength(0);
  });

  /* ─── Multi-Store: importOrder with storeId ─── */

  it('importOrder sets storeId on new order', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    orderRepo.create.mockImplementation((d) => ({ id: 'order-new', ...d }));
    orderRepo.save.mockImplementation((o) => Promise.resolve(o));

    const result = await service.importOrder({
      channel: 'ebay',
      storeId: 'store-42',
      externalOrderId: 'EXT-STORE-001',
      financials: { subtotal: '100', total: '115' },
      items: [{ title: 'Part', quantity: 1, unitPrice: '100' }],
    });
    expect(orderRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ storeId: 'store-42' }),
    );
  });

  it('importOrder defaults storeId to null when not provided', async () => {
    orderRepo.findOne.mockResolvedValue(null);
    orderRepo.create.mockImplementation((d) => ({ id: 'order-new', ...d }));
    orderRepo.save.mockImplementation((o) => Promise.resolve(o));

    await service.importOrder({
      channel: 'shopify',
      externalOrderId: 'EXT-NO-STORE',
      financials: { subtotal: '50', total: '60' },
      items: [{ title: 'Part B', quantity: 1, unitPrice: '50' }],
    });
    expect(orderRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ storeId: null }),
    );
  });

  it('requires the signed lifecycle contract for MotoArk status, shipment and refund changes', async () => {
    orderRepo.findOneBy.mockResolvedValue(
      mockOrder({ channel: 'motoark', status: 'processing' }),
    );
    await expect(
      service.transitionStatus('order-1', 'cancelled'),
    ).rejects.toThrow('MotoArk order-events');
    await expect(
      service.updateShipping('order-1', { trackingNumber: 'TRACK' }),
    ).rejects.toThrow('MotoArk order-events');
    await expect(
      service.processRefund('order-1', { amount: '1.00' }),
    ).rejects.toThrow('MotoArk order-events');
    expect(orderRepo.save).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });
});
