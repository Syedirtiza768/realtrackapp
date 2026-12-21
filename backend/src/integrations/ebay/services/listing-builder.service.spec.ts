import type { Repository } from 'typeorm';
import type { ListingStoreOverride } from '../entities/listing-store-override.entity.js';
import type { EbayAccountMarketplace } from '../entities/ebay-account-marketplace.entity.js';
import type { EbayBusinessPolicy } from '../entities/ebay-business-policy.entity.js';
import type { ConnectedEbayAccount } from '../entities/connected-ebay-account.entity.js';
import type { CatalogPublishResolverService } from './catalog-publish-resolver.service.js';
import type { EbayMarketplaceConfigService } from './ebay-marketplace-config.service.js';
import type { EbayInventoryApiService } from '../../../channels/ebay/ebay-inventory-api.service.js';
import { ListingBuilderService } from './listing-builder.service.js';

/* ── Helpers ── */

function createRepo<T extends Record<string, unknown>>() {
  return {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findOneBy: jest.fn().mockResolvedValue(null),
    create: jest.fn((d: Partial<T>) => ({ id: 'new-id', ...d }) as T),
    save: jest.fn((d: T) => Promise.resolve({ id: 'saved-id', ...d } as T)),
  } as unknown as Repository<T>;
}

/* ── Tests ── */

describe('ListingBuilderService', () => {
  let svc: ListingBuilderService;
  let overrideRepo: ReturnType<typeof createRepo<ListingStoreOverride>>;
  let mpRepo: ReturnType<typeof createRepo<EbayAccountMarketplace>>;
  let policyRepo: ReturnType<typeof createRepo<EbayBusinessPolicy>>;
  let accountRepo: ReturnType<typeof createRepo<ConnectedEbayAccount>>;
  let publishResolver: { resolve: jest.Mock; resolveForMarketplace: jest.Mock };
  let marketplaceConfig: { require: jest.Mock; get: jest.Mock };
  let inventoryApi: { ensureMerchantLocation: jest.Mock };

  beforeEach(() => {
    overrideRepo = createRepo<ListingStoreOverride>();
    mpRepo = createRepo<EbayAccountMarketplace>();
    policyRepo = createRepo<EbayBusinessPolicy>();
    accountRepo = createRepo<ConnectedEbayAccount>();
    const resolve = jest.fn();
    publishResolver = {
      resolve,
      resolveForMarketplace: jest.fn((ref: string) => resolve(ref)),
    };
    marketplaceConfig = {
      require: jest.fn().mockReturnValue({
        currency: 'USD',
        locale: 'en_US',
        supportsMotorsFitment: true,
      }),
      get: jest.fn().mockReturnValue({
        currency: 'USD',
        locale: 'en_US',
        supportsMotorsFitment: true,
      }),
    };
    inventoryApi = {
      ensureMerchantLocation: jest.fn().mockResolvedValue('default-loc'),
    };

    svc = new ListingBuilderService(
      overrideRepo,
      mpRepo,
      policyRepo,
      accountRepo,
      marketplaceConfig as unknown as EbayMarketplaceConfigService,
      publishResolver as unknown as CatalogPublishResolverService,
      inventoryApi as unknown as EbayInventoryApiService,
    );
  });

  it('returns blocking errors when catalog product not found', async () => {
    publishResolver.resolve.mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'missing',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.blockingErrors).toContainEqual(
      expect.stringContaining('not found'),
    );
  });

  describe("a store's price rule", () => {
    const build = async (
      override: string | null,
      vertical: 'automotive' | 'fashion' = 'automotive',
    ) => {
      publishResolver.resolve.mockResolvedValue({
        snapshot: {
          catalogProductId: 'cp-1',
          listingRecordId: null,
          sku: 'SKU-001',
          title: 'Brake Pad',
          description: '<p>Desc</p>',
          brand: 'TRW',
          mpn: 'BP-123',
          partType: 'Brake Pad',
          price: 100,
          quantity: 1,
          categoryId: '33564',
          conditionId: '3000',
          imageUrls: ['https://img.example.com/1.jpg'],
          vertical,
        },
        listingRecord: null,
        catalogProduct: { fitmentData: [], fitmentRows: [] },
        warnings: [],
      });
      overrideRepo.findOne = jest
        .fn()
        .mockResolvedValue(override ? { priceOverride: override } : null);
      mpRepo.findOne = jest.fn().mockResolvedValue(null);
      policyRepo.find = jest.fn().mockResolvedValue([]);
      const rules = {
        get: jest.fn().mockResolvedValue({
          percent: 10,
          amount: 0,
          rounding: '0.99',
          minimum: null,
        }),
      };
      const builder = new ListingBuilderService(
        overrideRepo,
        mpRepo,
        policyRepo,
        accountRepo,
        marketplaceConfig as unknown as EbayMarketplaceConfigService,
        publishResolver as unknown as CatalogPublishResolverService,
        inventoryApi as unknown as EbayInventoryApiService,
        undefined,
        rules as never,
      );
      const { publishRequest } = await builder.build({
        catalogProductId: 'cp-1',
        ebayAccountId: 'acct-1',
        marketplaceId: 'EBAY_MOTORS_US',
        listingRecordId: 'lr-1',
        storeId: 'store-1',
        vertical,
      });
      return publishRequest.price;
    };

    it('is applied to the PIM price', async () => {
      expect(await build(null)).toBe(110.99);
    });

    it('gives way to a price typed for the store', async () => {
      expect(await build('125.50')).toBe(125.5);
    });

    it('leaves fashion prices alone', async () => {
      expect(await build(null, 'fashion')).toBe(100);
    });
  });

  it('falls back to the canonical catalog product when a durable source listing was removed', async () => {
    publishResolver.resolve.mockResolvedValueOnce(null).mockResolvedValueOnce({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: null,
        sku: 'SKU-001',
        title: 'Catalog Title',
        description: '<p>Desc</p>',
        brand: 'TRW',
        mpn: 'BP-123',
        partType: 'Brake Pad',
        price: 49.99,
        quantity: 1,
        categoryId: '9886',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: null,
      catalogProduct: {
        fitmentData: [],
        fitmentRows: [],
      },
      warnings: [],
    });
    mpRepo.findOne = jest.fn().mockResolvedValue({
      defaultFulfillmentPolicyId: '10000000001',
      defaultPaymentPolicyId: '10000000002',
      defaultReturnPolicyId: '10000000003',
      defaultInventoryLocationKey: 'loc-1',
    });
    policyRepo.find = jest.fn().mockResolvedValue([]);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      sourceListingId: 'deleted-listing',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_DE',
      listingRecordId: 'deleted-listing',
      storeId: 'store-1',
    });

    expect(publishResolver.resolve).toHaveBeenNthCalledWith(
      1,
      'deleted-listing',
    );
    expect(publishResolver.resolve).toHaveBeenNthCalledWith(2, 'cp-1');
    expect(result.blockingErrors).toEqual([]);
    expect(result.warnings).toContain(
      'Stored source listing was not found; fell back to the canonical catalog product',
    );
  });

  it('applies title override from ListingStoreOverride', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Original Title',
        description: '<p>Desc</p>',
        brand: 'TRW',
        mpn: 'BP-123',
        partType: 'Brake Pad',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue({
      titleOverride: 'Custom Title Override',
    });

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.title).toContain('Custom Title Override');
  });

  it('preserves the stored catalog title when no override exists', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Catalog Title',
        description: '<p>Desc</p>',
        brand: 'TRW',
        mpn: 'BP-123',
        partType: 'Brake Pad',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.title).toBe('Catalog Title');
    expect(result.warnings).not.toContainEqual(
      expect.stringContaining('recomposed'),
    );
    expect(result.publishRequest.price).toBe(49.99);
  });

  it('keeps the reviewed system title instead of recomposing it at publish time', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'BNTLY-7130-Silver-D1-007',
        title: '2003-2011 Bentley Continental Seat Module 3D0959760C OEM Used',
        description: '<p>Desc</p>',
        brand: null,
        mpn: '3D0959760C',
        partType: 'Seat Module',
        price: 199.99,
        quantity: 1,
        categoryId: '33701',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: {
        cBrand: 'Bently',
      },
      catalogProduct: {
        oemPartNumber: '3D0959760C',
        fitmentData: [
          { Make: 'Bentley', Model: 'Continental', Year: '2003' },
          { Make: 'Bentley', Model: 'Continental', Year: '2008' },
          { Make: 'Bentley', Model: 'Continental', Year: '2011' },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.title).toBe(
      '2003-2011 Bentley Continental Seat Module 3D0959760C OEM Used',
    );
  });

  it('keeps the raw brand when fitmentData lists a different (platform-sharing) manufacturer', async () => {
    // Regression test from a DB-wide audit: fitmentData[0].Make is not
    // always the same manufacturer as the part itself — a Nissan part's
    // compatible-vehicle fitment rows can legitimately include Infiniti
    // (shared platform). Overriding "Nissan" with "Infiniti" here would be
    // a NEW mislabeling bug, not a fix — only same-make typos/formatting
    // variants (see isSameMakeVariant) should ever override the raw brand.
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'NISSAN-Q50-042',
        title: 'Nissan Altima Headlight Assembly',
        description: '<p>Desc</p>',
        brand: null,
        mpn: 'HL-9910',
        partType: 'Headlight Assembly',
        price: 89.99,
        quantity: 1,
        categoryId: '33710',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: {
        cBrand: 'NISSAN',
      },
      catalogProduct: {
        oemPartNumber: 'HL-9910',
        fitmentData: [
          { Make: 'Infiniti', Model: 'Q50', Year: '2015' },
          { Make: 'Nissan', Model: 'Altima', Year: '2015' },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.title).toContain('Nissan');
    expect(result.publishRequest.title).not.toContain('Infiniti');
  });

  it('resolves each listing profile name to the target account policy IDs', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Reviewed Listing Title',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 1,
        categoryId: '9886',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: {
        shippingProfileName: 'Shipping 4 KG',
        returnProfileName: 'Returns 30 Days',
        paymentProfileName: 'Managed Payments',
      },
      catalogProduct: {},
      warnings: [],
    });
    mpRepo.findOne = jest.fn().mockResolvedValue({
      defaultFulfillmentPolicyId: '10000000001',
      defaultReturnPolicyId: '10000000002',
      defaultPaymentPolicyId: '10000000003',
      defaultInventoryLocationKey: 'loc-1',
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
        policyType: 'return',
        name: 'Returns 30 Days',
        ebayPolicyId: '20000000002',
        isDefault: false,
        rawPayload: {},
      },
      {
        policyType: 'payment',
        name: 'Managed Payments',
        ebayPolicyId: '20000000003',
        isDefault: false,
        rawPayload: {},
      },
    ]);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      sourceListingId: 'lr-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_MOTORS_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(publishResolver.resolve).toHaveBeenCalledWith('lr-1');
    expect(result.publishRequest.fulfillmentPolicyId).toBe('20000000001');
    expect(result.publishRequest.returnPolicyId).toBe('20000000002');
    expect(result.publishRequest.paymentPolicyId).toBe('20000000003');
    expect(result.publishRequest.requestedFulfillmentPolicyName).toBe(
      'Shipping 4 KG',
    );
    expect(result.blockingErrors).toEqual([]);
  });

  it('forwards a cache-missing profile name for strict eBay refresh', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Reviewed Listing Title',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 1,
        categoryId: '9886',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: { shippingProfileName: 'Missing Shipping Policy' },
      catalogProduct: {},
      warnings: [],
    });
    mpRepo.findOne = jest.fn().mockResolvedValue({
      defaultFulfillmentPolicyId: '10000000001',
      defaultReturnPolicyId: '10000000002',
      defaultPaymentPolicyId: '10000000003',
      defaultInventoryLocationKey: 'loc-1',
    });

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_MOTORS_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.requestedFulfillmentPolicyName).toBe(
      'Missing Shipping Policy',
    );
    expect(result.publishRequest.fulfillmentPolicyId).toBe('10000000001');
    expect(result.warnings).toContainEqual(
      expect.stringContaining('Missing Shipping Policy'),
    );
    expect(result.blockingErrors).toEqual([]);
  });

  describe('store default return policy (2026-12-20)', () => {
    const snap = (conditionId: string) => ({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Gearbox',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 100,
        quantity: 1,
        categoryId: '33726',
        conditionId,
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: {},
      catalogProduct: {},
      warnings: [],
    });
    const returnRow = (
      ebayPolicyId: string,
      name: string,
      payer: 'BUYER' | 'SELLER',
    ) => ({
      policyType: 'return',
      name,
      ebayPolicyId,
      isDefault: false,
      rawPayload: {
        returnsAccepted: true,
        returnPeriod: { unit: 'DAY', value: 30 },
        returnShippingCostPayer: payer,
      },
    });
    // Listed first, so the old picker took it over the store default.
    const sellerPays = returnRow(
      '20000000009',
      'Free 4 Buyer - Temp',
      'SELLER',
    );
    const buyerPays = returnRow('10000000002', 'Buyer pays 30 days', 'BUYER');
    const build = (marketplaceId: string) =>
      svc.build({
        catalogProductId: 'cp-1',
        ebayAccountId: 'acct-1',
        marketplaceId,
        listingRecordId: 'lr-1',
        storeId: 'store-1',
      });
    beforeEach(() => {
      mpRepo.findOne = jest.fn().mockResolvedValue({
        defaultFulfillmentPolicyId: '10000000001',
        defaultReturnPolicyId: '10000000002',
        defaultPaymentPolicyId: '10000000003',
        defaultInventoryLocationKey: 'loc-1',
      });
      policyRepo.find = jest.fn().mockResolvedValue([sellerPays, buyerPays]);
    });

    it('keeps the store default on a marketplace outside the US P&A rule', async () => {
      publishResolver.resolve.mockResolvedValue(snap('1000'));
      const result = await build('EBAY_AU');
      expect(result.publishRequest.returnPolicyId).toBe('10000000002');
      expect(result.policyNames?.return).toBe('Buyer pays 30 days');
    });

    it('keeps a buyer-paid store default for used parts on eBay Motors', async () => {
      publishResolver.resolve.mockResolvedValue(snap('3000'));
      const result = await build('EBAY_MOTORS_US');
      expect(result.publishRequest.returnPolicyId).toBe('10000000002');
    });

    it('still swaps a non-compliant default for new parts on eBay Motors', async () => {
      publishResolver.resolve.mockResolvedValue(snap('1000'));
      const result = await build('EBAY_MOTORS_US');
      expect(result.publishRequest.returnPolicyId).toBe('20000000009');
    });

    it('picks one itself when the store default is not in the policy cache', async () => {
      policyRepo.find = jest.fn().mockResolvedValue([sellerPays]);
      publishResolver.resolve.mockResolvedValue(snap('1000'));
      const result = await build('EBAY_AU');
      expect(result.publishRequest.returnPolicyId).toBe('20000000009');
    });
  });

  describe('nearest shipping weight band (2026-12-20)', () => {
    const snap = (shippingProfileName: string) => ({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Gearbox',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 100,
        priceMarketplace: 'AU',
        quantity: 1,
        categoryId: '9886',
        conditionId: '3000',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      listingRecord: { shippingProfileName },
      catalogProduct: {},
      warnings: [],
    });
    const bands = [3, 15, 30].map((kg) => ({
      policyType: 'fulfillment',
      name: `BLAP shipping policy ${kg} KG / X${kg} / AE / Free/0d / A / ${kg}`,
      ebayPolicyId: `3000000000${kg}`,
      isDefault: false,
      rawPayload: {},
    }));
    beforeEach(() => {
      mpRepo.findOne = jest.fn().mockResolvedValue({
        defaultFulfillmentPolicyId: '10000000001',
        defaultReturnPolicyId: '10000000002',
        defaultPaymentPolicyId: '10000000003',
        defaultInventoryLocationKey: 'loc-1',
      });
      policyRepo.find = jest.fn().mockResolvedValue(bands);
    });
    const build = () =>
      svc.build({
        catalogProductId: 'cp-1',
        ebayAccountId: 'acct-1',
        marketplaceId: 'EBAY_AU',
        listingRecordId: 'lr-1',
        storeId: 'store-1',
      });

    it('uses the nearest band up and passes its own name on', async () => {
      publishResolver.resolve.mockResolvedValue(
        snap('BLAP shipping policy 10 KG'),
      );
      const result = await build();
      expect(result.publishRequest.fulfillmentPolicyId).toBe('300000000015');
      expect(result.publishRequest.requestedFulfillmentPolicyName).toBe(
        'BLAP shipping policy 15 KG / X15 / AE / Free/0d / A / 15',
      );
      expect(result.warnings).toContainEqual(
        expect.stringContaining('nearest weight band up'),
      );
      expect(result.blockingErrors).toEqual([]);
      // "Check before publishing" shows the chosen policy by name.
      expect(result.policyNames?.shipping).toBe(
        'BLAP shipping policy 15 KG / X15 / AE / Free/0d / A / 15',
      );
    });

    it('blocks a part heavier than every band instead of guessing', async () => {
      publishResolver.resolve.mockResolvedValue(
        snap('BLAP shipping policy 50 KG'),
      );
      const result = await build();
      expect(result.blockingErrors).toContainEqual(
        expect.stringContaining('heavier than this account'),
      );
    });

    it('keeps the default for a profile with no weight', async () => {
      publishResolver.resolve.mockResolvedValue(
        snap('Flat: ExpeditedShippingFromOutsideUS $29.00'),
      );
      const result = await build();
      expect(result.publishRequest.fulfillmentPolicyId).toBe('10000000001');
      expect(result.blockingErrors).toEqual([]);
    });
  });

  it('adds blocking error for missing images', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Title',
        description: '<p>Desc</p>',
        brand: 'TRW',
        mpn: 'BP-123',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: [],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.blockingErrors).toContainEqual(
      expect.stringContaining('image'),
    );
  });

  it('builds compatibility from fitmentData when present', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      catalogProduct: {
        fitmentData: [
          { Make: 'Toyota', Model: 'Camry', Year: '2018', MvlStatus: 'valid' },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(
      result.publishRequest.compatibility?.compatibleProducts?.length,
    ).toBeGreaterThan(0);
  });

  it('falls back to fitmentRows when fitmentData is empty', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      catalogProduct: {
        fitmentData: null,
        fitmentRows: [
          {
            year: '2019',
            make: 'Honda',
            model: 'Civic',
            trim: 'LX',
            validationStatus: 'valid',
          },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    const props =
      result.publishRequest.compatibility?.compatibleProducts?.[0]
        ?.compatibilityProperties;
    expect(props).toEqual(
      expect.arrayContaining([
        { name: 'Make', value: 'Honda' },
        { name: 'Model', value: 'Civic' },
        { name: 'Year', value: '2019' },
        { name: 'Trim', value: 'LX' },
      ]),
    );
  });

  it('skips rejected fitmentRows when building compatibility', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      catalogProduct: {
        fitmentData: [],
        fitmentRows: [
          {
            year: '2019',
            make: 'Honda',
            model: 'Civic',
            validationStatus: 'rejected',
          },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.compatibility).toBeUndefined();
  });

  it('omits needs_review fitment instead of sending invalid eBay compatibility', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'Mercedes-Benz',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      catalogProduct: {
        fitmentData: [{ Make: 'Mercedes-Benz', Model: '170', Year: '2008' }],
        fitmentRows: [
          {
            year: '2008',
            make: 'Mercedes-Benz',
            model: '170',
            validationStatus: 'needs_review',
          },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_MOTORS_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.compatibility).toBeUndefined();
  });

  it('prefers valid fitmentRows over status-blind fitmentData', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'Mercedes-Benz',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      catalogProduct: {
        fitmentData: [{ Make: 'Mercedes-Benz', Model: '170', Year: '2008' }],
        fitmentRows: [
          {
            year: '2008',
            make: 'Mercedes-Benz',
            model: 'C-Class',
            validationStatus: 'valid',
          },
        ],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_MOTORS_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    const props =
      result.publishRequest.compatibility?.compatibleProducts?.[0]
        ?.compatibilityProperties;
    expect(props).toEqual(
      expect.arrayContaining([
        { name: 'Make', value: 'Mercedes-Benz' },
        { name: 'Model', value: 'C-Class' },
        { name: 'Year', value: '2008' },
      ]),
    );
  });

  it('uses GTC listing duration', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.listingDuration).toBe('GTC');
  });

  it('builds listing aspects with fallback Unbranded when brand missing', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: null,
        mpn: 'BP-123',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_US',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.aspects.Brand).toEqual(['Unbranded']);
    expect(result.publishRequest.aspects.UPC).toEqual(['Does not apply']);
    expect(result.warnings).toContainEqual(
      expect.stringContaining('Unbranded'),
    );
  });

  it('uses currency from marketplace config', async () => {
    publishResolver.resolve.mockResolvedValue({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 49.99,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
      },
      warnings: [],
    });
    overrideRepo.findOne = jest.fn().mockResolvedValue(null);
    marketplaceConfig.require.mockReturnValue({
      currency: 'EUR',
      locale: 'de_DE',
      supportsMotorsFitment: false,
    });

    const result = await svc.build({
      catalogProductId: 'cp-1',
      ebayAccountId: 'acct-1',
      marketplaceId: 'EBAY_DE',
      listingRecordId: 'lr-1',
      storeId: 'store-1',
    });

    expect(result.publishRequest.currency).toBe('EUR');
  });

  describe('marketplace price (slice 4, D1/D6)', () => {
    const snap = (over: Record<string, unknown> = {}) => ({
      snapshot: {
        catalogProductId: 'cp-1',
        listingRecordId: 'lr-1',
        sku: 'SKU-001',
        title: 'Brake Pad',
        description: '<p>Desc</p>',
        brand: 'TRW',
        price: 100,
        quantity: 5,
        categoryId: '6028',
        imageUrls: ['https://img.example.com/1.jpg'],
        ...over,
      },
      warnings: [],
    });
    const build = (marketplaceId: string) =>
      svc.build({
        catalogProductId: 'cp-1',
        ebayAccountId: 'acct-1',
        marketplaceId,
        listingRecordId: 'lr-1',
        storeId: 'store-1',
      });

    it('converts a US-dollar price for an AU store', async () => {
      publishResolver.resolve.mockResolvedValue(snap());
      const result = await build('EBAY_AU');
      expect(publishResolver.resolveForMarketplace).toHaveBeenCalledWith(
        'cp-1',
        'EBAY_AU',
      );
      expect(result.publishRequest.price).toBe(155);
      expect(result.warnings).toContainEqual(
        expect.stringContaining('Price converted'),
      );
    });

    it('converts a US-dollar price for a DE store', async () => {
      publishResolver.resolve.mockResolvedValue(snap());
      const result = await build('EBAY_DE');
      expect(result.publishRequest.price).toBe(92);
    });

    it('keeps the price of the marketplace row it publishes', async () => {
      publishResolver.resolve.mockResolvedValue(
        snap({ price: 155, priceMarketplace: 'AU' }),
      );
      const result = await build('EBAY_AU');
      expect(result.publishRequest.price).toBe(155);
      expect(result.warnings).not.toContainEqual(
        expect.stringContaining('Price converted'),
      );
    });

    it('restates an AU price for an eBay Motors US store', async () => {
      publishResolver.resolve.mockResolvedValue(
        snap({ price: 155, priceMarketplace: 'AU' }),
      );
      const result = await build('EBAY_MOTORS_US');
      expect(result.publishRequest.price).toBe(100);
    });

    it('takes a store price override as entered', async () => {
      publishResolver.resolve.mockResolvedValue(snap());
      overrideRepo.findOne = jest
        .fn()
        .mockResolvedValue({ priceOverride: '120' });
      const result = await build('EBAY_AU');
      expect(result.publishRequest.price).toBe(120);
    });

    it('blocks a price in a currency without a rate', async () => {
      publishResolver.resolve.mockResolvedValue(
        snap({ priceMarketplace: 'CA' }),
      );
      const result = await build('EBAY_AU');
      expect(result.blockingErrors).toContainEqual(
        expect.stringContaining('no conversion rate'),
      );
    });

    it('leaves fashion prices unchanged', async () => {
      publishResolver.resolve.mockResolvedValue(snap({ vertical: 'fashion' }));
      const result = await svc.build({
        catalogProductId: 'cp-1',
        ebayAccountId: 'acct-1',
        marketplaceId: 'EBAY_AU',
        listingRecordId: 'lr-1',
        storeId: 'store-1',
        vertical: 'fashion',
      });
      expect(result.publishRequest.price).toBe(100);
    });
  });

  describe("a store's own content (store lists, release 3)", () => {
    const build = async (own: Record<string, unknown>) => {
      publishResolver.resolve.mockResolvedValue({
        snapshot: {
          catalogProductId: 'cp-1',
          listingRecordId: 'lr-1',
          sku: 'SKU-001',
          title: 'Brake Pad',
          description: '<p>Desc</p>',
          brand: 'TRW',
          partType: 'Brake Pad',
          conditionLabel: 'Used',
          price: 100,
          quantity: 1,
          categoryId: '33612',
          imageUrls: ['https://img.example.com/1.jpg'],
        },
        catalogProduct: { categoryName: 'Engines & Components' },
        warnings: [],
      });
      overrideRepo.findOne = jest.fn().mockResolvedValue(own);
      return (
        await svc.build({
          catalogProductId: 'cp-1',
          ebayAccountId: 'acct-1',
          marketplaceId: 'EBAY_US',
          listingRecordId: 'lr-1',
          storeId: 'store-1',
        })
      ).publishRequest;
    };

    it('publishes its item specifics over the PIM ones, and its condition note', async () => {
      const request = await build({
        aspectOverrides: { Type: ['Pad Set'], Color: ['Black'] },
        conditionNoteOverride: 'Light wear',
      });
      expect(request.aspects).toMatchObject({
        Brand: ['TRW'],
        Type: ['Pad Set'],
        Color: ['Black'],
      });
      expect(request.conditionDescription).toBe('Light wear');
    });

    it('keeps its category when the PIM category is the generic engine one', async () => {
      expect((await build({})).categoryId).toBe('9886');
      expect((await build({ categoryIdOverride: '33567' })).categoryId).toBe(
        '33567',
      );
    });
  });

  describe('Fashion projection source', () => {
    const record = {
      id: 'lr-1',
      customLabelSku: 'SKU-F',
      title: 'Old record title',
      categoryId: '169001',
    };
    const snapshot = {
      catalogProductId: 'cp-1',
      listingRecordId: 'lr-1',
      sku: 'SKU-F',
      title: 'Catalog title',
      description: '<p>Desc</p>',
      brand: 'PINK',
      price: 20,
      quantity: 1,
      categoryId: '152719',
      conditionId: '1000',
      imageUrls: ['https://img.example.com/1.jpg'],
      vertical: 'fashion',
    };
    const build = async (fromListingRecord: boolean) => {
      const verticals = {
        buildPublishProjection: jest.fn().mockResolvedValue(null),
      };
      const builder = new ListingBuilderService(
        overrideRepo,
        mpRepo,
        policyRepo,
        accountRepo,
        marketplaceConfig as unknown as EbayMarketplaceConfigService,
        publishResolver as unknown as CatalogPublishResolverService,
        inventoryApi as unknown as EbayInventoryApiService,
        verticals as never,
      );
      publishResolver.resolve.mockResolvedValue({
        snapshot,
        catalogProduct: {
          id: 'cp-1',
          vertical: 'fashion',
          categoryId: '152719',
          title: 'Catalog title',
        },
        listingRecord: record,
        warnings: [],
        fromListingRecord,
      });
      await builder.build({
        catalogProductId: 'cp-1',
        ebayAccountId: 'acct-1',
        marketplaceId: 'EBAY_US',
        listingRecordId: 'cp-1',
        storeId: 'store-1',
        vertical: 'fashion',
        readOnly: true,
      });
      return verticals.buildPublishProjection.mock.calls[0][0];
    };

    it('does not let a legacy record found by SKU override a catalog-started publish', async () => {
      expect((await build(false)).listing).toBeNull();
    });

    it('keeps the listing record when the publish started from that record', async () => {
      expect((await build(true)).listing).toBe(record);
    });
  });
});
