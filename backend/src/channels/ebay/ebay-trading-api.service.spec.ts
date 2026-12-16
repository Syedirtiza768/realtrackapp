import {
  EbayTradingApiService,
  detachStrings,
} from './ebay-trading-api.service.js';
import type { TradingFixedPriceItemInput } from './ebay-trading-api.service.js';

describe('EbayTradingApiService batch listing operations', () => {
  const input = (sku: string): TradingFixedPriceItemInput => ({
    title: `Part ${sku}`,
    description: '<p>Used part</p>',
    categoryId: '6028',
    conditionId: 3000,
    quantity: 1,
    price: 49.99,
    currency: 'USD',
    sku,
    imageUrls: ['https://i.ebayimg.com/photo.jpg'],
    itemSpecifics: { Brand: ['Bosch'] },
    paymentProfileId: 'pay-1',
    shippingProfileId: 'ship-1',
    returnProfileId: 'return-1',
    immediatePayRequired: false,
    bestOfferEnabled: false,
  });

  function setup(response: string) {
    const service = new EbayTradingApiService({
      getApiConfig: jest
        .fn()
        .mockReturnValue({ baseUrl: 'https://api.ebay.com' }),
    } as never);
    const postTradingRequest = jest.fn().mockResolvedValue(response);
    (
      service as unknown as { postTradingRequest: typeof postTradingRequest }
    ).postTradingRequest = postTradingRequest;
    return { service, postTradingRequest };
  }

  it('adds up to five fixed-price listings and correlates returned item IDs', async () => {
    const { service, postTradingRequest } = setup(`<AddItemsResponse>
      <AddItemResponseContainer><CorrelationID>batch-1</CorrelationID><Ack>Success</Ack><ItemID>1001</ItemID></AddItemResponseContainer>
      <AddItemResponseContainer><CorrelationID>batch-2</CorrelationID><Ack>Warning</Ack><ItemID>1002</ItemID></AddItemResponseContainer>
    </AddItemsResponse>`);

    await expect(
      service.addFixedPriceItems(
        'store-1',
        [input('SKU-1'), input('SKU-2')],
        'EBAY_US',
      ),
    ).resolves.toEqual([
      { messageId: 'batch-1', success: true, itemId: '1001' },
      { messageId: 'batch-2', success: true, itemId: '1002' },
    ]);

    expect(postTradingRequest).toHaveBeenCalledWith(
      'store-1',
      'AddItems',
      expect.stringContaining('<AutoPay>false</AutoPay>'),
      'EBAY_US',
    );
    const requestBody = postTradingRequest.mock.calls[0][2] as string;
    expect(requestBody.match(/<AddItemRequestContainer>/g)).toHaveLength(2);
    // AddItems inherits AddItem's schema; ItemID tracking is the default, and
    // InventoryTrackingMethod is only accepted by AddFixedPriceItem.
    expect(requestBody).not.toContain('<InventoryTrackingMethod>');
    expect(requestBody).toContain('<PaymentProfileID>pay-1</PaymentProfileID>');
    expect(requestBody).toContain(
      '<BestOfferDetails><BestOfferEnabled>false</BestOfferEnabled></BestOfferDetails>',
    );
    expect(requestBody).toContain('<SKU>SKU-2</SKU>');
  });

  it('creates a single listing with AddItem, which eBay meters outside the shared Trading pool', async () => {
    const { service, postTradingRequest } = setup(
      '<AddItemResponse><Ack>Success</Ack><ItemID>2001</ItemID></AddItemResponse>',
    );

    await expect(
      service.addFixedPriceItem('store-1', input('SKU-9'), 'EBAY_US'),
    ).resolves.toEqual({ itemId: '2001' });

    expect(postTradingRequest).toHaveBeenCalledTimes(1);
    const [storeId, callName, body, marketplaceId] =
      postTradingRequest.mock.calls[0];
    expect([storeId, callName, marketplaceId]).toEqual([
      'store-1',
      'AddItem',
      'EBAY_US',
    ]);
    expect(body).toContain('<AddItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">');
    expect(body).not.toContain('AddFixedPriceItemRequest');
    expect(body).not.toContain('<InventoryTrackingMethod>');
    expect(body).toContain('<ListingType>FixedPriceItem</ListingType>');
    expect(body).toContain('<SKU>SKU-9</SKU>');
    expect(body).toContain('<ShippingProfileID>ship-1</ShippingProfileID>');
  });

  it('reports AddItem failures with the eBay error code', async () => {
    const { service } = setup(
      '<AddItemResponse><Ack>Failure</Ack><Errors><ErrorCode>21919188</ErrorCode><LongMessage>Selling limit reached</LongMessage></Errors></AddItemResponse>',
    );

    await expect(
      service.addFixedPriceItem('store-1', input('SKU-9'), 'EBAY_US'),
    ).rejects.toThrow('AddItem failed (21919188): Selling limit reached');
  });

  it('returns per-item failure codes without misassigning successful siblings', async () => {
    const { service } = setup(`<AddItemsResponse>
      <AddItemResponseContainer><CorrelationID>batch-1</CorrelationID><Ack>Failure</Ack><Errors><ErrorCode>21917122</ErrorCode><LongMessage>Invalid fitment</LongMessage></Errors></AddItemResponseContainer>
      <AddItemResponseContainer><CorrelationID>batch-2</CorrelationID><Ack>Success</Ack><ItemID>1002</ItemID></AddItemResponseContainer>
    </AddItemsResponse>`);

    await expect(
      service.addFixedPriceItems('store-1', [input('SKU-1'), input('SKU-2')]),
    ).resolves.toEqual([
      expect.objectContaining({
        messageId: 'batch-1',
        success: false,
        errorCode: '21917122',
      }),
      { messageId: 'batch-2', success: true, itemId: '1002' },
    ]);
  });

  it('rejects batches larger than the Trading API limit before making a request', async () => {
    const { service, postTradingRequest } = setup('<AddItemsResponse/>');
    await expect(
      service.addFixedPriceItems(
        'store-1',
        Array.from({ length: 6 }, (_value, index) => input(`SKU-${index}`)),
      ),
    ).rejects.toThrow('between one and five');
    expect(postTradingRequest).not.toHaveBeenCalled();
  });

  it('revises business policies only when they are given', async () => {
    const { service, postTradingRequest } = setup('<R><Ack>Success</Ack></R>');
    await service.reviseFixedPriceItem('store-1', '1', { title: 'T' });
    expect(postTradingRequest.mock.calls[0][2]).not.toContain('SellerProfiles');
    await service.reviseFixedPriceItem('store-1', '1', { shippingProfileId: 's1', paymentProfileId: 'p1', returnProfileId: 'r1' });
    const body = postTradingRequest.mock.calls[1][2] as string;
    expect(body).toContain('<ShippingProfileID>s1</ShippingProfileID>');
    expect(body).toContain('<ReturnProfileID>r1</ReturnProfileID>');
    expect(body).not.toContain('<Title>');
  });

  it('requires explicit business policy IDs instead of letting eBay create legacy policies', async () => {
    const { service, postTradingRequest } = setup('<AddItemsResponse/>');
    const withoutPolicy = {
      ...input('SKU-NO-POLICY'),
      paymentProfileId: null,
    };

    await expect(
      service.addFixedPriceItems('store-1', [withoutPolicy]),
    ).rejects.toThrow(
      'requires payment, shipping, and return business policy IDs',
    );
    expect(postTradingRequest).not.toHaveBeenCalled();
  });
});

describe('EbayTradingApiService live listing set', () => {
  const item = (id: string) => ({ itemId: id, listingStatus: 'Active' });

  function setup() {
    const service = new EbayTradingApiService({
      getApiConfig: jest
        .fn()
        .mockReturnValue({ baseUrl: 'https://api.ebay.com' }),
    } as never);
    const s = service as unknown as {
      getSellerList: jest.Mock;
      getAllActiveListings: jest.Mock;
      postTradingRequest: jest.Mock;
    };
    s.getSellerList = jest.fn();
    s.getAllActiveListings = jest.fn().mockResolvedValue([]);
    return { service, s };
  }

  it('is complete when GetSellerList pages to the end', async () => {
    const { service, s } = setup();
    s.getSellerList
      .mockResolvedValueOnce({ items: [item('1'), item('2')], hasMore: true })
      .mockResolvedValueOnce({ items: [item('3')], hasMore: false });
    s.getAllActiveListings.mockResolvedValue([item('4')]);

    const live = await service.getAllLiveListings('store-1', 'EBAY_MOTORS_US');

    expect(live.complete).toBe(true);
    expect(live.items.map((i) => i.itemId).sort()).toEqual(['1', '2', '3', '4']);
  });

  it('falls back to ActiveList but reports incomplete when GetSellerList fails', async () => {
    const { service, s } = setup();
    s.getSellerList.mockRejectedValue(new Error('usage limit'));
    s.getAllActiveListings.mockResolvedValue([item('9')]);

    const live = await service.getAllLiveListings('store-1', 'EBAY_MOTORS_US');

    expect(live.complete).toBe(false);
    expect(live.items.map((i) => i.itemId)).toEqual(['9']);
  });

  it('skips the capped ActiveList merge on stores at or above 25,000 listings', async () => {
    const { service, s } = setup();
    const many = Array.from({ length: 25_000 }, (_, n) => item(String(n)));
    s.getSellerList.mockResolvedValue({ items: many, hasMore: false });

    const live = await service.getAllLiveListings('store-1', 'EBAY_MOTORS_US');

    expect(live.complete).toBe(true);
    expect(s.getAllActiveListings).not.toHaveBeenCalled();
  });

  it('always sends an EndTime window (GetSellerList has no ModTime filter)', async () => {
    const service = new EbayTradingApiService({
      getApiConfig: jest
        .fn()
        .mockReturnValue({ baseUrl: 'https://api.ebay.com' }),
    } as never);
    const post = jest
      .fn()
      .mockResolvedValue(
        '<GetSellerListResponse><Ack>Success</Ack><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></GetSellerListResponse>',
      );
    (service as unknown as { postTradingRequest: jest.Mock }).postTradingRequest =
      post;

    await service.getSellerList('store-1', { page: 1 });

    const body = String(post.mock.calls[0][2]);
    expect(body).toContain('<EndTimeFrom>');
    expect(body).toContain('<EndTimeTo>');
    expect(body).not.toContain('ModTimeFrom');
  });
});

describe('EbayTradingApiService run-stable paging and SKU checks', () => {
  function svc(post: jest.Mock) {
    const service = new EbayTradingApiService({
      getApiConfig: jest
        .fn()
        .mockReturnValue({ baseUrl: 'https://api.ebay.com' }),
    } as never);
    (service as unknown as { postTradingRequest: jest.Mock }).postTradingRequest =
      post;
    return service;
  }
  const page = (items: string, pages = 1) =>
    `<GetSellerListResponse><Ack>Success</Ack>${items}<PaginationResult><TotalNumberOfPages>${pages}</TotalNumberOfPages></PaginationResult></GetSellerListResponse>`;
  const xmlItem = (id: string, status = 'Active') =>
    `<Item><ItemID>${id}</ItemID><SKU>S${id}</SKU><SellingStatus><ListingStatus>${status}</ListingStatus></SellingStatus></Item>`;

  it('sends the same EndTime window on every page of one run', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-10T09:00:00Z') });
    const post = jest.fn(async () => {
      jest.advanceTimersByTime(60 * 60 * 1000); // an hour per page
      return page('', 3);
    });
    try {
      await svc(post).getAllSellerListListings('store-1', 'EBAY_MOTORS_US');
    } finally {
      jest.useRealTimers();
    }
    const froms = post.mock.calls.map(
      (c) => String(c[2]).match(/<EndTimeFrom>([^<]+)</)![1],
    );
    expect(froms).toHaveLength(3);
    expect(new Set(froms).size).toBe(1);
  });

  it('reports live and checked item ids by SKU', async () => {
    const post = jest.fn().mockResolvedValue(page(xmlItem('1') + xmlItem('3', 'Completed')));
    const out = await svc(post).findLiveItemIdsBySku(
      'store-1',
      [
        { itemId: '1', sku: 'S1' },
        { itemId: '2', sku: 'S2' },
        { itemId: '3', sku: 'S3' },
        { itemId: '4', sku: '' },
      ],
      'EBAY_MOTORS_US',
    );
    expect([...out.live]).toEqual(['1']);
    expect([...out.checked].sort()).toEqual(['1', '2', '3']);
    expect(out.calls).toBe(1);
    expect(String(post.mock.calls[0][2])).toContain('<SKU>S1</SKU>');
  });

  it('leaves a failed SKU batch unchecked', async () => {
    const post = jest
      .fn()
      .mockResolvedValue('<GetSellerListResponse><Ack>Failure</Ack><LongMessage>usage limit</LongMessage></GetSellerListResponse>');
    const out = await svc(post).findLiveItemIdsBySku('store-1', [
      { itemId: '1', sku: 'S1' },
    ]);
    expect(out.live.size).toBe(0);
    expect(out.checked.size).toBe(0);
  });

  it('batches 50 SKUs per call', async () => {
    const post = jest.fn().mockResolvedValue(page(''));
    const items = Array.from({ length: 120 }, (_, n) => ({
      itemId: String(n),
      sku: `S${n}`,
    }));
    const out = await svc(post).findLiveItemIdsBySku('store-1', items);
    expect(post).toHaveBeenCalledTimes(3);
    expect(out.checked.size).toBe(120);
  });
});

describe('detachStrings', () => {
  it('returns an equal copy that shares no objects with the input', () => {
    const page = '<Item><Title>Long title for a part</Title></Item>'.repeat(10);
    const title = page.match(/<Title>([^<]+)<\/Title>/)![1];
    const input = [{ title, imageUrls: [title] }];
    const out = detachStrings(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
    expect(out[0].imageUrls).not.toBe(input[0].imageUrls);
  });
});
