/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- jest mocks */
import {
  LiveFitmentReviseService,
  productPartNumbers,
  titleShowsPartNumber,
} from './live-fitment-revise.service.js';
import type { User } from '../auth/entities/user.entity.js';

const user = { id: 'u1', storeAccessAll: false } as User;
const product = {
  id: 'p1',
  sku: 'BC-1',
  title: 'Brake caliper',
  mpn: 'A71154400DG',
  oemPartNumber: '22794558, 10R-044663',
  fitmentData: [
    { Make: 'Toyota', Model: 'Camry', Year: '2015', MvlStatus: 'valid' },
  ],
  fitmentRows: null,
};
const payload = {
  compatibleProducts: [
    {
      compatibilityProperties: [
        { name: 'Make', value: 'Toyota' },
        { name: 'Model', value: 'Camry' },
        { name: 'Year', value: '2015' },
      ],
    },
  ],
};

function setup(opts: { remaining?: number; compat?: unknown } = {}) {
  const channelRows = [
    {
      channelId: 'c1',
      storeId: 's1',
      storeName: 'Store One',
      marketplaceId: 'EBAY_MOTORS_US',
      sku: 'BC-1',
      itemId: '111',
      offerId: 'o1',
      publishedListingId: 'e1',
    },
  ];
  const mirrorRows = [
    {
      channelId: null,
      storeId: 's2',
      storeName: 'Store Two',
      marketplaceId: 'EBAY_MOTORS_US',
      sku: 'BC-1',
      itemId: '222',
      offerId: null,
      publishedListingId: 'e2',
      title: 'Brake Caliper Front A7115-4400DG OEM',
    },
    // Same SKU, different part (a reused SKU): never revised.
    {
      channelId: null,
      storeId: 's2',
      storeName: 'Store Two',
      marketplaceId: 'EBAY_MOTORS_US',
      sku: 'BC-1',
      itemId: '444',
      offerId: null,
      publishedListingId: 'e4',
      title: 'Wheel bearing hub 5512345',
    },
    // Same item as the Omni channel: listed once.
    {
      channelId: null,
      storeId: 's1',
      storeName: 'Store One',
      marketplaceId: 'EBAY_MOTORS_US',
      sku: 'BC-1',
      itemId: '111',
      offerId: null,
      publishedListingId: 'e1',
    },
    {
      channelId: null,
      storeId: 's3',
      storeName: 'Other',
      marketplaceId: 'EBAY_MOTORS_US',
      sku: 'BC-1',
      itemId: '333',
      offerId: null,
      publishedListingId: 'e3',
      title: 'Caliper 22794558',
    },
  ];
  const updates: unknown[][] = [];
  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM ebay_listing_channels')) return channelRows;
      if (sql.includes('FROM ebay_published_listings epl')) return mirrorRows;
      updates.push([sql, params]);
      return [];
    }),
  };
  const qb: any = {
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getOne: jest.fn(async () => product),
  };
  const catalogRepo = { createQueryBuilder: jest.fn(() => qb) };
  const scope = {
    buildFilter: jest.fn(async () => ({ sql: '1=1', params: {} })),
  };
  const storeAccess = {
    getStoreIdsAtLevel: jest.fn(async () => new Set(['s1', 's2'])),
  };
  const publish = {
    resolveCatalogCompatibility: jest.fn(async () =>
      opts.compat === undefined ? payload : opts.compat,
    ),
  };
  const reconciler = {
    syncInventory: jest.fn(async () => payload),
    refreshPublishedOffer: jest.fn(async () => '111'),
    verifyLiveListing: jest.fn(async () => undefined),
    syncLiveListing: jest.fn(async () => undefined),
    recreatePublishedOffer: jest.fn(),
    recreatePublishedOfferWithFreshSku: jest.fn(),
  };
  const quota = {
    getPublishCapacity: jest.fn(async () => ({
      remaining: opts.remaining ?? 4000,
      limit: 5000,
      reset: new Date('2026-12-20T08:00:00Z'),
    })),
  };
  const service = new LiveFitmentReviseService(
    dataSource as any,
    catalogRepo as any,
    scope as any,
    storeAccess as any,
    publish as any,
    reconciler as any,
    quota as any,
  );
  return { service, reconciler, quota, updates, dataSource };
}

describe('part-number check', () => {
  it('splits lists, keeps spaced numbers whole and matches any notation', () => {
    expect(
      productPartNumbers({
        mpn: 'A 202 626 07 11',
        oemPartNumber: '123; 45-678-90 | x',
      }),
    ).toEqual(['A2026260711', '4567890']);
    expect(
      titleShowsPartNumber('Mercedes W202 door A2026260711 OEM', [
        'A2026260711',
      ]),
    ).toBe(true);
    expect(
      titleShowsPartNumber('Mercedes door A-202-626-07-11', ['A2026260711']),
    ).toBe(true);
    expect(titleShowsPartNumber('Mercedes door', ['A2026260711'])).toBe(false);
    expect(titleShowsPartNumber('anything', [])).toBe(false);
  });
});

describe('LiveFitmentReviseService', () => {
  it('lists Omni channels and synced listings once each, with store access', async () => {
    const { service } = setup();
    const res = await service.targets(user, 'p1', 'US');
    expect(res.compatibilityRows).toBe(1);
    expect(
      res.targets.map((t) => [
        t.itemId,
        t.source,
        t.access,
        t.partNumberMatch,
        t.revisable,
      ]),
    ).toEqual([
      ['111', 'omni', true, true, true],
      ['222', 'mirror', true, true, true],
      ['444', 'mirror', true, false, false],
      ['333', 'mirror', false, true, false],
    ]);
    expect(res.product.partNumbers).toEqual([
      'A71154400DG',
      '22794558',
      '10R044663',
    ]);
  });

  it('revises in place: Inventory offer for offers, ReviseItem otherwise; never re-creates', async () => {
    const { service, reconciler, updates } = setup();
    const res = await service.revise(user, 'p1', 'US');
    expect(res.results.map((r) => [r.itemId, r.status])).toEqual([
      ['111', 'revised'],
      ['222', 'revised'],
      ['444', 'skipped'],
      ['333', 'no_access'],
    ]);
    expect(res.results[2].message).toContain(
      'does not show the product’s part number',
    );
    expect(reconciler.syncInventory).toHaveBeenCalledWith(
      's1',
      'BC-1',
      payload,
    );
    expect(reconciler.refreshPublishedOffer).toHaveBeenCalledWith(
      's1',
      'o1',
      'BC-1',
      payload,
    );
    expect(reconciler.verifyLiveListing).toHaveBeenCalledTimes(1);
    expect(reconciler.syncLiveListing).toHaveBeenCalledWith(
      's2',
      '222',
      'EBAY_MOTORS_US',
      'BC-1',
      payload,
    );
    expect(reconciler.recreatePublishedOffer).not.toHaveBeenCalled();
    expect(
      reconciler.recreatePublishedOfferWithFreshSku,
    ).not.toHaveBeenCalled();
    // Channel and mirror rows record the revision.
    expect(updates.map((u) => String(u[0]).split(' SET')[0])).toEqual([
      'UPDATE ebay_listing_channels',
      'UPDATE ebay_published_listings',
      'UPDATE ebay_published_listings',
    ]);
  });

  it('reports a listing eBay did not update instead of re-creating it', async () => {
    const { service, reconciler } = setup();
    reconciler.verifyLiveListing.mockRejectedValueOnce(
      new Error('Trading API compatibility verification failed for BC-1'),
    );
    reconciler.syncLiveListing.mockRejectedValueOnce(
      new Error('You are not allowed to revise ended listings.'),
    );
    const res = await service.revise(user, 'p1', 'US', ['111', '222']);
    expect(res.results.map((r) => r.status)).toEqual(['failed', 'ended']);
    expect(res.results[0].message).toContain('nothing was re-created');
    expect(reconciler.recreatePublishedOffer).not.toHaveBeenCalled();
  });

  it('refuses when there is no validated fitment (it would remove compatibility)', async () => {
    const { service, reconciler } = setup({
      compat: { compatibleProducts: [] },
    });
    await expect(service.revise(user, 'p1', 'US')).rejects.toThrow(
      'no validated fitment',
    );
    expect(reconciler.syncLiveListing).not.toHaveBeenCalled();
  });

  it('refuses when the shared Trading allowance would drop below the reserve', async () => {
    const { service, reconciler } = setup({ remaining: 1503 });
    await expect(service.revise(user, 'p1', 'US')).rejects.toThrow(
      'allowance is low',
    );
    expect(reconciler.syncInventory).not.toHaveBeenCalled();
  });

  it('rejects item ids that are not live listings of the product', async () => {
    const { service } = setup();
    await expect(service.revise(user, 'p1', 'US', ['999'])).rejects.toThrow(
      'not live listings',
    );
  });
});
