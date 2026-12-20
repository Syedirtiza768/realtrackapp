import { EbayMultiStoreController } from './ebay-multi-store.controller.js';

describe('EbayMultiStoreController publish-bulk policies (slice 4)', () => {
  function setup() {
    const listings = {
      createBulkPublishJob: jest.fn().mockResolvedValue({
        job: { id: 'job-1', status: 'pending' },
        targetCount: 1,
        dailyLimit: 20_000,
        dailyUsed: 1,
        skipped: [],
      }),
      checkListingForStores: jest.fn().mockResolvedValue({ results: [] }),
    };
    const permissions = {
      resolveOrganization: jest.fn().mockResolvedValue({
        organizationId: 'org-1',
        member: { role: 'owner' },
      }),
      assertCanPublish: jest.fn(),
    };
    const virtualStores = {
      assertStores: jest.fn(),
      assertOutsideVirtualStore: jest.fn(),
    };
    const controller = new EbayMultiStoreController(
      listings as never,
      permissions as never,
      {} as never,
      {} as never,
      {} as never,
      virtualStores as never,
    );
    return { controller, listings };
  }
  const user = { id: 'user-1' } as never;

  it('passes the dialog policy names to the job (they were dropped before)', async () => {
    const { controller, listings } = setup();
    await controller.publishBulk(
      {
        listingIds: ['l-1'],
        storeIds: ['s-1', 's-2'],
        requestedFulfillmentPolicyName: 'Free 7-day',
        requestedReturnPolicyName: '30 days',
        storePolicies: [
          {
            storeId: 's-2',
            marketplaceId: 'EBAY_AU',
            requestedPaymentPolicyName: 'PayPal',
          },
        ],
      } as never,
      user,
    );
    expect(listings.createBulkPublishJob).toHaveBeenCalledWith(
      expect.objectContaining({
        policyOverrides: {
          requestedFulfillmentPolicyName: 'Free 7-day',
          requestedPaymentPolicyName: undefined,
          requestedReturnPolicyName: '30 days',
        },
        policyOverridesByStore: {
          's-2': {
            requestedFulfillmentPolicyName: undefined,
            requestedPaymentPolicyName: 'PayPal',
            requestedReturnPolicyName: undefined,
          },
        },
        marketplaceByStore: { 's-2': 'EBAY_AU' },
      }),
    );
  });

  it('runs the pre-publish check for one listing', async () => {
    const { controller, listings } = setup();
    await controller.checkListing(
      {
        listingId: 'l-1',
        storeIds: ['s-1'],
        requestedReturnPolicyName: '30 days',
      } as never,
      user,
    );
    expect(listings.checkListingForStores).toHaveBeenCalledWith({
      organizationId: 'org-1',
      listingId: 'l-1',
      storeIds: ['s-1'],
      policyOverrides: {
        requestedFulfillmentPolicyName: undefined,
        requestedPaymentPolicyName: undefined,
        requestedReturnPolicyName: '30 days',
      },
    });
  });
});
