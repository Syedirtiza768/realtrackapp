import { PublishedListingsHealthService } from './services/published-listings-health.service.js';
import { PublishedListingsActionService } from './services/published-listings-action.service.js';
import { PublishedListingsService } from './services/published-listings.service.js';

describe('PublishedListingsHealthService', () => {
  const service = new PublishedListingsHealthService();

  it('flags missing images as critical', () => {
    const flags = service.computeHealthFlags({
      title: 'Brake Pad Set Front',
      imageUrls: [],
      itemSpecifics: { Brand: ['TRW'] },
      compatibility: null,
      quantityAvailable: 5,
      quantitySold: 0,
      performanceMetrics: {},
      categoryId: '33567',
    });
    expect(flags.some((f) => f.code === 'missing_images')).toBe(true);
  });

  it('flags low stock', () => {
    const flags = service.computeHealthFlags({
      title: 'Test Part With Long Enough Title Here',
      imageUrls: ['a', 'b', 'c'],
      itemSpecifics: { Brand: ['OEM'] },
      compatibility: null,
      quantityAvailable: 2,
      quantitySold: 0,
      performanceMetrics: {},
      categoryId: '123',
    });
    expect(flags.some((f) => f.code === 'low_stock')).toBe(true);
  });

  it('flags missing description and stale sync', () => {
    const flags = service.computeHealthFlags({
      title: 'Test Part With Long Enough Title Here',
      imageUrls: ['a', 'b', 'c'],
      itemSpecifics: { Brand: ['OEM'] },
      compatibility: { compatibleProducts: [] },
      quantityAvailable: 5,
      quantitySold: 0,
      performanceMetrics: {},
      categoryId: '123',
      description: null,
      lastSyncedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
    });
    expect(flags.some((f) => f.code === 'missing_description')).toBe(true);
    expect(flags.some((f) => f.code === 'sync_stale')).toBe(true);
  });

  it('maps published offer status', () => {
    expect(
      service.mapOfferStatus({
        sku: 'x',
        marketplaceId: 'EBAY_US',
        format: 'FIXED_PRICE',
        categoryId: '1',
        pricingSummary: { price: { value: '1', currency: 'USD' } },
        status: 'PUBLISHED',
        listingId: '123',
        availableQuantity: 5,
      }),
    ).toBe('active');
  });

  it('maps out of stock published offer', () => {
    expect(
      service.mapOfferStatus({
        sku: 'x',
        marketplaceId: 'EBAY_US',
        format: 'FIXED_PRICE',
        categoryId: '1',
        pricingSummary: { price: { value: '1', currency: 'USD' } },
        status: 'PUBLISHED',
        listingId: '123',
        availableQuantity: 0,
      }),
    ).toBe('out_of_stock');
  });
});

describe('Primemotive snapshot UUID cursor', () => {
  const nil = '00000000-0000-0000-0000-000000000000';
  function setupCursor() {
    const qb = { andWhere: jest.fn().mockReturnThis(), orderBy: jest.fn().mockReturnThis(), select: jest.fn().mockReturnThis(),
      clone: jest.fn().mockReturnThis(), offset: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{id:'00000000-0000-4000-8000-000000000001'}]),
      getRawOne: jest.fn().mockResolvedValue({ cnt: '2' }), getQueryAndParameters: jest.fn(() => ['select listings', [] as unknown[]]) };
    const service = new PublishedListingsService({} as never,{} as never,{} as never,{} as never,{} as never,{} as never,
      {getAccessibleStoreIds:()=>Promise.resolve(new Set<string>())} as never,{} as never,{} as never);
    jest.spyOn(service as unknown as {buildListQuery:()=>Promise<typeof qb>},'buildListQuery').mockResolvedValue(qb);
    return {qb,service};
  }
  it('uses stable UUID ordering and returns a continuation instead of an offset', async()=>{
    const {qb,service}=setupCursor();
    const result=await service.list('org',{} as never,{afterId:nil,limit:1},{requirePublishedActiveRecord:true});
    expect(qb.andWhere).toHaveBeenCalledWith('l.id > :afterId',{afterId:nil});
    expect(qb.orderBy).toHaveBeenCalledWith('l.id','ASC');
    expect(qb.offset).toHaveBeenCalledWith(0);
    expect(result).toMatchObject({nextId:'00000000-0000-4000-8000-000000000001',hasMore:true});
  });
  it('caches the whole-organisation count across repeated page requests', async()=>{
    const {qb,service}=setupCursor();
    await service.list('org',{} as never,{page:1,limit:1});
    await service.list('org',{} as never,{page:2,limit:1});
    expect(qb.getRawOne).toHaveBeenCalledTimes(1);
    expect(qb.offset).toHaveBeenNthCalledWith(2,1);
  });
  it('rejects cursor use on unscoped feeds and mixed offset/sort requests',async()=>{
    const {service}=setupCursor();
    await expect(service.list('org',{} as never,{afterId:nil})).rejects.toThrow('afterId requires');
    await expect(service.list('org',{} as never,{afterId:nil,page:2},{requirePublishedActiveRecord:true})).rejects.toThrow('afterId requires');
  });
});

describe('PublishedListingsService summary', () => {
  it('counts every status in one scoped pass and caches it for repeated reads', async()=>{
    const aggregate = { where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), clone: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(), addSelect: jest.fn().mockReturnThis(),
      getQueryAndParameters: jest.fn(() => ['select summary', ['org'] as unknown[]]),
      getRawOne: jest.fn().mockResolvedValue({ total: '10', active: '6', ended: '2', outOfStock: '1', withWarnings: '3', activeUs: '4', activeOther: '2' }) };
    const lastSync = { select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), getRawOne: jest.fn().mockResolvedValue({ max: null }) };
    const createQueryBuilder = jest.fn()
      .mockReturnValueOnce(aggregate).mockReturnValueOnce(lastSync)
      .mockReturnValueOnce(aggregate).mockReturnValueOnce(lastSync);
    const service = new PublishedListingsService({ createQueryBuilder } as never,{} as never,{} as never,{} as never,{} as never,{} as never,
      {getAccessibleStoreIds:()=>Promise.resolve(new Set<string>(['store-1']))} as never,{} as never,{} as never);
    const first = await service.getSummary('org',{storeAccessAll:true} as never);
    expect(first).toMatchObject({total:10,active:6,ended:2,outOfStock:1,withWarnings:3,activeUs:4,activeOther:2,lastSyncedAt:null});
    expect(aggregate.addSelect).toHaveBeenCalledWith("COUNT(*) FILTER (WHERE l.listing_status = 'active')",'active');
    expect(aggregate.addSelect).toHaveBeenCalledWith('COUNT(*) FILTER (WHERE jsonb_array_length(l.health_flags) > 0)','withWarnings');
    await service.getSummary('org',{storeAccessAll:true} as never);
    expect(aggregate.getRawOne).toHaveBeenCalledTimes(1);
  });
});

describe('PublishedListingsActionService offer resolve', () => {
  function setup(opts: { bulkReaches?: boolean; livePrice?: number } = {}) {
    const listing = {
      id: 'pl-1',
      organizationId: 'org-1',
      sku: 'BLA-18699',
      storeId: 'store-1',
      ebayAccountId: 'acct-1',
      // Inventory-API listing: a Trading item ID would deliberately use the Trading revision path.
      ebayItemId: null,
      offerId: null as string | null,
      ebayListingChannelId: 'ch-1',
      currency: 'USD',
      title: 'Part',
      description: null,
      price: '100',
      quantityAvailable: 1,
      imageUrls: [],
      itemSpecifics: {},
      marketplaceId: 'EBAY_MOTORS_US',
    };
    const live = {
      quantity: 1,
      quantitySold: 0,
      startPrice: opts.livePrice ?? 100,
    };

    const listingRepo = {
      findOne: jest.fn().mockResolvedValue(listing),
      findOneByOrFail: jest.fn().mockResolvedValue({ ...listing, price: '59' }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn(),
    };
    const channelRepo = {
      findOne: jest.fn().mockResolvedValue({ id: 'ch-1', offerId: 'offer-99' }),
    };
    const inventoryApi = {
      getItem: jest.fn(),
      createOrReplaceItem: jest.fn(),
      getOffer: jest.fn().mockResolvedValue({
        offerId: 'offer-99',
        sku: 'BLA-18699',
        marketplaceId: 'EBAY_MOTORS',
        format: 'FIXED_PRICE',
        categoryId: '33615',
        pricingSummary: { price: { value: '100.00', currency: 'USD' } },
        listing: { listingId: '307000000001', listingStatus: 'ACTIVE' },
        status: 'PUBLISHED',
      }),
      updateOffer: jest.fn(
        async (
          _s: string,
          _id: string,
          body: { pricingSummary?: { price: { value: string } } },
        ) => {
          if (body.pricingSummary)
            live.startPrice = Number(body.pricingSummary.price.value);
        },
      ),
      bulkUpdatePriceQuantity: jest.fn(
        async (
          _s: string,
          reqs: Array<{ offers: Array<{ price?: { value: string } }> }>,
        ) => {
          const p = reqs[0].offers[0].price;
          if (p && opts.bulkReaches !== false)
            live.startPrice = Number(p.value);
          return { responses: [{ offerId: 'offer-99', statusCode: 200 }] };
        },
      ),
      getOffersBySku: jest.fn(),
    };
    const tradingApi = {
      getItemDetails: jest.fn(async () => ({
        ...live,
        listingStatus: 'Active',
        currency: 'USD',
      })),
    };
    const sync = {
      syncListingById: jest.fn().mockResolvedValue(listing),
    };
    const audit = { writeRevision: jest.fn() };
    const actionLog = { write: jest.fn() };

    const svc = new PublishedListingsActionService(
      listingRepo as never,
      channelRepo as never,
      inventoryApi as never,
      tradingApi as never,
      {} as never,
      {} as never,
      audit as never,
      actionLog as never,
      sync as never,
    );
    svc.offerUpdateSleep = async () => undefined;
    return {
      svc,
      listingRepo,
      channelRepo,
      inventoryApi,
      tradingApi,
      live,
      sync,
    };
  }

  it('resolves missing offerId from listing channel before price revise', async () => {
    const t = setup();
    await t.svc.revise('pl-1', 'org-1', { id: 'user-1' } as never, {
      price: 59,
    });

    expect(t.channelRepo.findOne).toHaveBeenCalled();
    expect(t.listingRepo.update).toHaveBeenCalledWith('pl-1', {
      offerId: 'offer-99',
    });
    expect(t.inventoryApi.bulkUpdatePriceQuantity).toHaveBeenCalledWith(
      'store-1',
      [
        {
          offers: [
            {
              offerId: 'offer-99',
              price: { value: '59.00', currency: 'USD' },
            },
          ],
        },
      ],
    );
    // R36: the listing is read back (item number taken from the offer)
    expect(t.tradingApi.getItemDetails).toHaveBeenCalledWith(
      'store-1',
      '307000000001',
      'EBAY_MOTORS_US',
    );
    expect(t.inventoryApi.updateOffer).not.toHaveBeenCalled();
  });

  it('re-saves the offer when the bulk price update misses the listing (R36)', async () => {
    const t = setup({ bulkReaches: false });
    await t.svc.revise('pl-1', 'org-1', { id: 'user-1' } as never, {
      price: 59,
    });
    expect(t.inventoryApi.updateOffer).toHaveBeenCalledWith(
      'store-1',
      'offer-99',
      expect.objectContaining({
        pricingSummary: { price: { value: '59.00', currency: 'USD' } },
        availableQuantity: 1,
      }),
    );
    expect(t.live.startPrice).toBe(59);
    expect(t.sync.syncListingById).toHaveBeenCalled();
  });

  it('answers 502 when eBay never shows the new price', async () => {
    const t = setup({ bulkReaches: false });
    t.inventoryApi.updateOffer.mockRejectedValueOnce(
      new Error('25019 part of a sale'),
    );
    await expect(
      t.svc.revise('pl-1', 'org-1', { id: 'user-1' } as never, { price: 59 }),
    ).rejects.toThrow(/eBay did not apply the price\/quantity change: .*25019/);
    expect(t.sync.syncListingById).not.toHaveBeenCalled();
  });

  it('sends the whole offer back when only the description changes', async () => {
    const t = setup();
    const listing = await t.listingRepo.findOne();
    t.listingRepo.findOne.mockResolvedValue({ ...listing, offerId: 'offer-99' });
    t.inventoryApi.getItem.mockResolvedValue({
      product: { title: 'Part', description: '<p>Old</p>' },
    });
    t.inventoryApi.getOffer.mockResolvedValueOnce({
      offerId: 'offer-99',
      sku: 'BLA-18699',
      marketplaceId: 'EBAY_MOTORS',
      format: 'FIXED_PRICE',
      categoryId: '33615',
      availableQuantity: 2,
      merchantLocationKey: 'dubai',
      listingDescription: '<p>Old</p>',
      pricingSummary: { price: { value: '100.00', currency: 'USD' } },
      listingPolicies: {
        fulfillmentPolicyId: 'f1',
        paymentPolicyId: 'p1',
        returnPolicyId: 'r1',
      },
      storeCategoryNames: ['/Brakes'],
      listing: { listingId: '307000000001', listingStatus: 'ACTIVE' },
      status: 'PUBLISHED',
    });

    await t.svc.revise('pl-1', 'org-1', { id: 'user-1' } as never, {
      description: '<p>New</p>',
    });

    // PUT /offer replaces the offer: a description-only body would clear
    // price, quantity, policies and the rest.
    expect(t.inventoryApi.updateOffer).toHaveBeenCalledTimes(1);
    expect(t.inventoryApi.updateOffer).toHaveBeenCalledWith(
      'store-1',
      'offer-99',
      {
        sku: 'BLA-18699',
        marketplaceId: 'EBAY_MOTORS',
        format: 'FIXED_PRICE',
        categoryId: '33615',
        availableQuantity: 2,
        merchantLocationKey: 'dubai',
        listingDescription: '<p>New</p>',
        pricingSummary: { price: { value: '100.00', currency: 'USD' } },
        listingPolicies: {
          fulfillmentPolicyId: 'f1',
          paymentPolicyId: 'p1',
          returnPolicyId: 'r1',
        },
        storeCategoryNames: ['/Brakes'],
      },
    );
  });
});
