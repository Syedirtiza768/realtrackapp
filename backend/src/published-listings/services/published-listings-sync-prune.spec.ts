import { PublishedListingsSyncService } from './published-listings-sync.service.js';

type Row = { ebay_item_id: string; sku: string; listing_status: string };

/** markUnseenActiveAsEnded against a fake DB and a fake eBay SKU lookup. */
function setup(rows: Row[], live: string[], unchecked: string[] = []) {
  const updates: Array<{ status: string; ids: string[] }> = [];
  const qr = {
    connect: jest.fn(),
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    rollbackTransaction: jest.fn(),
    release: jest.fn(),
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('SET LOCAL')) return [];
      if (sql.includes('SELECT')) return rows;
      updates.push({ status: params![4] as string, ids: params![3] as string[] });
      return [];
    }),
  };
  const lookup = jest.fn(
    async (_store: string, items: Array<{ itemId: string }>) => ({
      live: new Set(items.map((i) => i.itemId).filter((id) => live.includes(id))),
      checked: new Set(
        items.map((i) => i.itemId).filter((id) => !unchecked.includes(id)),
      ),
      calls: 1,
    }),
  );
  const service = Object.create(PublishedListingsSyncService.prototype) as {
    markUnseenActiveAsEnded: (
      a: string,
      m: string,
      seen: Set<string>,
      store?: string,
    ) => Promise<Record<string, number>>;
  };
  Object.assign(service, {
    listingRepo: { manager: { connection: { createQueryRunner: () => qr } } },
    tradingApi: { findLiveItemIdsBySku: lookup },
  });
  return { service, updates, lookup };
}

describe('PublishedListingsSyncService prune', () => {
  const mp = 'EBAY_MOTORS_US';

  it('ends only unseen listings eBay confirms are gone', async () => {
    const { service, updates } = setup(
      [
        { ebay_item_id: 'seen', sku: 'A', listing_status: 'active' },
        { ebay_item_id: 'missed', sku: 'B', listing_status: 'active' },
        { ebay_item_id: 'gone', sku: 'C', listing_status: 'active' },
        { ebay_item_id: 'nosku', sku: '', listing_status: 'active' },
        { ebay_item_id: 'failed', sku: 'D', listing_status: 'active' },
      ],
      ['missed'],
      ['nosku', 'failed'],
    );
    const out = await service.markUnseenActiveAsEnded(
      'acct',
      mp,
      new Set([`${mp}:seen`]),
      'store',
    );
    expect(out).toMatchObject({ unseen: 4, ended: 1, keptLive: 1, unverified: 2 });
    expect(updates).toEqual([{ status: 'ended', ids: ['gone'] }]);
  });

  it('revives recently ended listings that are live on eBay', async () => {
    const { service, updates } = setup(
      [
        { ebay_item_id: 'false-end', sku: 'A', listing_status: 'ended' },
        { ebay_item_id: 'real-end', sku: 'B', listing_status: 'ended' },
      ],
      ['false-end'],
    );
    const out = await service.markUnseenActiveAsEnded('acct', mp, new Set(), 'store');
    expect(out).toMatchObject({ ended: 0, revived: 1 });
    expect(updates).toEqual([{ status: 'active', ids: ['false-end'] }]);
  });

  it('falls back to the plain prune when verification is off', async () => {
    process.env.PUBLISHED_LISTINGS_PRUNE_VERIFY = 'off';
    try {
      const { service, updates, lookup } = setup(
        [{ ebay_item_id: 'x', sku: 'A', listing_status: 'active' }],
        ['x'],
      );
      const out = await service.markUnseenActiveAsEnded('acct', mp, new Set(), 'store');
      expect(lookup).not.toHaveBeenCalled();
      expect(out.ended).toBe(1);
      expect(updates).toEqual([{ status: 'ended', ids: ['x'] }]);
    } finally {
      delete process.env.PUBLISHED_LISTINGS_PRUNE_VERIFY;
    }
  });
});
