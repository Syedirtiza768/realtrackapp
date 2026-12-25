import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { StoreBuyersService } from './store-buyers.service.js';
import { StoreMarketingService } from './store-marketing.service.js';
import { storeVertical, StoreWorkspaceAccess } from './store-vertical.scope.js';
import { StoreWorkspaceController } from './store-workspace.controller.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const user = { id: 'u1' } as never;
const store = {
  storeId: STORE,
  storeName: 'Test store',
  marketplaceId: 'EBAY_US',
  currency: 'USD',
  accountId: 'a1',
  connected: true,
};

/** Runs the work like StoreOrderActionsService.run, and remembers what was logged. */
function actionsStub() {
  const logged: Array<{ subject: string; action: string; payload: object }> =
    [];
  return {
    logged,
    store: jest.fn(() => Promise.resolve(store)),
    run: jest.fn(
      async (
        _u: unknown,
        _o: string,
        _s: string,
        what: { subject: string; action: string; payload: object },
        work: () => Promise<string>,
      ) => {
        logged.push(what);
        return { result: await work() };
      },
    ),
  };
}

const ok = (inner = '') => `<R><Ack>Success</Ack>${inner}</R>`;

describe('StoreBuyersService', () => {
  const call = jest.fn();
  const capacity = jest.fn();
  const query = jest.fn();
  let actions: ReturnType<typeof actionsStub>;
  let service: StoreBuyersService;

  beforeEach(() => {
    jest.clearAllMocks();
    call.mockReset().mockResolvedValue(ok());
    capacity
      .mockReset()
      .mockResolvedValue({ remaining: 4000, limit: 5000, reset: new Date() });
    query.mockReset().mockResolvedValue([]);
    actions = actionsStub();
    service = new StoreBuyersService(
      { query } as never,
      actions as never,
      { call } as never,
      { getPublishCapacity: capacity } as never,
    );
  });

  it('reads a list from eBay once and shows the copy for two minutes', async () => {
    const q = { organizationId: ORG };
    const first = await service.offers(user, STORE, q);
    const second = await service.offers(user, STORE, q);
    expect(call).toHaveBeenCalledTimes(1);
    expect(second.readAt).toBe(first.readAt);
    await service.offers(user, STORE, { ...q, refresh: 'yes' });
    expect(call).toHaveBeenCalledTimes(2);
    // Each read still checks that the user may open the store.
    expect(actions.store).toHaveBeenCalledTimes(3);
    expect(actions.store).toHaveBeenCalledWith(user, ORG, STORE, 'view');
  });

  it('stops reading lists when few Trading calls are left, but still answers buyers', async () => {
    capacity.mockResolvedValue({
      remaining: 120,
      limit: 5000,
      reset: new Date('2026-12-26T08:00:00Z'),
    });
    await expect(
      service.questions(user, STORE, { organizationId: ORG }),
    ).rejects.toThrow('Too few eBay calls are left for today');
    expect(call).not.toHaveBeenCalled();
    await expect(
      service.answerQuestion(user, STORE, {
        organizationId: ORG,
        messageId: '6600000000001',
        buyer: 'buyer_one',
        body: 'Yes, 19 inches.',
      }),
    ).resolves.toEqual({ result: 'Answer sent to the buyer' });
  });

  it('goes on when the allowance itself cannot be read', async () => {
    capacity.mockRejectedValue(new Error('analytics down'));
    await expect(
      service.feedback(user, STORE, { organizationId: ORG }),
    ).resolves.toMatchObject({ items: [], page: 1 });
  });

  it("gives eBay's words when it refuses a read, and tries again next time", async () => {
    call.mockResolvedValueOnce(
      '<R><Ack>Failure</Ack><Errors><LongMessage>Invalid date range.</LongMessage><SeverityCode>Error</SeverityCode></Errors></R>',
    );
    await expect(
      service.questions(user, STORE, { organizationId: ORG }),
    ).rejects.toThrow('Invalid date range.');
    await expect(
      service.questions(user, STORE, { organizationId: ORG }),
    ).resolves.toMatchObject({ items: [] });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('never reports a network failure as a server error', async () => {
    call.mockRejectedValue(new Error('socket hang up'));
    await expect(
      service.inbox(user, STORE, { organizationId: ORG }),
    ).rejects.toThrow(BadRequestException);
  });

  it('answers a question on eBay, logs it and forgets the old list', async () => {
    await service.questions(user, STORE, { organizationId: ORG });
    await service.answerQuestion(user, STORE, {
      organizationId: ORG,
      messageId: '6600000000001',
      buyer: 'buyer_one',
      itemId: '110000000001',
      body: '  Yes <b>19</b> inches  ',
    });
    expect(actions.store).toHaveBeenLastCalledWith(user, ORG, STORE, 'operate');
    const [, name, body] = call.mock.calls[1] as string[];
    expect(name).toBe('AddMemberMessageRTQ');
    expect(body).toContain('<Body>Yes &lt;b&gt;19&lt;/b&gt; inches</Body>');
    expect(actions.logged[0]).toMatchObject({
      subject: 'question:6600000000001',
      action: 'answer_question',
    });
    await service.questions(user, STORE, { organizationId: ORG });
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('writes only to a buyer of one of the store’s own orders', async () => {
    const dto = {
      organizationId: ORG,
      itemId: '110000000001',
      buyer: 'stranger',
      subject: 'Hello',
      body: 'Your parcel is on its way',
    };
    await expect(service.messageBuyer(user, STORE, dto)).rejects.toThrow(
      'A message can only go to the buyer of an order',
    );
    expect(call).not.toHaveBeenCalled();
    query.mockResolvedValue([{ id: 'order-1' }]);
    await expect(service.messageBuyer(user, STORE, dto)).resolves.toEqual({
      result: 'Message sent to the buyer',
    });
    expect(query.mock.calls[1][1]).toEqual([STORE, 'stranger', '110000000001']);
    expect((call.mock.calls[0] as string[])[1]).toBe(
      'AddMemberMessageAAQToPartner',
    );
  });

  it('refuses a counter-offer that is not above the buyer’s offer', async () => {
    const base = {
      organizationId: ORG,
      itemId: '110000000009',
      offerId: '9001',
      offered: 30,
    };
    await expect(
      service.answerOffer(user, STORE, { ...base, action: 'counter' }),
    ).rejects.toThrow('Give the price of the counter-offer');
    await expect(
      service.answerOffer(user, STORE, {
        ...base,
        action: 'counter',
        price: 30,
      }),
    ).rejects.toThrow('has to be above what the buyer offered');
    expect(call).not.toHaveBeenCalled();
    await service.answerOffer(user, STORE, {
      ...base,
      action: 'counter',
      price: 38,
    });
    expect((call.mock.calls[0] as string[])[2]).toContain(
      '<CounterOfferPrice currencyID="USD">38.00</CounterOfferPrice>',
    );
    expect(actions.logged[0]).toMatchObject({
      subject: 'offer:9001',
      action: 'counter_offer',
    });
  });

  it('reports an offer eBay refused inside a successful answer', async () => {
    call.mockResolvedValue(
      ok(
        '<RespondToBestOffer><BestOffer><BestOfferID>9001</BestOfferID><CallStatus>Failure</CallStatus><LongMessage>The offer has expired.</LongMessage></BestOffer></RespondToBestOffer>',
      ),
    );
    await expect(
      service.answerOffer(user, STORE, {
        organizationId: ORG,
        itemId: '110000000009',
        offerId: '9001',
        offered: 30,
        action: 'accept',
      }),
    ).rejects.toThrow('The offer has expired.');
  });

  it('leaves feedback one sale at a time and goes on after a refusal', async () => {
    call
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(
        '<R><Ack>Failure</Ack><Errors><LongMessage>Feedback already left.</LongMessage></Errors></R>',
      )
      .mockResolvedValueOnce(ok());
    const out = await service.leaveFeedback(user, STORE, {
      organizationId: ORG,
      text: 'Great buyer, thank you!',
      sales: [
        { itemId: '3771', buyer: 'a', transactionId: '11' },
        { itemId: '3772', buyer: 'b', transactionId: '12' },
        { itemId: '3773', buyer: 'c', orderLineItemId: '3773-13' },
      ],
    });
    expect(out.left).toBe(2);
    expect(out.refused).toBe(1);
    expect(out.results[1]).toMatchObject({
      itemId: '3772',
      ok: false,
      result: 'Feedback already left.',
    });
    expect(call).toHaveBeenCalledTimes(3);
  });
});

describe('StoreMarketingService', () => {
  const ebay = {
    promotions: jest.fn(),
    promotionSummary: jest.fn(),
    markdownSale: jest.fn(),
    createMarkdownSale: jest.fn(),
    updateMarkdownSale: jest.fn(),
    deleteMarkdownSale: jest.fn(),
    itemPromotion: jest.fn(),
    createItemPromotion: jest.fn(),
    updateItemPromotion: jest.fn(),
    deleteItemPromotion: jest.fn(),
    adCampaigns: jest.fn(),
    createAdCampaign: jest.fn(),
    addAds: jest.fn(),
    offerEligible: jest.fn(),
    sendOfferToWatchers: jest.fn(),
    payouts: jest.fn(),
    funds: jest.fn(),
    sellingLimit: jest.fn(),
  };
  const query = jest.fn();
  let actions: ReturnType<typeof actionsStub>;
  let service: StoreMarketingService;
  /** The store's own listings, as the synced copy knows them. */
  const underFloor: string[] = [];
  /** Listings a whole-store discount would take under the floor, and a banner photo. */
  let floorInStore = 0;
  let photo: string | null = 'https://i.ebayimg.com/images/g/x/s-l1600.jpg';
  const own = (...ids: string[]) =>
    query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('count(*)::int AS n')
          ? [{ n: floorInStore }]
          : sql.includes('AS url')
            ? photo
              ? [{ url: photo }]
              : []
            : sql.includes('_sellerpundit')
              ? underFloor.map((itemId) => ({ itemId }))
              : ids.map((itemId) => ({
                  itemId,
                  title: `Listing ${itemId}`,
                  price: '20.00',
                })),
      ),
    );
  const inDays = (n: number) =>
    new Date(Date.now() + n * 86400_000).toISOString();

  beforeEach(() => {
    jest.clearAllMocks();
    Object.values(ebay).forEach((m) => m.mockReset());
    query.mockReset().mockResolvedValue([]);
    underFloor.length = 0;
    floorInStore = 0;
    photo = 'https://i.ebayimg.com/images/g/x/s-l1600.jpg';
    actions = actionsStub();
    service = new StoreMarketingService(
      { query } as never,
      actions as never,
      ebay as never,
    );
  });

  it('lists promotions even when the sales report is not available', async () => {
    ebay.promotions.mockResolvedValue({
      total: 2,
      promotions: [
        {
          promotionId: '1@EBAY_US',
          name: 'Winter',
          promotionType: 'MARKDOWN_SALE',
          promotionStatus: 'RUNNING',
        },
        {
          promotionId: '2@EBAY_US',
          name: 'Buy 2',
          promotionType: 'VOLUME_DISCOUNT',
          promotionStatus: 'RUNNING',
        },
      ],
    });
    ebay.promotionSummary.mockRejectedValue(new Error('no report'));
    const out = await service.promotions(user, STORE, { organizationId: ORG });
    expect(out.summary).toBeNull();
    expect(out.items).toEqual([
      expect.objectContaining({
        id: '1@EBAY_US',
        isSale: true,
        canEnd: true,
        canPause: false,
      }),
      expect.objectContaining({
        id: '2@EBAY_US',
        isSale: false,
        canEnd: true,
        canPause: true,
      }),
    ]);
  });

  it('turns a refused login into advice to reconnect', async () => {
    ebay.promotionSummary.mockResolvedValue({});
    ebay.promotions.mockRejectedValue(
      Object.assign(new Error('403'), {
        isAxiosError: true,
        response: { status: 403, data: {} },
      }),
    );
    await expect(
      service.promotions(user, STORE, { organizationId: ORG }),
    ).rejects.toThrow('Reconnect the store');
  });

  it('asks twice for a large discount or a sale on the whole store', async () => {
    const base = {
      organizationId: ORG,
      name: 'Winter sale',
      endDate: inDays(7),
    };
    own('3771');
    await expect(
      service.createSale(user, STORE, {
        ...base,
        percentOff: 40,
        itemIds: ['3771'],
      }),
    ).rejects.toThrow('40% is a large discount');
    await expect(
      service.createSale(user, STORE, {
        ...base,
        percentOff: 10,
        wholeStore: true,
      }),
    ).rejects.toThrow('every listing of the store');
    await expect(
      service.createSale(user, STORE, { ...base, percentOff: 10 }),
    ).rejects.toThrow('Choose the listings for the sale');
    await expect(
      service.createSale(user, STORE, {
        ...base,
        percentOff: 10,
        wholeStore: true,
        itemIds: ['3771'],
        confirmLarge: true,
      }),
    ).rejects.toThrow('not both');
    expect(ebay.createMarkdownSale).not.toHaveBeenCalled();
  });

  it('puts only the store’s own listings on sale', async () => {
    own('3771');
    await expect(
      service.createSale(user, STORE, {
        organizationId: ORG,
        name: 'Winter sale',
        percentOff: 10,
        endDate: inDays(7),
        itemIds: ['3771', '9999'],
      }),
    ).rejects.toThrow("Listing 9999 is not among this store's listings");
    expect(ebay.createMarkdownSale).not.toHaveBeenCalled();
  });

  it('never lets a sale or an offer take a fashion listing under its MergeKart price', async () => {
    own('3771', '3772');
    underFloor.push('3772');
    ebay.createMarkdownSale.mockResolvedValue('1217@EBAY_US');
    const out = await service.createSale(user, STORE, {
      organizationId: ORG,
      name: 'Winter sale',
      percentOff: 15,
      endDate: inDays(7),
      itemIds: ['3771', '3772'],
    });
    expect(out.leftOut).toEqual(['3772']);
    expect(out.result).toBe(
      'Sale created on eBay (1217@EBAY_US): 15% off 1 listing. 1 left out: the discount would take it under the MergeKart price',
    );
    expect(
      ebay.createMarkdownSale.mock.calls[0][2].selectedInventoryDiscounts[0]
        .inventoryCriterion.listingIds,
    ).toEqual(['3771']);
    // The floor is asked for the discount that is about to be sent.
    const floorCall = query.mock.calls.find(([sql]) =>
      String(sql).includes('_sellerpundit'),
    );
    expect(floorCall?.[1]).toEqual([STORE, ['3771', '3772'], 15]);

    underFloor.push('3771');
    await expect(
      service.createSale(user, STORE, {
        organizationId: ORG,
        name: 'Winter sale',
        percentOff: 15,
        endDate: inDays(7),
        itemIds: ['3771', '3772'],
      }),
    ).rejects.toThrow(
      'would take every chosen listing under its MergeKart price',
    );

    ebay.sendOfferToWatchers.mockResolvedValue({ offers: [{ offerId: 'o1' }] });
    underFloor.length = 0;
    underFloor.push('3772');
    const offers = await service.offerToWatchers(user, STORE, {
      organizationId: ORG,
      itemIds: ['3771', '3772'],
      percentOff: 10,
    });
    expect(offers.sent).toBe(1);
    expect(offers.results[1]).toEqual({
      itemId: '3772',
      ok: false,
      result: 'Not sent: 10% off would take it under its MergeKart price.',
    });
    expect(ebay.sendOfferToWatchers).toHaveBeenCalledTimes(1);
  });

  it('checks the dates of a sale', async () => {
    own('3771');
    const base = {
      organizationId: ORG,
      name: 'Winter sale',
      percentOff: 10,
      itemIds: ['3771'],
    };
    await expect(
      service.createSale(user, STORE, {
        ...base,
        endDate: new Date(Date.now() + 600_000).toISOString(),
      }),
    ).rejects.toThrow('at least an hour');
    await expect(
      service.createSale(user, STORE, { ...base, endDate: inDays(60) }),
    ).rejects.toThrow('45 days at most');
  });

  it('creates a scheduled sale for the chosen listings on the right site', async () => {
    own('3771', '3772');
    ebay.createMarkdownSale.mockResolvedValue('1217@EBAY_US');
    const out = await service.createSale(user, STORE, {
      organizationId: ORG,
      name: '  Winter sale ',
      percentOff: 15,
      endDate: inDays(7),
      itemIds: ['3771', '3772', '3771'],
    });
    expect(out).toEqual({
      id: '1217@EBAY_US',
      leftOut: [],
      result: 'Sale created on eBay (1217@EBAY_US): 15% off 2 listings',
    });
    const [, site, sale] = ebay.createMarkdownSale.mock.calls[0];
    expect(site).toBe('EBAY_US');
    expect(sale).toMatchObject({
      name: 'Winter sale',
      marketplaceId: 'EBAY_US',
      promotionStatus: 'SCHEDULED',
      autoSelectFutureInventory: false,
      selectedInventoryDiscounts: [
        {
          discountBenefit: { percentageOffItem: '15' },
          inventoryCriterion: {
            inventoryCriterionType: 'INVENTORY_BY_VALUE',
            listingIds: ['3771', '3772'],
          },
        },
      ],
    });
    expect(new Date(sale.startDate).getTime()).toBeGreaterThan(Date.now());
    expect(actions.logged[0]).toMatchObject({ action: 'create_sale' });
  });

  it('ends a running sale by moving its end, and removes one that has not started', async () => {
    const running = {
      name: 'Winter',
      promotionStatus: 'RUNNING',
      startDate: '2026-12-16T00:00:00Z',
      endDate: '2027-01-01T00:00:00Z',
      marketplaceId: 'EBAY_US',
      selectedInventoryDiscounts: [],
    };
    ebay.markdownSale.mockResolvedValue(running);
    await expect(
      service.endSale(user, ORG, STORE, '1@EBAY_US'),
    ).resolves.toEqual({
      result: 'The sale ends within minutes; eBay then puts the prices back',
    });
    expect(ebay.deleteMarkdownSale).not.toHaveBeenCalled();
    const sent = ebay.updateMarkdownSale.mock.calls[0][3];
    expect(sent.name).toBe('Winter');
    expect(new Date(sent.endDate).getTime()).toBeLessThan(
      Date.now() + 10 * 60_000,
    );

    ebay.markdownSale.mockResolvedValue({
      ...running,
      promotionStatus: 'SCHEDULED',
    });
    await service.endSale(user, ORG, STORE, '2@EBAY_US');
    expect(ebay.deleteMarkdownSale).toHaveBeenCalledWith(
      STORE,
      'EBAY_US',
      '2@EBAY_US',
    );

    ebay.markdownSale.mockResolvedValue({
      ...running,
      promotionStatus: 'ENDED',
    });
    await expect(
      service.endSale(user, ORG, STORE, '3@EBAY_US'),
    ).resolves.toEqual({
      result: 'The sale had already ended',
    });
    expect(ebay.updateMarkdownSale).toHaveBeenCalledTimes(1);
  });

  it('builds volume pricing the way eBay stores it', async () => {
    own('3771', '3772');
    ebay.createItemPromotion.mockResolvedValue('1600@EBAY_US');
    const base = {
      organizationId: ORG,
      kind: 'volume' as const,
      name: 'Buy more, save more',
      endDate: inDays(30),
      itemIds: ['3771', '3772'],
    };
    const out = await service.createDiscount(user, STORE, {
      ...base,
      tiers: [
        { quantity: 3, percentOff: 15 },
        { quantity: 2, percentOff: 10 },
      ],
    });
    expect(out.result).toBe(
      'Volume pricing created on eBay (1600@EBAY_US) for 2 listings',
    );
    const sent = ebay.createItemPromotion.mock.calls[0][2];
    expect(sent).toMatchObject({
      promotionType: 'VOLUME_DISCOUNT',
      promotionStatus: 'SCHEDULED',
      applyDiscountToSingleItemOnly: true,
      inventoryCriterion: {
        inventoryCriterionType: 'INVENTORY_BY_VALUE',
        listingIds: ['3771', '3772'],
      },
      // The price of one item comes first, as in eBay's own promotions.
      discountRules: [
        {
          discountSpecification: { minQuantity: 1 },
          discountBenefit: { percentageOffOrder: '0' },
          ruleOrder: 1,
        },
        {
          discountSpecification: { minQuantity: 2 },
          discountBenefit: { percentageOffOrder: '10' },
          ruleOrder: 2,
        },
        {
          discountSpecification: { minQuantity: 3 },
          discountBenefit: { percentageOffOrder: '15' },
          ruleOrder: 3,
        },
      ],
    });
    expect(sent.promotionImageUrl).toBeUndefined();
    expect(sent.couponConfiguration).toBeUndefined();

    const bad = (tiers: Array<{ quantity: number; percentOff: number }>) =>
      service.createDiscount(user, STORE, { ...base, tiers });
    await expect(bad([{ quantity: 3, percentOff: 10 }])).rejects.toThrow(
      'The first step is for buying 2',
    );
    await expect(
      bad([
        { quantity: 2, percentOff: 10 },
        { quantity: 4, percentOff: 20 },
      ]),
    ).rejects.toThrow('without a gap');
    await expect(
      bad([
        { quantity: 2, percentOff: 15 },
        { quantity: 3, percentOff: 10 },
      ]),
    ).rejects.toThrow('cannot save less');
    await expect(bad([{ quantity: 2, percentOff: 40 }])).rejects.toThrow(
      '40% is a large discount',
    );
    expect(ebay.createItemPromotion).toHaveBeenCalledTimes(1);
  });

  it('builds an order discount and a coupon, with a banner photo from the listings', async () => {
    own('3771');
    ebay.createItemPromotion.mockResolvedValue('1100@EBAY_US');
    const base = {
      organizationId: ORG,
      name: 'Spend 100, save 10',
      endDate: inDays(30),
      itemIds: ['3771'],
    };
    await service.createDiscount(user, STORE, {
      ...base,
      kind: 'order',
      minAmount: 100,
      amountOff: 10,
    });
    expect(ebay.createItemPromotion.mock.calls[0][2]).toMatchObject({
      promotionType: 'ORDER_DISCOUNT',
      promotionImageUrl: 'https://i.ebayimg.com/images/g/x/s-l1600.jpg',
      discountRules: [
        {
          discountSpecification: {
            minAmount: { value: '100.00', currency: 'USD' },
          },
          discountBenefit: {
            amountOffOrder: { value: '10.00', currency: 'USD' },
          },
        },
      ],
    });

    await service.createDiscount(user, STORE, {
      ...base,
      kind: 'coupon',
      name: 'Extra 5% off',
      couponCode: 'WINTER5',
      percentOff: 5,
      maxDiscount: 100,
      privateCoupon: true,
    });
    expect(ebay.createItemPromotion.mock.calls[1][2]).toMatchObject({
      promotionType: 'CODED_COUPON',
      description: 'Extra 5% off',
      couponConfiguration: {
        couponCode: 'WINTER5',
        couponType: 'PRIVATE_SINGLE_SELLER_COUPON',
      },
      discountRules: [
        {
          discountSpecification: { minQuantity: 1 },
          discountBenefit: { percentageOffOrder: '5' },
          maxDiscountAmount: { value: '100.00', currency: 'USD' },
        },
      ],
    });

    const order = (more: object) =>
      service.createDiscount(user, STORE, { ...base, kind: 'order', ...more });
    await expect(order({ minQuantity: 2 })).rejects.toThrow(
      'as a percentage or as an amount',
    );
    await expect(order({ percentOff: 10 })).rejects.toThrow(
      'Say when the discount applies',
    );
    await expect(order({ minAmount: 20, amountOff: 25 })).rejects.toThrow(
      'less than the amount the buyer must spend',
    );
    await expect(
      service.createDiscount(user, STORE, {
        ...base,
        kind: 'coupon',
        percentOff: 5,
      }),
    ).rejects.toThrow('Give the coupon code');
    photo = null;
    await expect(order({ minQuantity: 2, percentOff: 10 })).rejects.toThrow(
      'eBay needs a picture for this promotion',
    );
    expect(ebay.createItemPromotion).toHaveBeenCalledTimes(2);
  });

  it('says how many fashion listings a whole-store discount would take under the floor', async () => {
    own();
    floorInStore = 381;
    const whole = {
      organizationId: ORG,
      kind: 'order' as const,
      name: 'Buy 2, save 10%',
      endDate: inDays(30),
      wholeStore: true,
      minQuantity: 2,
      percentOff: 10,
    };
    await expect(service.createDiscount(user, STORE, whole)).rejects.toThrow(
      '381 listings would go under their MergeKart price, and a whole-store promotion cannot leave them out',
    );
    await expect(
      service.createSale(user, STORE, {
        organizationId: ORG,
        name: 'Winter sale',
        percentOff: 10,
        endDate: inDays(7),
        wholeStore: true,
      }),
    ).rejects.toThrow('381 listings would go under their MergeKart price');
    ebay.createItemPromotion.mockResolvedValue('1100@EBAY_US');
    // The person may still decide to go on.
    await expect(
      service.createDiscount(user, STORE, { ...whole, confirmLarge: true }),
    ).resolves.toMatchObject({ id: '1100@EBAY_US' });
    expect(
      ebay.createItemPromotion.mock.calls[0][2].inventoryCriterion,
    ).toEqual({
      inventoryCriterionType: 'INVENTORY_ANY',
    });
  });

  it('leaves listings out of a discount that would take them under the floor', async () => {
    own('3771', '3772');
    underFloor.push('3771');
    ebay.createItemPromotion.mockResolvedValue('1600@EBAY_US');
    const out = await service.createDiscount(user, STORE, {
      organizationId: ORG,
      kind: 'volume',
      name: 'Buy more',
      endDate: inDays(30),
      itemIds: ['3771', '3772'],
      tiers: [{ quantity: 2, percentOff: 20 }],
    });
    expect(out.leftOut).toEqual(['3771']);
    expect(out.result).toContain('for 1 listing. 1 left out');
    // The floor is checked for the largest step.
    const floorCall = query.mock.calls.find(
      ([sql]) =>
        String(sql).includes('ANY($2::text[])') &&
        String(sql).includes('_sellerpundit'),
    );
    expect(floorCall?.[1]).toEqual([STORE, ['3771', '3772'], 20]);
  });

  it('ends a running discount by moving its end, and removes one that has not started', async () => {
    const running = {
      name: 'Buy more',
      promotionStatus: 'RUNNING',
      promotionType: 'VOLUME_DISCOUNT',
      startDate: '2026-12-01T00:00:00Z',
      endDate: '2027-06-01T00:00:00Z',
      marketplaceId: 'EBAY_US',
      discountRules: [],
      inventoryCriterion: { inventoryCriterionType: 'INVENTORY_ANY' },
    };
    ebay.itemPromotion.mockResolvedValue(running);
    await expect(
      service.endDiscount(user, ORG, STORE, '1600@EBAY_US'),
    ).resolves.toEqual({ result: 'It ends within minutes' });
    const sent = ebay.updateItemPromotion.mock.calls[0][3];
    expect(sent.promotionType).toBe('VOLUME_DISCOUNT');
    expect(new Date(sent.endDate).getTime()).toBeLessThan(
      Date.now() + 10 * 60_000,
    );
    ebay.itemPromotion.mockResolvedValue({
      ...running,
      promotionStatus: 'SCHEDULED',
    });
    await service.endDiscount(user, ORG, STORE, '1601@EBAY_US');
    expect(ebay.deleteItemPromotion).toHaveBeenCalledWith(
      STORE,
      'EBAY_US',
      '1601@EBAY_US',
    );
    expect(ebay.updateItemPromotion).toHaveBeenCalledTimes(1);
  });

  it('reads a discount back in plain terms', async () => {
    ebay.itemPromotion.mockResolvedValue({
      name: 'Buy more',
      promotionStatus: 'RUNNING',
      promotionType: 'VOLUME_DISCOUNT',
      startDate: '2026-12-01T00:00:00Z',
      endDate: '2027-06-01T00:00:00Z',
      applyDiscountToSingleItemOnly: true,
      inventoryCriterion: {
        inventoryCriterionType: 'INVENTORY_ANY',
        listingIds: null,
      },
      discountRules: [
        {
          discountSpecification: { minQuantity: 1 },
          discountBenefit: { percentageOffOrder: '0' },
        },
        {
          discountSpecification: { minQuantity: 2 },
          discountBenefit: { percentageOffOrder: '10' },
        },
      ],
    });
    await expect(
      service.discount(user, ORG, STORE, '1600@EBAY_US'),
    ).resolves.toMatchObject({
      type: 'VOLUME_DISCOUNT',
      wholeStore: true,
      sameItemOnly: true,
      rules: [{ minQuantity: 2, percentOff: 10 }],
    });
  });

  it('shows which campaigns take listings by hand', async () => {
    ebay.adCampaigns.mockResolvedValue({
      campaigns: [
        {
          campaignId: '1',
          campaignName: 'Fixed',
          campaignStatus: 'RUNNING',
          fundingStrategy: {
            fundingModel: 'COST_PER_SALE',
            adRateStrategy: 'FIXED',
            bidPercentage: '5.0',
          },
        },
        {
          campaignId: '2',
          campaignName: 'Dynamic',
          campaignStatus: 'RUNNING',
          fundingStrategy: {
            fundingModel: 'COST_PER_SALE',
            adRateStrategy: 'DYNAMIC',
            dynamicAdRatePreferences: [{ adRateCapPercent: '16.0' }],
          },
        },
        {
          campaignId: '3',
          campaignName: 'Rules',
          campaignStatus: 'RUNNING',
          campaignCriterion: {},
          fundingStrategy: {
            fundingModel: 'COST_PER_SALE',
            bidPercentage: '4.0',
          },
        },
        {
          campaignId: '4',
          campaignName: 'Old',
          campaignStatus: 'ENDED',
          fundingStrategy: {
            fundingModel: 'COST_PER_SALE',
            bidPercentage: '2.0',
          },
        },
      ],
    });
    const { items } = await service.campaigns(user, STORE, {
      organizationId: ORG,
    });
    expect(
      items.map((c) => [
        c.id,
        c.canAddListings,
        c.ratePercent,
        c.rateCapPercent,
      ]),
    ).toEqual([
      ['1', true, 5, null],
      ['2', false, null, 16],
      ['3', false, 4, null],
      ['4', false, 2, null],
    ]);
  });

  it('asks twice for a high ad rate and names the listings eBay refused', async () => {
    own('3771', '3772');
    const dto = {
      organizationId: ORG,
      action: 'add' as const,
      itemIds: ['3771', '3772'],
    };
    await expect(
      service.campaignListings(user, STORE, '1', dto),
    ).rejects.toThrow('Give the ad rate');
    await expect(
      service.campaignListings(user, STORE, '1', { ...dto, ratePercent: 20 }),
    ).rejects.toThrow('20% of every advertised sale');
    ebay.addAds.mockResolvedValue({
      responses: [
        { listingId: '3771', statusCode: 201, adId: 'a' },
        {
          listingId: '3772',
          statusCode: 400,
          errors: [{ message: 'Already in another campaign' }],
        },
      ],
    });
    const out = await service.campaignListings(user, STORE, '1', {
      ...dto,
      ratePercent: 6,
    });
    expect(out.result).toBe('1 listing advertised, 1 refused');
    expect(out.refused).toEqual([
      { itemId: '3772', reason: 'Already in another campaign' },
    ]);
  });

  it('sends offers to watchers listing by listing', async () => {
    own('3771', '3772');
    ebay.sendOfferToWatchers
      .mockResolvedValueOnce({ offers: [{ offerId: 'o1' }, { offerId: 'o2' }] })
      .mockRejectedValueOnce(
        Object.assign(new Error('400'), {
          isAxiosError: true,
          response: {
            status: 400,
            data: { errors: [{ message: 'No interested buyers' }] },
          },
        }),
      );
    // The stub's run rethrows what the work throws, like the real one's HttpException.
    const out = await service.offerToWatchers(user, STORE, {
      organizationId: ORG,
      itemIds: ['3771', '3772'],
      percentOff: 10,
    });
    expect(out.sent).toBe(1);
    expect(out.refused).toBe(1);
    expect(out.results[0].result).toBe(
      '10% offer sent to 2 buyers, open for 2 days',
    );
    await expect(
      service.offerToWatchers(user, STORE, {
        organizationId: ORG,
        itemIds: ['3771'],
        percentOff: 45,
      }),
    ).rejects.toThrow('45% is a large discount');
  });

  it('shows money as numbers and a payout’s account by its last digits only', async () => {
    ebay.funds.mockResolvedValue({
      totalFunds: { value: '2070.59', currency: 'USD' },
      availableFunds: { value: '112.18', currency: 'USD' },
      fundsOnHold: { value: '1958.41', currency: 'USD' },
    });
    ebay.payouts.mockResolvedValue({
      total: 40,
      payouts: [
        {
          payoutId: '7000000001',
          payoutStatus: 'SUCCEEDED',
          amount: { value: '20.73', currency: 'USD' },
          payoutDate: '2026-12-23T23:18:01.000Z',
          transactionCount: 9,
          payoutInstrument: {
            instrumentType: 'BANK',
            nickname: 'PAYONEER',
            accountLastFourDigits: '0000',
          },
        },
      ],
    });
    const out = await service.money(user, STORE, { organizationId: ORG });
    expect(out.funds).toMatchObject({
      total: { value: 2070.59, currency: 'USD' },
      onHold: { value: 1958.41, currency: 'USD' },
    });
    expect(out.payouts[0]).toMatchObject({
      id: '7000000001',
      amount: { value: 20.73, currency: 'USD' },
      to: 'PAYONEER …0000',
    });
  });

  it('shows the selling limit next to what is live', async () => {
    ebay.sellingLimit.mockResolvedValue({
      sellerRegistrationCompleted: true,
      sellingLimit: {
        amount: { value: '4000000', currency: 'USD' },
        quantity: 100000,
      },
    });
    query.mockResolvedValue([{ listings: 8892, value: '412345.10' }]);
    await expect(service.sellingLimit(user, ORG, STORE)).resolves.toMatchObject(
      {
        amount: { value: 4000000, currency: 'USD' },
        quantity: 100000,
        activeListings: 8892,
        activeValue: 412345.1,
      },
    );
  });
});

describe('StoreWorkspaceController', () => {
  const granted = (keys: string[]) =>
    new StoreWorkspaceAccess({
      getPermissionKeysForUser: () => Promise.resolve(new Set(keys)),
    } as never);
  const seen: string[] = [];
  const spy = <T>(value: T) =>
    jest.fn(() => {
      seen.push(storeVertical());
      return Promise.resolve(value);
    });
  const lists = { stores: spy({ stores: [], disconnected: [] }) };
  const live = { list: spy({ items: [] }), request: spy({ queued: 1 }) };
  const orders = { list: spy({ items: [] }), refund: spy({ result: 'ok' }) };
  const buyers = {
    answerOffer: spy({ result: 'ok' }),
    questions: spy({ items: [] }),
  };
  const marketing = {
    money: spy({ payouts: [] }),
    createSale: spy({ id: '1' }),
  };
  const health = { health: spy({ score: 100 }), apply: spy({ result: 'ok' }) };
  const controller = (keys: string[]) =>
    new StoreWorkspaceController(
      granted(keys),
      lists as never,
      live as never,
      orders as never,
      {} as never,
      buyers as never,
      marketing as never,
      health as never,
    );
  const scope = { organizationId: ORG };
  const FASHION_OPERATOR = [
    'fashion.access',
    'fashion.stores.view',
    'store_workspace.orders.view',
    'store_workspace.orders.manage',
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    seen.length = 0;
  });

  it("runs every call inside the address's own vertical", async () => {
    const c = controller(FASHION_OPERATOR);
    const out = await c.stores(user, 'fashion', scope);
    expect(out.vertical).toBe('fashion');
    expect(out.may).toMatchObject({
      view: true,
      ship: true,
      refund: false,
      listings: false,
    });
    await c.liveListings(user, 'fashion', STORE, scope as never);
    await c.orderList(user, 'fashion', STORE, scope as never);
    expect(seen).toEqual(['fashion', 'fashion', 'fashion']);
    expect(storeVertical()).toBe('automotive');
  });

  it('takes the workspace word of the page address', async () => {
    const c = controller([
      'pim.claim',
      'business_industrial.access',
      'business_industrial.stores.view',
    ]);
    await c.stores(user, 'auto-parts', scope);
    await c.stores(user, 'business-industrial', scope);
    expect(seen).toEqual(['automotive', 'business_industrial']);
    await expect(c.stores(user, 'nowhere', scope)).rejects.toThrow(
      'Unknown workspace',
    );
  });

  it("keeps one workspace's users out of another's stores", async () => {
    const c = controller(FASHION_OPERATOR);
    await expect(c.stores(user, 'auto-parts', scope)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      c.liveListings(user, 'business-industrial', STORE, scope as never),
    ).rejects.toThrow(ForbiddenException);
    expect(lists.stores).not.toHaveBeenCalled();
    expect(live.list).not.toHaveBeenCalled();
  });

  it('checks each action against what the user may do there', async () => {
    const c = controller(FASHION_OPERATOR);
    const change = { ...scope, itemIds: ['3771'], action: 'end' };
    await expect(
      c.changeLive(user, 'fashion', STORE, change as never),
    ).rejects.toThrow('not allowed to change live listings');
    await expect(
      c.refund(user, 'fashion', STORE, STORE, scope as never),
    ).rejects.toThrow('not allowed to give money back');
    await expect(c.money(user, 'fashion', STORE, scope)).rejects.toThrow(
      'not allowed to see payouts',
    );
    await expect(
      c.createSale(user, 'fashion', STORE, scope as never),
    ).rejects.toThrow('not allowed to run sales and offers');
    await expect(c.questions(user, 'fashion', STORE, scope)).resolves.toEqual({
      items: [],
    });
    expect(live.request).not.toHaveBeenCalled();
    expect(orders.refund).not.toHaveBeenCalled();
  });

  it('lets an operator decline an offer, but accepting needs the right to change listings', async () => {
    const offer = { ...scope, itemId: '3771', offerId: '9001', offered: 30 };
    const operator = controller(FASHION_OPERATOR);
    await expect(
      operator.answerOffer(user, 'fashion', STORE, {
        ...offer,
        action: 'decline',
      }),
    ).resolves.toEqual({ result: 'ok' });
    await expect(
      operator.answerOffer(user, 'fashion', STORE, {
        ...offer,
        action: 'accept',
      }),
    ).rejects.toThrow('not allowed to change live listings');
    const manager = controller([...FASHION_OPERATOR, 'fashion.publish']);
    await expect(
      manager.answerOffer(user, 'fashion', STORE, {
        ...offer,
        action: 'accept',
      }),
    ).resolves.toEqual({ result: 'ok' });
  });

  it('keeps photo templates to Auto Parts', async () => {
    const all = [
      'pim.claim',
      'ebay.publish',
      'fashion.access',
      'fashion.publish',
    ];
    const change = { ...scope, itemIds: ['3771'], action: 'photos' };
    await expect(
      controller(all).changeLive(user, 'fashion', STORE, change as never),
    ).rejects.toThrow('Photo templates are not set up for this workspace');
    await expect(
      controller(all).changeLive(user, 'auto-parts', STORE, change as never),
    ).resolves.toEqual({
      queued: 1,
    });
  });
});
