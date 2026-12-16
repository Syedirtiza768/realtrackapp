import { offerLiveness } from '../../fashion-batch-publish/fashion-live-update.rules.js';
import { ListingLivenessService } from './listing-liveness.service.js';

describe('offerLiveness', () => {
  it('treats a published offer with an active listing as live', () => {
    expect(offerLiveness({ status: 'PUBLISHED', listing: { listingId: '1', listingStatus: 'ACTIVE' } })).toBe('live');
    expect(offerLiveness({ status: 'PUBLISHED' })).toBe('live');
  });

  it('treats eBay ended / unpublished offers as ended (the shape eBay really sends)', () => {
    expect(offerLiveness({ status: 'UNPUBLISHED', listing: { listingId: '1', listingStatus: 'ENDED' } })).toBe('ended');
    expect(offerLiveness({ status: 'UNPUBLISHED' })).toBe('ended');
    expect(offerLiveness({ status: 'PUBLISHED', listing: { listingStatus: 'ENDED' } })).toBe('ended');
    expect(offerLiveness({ status: 'PUBLISHED', listing: { listingStatus: 'INACTIVE' } })).toBe('ended');
  });

  it('leaves unclear answers alone', () => {
    expect(offerLiveness(null)).toBe('unknown');
    expect(offerLiveness({})).toBe('unknown');
  });
});

describe('ListingLivenessService', () => {
  function make(offers: Record<string, unknown>, failing: string[] = []) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const responder = (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('UPDATE ebay_listing_channels ch')) return [[{ catalog_product_id: 'p-mirror' }], 1];
      if (sql.includes('SELECT ch.id, ch.offer_id')) {
        return [
          { id: 'c1', offer_id: 'o-live', store_id: 's1', catalog_product_id: 'p-live', listing_id: 'L1', ebay_account_id: 'a1' },
          { id: 'c2', offer_id: 'o-ended', store_id: 's1', catalog_product_id: 'p-ended', listing_id: 'L2', ebay_account_id: 'a1' },
          { id: 'c3', offer_id: 'o-err', store_id: 's2', catalog_product_id: 'p-err', listing_id: 'L3', ebay_account_id: 'a2' },
        ];
      }
      if (sql.includes('SELECT p.id FROM catalog_products p')) {
        return (params[0] as string[]).filter((id) => id !== 'p-still-live').map((id) => ({ id }));
      }
      return [];
    };
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => responder(sql, params)),
      transaction: jest.fn(async (fn: (tx: { query: typeof db.query }) => unknown) => fn({ query: db.query })),
    };
    const inventory = {
      getOffer: jest.fn(async (_store: string, offerId: string) => {
        if (failing.includes(offerId)) throw new Error('eBay authorization expired');
        return offers[offerId];
      }),
    };
    const leader = { runIfLeader: jest.fn(async (_n: string, _t: number, fn: () => Promise<void>) => { await fn(); return true; }) };
    const trading = { findItemsBySkuInWindow: jest.fn() };
    const quota = { getPublishCapacity: jest.fn(async () => ({ remaining: 4800, limit: 5000, reset: new Date() })) };
    const service = new ListingLivenessService(db as never, inventory as never, leader as never, trading as never, quota as never);
    return { service, db, inventory, calls, trading, quota };
  }

  it('ends channels from the mirror and from eBay offers, then unpublishes only those products', async () => {
    const { service, calls } = make(
      {
        'o-live': { status: 'PUBLISHED', listing: { listingStatus: 'ACTIVE' } },
        'o-ended': { status: 'UNPUBLISHED', listing: { listingStatus: 'ENDED' } },
      },
      ['o-err'],
    );
    const result = await service.run();
    expect(result).toEqual({
      mirrorEnded: 1,
      offersChecked: 2,
      offersEnded: 1,
      offersFailed: 1,
      storesSkipped: [],
      productsUnpublished: 2,
    });
    const channelEnds = calls.filter((c) => c.sql.includes("SET listing_status = 'ended'") && c.sql.includes('WHERE id = $1'));
    expect(channelEnds.map((c) => c.params[0])).toEqual(['c2']);
    const mirrorEnds = calls.filter((c) => c.sql.includes('UPDATE ebay_published_listings'));
    expect(mirrorEnds.map((c) => c.params)).toEqual([[['L2'], 'a1']]);
    const productUpdate = calls.find((c) => c.sql.includes('UPDATE catalog_products'));
    expect(productUpdate?.params[0]).toEqual(expect.arrayContaining(['p-mirror', 'p-ended']));
    expect(productUpdate?.params[0]).not.toContain('p-live');
    expect(productUpdate?.sql).toContain('_endedEbayItemId');
    expect(productUpdate?.sql).toContain("ebay_item_id = NULL");
    const pipeline = calls.find((c) => c.sql.includes('UPDATE fashion_listing_pipeline'));
    expect(pipeline?.sql).toContain("state = 'PUBLISHED'");
  });

  it('skips a store after repeated eBay errors instead of hammering it', async () => {
    const { service, inventory } = make({}, ['o-err']);
    (inventory.getOffer as jest.Mock).mockImplementation(async () => {
      throw new Error('401');
    });
    const result = await service.run();
    expect(result.offersEnded).toBe(0);
    expect(result.offersFailed).toBe(3);
  });

  it('can run the database pass alone without calling eBay', async () => {
    const { service, inventory } = make({});
    const result = await service.run({ skipOffers: true });
    expect(inventory.getOffer).not.toHaveBeenCalled();
    expect(result.mirrorEnded).toBe(1);
    expect(result.productsUnpublished).toBe(1);
  });

  it('refuses a second run while one is in progress', () => {
    const { service } = make({});
    expect(service.startInBackground().started).toBe(true);
    expect(service.startInBackground()).toEqual({ started: false, reason: 'A run is already in progress' });
  });

  it('does not touch Trading-only rows unless asked', async () => {
    const { service, trading } = make({});
    const result = await service.run({ skipOffers: true });
    expect(trading.findItemsBySkuInWindow).not.toHaveBeenCalled();
    expect(result.trading).toBeUndefined();
  });
});

describe('ListingLivenessService Trading pass', () => {
  type Row = { id: string; store_id: string; marketplace_id: string; listing_id: string; sku: string; catalog_product_id: string | null; ebay_account_id: string; last_synced_at: Date | null };
  function make(rows: Row[], ebay: Record<string, { live: Array<[string, string]>; past: Array<[string, string, string]> }>, remaining = 4800) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('UPDATE ebay_listing_channels ch')) return [[], 0];
        if (sql.includes('COALESCE(ch.ebay_inventory_sku, ch.internal_sku) AS sku')) return rows;
        if (sql.includes('SELECT p.id FROM catalog_products p')) return (params[0] as string[]).map((id) => ({ id }));
        return [];
      }),
      transaction: jest.fn(async (fn: (tx: { query: typeof db.query }) => unknown) => fn({ query: db.query })),
    };
    const trading = {
      findItemsBySkuInWindow: jest.fn(async (storeId: string, skus: string[], window: { from: Date; to: Date }) => {
        const future = window.from.getTime() >= Date.now() - 60_000;
        const store = ebay[storeId];
        if (!store) throw new Error('eBay authorization expired');
        const items = future
          ? store.live.filter(([, sku]) => skus.includes(sku)).map(([itemId, sku]) => ({ itemId, sku, listingStatus: 'Active' }))
          : store.past.filter(([, sku]) => skus.includes(sku)).map(([itemId, sku, listingStatus]) => ({ itemId, sku, listingStatus }));
        return { items, calls: 1 };
      }),
    };
    const quota = { getPublishCapacity: jest.fn(async () => ({ remaining, limit: 5000, reset: new Date() })) };
    const service = new ListingLivenessService(db as never, { getOffer: jest.fn() } as never, { runIfLeader: jest.fn() } as never, trading as never, quota as never);
    return { service, calls, trading, quota };
  }
  const row = (id: string, store: string, listing: string, sku: string, product: string | null = `p-${id}`): Row => ({
    id, store_id: store, marketplace_id: 'EBAY_MOTORS_US', listing_id: listing, sku, catalog_product_id: product, ebay_account_id: `acc-${store}`, last_synced_at: null,
  });

  it('ends only rows whose exact ItemID eBay reports ended, and leaves unclear ones', async () => {
    const { service, calls } = make(
      [row('live', 's1', 'L1', 'SKU-1'), row('ended', 's1', 'L2', 'SKU-2'), row('relisted', 's1', 'L3', 'SKU-3'), row('gone', 's1', 'L4', 'SKU-4')],
      {
        s1: {
          live: [['L1', 'SKU-1'], ['L9', 'SKU-3']], // SKU-3 lives on under a new item: L3 is not live
          past: [['L2', 'SKU-2', 'Completed'], ['L3', 'SKU-3', 'Completed']], // SKU-4 not found at all
        },
      },
    );
    const result = await service.run({ skipOffers: true, trading: true });
    expect(result.trading).toEqual({ rowsChecked: 4, ended: 2, unconfirmed: 1, calls: 2, storesSkipped: [] });
    const ended = calls.filter((c) => c.sql.includes("SET listing_status = 'ended'") && c.sql.includes('WHERE id = $1'));
    expect(ended.map((c) => c.params[0])).toEqual(['ended', 'relisted']);
    const mirror = calls.filter((c) => c.sql.includes('UPDATE ebay_published_listings'));
    expect(mirror.map((c) => c.params)).toEqual([['L2', 'acc-s1'], ['L3', 'acc-s1']]);
    const touchedLive = calls.find((c) => c.sql.includes('SET last_synced_at = now() WHERE id = ANY'));
    expect(touchedLive?.params[0]).toEqual(['live']);
    const products = calls.find((c) => c.sql.includes('UPDATE catalog_products'));
    expect(products?.params[0]).toEqual(expect.arrayContaining(['p-ended', 'p-relisted']));
    expect(products?.params[0]).not.toContain('p-live');
    expect(products?.params[0]).not.toContain('p-gone');
  });

  it('skips a store whose login fails and goes on with the next', async () => {
    const { service } = make([row('a', 'bad', 'L1', 'SKU-1'), row('b', 's2', 'L2', 'SKU-2')], { s2: { live: [], past: [['L2', 'SKU-2', 'Ended']] } });
    const result = await service.run({ skipOffers: true, trading: true });
    expect(result.trading?.storesSkipped).toEqual(['bad']);
    expect(result.trading?.ended).toBe(1);
  });

  it('does nothing when the shared Trading allowance is low', async () => {
    const { service, trading } = make([row('a', 's1', 'L1', 'SKU-1')], { s1: { live: [], past: [] } }, 1500);
    const result = await service.run({ skipOffers: true, trading: true });
    expect(trading.findItemsBySkuInWindow).not.toHaveBeenCalled();
    expect(result.trading).toMatchObject({ stopped: 'allowance-low', calls: 0, ended: 0 });
  });

  it('does nothing when the allowance cannot be read', async () => {
    const { service, trading, quota } = make([row('a', 's1', 'L1', 'SKU-1')], { s1: { live: [], past: [] } });
    (quota.getPublishCapacity as jest.Mock).mockRejectedValue(new Error('Analytics HTTP 500'));
    const result = await service.run({ skipOffers: true, trading: true });
    expect(trading.findItemsBySkuInWindow).not.toHaveBeenCalled();
    expect(result.trading?.stopped).toBe('allowance-unknown');
  });
});
