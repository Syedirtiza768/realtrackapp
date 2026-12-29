import { BadRequestException } from '@nestjs/common';
import { EbayMultiStoreListingService } from './ebay-multi-store-listing.service.js';

function queryBuilder(count: number) {
  return {
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(count),
  };
}

function channelQueryBuilder(rows: Record<string, unknown>[]) {
  return {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(rows),
  };
}

describe('EbayMultiStoreListingService bulk publish', () => {
  function setup(
    todayCount = 0,
    inFlight = 0,
    tradingOnlyChannels: Record<string, unknown>[] = [],
  ) {
    const jobRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ ...value, id: 'job-1' })),
    };
    const targetRepo = {
      create: jest.fn((value) => value),
      manager: { query: jest.fn().mockResolvedValue([]) },
      save: jest.fn(async (values) =>
        values.map((value: Record<string, unknown>, index: number) => ({
          ...value,
          id: `target-${index + 1}`,
        })),
      ),
      createQueryBuilder: jest
        .fn()
        .mockImplementationOnce(() => queryBuilder(todayCount))
        .mockImplementationOnce(() => queryBuilder(inFlight)),
    };
    const accountRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'account-1',
          connectionSource: 'native_oauth',
          primaryStoreId: 'store-1',
          primaryStore: { ebayMarketplaceId: 'EBAY_US', config: {} },
          marketplaces: [
            { marketplaceId: 'EBAY_DE', enabled: true },
            { marketplaceId: 'EBAY_GB', enabled: false },
          ],
        },
        {
          id: 'account-2',
          connectionSource: 'native_oauth',
          primaryStoreId: 'store-2',
          primaryStore: { ebayMarketplaceId: 'EBAY_US', config: {} },
        },
      ]),
    };
    const publishResolver = {
      resolve: jest.fn(async (id: string) => ({
        snapshot: { catalogProductId: `catalog-${id}` },
      })),
    };
    const publishQueue = {
      add: jest.fn().mockResolvedValue({}),
      addBulk: jest.fn().mockResolvedValue([]),
    };
    const validation = {
      validatePublish: jest.fn().mockResolvedValue({ status: 'valid' }),
    };
    const tradingQuota = {
      getPublishCapacity: jest.fn().mockResolvedValue({
        remaining: 5_000,
        limit: 5_000,
        reset: new Date('2026-10-08T07:00:00.000Z'),
      }),
      getCreateCapacity: jest.fn().mockResolvedValue({
        remaining: 100_000,
        limit: 100_000,
        reset: new Date('2026-10-08T07:00:00.000Z'),
      }),
    };
    const channelRepo = {
      createQueryBuilder: jest.fn(() => channelQueryBuilder(tradingOnlyChannels)),
      find: jest.fn().mockResolvedValue([]),
    };
    const service = new EbayMultiStoreListingService(
      jobRepo as any,
      targetRepo as any,
      accountRepo as any,
      { get: jest.fn((_key, fallback) => fallback) } as any,
      validation as any,
      publishResolver as any,
      publishQueue as any,
      tradingQuota as any,
      channelRepo as any,
    );
    return {
      service,
      jobRepo,
      targetRepo,
      publishQueue,
      tradingQuota,
      publishResolver,
      channelRepo,
    };
  }

  it('creates one durable target per listing and store', async () => {
    const { service, targetRepo, publishQueue } = setup();

    const result = await service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1', 'listing-2'],
      storeIds: ['store-1', 'store-2'],
      idempotencyKey: 'bulk-1',
    });

    expect(result.targetCount).toBe(4);
    expect(result.dailyLimit).toBe(20_000);
    expect(targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        catalogProductId: 'catalog-listing-1',
        resultPayload: { sourceListingId: 'listing-1' },
      }),
    );
    expect(publishQueue.addBulk).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'publish-target',
          opts: expect.objectContaining({ attempts: 4 }),
        }),
      ]),
    );
  });

  it('skips unresolvable listings but still publishes the rest', async () => {
    const { service, targetRepo } = setup();
    (service as any).publishResolver.resolve = jest.fn(async (id: string) =>
      id === 'listing-bad'
        ? null
        : { snapshot: { catalogProductId: `catalog-${id}` } },
    );

    const result = await service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1', 'listing-bad', 'listing-2'],
      storeIds: ['store-1', 'store-2'],
    });

    expect(result.targetCount).toBe(4); // 2 resolvable listings x 2 stores
    expect(result.skipped).toEqual([
      {
        listingId: 'listing-bad',
        reason: 'Catalog product or listing record listing-bad was not found',
      },
    ]);
    expect(targetRepo.create).not.toHaveBeenCalledWith(
      expect.objectContaining({ catalogProductId: 'catalog-listing-bad' }),
    );
  });

  it('uses the explicitly selected marketplace for that store only', async () => {
    const { service, targetRepo } = setup();
    await service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1'],
      storeIds: ['store-1', 'store-2'],
      marketplaceByStore: { 'store-1': 'EBAY_DE' },
    });
    expect(targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ebayAccountId: 'account-1',
        marketplaceId: 'EBAY_DE',
      }),
    );
    expect(targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ebayAccountId: 'account-2',
        marketplaceId: 'EBAY_US',
      }),
    );
  });

  function withLive(
    setupResult: ReturnType<typeof setup>,
    channels: Record<string, unknown>[],
    mirrored: Record<string, unknown>[],
  ) {
    (setupResult.channelRepo as any).find = jest.fn().mockResolvedValue(channels);
    (setupResult.targetRepo as any).manager = {
      query: jest.fn().mockResolvedValue(mirrored),
    };
    setupResult.publishResolver.resolve = jest.fn(async (id: string) => ({
      snapshot: { catalogProductId: `catalog-${id}`, sku: `sku-${id}` },
    })) as any;
  }

  const bulk = (service: EbayMultiStoreListingService, skipLive?: boolean) =>
    service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1'],
      storeIds: ['store-1', 'store-2'],
      skipLive,
    });

  it('leaves out a store where the part is already live when skipLive is set', async () => {
    const ctx = setup();
    withLive(
      ctx,
      [
        {
          ebayAccountId: 'account-1',
          marketplaceId: 'EBAY_US',
          catalogProductId: 'catalog-listing-1',
          listingId: '111',
        },
      ],
      [],
    );

    await bulk(ctx.service, true);

    expect(ctx.targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ebayAccountId: 'account-1',
        status: 'skipped',
        resultPayload: expect.objectContaining({
          duplicateExistingListingId: '111',
        }),
      }),
    );
    expect(ctx.publishQueue.addBulk.mock.calls[0][0]).toHaveLength(1);
  });

  it('does not treat a listing on another eBay site as already live', async () => {
    const ctx = setup();
    withLive(ctx, [], [
      { ebayAccountId: 'account-1', sku: 'sku-listing-1', itemId: '222', site: 'AU', currency: 'AUD' },
      { ebayAccountId: 'account-2', sku: 'sku-listing-1', itemId: '333', site: null, currency: 'USD' },
    ]);

    await bulk(ctx.service, true);

    expect(ctx.publishQueue.addBulk.mock.calls[0][0]).toHaveLength(1);
    expect(ctx.targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ ebayAccountId: 'account-1', status: 'pending' }),
    );
    expect(ctx.targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ ebayAccountId: 'account-2', status: 'skipped' }),
    );
  });

  it('updates a live listing Omni published, and leaves a mirror-only one alone', async () => {
    const ctx = setup();
    withLive(
      ctx,
      [
        {
          ebayAccountId: 'account-1',
          marketplaceId: 'EBAY_US',
          catalogProductId: 'catalog-listing-1',
          listingId: '111',
        },
      ],
      [{ ebayAccountId: 'account-2', sku: 'sku-listing-1', itemId: '333', site: 'US', currency: 'USD' }],
    );

    await bulk(ctx.service);

    expect(ctx.publishQueue.addBulk.mock.calls[0][0]).toHaveLength(1);
    expect(ctx.targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ ebayAccountId: 'account-1', status: 'pending' }),
    );
    expect(ctx.targetRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ebayAccountId: 'account-2',
        status: 'skipped',
        resultPayload: expect.objectContaining({
          duplicateExistingListingId: '333',
          warnings: [expect.stringContaining('not published from Omni Core')],
        }),
      }),
    );
  });

  it('closes the job at once when every target is already live', async () => {
    const ctx = setup();
    withLive(ctx, [], [
      { ebayAccountId: 'account-1', sku: 'sku-listing-1', itemId: '1', site: 'US', currency: 'USD' },
      { ebayAccountId: 'account-2', sku: 'sku-listing-1', itemId: '2', site: 'US', currency: 'USD' },
    ]);
    (ctx.jobRepo as any).update = jest.fn().mockResolvedValue({});

    const result = await bulk(ctx.service, true);

    expect(result.job.status).toBe('completed');
    expect(ctx.publishQueue.addBulk).toHaveBeenCalledWith([]);
  });

  it('rejects a disabled marketplace before creating or queuing a target', async () => {
    const { service, targetRepo, publishQueue } = setup();
    await expect(
      service.createBulkPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        listingIds: ['listing-1'],
        storeIds: ['store-1'],
        marketplaceByStore: { 'store-1': 'EBAY_GB' },
      }),
    ).rejects.toThrow('The requested marketplace is not enabled');
    expect(targetRepo.create).not.toHaveBeenCalled();
    expect(publishQueue.addBulk).not.toHaveBeenCalled();
  });

  it('throws when none of the listings can be resolved', async () => {
    const { service } = setup();
    (service as any).publishResolver.resolve = jest
      .fn()
      .mockResolvedValue(null);

    await expect(
      service.createBulkPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        listingIds: ['listing-1', 'listing-2'],
        storeIds: ['store-1'],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('enforces the 20,000 daily listing/store target quota', async () => {
    const { service } = setup(19_999);

    await expect(
      service.createBulkPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        listingIds: ['listing-1'],
        storeIds: ['store-1', 'store-2'],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a bulk job before writing targets when eBay has too few AddItem calls left', async () => {
    const { service, targetRepo, publishQueue, tradingQuota } = setup(0, 20);
    tradingQuota.getCreateCapacity.mockResolvedValue({
      remaining: 21,
      limit: 100_000,
      reset: new Date('2026-10-08T07:00:00.000Z'),
    });

    await expect(
      service.createBulkPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        listingIds: ['listing-1'],
        storeIds: ['store-1', 'store-2'],
      }),
    ).rejects.toThrow(/eBay Trading API allowance is low/);
    expect(targetRepo.save).not.toHaveBeenCalled();
    expect(publishQueue.addBulk).not.toHaveBeenCalled();
  });

  it('rejects a single native publish before writing a job when the allowance is low', async () => {
    const { service, jobRepo, tradingQuota } = setup(20);
    tradingQuota.getCreateCapacity.mockResolvedValue({
      remaining: 20,
      limit: 100_000,
      reset: new Date('2026-10-08T07:00:00.000Z'),
    });

    await expect(
      service.createPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        catalogProductId: 'catalog-1',
        targets: [{ ebayAccountId: 'account-1', marketplaceId: 'EBAY_US' }],
      }),
    ).rejects.toThrow(/eBay Trading API allowance is low/);
    expect(jobRepo.save).not.toHaveBeenCalled();
  });

  it('creates new listings from the AddItem pool even when the shared Trading pool is empty', async () => {
    const { service, targetRepo, publishQueue, tradingQuota } = setup(0, 0);
    tradingQuota.getPublishCapacity.mockResolvedValue({
      remaining: 0,
      limit: 5_000,
      reset: new Date('2026-12-17T08:00:00.000Z'),
    });

    const result = await service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1', 'listing-2'],
      storeIds: ['store-1', 'store-2'],
    });

    expect(result.targetCount).toBe(4);
    expect(tradingQuota.getCreateCapacity).toHaveBeenCalled();
    expect(tradingQuota.getPublishCapacity).not.toHaveBeenCalled();
    expect(targetRepo.save).toHaveBeenCalled();
    expect(publishQueue.addBulk).toHaveBeenCalled();
  });

  it('checks the shared pool before revising an existing Trading listing', async () => {
    const { service, jobRepo, tradingQuota, publishResolver } = setup(0, 0, [
      {
        ebayAccountId: 'account-1',
        marketplaceId: 'EBAY_US',
        catalogProductId: 'catalog-other',
        internalSku: 'BLA-1',
      },
    ]);
    publishResolver.resolve.mockResolvedValue({
      snapshot: { catalogProductId: 'catalog-1', sku: 'BLA-1' },
    });
    tradingQuota.getPublishCapacity.mockResolvedValue({
      remaining: 100,
      limit: 5_000,
      reset: new Date('2026-12-17T08:00:00.000Z'),
    });

    await expect(
      service.createPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        catalogProductId: 'catalog-1',
        targets: [{ ebayAccountId: 'account-1', marketplaceId: 'EBAY_US' }],
      }),
    ).rejects.toThrow(/eBay Trading API allowance is low/);
    expect(tradingQuota.getCreateCapacity).not.toHaveBeenCalled();
    expect(jobRepo.save).not.toHaveBeenCalled();
  });

  it('does not hold fashion Inventory publishes behind the Trading allowance', async () => {
    const { service, targetRepo, publishQueue, tradingQuota, publishResolver } =
      setup(0, 0);
    publishResolver.resolve.mockImplementation(async (id: string) => ({
      snapshot: { catalogProductId: `catalog-${id}`, sku: `SKU-${id}`, vertical: 'fashion' },
    }));
    tradingQuota.getPublishCapacity.mockResolvedValue({
      remaining: 0,
      limit: 5_000,
      reset: new Date('2026-12-12T08:00:00.000Z'),
    });

    const result = await service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1', 'listing-2'],
      storeIds: ['store-1', 'store-2'],
    });

    expect(result.targetCount).toBe(4);
    expect(tradingQuota.getPublishCapacity).not.toHaveBeenCalled();
    expect(tradingQuota.getCreateCapacity).not.toHaveBeenCalled();
    expect(targetRepo.save).toHaveBeenCalled();
    expect(publishQueue.addBulk).toHaveBeenCalled();
  });

  it('publishes a new fashion listing through a native store when Trading is at 0', async () => {
    const { service, jobRepo, tradingQuota, publishResolver } = setup(0);
    publishResolver.resolve.mockResolvedValue({
      snapshot: { catalogProductId: 'catalog-1', sku: 'AVP-1', vertical: 'fashion' },
    });
    tradingQuota.getPublishCapacity.mockResolvedValue({
      remaining: 0,
      limit: 5_000,
      reset: new Date('2026-12-12T08:00:00.000Z'),
    });
    (service as any).targetRepo.save = jest.fn(async (value: unknown) => value);
    (service as any).targetRepo.find = jest.fn().mockResolvedValue([]);

    await service.createPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      catalogProductId: 'catalog-1',
      targets: [{ ebayAccountId: 'account-1', marketplaceId: 'EBAY_US' }],
    });

    expect(tradingQuota.getPublishCapacity).not.toHaveBeenCalled();
    expect(jobRepo.save).toHaveBeenCalled();
  });

  it('still checks the allowance for a fashion listing that lives only on Trading', async () => {
    const { service, jobRepo, tradingQuota, publishResolver } = setup(0, 0, [
      {
        ebayAccountId: 'account-1',
        marketplaceId: 'EBAY_US',
        catalogProductId: 'catalog-other',
        internalSku: 'AVP-1',
      },
    ]);
    publishResolver.resolve.mockResolvedValue({
      snapshot: { catalogProductId: 'catalog-1', sku: 'AVP-1', vertical: 'fashion' },
    });
    tradingQuota.getPublishCapacity.mockResolvedValue({
      remaining: 0,
      limit: 5_000,
      reset: new Date('2026-12-12T08:00:00.000Z'),
    });

    await expect(
      service.createPublishJob({
        organizationId: 'org-1',
        requestedByUserId: 'user-1',
        catalogProductId: 'catalog-1',
        targets: [{ ebayAccountId: 'account-1', marketplaceId: 'EBAY_US' }],
      }),
    ).rejects.toThrow(/eBay Trading API allowance is low/);
    expect(jobRepo.save).not.toHaveBeenCalled();
  });

  it('persists shared bulk profile names for every listing/store target', async () => {
    const { service, targetRepo } = setup();

    await service.createBulkPublishJob({
      organizationId: 'org-1',
      requestedByUserId: 'user-1',
      listingIds: ['listing-1'],
      storeIds: ['store-1', 'store-2'],
      policyOverrides: {
        requestedFulfillmentPolicyName: 'B&I Shipping',
        requestedPaymentPolicyName: 'Immediate Payment',
        requestedReturnPolicyName: '30 Day Returns',
      },
    });

    expect(targetRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      resultPayload: {
        sourceListingId: 'listing-1',
        policyOverrides: {
          requestedFulfillmentPolicyName: 'B&I Shipping',
          requestedPaymentPolicyName: 'Immediate Payment',
          requestedReturnPolicyName: '30 Day Returns',
        },
      },
    }));
  });

  it('normalizes target error payloads for shared catalog progress', async () => {
    const { service, targetRepo } = setup();
    (service as any).jobRepo.findOne = jest.fn().mockResolvedValue({ id: 'job-1' });
    (targetRepo as any).find = jest.fn().mockResolvedValue([{
      id: 'target-1',
      catalogProductId: 'catalog-1',
      ebayAccountId: 'account-1',
      marketplaceId: 'EBAY_US',
      vertical: 'business_industrial',
      status: 'failed',
      errorPayload: { message: 'eBay rejected the category' },
      ebayAccount: { primaryStoreId: 'store-1', primaryStore: { storeName: 'B&I Store' } },
    }]);

    const [target] = await service.getJobTargets('job-1', 'org-1');

    expect(target).toEqual(expect.objectContaining({
      errorMessage: 'eBay rejected the category',
      lastErrorMessage: 'eBay rejected the category',
    }));
  });
});

describe('EbayMultiStoreListingService.checkListingForStores (slice 4)', () => {
  function setup() {
    const accountRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'account-au',
          primaryStoreId: 'store-au',
          primaryStore: { ebayMarketplaceId: 'EBAY_AU', config: {} },
        },
      ]),
    };
    const validation = {
      validatePublish: jest.fn().mockResolvedValue({
        status: 'valid',
        errors: [],
        warnings: ['Policy default used'],
      }),
    };
    const builder = {
      build: jest.fn().mockResolvedValue({
        blockingErrors: [],
        warnings: [
          'Price converted from the US version (100) to 155 for EBAY_AU',
        ],
        publishRequest: {
          listingId: 'row-au',
          title: 'AU title',
          price: 155,
          currency: 'AUD',
          quantity: 2,
          categoryId: '33637',
        },
        policyNames: {
          shipping: 'BLAP shipping policy 15KG / 0823',
          return: 'Salvage return',
          payment: 'Salvage payment',
        },
      }),
    };
    const service = new EbayMultiStoreListingService(
      {} as any,
      {} as any,
      accountRepo as any,
      { get: jest.fn((_key, fallback) => fallback) } as any,
      validation as any,
      {
        resolve: jest.fn(async () => ({
          snapshot: { catalogProductId: 'cp-1' },
        })),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      builder as any,
    );
    return { service, validation, builder };
  }

  it('runs the worker validation and a read-only build per store', async () => {
    const { service, validation, builder } = setup();
    const { results } = await service.checkListingForStores({
      organizationId: 'org-1',
      listingId: 'row-us',
      storeIds: ['store-au', 'store-gone'],
      policyOverrides: { requestedFulfillmentPolicyName: 'Free 7-day' },
    });

    expect(validation.validatePublish).toHaveBeenCalledWith(
      expect.objectContaining({
        catalogProductId: 'cp-1',
        marketplaceId: 'EBAY_AU',
      }),
    );
    expect(builder.build).toHaveBeenCalledWith(
      expect.objectContaining({
        catalogProductId: 'cp-1',
        sourceListingId: 'row-us',
        marketplaceId: 'EBAY_AU',
        readOnly: true,
        policyOverrides: { requestedFulfillmentPolicyName: 'Free 7-day' },
      }),
    );
    expect(results[0]).toMatchObject({
      storeId: 'store-au',
      status: 'warnings',
      listing: { listingRecordId: 'row-au', price: 155, currency: 'AUD' },
      policies: {
        shipping: 'BLAP shipping policy 15KG / 0823',
        return: 'Salvage return',
        payment: 'Salvage payment',
      },
    });
    expect(results[1]).toMatchObject({
      storeId: 'store-gone',
      status: 'blocked',
      policies: null,
    });
  });
});
