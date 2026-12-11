import {
  EbayListingPublishProcessor,
  extractExistingEbayListingId,
  isEbaySellingLimitError,
  isTransientPublishFailure,
  SELLING_LIMIT_SKIP_MESSAGE,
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

describe('isEbaySellingLimitError', () => {
  const live =
    'AddFixedPriceItem failed (21919188): It looks like you&apos;ve reached the amount you can list. You can list up to USD 4,000,000.00 in total sales this month.';

  it('matches the eBay monthly selling limit error', () => {
    expect(isEbaySellingLimitError(live)).toBe(true);
    expect(
      isEbaySellingLimitError(
        "You've reached the number of items you can list this month.",
      ),
    ).toBe(true);
  });

  it('is permanent, so the target is not retried', () => {
    expect(isTransientPublishFailure(live)).toBe(false);
  });

  it('ignores other listing errors', () => {
    expect(isEbaySellingLimitError('Invalid category ID 21919188')).toBe(false);
    expect(
      isEbaySellingLimitError(
        'It looks like this listing is for an item you already have on eBay (307118517987).',
      ),
    ).toBe(false);
  });
});

describe('EbayListingPublishProcessor.skipIfSellingLimitReached', () => {
  type Skipper = {
    targetRepo: { createQueryBuilder: jest.Mock; update: jest.Mock };
    refreshJobStatus: jest.Mock;
    skipIfSellingLimitReached(
      targetId: string,
      jobId: string,
      accountId: string,
    ): Promise<boolean>;
  };
  const makeProcessor = (hit: unknown) => {
    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(hit),
    };
    const processor = Object.create(
      EbayListingPublishProcessor.prototype,
    ) as Skipper;
    processor.targetRepo = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
      update: jest.fn().mockResolvedValue(undefined),
    };
    processor.refreshJobStatus = jest.fn().mockResolvedValue(undefined);
    return { processor, qb };
  };

  it('fails the target without publishing once the account hit the limit in this job', async () => {
    const { processor, qb } = makeProcessor({ id: 'first' });
    await expect(
      processor.skipIfSellingLimitReached('t2', 'job-1', 'acct-1'),
    ).resolves.toBe(true);
    expect(qb.where).toHaveBeenCalledWith('t.listing_job_id = :listingJobId', {
      listingJobId: 'job-1',
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      't.ebay_account_id = :ebayAccountId',
      { ebayAccountId: 'acct-1' },
    );
    expect(processor.targetRepo.update).toHaveBeenCalledWith('t2', {
      status: 'failed',
      errorPayload: expect.objectContaining({
        reason: 'ebay_selling_limit',
        message: SELLING_LIMIT_SKIP_MESSAGE,
      }),
    });
    expect(processor.refreshJobStatus).toHaveBeenCalledWith('job-1');
  });

  it('lets the target publish when no limit was hit', async () => {
    const { processor } = makeProcessor(null);
    await expect(
      processor.skipIfSellingLimitReached('t2', 'job-1', 'acct-1'),
    ).resolves.toBe(false);
    expect(processor.targetRepo.update).not.toHaveBeenCalled();
  });
});
