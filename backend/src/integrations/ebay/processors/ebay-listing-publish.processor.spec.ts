import {
  EbayListingPublishProcessor,
  extractExistingEbayListingId,
  isTransientPublishFailure,
} from './ebay-listing-publish.processor.js';

describe('isTransientPublishFailure', () => {
  it.each([
    'Input error. Seller Inventory Service can not publish the data. Availability not found. Please try again or contact customer support.',
    "Cannot revise listing. We're having trouble updating your listing right now. Please try again later.",
    'Input error. Seller Inventory Service can not publish the data. Product not found.',
  ])('retries eBay propagation failure: %s', (message) => {
    expect(isTransientPublishFailure(message)).toBe(true);
  });

  it('does not retry deterministic validation failures', () => {
    expect(isTransientPublishFailure('Invalid category ID')).toBe(false);
    expect(
      isTransientPublishFailure(
        'ReviseItem failed (21919474): Inventory-based listing management is not currently supported by this tool.',
      ),
    ).toBe(false);
    expect(
      isTransientPublishFailure(
        'Only approved sellers may list this airbag item; do not relist it.',
      ),
    ).toBe(false);
    expect(
      isTransientPublishFailure(
        'The item is mis-categorized. Select a different category.',
      ),
    ).toBe(false);
  });

  it('does not automatically retry an uncertain ended-listing relist', () => {
    expect(
      isTransientPublishFailure(
        'RelistFixedPriceItem outcome is uncertain; verify eBay before retrying.',
      ),
    ).toBe(false);
  });

  it('does not retry the overseas warehouse location policy block', () => {
    expect(
      isTransientPublishFailure(
        'Cannot revise listing. Forward-deployed item country differs from registered address. SRM_HIS_WH_Location_Mismatch_Inventory_Block 1276646',
      ),
    ).toBe(false);
  });
  it('retries network and eBay service failures', () => {
    expect(
      isTransientPublishFailure('status code 503: service unavailable'),
    ).toBe(true);
    expect(isTransientPublishFailure('upstream connect error')).toBe(true);
  });
});

describe('extractExistingEbayListingId', () => {
  it('extracts an item ID only from an explicit duplicate-listing response', () => {
    expect(
      extractExistingEbayListingId(
        'It looks like this listing is for an item you already have on eBay (307118517987).',
      ),
    ).toBe('307118517987');
  });

  it('does not treat unrelated numeric errors as existing listings', () => {
    expect(
      extractExistingEbayListingId('Invalid category ID 33707'),
    ).toBeNull();
  });
});

describe('EbayListingPublishProcessor.linkCatalogEbayItemId', () => {
  type Linker = {
    productRepo: { update: jest.Mock };
    logger: { warn: jest.Mock };
    linkCatalogEbayItemId(productId: string, itemId: string): Promise<void>;
  };
  const makeProcessor = (update: jest.Mock): Linker => {
    const processor = Object.create(
      EbayListingPublishProcessor.prototype,
    ) as Linker;
    processor.productRepo = { update };
    processor.logger = { warn: jest.fn() };
    return processor;
  };

  it('stores the eBay item id on the catalog product', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    await makeProcessor(update).linkCatalogEbayItemId('p1', '820453455141');
    expect(update).toHaveBeenCalledWith('p1', { ebayItemId: '820453455141' });
  });

  it('does not fail the target when another product already holds the item id', async () => {
    const collision = Object.assign(
      new Error(
        'duplicate key value violates unique constraint "idx_catalog_ebay_item_id"',
      ),
      { driverError: { code: '23505' } },
    );
    const processor = makeProcessor(jest.fn().mockRejectedValue(collision));
    await expect(
      processor.linkCatalogEbayItemId('p1', '820453455141'),
    ).resolves.toBeUndefined();
    expect(processor.logger.warn).toHaveBeenCalled();
  });

  it('still throws other database errors', async () => {
    const processor = makeProcessor(
      jest.fn().mockRejectedValue(Object.assign(new Error('boom'), { code: '57P01' })),
    );
    await expect(
      processor.linkCatalogEbayItemId('p1', '820453455141'),
    ).rejects.toThrow('boom');
  });
});
