import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import {
  EbayPublishService,
  shouldAppendNewConditionImages,
  type PublishRequest,
} from './ebay-publish.service.js';
import { conflictSafeSkuFor } from './ebay-sku.util.js';

/* ── Helpers ── */

function createRepo<T extends Record<string, unknown>>() {
  return {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findOneBy: jest.fn().mockResolvedValue(null),
    findOneByOrFail: jest.fn(),
    create: jest.fn((d: Partial<T>) => ({ id: 'new-id', ...d }) as T),
    save: jest.fn((d: T) => Promise.resolve({ id: 'saved-id', ...d } as T)),
    update: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    count: jest.fn().mockResolvedValue(0),
  } as unknown as Repository<T>;
}

function mockInventoryApi() {
  let compatibility: { compatibleProducts: unknown[] } = {
    compatibleProducts: [],
  };
  let item: Record<string, unknown> | null = null;
  let offer: Record<string, unknown> | null = null;
  const notFound = Object.assign(new Error('status code 404'), {
    response: { status: 404 },
  });
  return {
    createOrReplaceItem: jest.fn().mockImplementation((_storeId, _sku, payload) => {
      item = payload;
      return Promise.resolve(undefined);
    }),
    getItem: jest.fn().mockImplementation(() =>
      item ? Promise.resolve(item) : Promise.reject(notFound),
    ),
    createOffer: jest.fn().mockImplementation((_storeId, payload) => {
      offer = { ...payload, offerId: 'offer-123' };
      return Promise.resolve({ offerId: 'offer-123' });
    }),
    updateOffer: jest.fn().mockImplementation((_storeId, _offerId, payload) => {
      offer = { ...(offer ?? {}), ...payload, offerId: 'offer-123' };
      return Promise.resolve(undefined);
    }),
    publishOffer: jest.fn().mockResolvedValue({ listingId: 'listing-456' }),
    setCompatibility: jest
      .fn()
      .mockImplementation((_storeId, _sku, payload) => {
        compatibility = payload;
        return Promise.resolve(undefined);
      }),
    getCompatibility: jest
      .fn()
      .mockImplementation(() => Promise.resolve(compatibility)),
    deleteCompatibility: jest.fn().mockImplementation(() => {
      compatibility = { compatibleProducts: [] };
      return Promise.resolve(undefined);
    }),
    getOffer: jest.fn().mockImplementation(() =>
      Promise.resolve(offer ?? { offerId: 'offer-123' }),
    ),
    withdrawOffer: jest.fn().mockResolvedValue(undefined),
    bulkUpdatePriceQuantity: jest.fn().mockResolvedValue(undefined),
    ensureMerchantLocation: jest
      .fn()
      .mockImplementation((_storeId, preferredKey) =>
        Promise.resolve(preferredKey ?? 'default-loc'),
      ),
    getOffersBySku: jest.fn().mockResolvedValue({ offers: [] }),
  };
}

function mockAuth() {
  return {
    getAccessToken: jest.fn().mockResolvedValue('test-token'),
    getApiBaseUrlForStore: jest.fn().mockResolvedValue('https://api.ebay.com'),
    getApiConfig: jest
      .fn()
      .mockReturnValue({ baseUrl: 'https://api.ebay.com', sandbox: false }),
  };
}

function mockEbayMediaApi() {
  return {
    hostImages: jest
      .fn()
      .mockImplementation((_storeId: string, imageUrls: string[]) =>
        Promise.resolve(imageUrls.map((url) => `https://i.ebayimg.com/hosted${url}`)),
      ),
    getNewConditionImageUrls: jest
      .fn()
      .mockResolvedValue([
        'https://s3.example.com/shared/new-condition-listing-images/a-F1.webp',
        'https://s3.example.com/shared/new-condition-listing-images/b-F2.webp',
        'https://s3.example.com/shared/new-condition-listing-images/c-F3.webp',
      ]),
    removeNewConditionImages: jest
      .fn()
      .mockImplementation((imageUrls: string[]) =>
        Promise.resolve(
          imageUrls.filter((url) => !url.includes('/new-condition-listing-images/')),
        ),
      ),
  };
}

function mockConfig(values: Record<string, string> = {}) {
  return {
    get: (key: string, fallback = '') => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function validRequest(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    listingId: 'listing-1',
    storeIds: ['store-1'],
    sku: 'SKU-001',
    title: 'Test Brake Pad',
    description: '<p>Great brake pad</p>',
    categoryId: '6028',
    condition: 'USED_EXCELLENT',
    price: 49.99,
    quantity: 5,
    imageUrls: ['https://img.example.com/1.jpg'],
    aspects: { Brand: ['TRW'], Type: ['Brake Pad'] },
    ...overrides,
  };
}

/* ── Tests ── */

describe('EbayPublishService', () => {
  it('routes every new non-fashion standard listing through the Trading API', () => {
    const service = Object.create(
      EbayPublishService.prototype,
    ) as EbayPublishService;
    expect(
      (
        service as unknown as { shouldUseTradingApi: (req: unknown) => boolean }
      ).shouldUseTradingApi(validRequest()),
    ).toBe(true);
  });

  describe('conflictSafeSkuFor', () => {
    it('maps canonical BLA SKUs to a deterministic postfix-free BLAP SKU', () => {
      expect(conflictSafeSkuFor('BLA-19279')).toBe('BLAP-19279');
      expect(conflictSafeSkuFor('BLA-A2123520202')).toBe('BLAP-A2123520202');
    });

    it('does not create a second fallback namespace or an invalid SKU', () => {
      expect(conflictSafeSkuFor('BLAP-19279')).toBeNull();
      expect(conflictSafeSkuFor('SKU-19279')).toBeNull();
      expect(conflictSafeSkuFor(`BLA-${'x'.repeat(50)}`)).toBeNull();
    });
  });

  describe('remote SKU ownership', () => {
    it('reclaims an unpublished orphan without changing the source projection', async () => {
      const store = {
        id: 'store-1',
        storeName: 'Test Store',
        config: { marketplace: 'EBAY_MOTORS_US' },
        ebayMarketplaceId: 'EBAY_MOTORS_US',
      };
      const account = {
        id: 'account-1',
        primaryStoreId: 'store-1',
        connectionSource: 'native_oauth',
      };
      inventoryApi.getItem.mockResolvedValue({
        product: { title: 'Stale unpublished item' },
      });
      inventoryApi.getOffersBySku.mockResolvedValue({ offers: [], total: 0 });
      catalogRepo.findOne = jest.fn().mockResolvedValue({ id: 'catalog-1' });
      listingRepo.findOne = jest.fn().mockResolvedValue(null);
      channelRepo.findOne = jest.fn().mockResolvedValue(null);

      await expect(
        (svc as any).assertRemoteSkuOwnership(
          'store-1',
          store,
          validRequest({ sku: 'AUD-Q7-1712-CC-G' }),
          account,
        ),
      ).resolves.toBeUndefined();
    });
  });

  let svc: EbayPublishService;
  let storeRepo: ReturnType<typeof createRepo>;
  let connectedAccountRepo: ReturnType<typeof createRepo>;
  let mpRepo: ReturnType<typeof createRepo>;
  let policyRepo: ReturnType<typeof createRepo>;
  let channelRepo: ReturnType<typeof createRepo>;
  let listingRepo: ReturnType<typeof createRepo>;
  let catalogRepo: ReturnType<typeof createRepo>;
  let ebayCategoryRepo: ReturnType<typeof createRepo>;
  let inventoryApi: ReturnType<typeof mockInventoryApi>;
  let auth: ReturnType<typeof mockAuth>;
  let ebayMedia: ReturnType<typeof mockEbayMediaApi>;
  let compatibilityReconciler: {
    syncInventory: jest.Mock;
    refreshPublishedOffer: jest.Mock;
    syncLiveListing: jest.Mock;
  };
  let marketplaceConfig: { require: jest.Mock };
  let taxonomyApi: {
    getCompatibilityProperties: jest.Mock;
    getCategorySubtree: jest.Mock;
  };

  beforeEach(() => {
    storeRepo = createRepo();
    connectedAccountRepo = createRepo();
    mpRepo = createRepo();
    policyRepo = createRepo();
    channelRepo = createRepo();
    listingRepo = createRepo();
    catalogRepo = createRepo();
    ebayCategoryRepo = createRepo();
    inventoryApi = mockInventoryApi();
    auth = mockAuth();
    ebayMedia = mockEbayMediaApi();
    compatibilityReconciler = {
      syncInventory: jest.fn().mockImplementation((storeId, sku, payload) =>
        payload
          ? inventoryApi.setCompatibility(storeId, sku, payload)
          : inventoryApi.deleteCompatibility(storeId, sku),
      ),
      refreshPublishedOffer: jest.fn().mockResolvedValue('listing-456'),
      syncLiveListing: jest.fn(),
    };
    marketplaceConfig = {
      require: jest.fn().mockImplementation((marketplaceId: string) => ({
        currency: marketplaceId === 'EBAY_DE' ? 'EUR' : 'USD',
        locale: marketplaceId === 'EBAY_DE' ? 'de_DE' : 'en_US',
        categoryTreeId: marketplaceId === 'EBAY_DE' ? '77' : '0',
        supportsMotorsFitment: marketplaceId !== 'EBAY_DE',
      })),
    };
    taxonomyApi = {
      getCompatibilityProperties: jest.fn().mockResolvedValue([]),
      getCategorySubtree: jest.fn().mockRejectedValue(new Error('not cached')),
    };

    svc = new EbayPublishService(
      mockConfig(),
      inventoryApi as any,
      { reviseFixedPriceItem: jest.fn().mockResolvedValue(undefined) } as any, // tradingApi
      taxonomyApi as any,
      {} as any, // taxonomyCache
      auth as any,
      {} as any, // sellAccount
      {
        ensureCompliantReturnPolicy: jest
          .fn()
          .mockResolvedValue({ action: 'picked', returnPolicyId: 'ret-1' }),
      } as any,
      {
        publish: jest.fn().mockResolvedValue({
          success: true,
          offerId: 'sp-offer',
          listingId: 'sp-listing',
        }),
      } as any,
      { ensurePoliciesFresh: jest.fn().mockResolvedValue({ ok: true }) } as any,
      {
        ensureFreshAccessToken: jest.fn(),
        refreshTokenFromSellerpundit: jest.fn(),
      } as any,
      {
        resolveMarketplaceForAccount: jest.fn().mockReturnValue('EBAY_US'),
      } as any,
      marketplaceConfig as any,
      {
        // eBay's vehicle list knows every vehicle asked about here.
        validateFitmentData: jest.fn(async (rows: Record<string, unknown>[]) => ({
          accepted: rows.map((row) => ({ ...row, MvlStatus: 'valid' })),
          apiUnavailable: false,
        })),
      } as any, // mvlService
      storeRepo as any,
      connectedAccountRepo as any,
      mpRepo as any,
      policyRepo as any,
      channelRepo as any,
      listingRepo as any,
      catalogRepo as any,
      ebayCategoryRepo as any,
      ebayMedia as any,
      compatibilityReconciler as any,
    );
  });

  describe('publish', () => {
    // These cover the Inventory API path; new listings otherwise use Trading.
    beforeEach(() => {
      (svc as any).shouldUseTradingApi = () => false;
      (inventoryApi as any).getLocation = jest.fn().mockResolvedValue(null);
    });

    it('treats an accepted Trading API revise response as success without a GetItem readback', async () => {
      const reviseFixedPriceItem = jest.fn().mockResolvedValue(undefined);
      (svc as any).tradingApi = { reviseFixedPriceItem };
      const channel = {
        listingId: '1234567890',
        internalSku: 'SKU-001',
      };

      const result = await (svc as any).reviseExistingTradingListing(
        { id: 'store-1', storeName: 'My Store' },
        'store-1',
        validRequest(),
        null,
        'EBAY_US',
        channel,
      );

      expect(result).toMatchObject({
        storeId: 'store-1',
        storeName: 'My Store',
        success: true,
        listingId: '1234567890',
      });
      expect(reviseFixedPriceItem).toHaveBeenCalledWith(
        'store-1',
        '1234567890',
        expect.any(Object),
        'EBAY_US',
      );
      expect(channelRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          channelPrice: '49.99',
          channelQuantity: 5,
          listingStatus: 'published',
        }),
      );
    });

    it('throws BadRequestException when storeIds is empty', async () => {
      await expect(svc.publish(validRequest({ storeIds: [] }))).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws when no images available', async () => {
      listingRepo.findOne = jest.fn().mockResolvedValue(null);
      catalogRepo.findOne = jest.fn().mockResolvedValue(null);

      await expect(
        svc.publish(validRequest({ imageUrls: [] })),
      ).rejects.toThrow(/image/);
    });

    it('publishes to a store successfully via direct eBay', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'TRW' });

      const results = await svc.publish(validRequest());

      expect(results).toHaveLength(1);
      expect(results[0].success).toBe(true);
      expect(results[0].listingId).toBe('listing-456');
      expect(inventoryApi.createOrReplaceItem).toHaveBeenCalled();
      expect(inventoryApi.createOffer).toHaveBeenCalled();
      expect(inventoryApi.publishOffer).toHaveBeenCalled();
      expect(compatibilityReconciler.refreshPublishedOffer).toHaveBeenCalledWith(
        'store-1',
        'offer-123',
        'SKU-001',
        undefined,
      );
      expect(compatibilityReconciler.syncLiveListing).not.toHaveBeenCalled();
      expect(ebayMedia.hostImages).toHaveBeenCalledWith(
        'store-1',
        ['https://img.example.com/1.jpg'],
      );
      expect(
        inventoryApi.createOrReplaceItem.mock.calls[0][2].product.imageUrls,
      ).toEqual(['https://i.ebayimg.com/hostedhttps://img.example.com/1.jpg']);
    });

    it('fails closed when the eBay SKU belongs to an unrelated remote item', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'TRW' });
      catalogRepo.findOne = jest.fn().mockResolvedValue({
        id: 'catalog-1',
        sku: 'SKU-001',
      });
      inventoryApi.getItem.mockResolvedValue({
        sku: 'SKU-001',
        product: {
          title: 'Unrelated Cadillac Part',
          imageUrls: ['https://img.example.com/unrelated.jpg'],
        },
        condition: 'USED_EXCELLENT',
        availability: { shipToLocationAvailability: { quantity: 1 } },
      });
      inventoryApi.getOffersBySku.mockResolvedValue({
        offers: [{ offerId: 'other-offer', listingId: 'other-listing' }],
        total: 1,
      });

      const results = await svc.publish(validRequest());

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('SKU collision');
      expect(inventoryApi.createOrReplaceItem).not.toHaveBeenCalled();
      expect(inventoryApi.createOffer).not.toHaveBeenCalled();
    });

    it('uses BLAP without a postfix when a canonical BLA SKU is occupied', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'TRW' });
      inventoryApi.getItem.mockResolvedValueOnce({
        sku: 'BLA-19279',
        product: { title: 'Unrelated remote part', imageUrls: [] },
      });

      const results = await svc.publish(validRequest({ sku: 'BLA-19279' }));

      expect(results[0]).toMatchObject({
        success: true,
        effectiveSku: 'BLAP-19279',
      });
      expect(inventoryApi.createOrReplaceItem.mock.calls[0][1]).toBe(
        'BLAP-19279',
      );
      expect(inventoryApi.createOffer.mock.calls[0][1].sku).toBe('BLAP-19279');
    });

    it('does not publish a store when eBay image hosting fails', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US' },
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      ebayMedia.hostImages.mockRejectedValueOnce(
        new Error('eBay Picture Services unavailable'),
      );

      const results = await svc.publish(validRequest());

      expect(results[0]).toMatchObject({
        success: false,
        error: 'eBay Picture Services unavailable',
      });
      expect(inventoryApi.createOrReplaceItem).not.toHaveBeenCalled();
    });

    it('resolves a Motors parent category to a verified leaf before creating the offer', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'Motors Store',
        config: { marketplace: 'EBAY_MOTORS_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);
      taxonomyApi.getCategorySubtree.mockResolvedValue({
        categorySubtreeNode: {
          category: { categoryId: '33707', categoryName: 'Controls' },
          categoryTreeNodeLevel: 3,
          leafCategoryTreeNode: false,
          childCategoryTreeNodes: [
            {
              category: {
                categoryId: '33716',
                categoryName: 'Switches & Controls',
              },
              categoryTreeNodeLevel: 4,
              leafCategoryTreeNode: true,
            },
          ],
        },
      });

      const results = await svc.publish(validRequest({ categoryId: '33707' }));

      expect(results[0].success).toBe(true);
      const offer = inventoryApi.createOffer.mock.calls[0][1];
      expect(offer.categoryId).toBe('33716');
    });

    it('uses and persists the known Motors leaf fallback when taxonomy is unavailable', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'Motors Store',
        config: { marketplace: 'EBAY_MOTORS_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({
        id: 'listing-1',
        customLabelSku: 'SKU-001',
      });
      catalogRepo.findOne = jest.fn().mockResolvedValue({
        id: 'catalog-1',
        sku: 'SKU-001',
        optimizationPayload: {},
      });

      const results = await svc.publish(validRequest({ categoryId: '33707' }));

      expect(results[0].success).toBe(true);
      const offer = inventoryApi.createOffer.mock.calls[0][1];
      expect(offer.categoryId).toBe('9886');
      expect(catalogRepo.update).toHaveBeenCalledWith(
        'catalog-1',
        expect.objectContaining({
          categoryId: '9886',
          categoryName: 'Other Car & Truck Parts & Accessories',
        }),
      );
      expect(listingRepo.update).toHaveBeenCalledWith(
        { customLabelSku: 'SKU-001' },
        expect.objectContaining({ categoryId: '9886' }),
      );
    });

    it('keeps the reviewed request title even when structured fields differ', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({
        cBrand: 'Lincon',
        cType: 'Wiper Switch',
        cOeOemPartNumber: 'SW-7032',
        extractedModel: 'MKS',
      });
      catalogRepo.findOne = jest.fn().mockResolvedValue({
        fitmentData: [
          { Make: 'Lincoln', Model: 'MKS', Year: '2013' },
          { Make: 'Lincoln', Model: 'MKS', Year: '2013' },
        ],
      });

      const results = await svc.publish(validRequest());

      expect(results[0].success).toBe(true);
      const itemArg = inventoryApi.createOrReplaceItem.mock.calls[0][2];
      expect(itemArg.product.title).toBe('Test Brake Pad');
    });

    it('preserves an explicit zero quantity for an out-of-stock listing', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({
        id: 'listing-1',
        customLabelSku: 'SKU-001',
        quantity: '0',
        cBrand: 'TRW',
      });

      await svc.publish(validRequest({ quantity: 0 }));

      const itemArg = inventoryApi.createOrReplaceItem.mock.calls[0][2];
      expect(itemArg.availability.shipToLocationAvailability.quantity).toBe(0);
    });

    it("adds a published listing to Omni's copy of eBay, and a failed one not", async () => {
      const store = {
        id: 'store-1',
        storeName: 'My Store',
        ebayMarketplaceId: 'EBAY_US',
      };
      const account = { id: 'acc-1', organizationId: 'org-1' };
      storeRepo.findOneBy = jest.fn().mockResolvedValue(store);
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(account);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);
      channelRepo.findOne = jest.fn().mockResolvedValue(null);
      ebayMedia.hostImages = jest
        .fn()
        .mockResolvedValue(['https://i.ebayimg.com/hosted.jpg']);
      const record = jest.fn().mockResolvedValue(undefined);
      const inner = svc as any;
      inner.publishedCopy = { record };
      inner.resolvePublishMarketplaceId = () => 'EBAY_US';
      inner.categoryRequiresCompatibility = () => Promise.resolve(false);
      inner.shouldUseTradingApi = () => true;
      inner.enrichPoliciesFromMarketplace = (_a: unknown, _s: unknown, r: unknown) =>
        Promise.resolve(r);
      const done = { storeId: 'store-1', storeName: 'My Store' };
      inner.publishViaTradingApi = jest
        .fn()
        .mockResolvedValueOnce({ ...done, success: true, listingId: '306', effectiveSku: 'SKU-001' })
        .mockResolvedValueOnce({ ...done, success: false, error: 'Refused' });

      expect((await svc.publish(validRequest()))[0].success).toBe(true);
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        store,
        account,
        expect.objectContaining({
          item: '306',
          sku: 'SKU-001',
          price: validRequest().price,
          imageUrls: ['https://i.ebayimg.com/hosted.jpg'],
        }),
      );
      expect((await svc.publish(validRequest()))[0].success).toBe(false);
      expect(record).toHaveBeenCalledTimes(1);
    });

    it('returns error when store not found', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);

      const results = await svc.publish(validRequest());
      expect(results).toHaveLength(1);
      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('not found');
    });

    it('sets compatibility data when fitment is provided', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_MOTORS_US' },
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);

      const req = validRequest({
        compatibility: {
          compatibleProducts: [
            {
              compatibilityProperties: [
                { name: 'Make', value: 'Toyota' },
                { name: 'Model', value: 'Camry' },
                { name: 'Year', value: '2018' },
              ],
            },
          ],
        },
      });

      await svc.publish(req);
      expect(inventoryApi.setCompatibility).toHaveBeenCalledWith(
        'store-1',
        expect.any(String),
        req.compatibility,
      );
    });

    it('derives compatibility from catalog product fitment when listing record has none', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({
        id: 'l-1',
        customLabelSku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        cBrand: 'TRW',
      });
      catalogRepo.findOne = jest.fn().mockResolvedValue({
        id: 'cp-1',
        sku: 'SKU-001',
        fitmentData: [
          { Make: 'Toyota', Model: 'Camry', Year: '2018', Trim: 'LE' },
        ],
      });

      const req = validRequest({ compatibility: undefined });

      await svc.publish(req);
      expect(inventoryApi.setCompatibility).toHaveBeenCalledWith(
        'store-1',
        expect.any(String),
        {
          compatibleProducts: [
            {
              compatibilityProperties: [
                { name: 'Make', value: 'Toyota' },
                { name: 'Model', value: 'Camry' },
                { name: 'Year', value: '2018' },
                { name: 'Trim', value: 'LE' },
              ],
            },
          ],
        },
      );
    });

    it('omits compatibility for a marketplace that does not support Motors fitment', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'German Store',
        config: { marketplace: 'EBAY_DE', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);

      await svc.publish(
        validRequest({
          compatibility: {
            compatibleProducts: [
              {
                compatibilityProperties: [
                  { name: 'Make', value: 'Mini' },
                  { name: 'Model', value: 'Cooper' },
                  { name: 'Year', value: '2018' },
                ],
              },
            ],
          },
        }),
      );

      expect(inventoryApi.setCompatibility).not.toHaveBeenCalled();
      expect(inventoryApi.publishOffer).toHaveBeenCalled();
    });

    it('blocks a fitment-capable Motors category when structured rows are missing', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'TRW' });
      catalogRepo.findOne = jest.fn().mockResolvedValue(null);
      taxonomyApi.getCompatibilityProperties.mockResolvedValue([
        { propertyName: 'Year', localizedPropertyName: 'Year' },
        { propertyName: 'Make', localizedPropertyName: 'Make' },
        { propertyName: 'Model', localizedPropertyName: 'Model' },
      ]);

      const results = await svc.publish(
        validRequest({ compatibility: undefined }),
      );

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('takes vehicle compatibility');
      expect(inventoryApi.publishOffer).not.toHaveBeenCalled();
    });

    it('publishes without compatibility when the seller chooses to', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'TRW' });
      catalogRepo.findOne = jest.fn().mockResolvedValue(null);
      taxonomyApi.getCompatibilityProperties.mockResolvedValue([
        { propertyName: 'Make', localizedPropertyName: 'Make' },
      ]);

      const results = await svc.publish(
        validRequest({ compatibility: undefined, allowWithoutFitment: true }),
      );

      expect(results[0].error ?? '').not.toContain('takes vehicle compatibility');
    });

    it('does not publish when eBay compatibility readback is missing rows', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'TRW' });
      inventoryApi.getCompatibility = jest.fn().mockResolvedValue({
        compatibleProducts: [],
      });

      const results = await svc.publish(
        validRequest({
          compatibility: {
            compatibleProducts: [
              {
                compatibilityProperties: [
                  { name: 'Year', value: '2018' },
                  { name: 'Make', value: 'Toyota' },
                  { name: 'Model', value: 'Camry' },
                ],
              },
            ],
          },
        }),
      );

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('compatibility verification failed');
      expect(inventoryApi.publishOffer).not.toHaveBeenCalled();
    });

    it('handles offer-already-exists (25002) by updating existing offer', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'My Store',
        config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
        locationKey: 'default-loc',
        fulfillmentPolicyId: 'fp-1',
        paymentPolicyId: 'pp-1',
        returnPolicyId: 'rp-1',
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);

      const error25002 = Object.assign(new Error('Offer exists'), {
        response: {
          data: {
            errors: [
              {
                errorId: 25002,
                parameters: [{ name: 'offerId', value: 'existing-offer' }],
              },
            ],
          },
        },
      });
      inventoryApi.createOffer = jest.fn().mockRejectedValue(error25002);

      const results = await svc.publish(validRequest());
      expect(inventoryApi.updateOffer).toHaveBeenCalledWith(
        'store-1',
        'existing-offer',
        expect.any(Object),
      );
      expect(results[0].success).toBe(true);
    });

    it('processes multiple stores', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        id: 'store-1',
        storeName: 'Store A',
        config: { marketplace: 'EBAY_US' },
      });
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue(null);

      const results = await svc.publish(
        validRequest({ storeIds: ['store-1', 'store-1'] }),
      );
      expect(results).toHaveLength(2);
    });
  });

  describe('endListing', () => {
    it('calls withdrawOffer', async () => {
      await svc.endListing('store-1', 'offer-123');
      expect(inventoryApi.withdrawOffer).toHaveBeenCalledWith(
        'store-1',
        'offer-123',
      );
    });
  });

  describe('updatePriceQuantity', () => {
    it('delegates to inventoryApi.bulkUpdatePriceQuantity', async () => {
      await svc.updatePriceQuantity('store-1', [
        { offerId: 'offer-1', price: 29.99, quantity: 10 },
      ]);
      expect(inventoryApi.bulkUpdatePriceQuantity).toHaveBeenCalledWith(
        'store-1',
        expect.any(Array),
      );
    });
  });

  describe('stubPublishRequest', () => {
    it('creates minimal request with listing ID as SKU', () => {
      const req = svc.stubPublishRequest('listing-123', ['store-1']);
      expect(req.listingId).toBe('listing-123');
      expect(req.sku).toBe('listing-123');
      expect(req.storeIds).toEqual(['store-1']);
      expect(req.condition).toBe('NEW'); // placeholder
      expect(req.price).toBe(0);
    });
  });

  describe('publishByListingIds', () => {
    it('throws when storeIds empty', async () => {
      await expect(svc.publishByListingIds(['l-1'], [])).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('buildInventoryItem (private)', () => {
    it('maps condition correctly', () => {
      const item = (svc as any).buildInventoryItem(
        validRequest({ condition: 'USED_EXCELLENT' }),
        { config: { marketplace: 'EBAY_US' } },
      );
      expect(item.condition).toBe('USED_EXCELLENT');
      expect(item.availability.shipToLocationAvailability.quantity).toBe(5);
    });

    it('localizes aspects for DE marketplace', () => {
      const item = (svc as any).buildInventoryItem(
        validRequest({ aspects: { Brand: ['Bosch'], Type: ['Filter'] } }),
        { config: { marketplace: 'EBAY_DE' } },
      );
      // Should have German aspect names
      expect(item.product.aspects).toBeDefined();
    });
  });

  describe('buildOffer (private)', () => {
    it('uses GTC listing duration for FIXED_PRICE', () => {
      const offer = (svc as any).buildOffer(validRequest(), {
        config: { marketplace: 'EBAY_US' },
      });
      expect(offer.listingDuration).toBe('GTC');
      expect(offer.format).toBe('FIXED_PRICE');
      expect(offer.pricingSummary.price.value).toBe('49.99');
    });
  });

  describe('New-condition cards at the publish boundary', () => {
    const store = (verticalConfig: Record<string, unknown> | null) => ({
      id: 'store-1',
      storeName: 'My Store',
      verticalConfig,
      config: { marketplace: 'EBAY_US', locationKey: 'default-loc' },
      fulfillmentPolicyId: 'fp-1',
      paymentPolicyId: 'pp-1',
      returnPolicyId: 'rp-1',
    });

    it('publishes a NEW fashion listing without the cards and strips copied ones', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue(store(null));
      connectedAccountRepo.findOne = jest.fn().mockResolvedValue(null);
      listingRepo.findOne = jest.fn().mockResolvedValue({ cBrand: 'Ralph Lauren' });

      const results = await svc.publish(
        validRequest({
          condition: 'NEW',
          vertical: 'fashion',
          imageUrls: [
            'https://img.example.com/shirt.jpg',
            'https://s3.example.com/shared/new-condition-listing-images/a-F1.webp',
          ],
        }),
      );

      expect(results[0].success).toBe(true);
      expect(ebayMedia.getNewConditionImageUrls).not.toHaveBeenCalled();
      expect(
        inventoryApi.createOrReplaceItem.mock.calls[0][2].product.imageUrls,
      ).toEqual(['https://i.ebayimg.com/hostedhttps://img.example.com/shirt.jpg']);
    });

    it('never requests the cards on a fashion-only store, even with no vertical', async () => {
      storeRepo.findOneBy = jest
        .fn()
        .mockResolvedValue(store({ enabledVerticals: ['fashion'] }));
      await (svc as any)
        .publishToStore('store-1', validRequest({ condition: 'NEW' }))
        .catch(() => undefined);
      expect(ebayMedia.getNewConditionImageUrls).not.toHaveBeenCalled();
      expect(ebayMedia.removeNewConditionImages).toHaveBeenCalled();
    });

    it('uses the catalog or listing vertical passed by publish()', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue(store(null));
      await (svc as any)
        .publishToStore('store-1', validRequest({ condition: 'NEW' }), 'fashion')
        .catch(() => undefined);
      expect(ebayMedia.getNewConditionImageUrls).not.toHaveBeenCalled();
    });

    it('still appends the cards to a NEW automotive listing on a legacy store', async () => {
      storeRepo.findOneBy = jest.fn().mockResolvedValue(store(null));
      await (svc as any)
        .publishToStore('store-1', validRequest({ condition: 'NEW' }))
        .catch(() => undefined);
      expect(ebayMedia.getNewConditionImageUrls).toHaveBeenCalled();
      expect(ebayMedia.removeNewConditionImages).not.toHaveBeenCalled();
    });
  });

  describe("a store's listing design", () => {
    const store = {
      id: 'store-1',
      storeName: 'My Store',
      config: { marketplace: 'EBAY_US' },
    };

    it('goes on the listing, while the inventory item keeps the plain text', () => {
      const req = validRequest({ listingHtml: '<div>Design</div>' });
      expect((svc as any).buildOffer(req, store).listingDescription).toBe(
        '<div>Design</div>',
      );
      expect((svc as any).buildInventoryItem(req, store).product.description).toBe(
        '<p>Great brake pad</p>',
      );
      expect(
        (svc as any).buildOffer(validRequest(), store).listingDescription,
      ).toBe('<p>Great brake pad</p>');
    });

    it('is made per store with the vehicles the site itself does not take', async () => {
      const forPublish = jest.fn().mockResolvedValue('<div>Design</div>');
      (svc as any).storeDesigns = { forPublish };
      storeRepo.findOneBy = jest.fn().mockResolvedValue({
        ...store,
        ebayMarketplaceId: 'EBAY_DE',
        config: { marketplace: 'EBAY_DE' },
      });
      const compatibility = {
        compatibleProducts: [
          { compatibilityProperties: [{ name: 'Make', value: 'Audi' }] },
        ],
      };
      await (svc as any)
        .publishToStore('store-1', validRequest({ compatibility }))
        .catch(() => undefined);
      expect(forPublish).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'store-1', storeName: 'My Store' }),
        'EBAY_DE',
        expect.objectContaining({ compatibility }),
      );
    });

    it('is sent when a listing on eBay is revised', async () => {
      const reviseFixedPriceItem = jest.fn().mockResolvedValue(undefined);
      (svc as any).tradingApi = { reviseFixedPriceItem };
      await (svc as any).reviseExistingTradingListing(
        store,
        'store-1',
        validRequest({ listingHtml: '<div>Design</div>' }),
        null,
        'EBAY_US',
        { listingId: '1', internalSku: 'SKU-001' },
      );
      expect(reviseFixedPriceItem.mock.calls[0][2].description).toBe(
        '<div>Design</div>',
      );
    });
  });

  describe('shouldAppendNewConditionImages', () => {
    const fashionStore = { verticalConfig: { enabledVerticals: ['fashion'] } };
    const mixedStore = {
      verticalConfig: { enabledVerticals: ['automotive', 'fashion'] },
    };

    it('appends the auto-parts cards to NEW automotive listings', () => {
      expect(
        shouldAppendNewConditionImages({ condition: 'NEW', vertical: 'automotive' }, null),
      ).toBe(true);
      // Legacy requests with no vertical anywhere are automotive.
      expect(shouldAppendNewConditionImages({ condition: 'NEW' }, { verticalConfig: null })).toBe(
        true,
      );
    });

    it('never appends them to fashion or business & industrial listings', () => {
      expect(
        shouldAppendNewConditionImages({ condition: 'NEW', vertical: 'fashion' }, mixedStore),
      ).toBe(false);
      expect(
        shouldAppendNewConditionImages(
          { condition: 'NEW', vertical: 'business_industrial' },
          null,
        ),
      ).toBe(false);
    });

    it('uses the catalog vertical when the request has none', () => {
      expect(shouldAppendNewConditionImages({ condition: 'NEW' }, mixedStore, 'fashion')).toBe(
        false,
      );
    });

    it('never appends them on a fashion-only store', () => {
      expect(shouldAppendNewConditionImages({ condition: 'NEW' }, fashionStore)).toBe(false);
    });

    it('skips non-NEW conditions', () => {
      expect(
        shouldAppendNewConditionImages(
          { condition: 'USED_EXCELLENT', vertical: 'automotive' },
          null,
        ),
      ).toBe(false);
    });
  });

  describe('fallbackConditionForCategory (private)', () => {
    it('maps USED_GOOD to USED_EXCELLENT', () => {
      const result = (svc as any).fallbackConditionForCategory(
        validRequest({ condition: 'USED_GOOD' }),
      );
      expect(result).toBe('USED_EXCELLENT');
    });

    it('returns undefined for NEW condition', () => {
      const result = (svc as any).fallbackConditionForCategory(
        validRequest({ condition: 'NEW' }),
      );
      expect(result).toBeUndefined();
    });

    it('returns undefined for USED_EXCELLENT (already the fallback)', () => {
      const result = (svc as any).fallbackConditionForCategory(
        validRequest({ condition: 'USED_EXCELLENT' }),
      );
      expect(result).toBeUndefined();
    });
  });

  describe('validateDirectOffer (private)', () => {
    it('returns error for missing fulfillment policy', () => {
      const error = (svc as any).validateDirectOffer(
        {
          listingPolicies: { paymentPolicyId: 'p', returnPolicyId: 'r' },
          categoryId: '6028',
          merchantLocationKey: 'loc',
        },
        { storeName: 'Test' },
      );
      expect(error).toContain('fulfillment');
    });

    it('returns error for missing category', () => {
      const error = (svc as any).validateDirectOffer(
        {
          listingPolicies: {
            fulfillmentPolicyId: 'f',
            paymentPolicyId: 'p',
            returnPolicyId: 'r',
          },
          categoryId: '',
          merchantLocationKey: 'loc',
        },
        { storeName: 'Test' },
      );
      expect(error).toContain('category');
    });

    it('returns null when all fields are valid', () => {
      const error = (svc as any).validateDirectOffer(
        {
          listingPolicies: {
            fulfillmentPolicyId: 'f',
            paymentPolicyId: 'p',
            returnPolicyId: 'r',
          },
          categoryId: '6028',
          merchantLocationKey: 'loc',
        },
        { storeName: 'Test' },
      );
      expect(error).toBeNull();
    });
  });

  describe('business policy resolution', () => {
    const account = {
      id: 'acct-1',
      connectionSource: 'native_oauth',
      organizationId: 'org-1',
    };
    const store = {
      id: 'store-1',
      storeName: 'My Store',
      ebayMarketplaceId: 'EBAY_US',
      config: { marketplace: 'EBAY_US' },
      locationKey: 'loc-1',
    };

    it('prefers exact profile-name matches and does not rewrite store defaults', async () => {
      mpRepo.findOne = jest.fn().mockResolvedValue({
        enabled: true,
        defaultInventoryLocationKey: 'loc-1',
        defaultFulfillmentPolicyId: '10000000001',
        defaultPaymentPolicyId: '10000000002',
        defaultReturnPolicyId: '10000000003',
      });
      policyRepo.find = jest.fn().mockResolvedValue([
        {
          policyType: 'fulfillment',
          name: 'Shipping 4 KG',
          ebayPolicyId: '20000000001',
          isDefault: false,
          rawPayload: {},
        },
        {
          policyType: 'payment',
          name: 'Managed Payments',
          ebayPolicyId: '20000000002',
          isDefault: false,
          rawPayload: {},
        },
        {
          policyType: 'return',
          name: 'Returns 30 Days',
          ebayPolicyId: '20000000003',
          isDefault: false,
          rawPayload: {},
        },
      ]);

      const result = await (svc as any).enrichPoliciesFromMarketplace(
        account,
        store,
        validRequest({
          fulfillmentPolicyId: '10000000001',
          paymentPolicyId: '10000000002',
          returnPolicyId: '10000000003',
          requestedFulfillmentPolicyName: 'shipping 4 kg',
          requestedPaymentPolicyName: 'Managed Payments',
          requestedReturnPolicyName: 'Returns 30 Days',
          merchantLocationKey: 'loc-1',
        }),
      );

      expect(result.fulfillmentPolicyId).toBe('20000000001');
      expect(result.paymentPolicyId).toBe('20000000002');
      expect(result.returnPolicyId).toBe('20000000003');
      expect(mpRepo.save).not.toHaveBeenCalled();
    });

    it('revalidates a persisted eBay location key before publishing', async () => {
      const mpRow = {
        enabled: true,
        defaultInventoryLocationKey: 'stale-location',
        defaultFulfillmentPolicyId: '10000000001',
        defaultPaymentPolicyId: '10000000002',
        defaultReturnPolicyId: '10000000003',
      };
      mpRepo.findOne = jest.fn().mockResolvedValue(mpRow);
      inventoryApi.ensureMerchantLocation.mockResolvedValue('AE_Dubai');

      const result = await (svc as any).enrichPoliciesFromMarketplace(
        account,
        store,
        validRequest({
          merchantLocationKey: 'stale-location',
          fulfillmentPolicyId: '10000000001',
          paymentPolicyId: '10000000002',
          returnPolicyId: '10000000003',
        }),
      );

      expect(inventoryApi.ensureMerchantLocation).toHaveBeenCalledWith(
        'store-1',
        'stale-location',
      );
      expect(result.merchantLocationKey).toBe('AE_Dubai');
      expect(mpRow.defaultInventoryLocationKey).toBe('AE_Dubai');
      expect(mpRepo.save).toHaveBeenCalledWith(mpRow);
    });

    it('blocks a missing named profile instead of using the default', async () => {
      mpRepo.findOne = jest.fn().mockResolvedValue({
        enabled: true,
        defaultInventoryLocationKey: 'loc-1',
        defaultFulfillmentPolicyId: '10000000001',
        defaultPaymentPolicyId: '10000000002',
        defaultReturnPolicyId: '10000000003',
      });
      policyRepo.find = jest.fn().mockResolvedValue([
        {
          policyType: 'payment',
          name: 'Managed Payments',
          ebayPolicyId: '20000000002',
          isDefault: false,
          rawPayload: {},
        },
        {
          policyType: 'return',
          name: 'Returns 30 Days',
          ebayPolicyId: '20000000003',
          isDefault: false,
          rawPayload: {},
        },
      ]);

      await expect(
        (svc as any).enrichPoliciesFromMarketplace(
          account,
          store,
          validRequest({
            requestedFulfillmentPolicyName: 'Missing Shipping Policy',
            requestedPaymentPolicyName: 'Managed Payments',
            requestedReturnPolicyName: 'Returns 30 Days',
            merchantLocationKey: 'loc-1',
          }),
        ),
      ).rejects.toThrow(/Missing Shipping Policy/);
    });
  });

  describe('Account API policy lists', () => {
    const store = {
      id: 'store-1',
      storeName: 'My Store',
      ebayMarketplaceId: 'EBAY_US',
      config: { marketplace: 'EBAY_US' },
    };
    const account = { id: 'acct-1', connectionSource: 'native_oauth' };

    function withSellAccount() {
      const policy = (id: string) => [
        { ebayPolicyId: id, name: 'Default', isDefault: true, raw: {} },
      ];
      const sellAccount = {
        listFulfillmentPolicies: jest
          .fn()
          .mockResolvedValue(policy('10000000001')),
        listPaymentPolicies: jest.fn().mockResolvedValue(policy('10000000002')),
        listReturnPolicies: jest.fn().mockResolvedValue(policy('10000000003')),
      };
      (svc as any).sellAccount = sellAccount;
      return sellAccount;
    }

    it('fetches the store policy lists once for a run of publishes', async () => {
      const sellAccount = withSellAccount();
      const first = await (svc as any).refreshPoliciesFromEbayApi(
        store,
        account,
      );
      const second = await (svc as any).refreshPoliciesFromEbayApi(
        store,
        account,
      );

      expect(second).toEqual(first);
      expect(first.fulfillmentPolicyId).toBe('10000000001');
      expect(sellAccount.listFulfillmentPolicies).toHaveBeenCalledTimes(1);
      expect(sellAccount.listPaymentPolicies).toHaveBeenCalledTimes(1);
      expect(sellAccount.listReturnPolicies).toHaveBeenCalledTimes(1);
    });

    it('fetches again after eBay rejected the policies if the lists are not fresh', async () => {
      const sellAccount = withSellAccount();
      await (svc as any).refreshPoliciesFromEbayApi(store, account);
      await (svc as any).refreshPoliciesFromEbayApi(store, account, {
        maxAgeMs: -1,
      });

      expect(sellAccount.listFulfillmentPolicies).toHaveBeenCalledTimes(2);
    });
  });

  describe('Trading API selection', () => {
    it('ignores the retired EBAY_LISTING_API_MODE for non-fashion listings', () => {
      (svc as any).config = mockConfig({ EBAY_LISTING_API_MODE: 'inventory' });
      for (const brand of ['TRW', 'FEBEST']) {
        expect(
          (svc as any).shouldUseTradingApi(
            validRequest({ aspects: { Brand: [brand] } }),
            null,
          ),
        ).toBe(true);
      }
    });

    it('routes Fashion publishes to the Inventory API', () => {
      expect(
        (svc as any).shouldUseTradingApi(
          validRequest({ vertical: 'fashion', aspects: { Brand: ['IKKS'] } }),
          null,
        ),
      ).toBe(false);
    });

    it('keeps a Fashion listing that exists only on Trading on the Trading path', () => {
      const request = validRequest({ vertical: 'fashion', aspects: { Brand: ['IKKS'] } });
      expect(
        (svc as any).shouldUseTradingApi(request, { listingId: 'item-1', offerId: null }),
      ).toBe(true);
      expect(
        (svc as any).shouldUseTradingApi(request, { listingId: 'item-1', offerId: 'offer-1' }),
      ).toBe(false);
    });
  });

  describe('Trading AddItem item location', () => {
    const store = {
      id: 'store-1',
      storeName: 'VW & RR',
      locationKey: 'AE_Dubai',
      config: {},
    } as any;

    function addItemSpy() {
      const addFixedPriceItem = jest
        .fn()
        .mockResolvedValue({ itemId: 'item-1' });
      (svc as any).tradingApi = { addFixedPriceItem };
      (svc as any).resolvePublishMarketplaceId = () => 'EBAY_MOTORS_US';
      (svc as any).tradingConditionId = () => 3000;
      return addFixedPriceItem;
    }

    it('sends Dubai, AE when the eBay location cannot be read (was Dubai, US)', async () => {
      const addFixedPriceItem = addItemSpy();
      inventoryApi.getLocation = jest.fn().mockRejectedValue(new Error('401'));
      await (svc as any)
        .publishViaTradingApi(store, 'store-1', validRequest(), null)
        .catch(() => undefined);
      expect(addFixedPriceItem).toHaveBeenCalled();
      expect(addFixedPriceItem.mock.calls[0][1]).toMatchObject({
        location: 'Dubai',
        country: 'AE',
        postalCode: null,
      });
    });

    it('sends the location city, not its name, and normalises a legacy key', async () => {
      const addFixedPriceItem = addItemSpy();
      inventoryApi.getLocation = jest.fn().mockResolvedValue({
        merchantLocationKey: 'AE_Dubai',
        name: 'VW & RR - Dubai',
        location: { address: { city: 'Dubai', country: 'AE' } },
      });
      await (svc as any)
        .publishViaTradingApi(
          store,
          'store-1',
          validRequest({ merchantLocationKey: 'default' }),
          null,
        )
        .catch(() => undefined);
      expect(inventoryApi.getLocation).toHaveBeenCalledWith('store-1', 'AE_Dubai');
      expect(addFixedPriceItem.mock.calls[0][1]).toMatchObject({
        location: 'Dubai',
        country: 'AE',
      });
    });
  });
});
