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
    const service = new ListingLivenessService(db as never, inventory as never, leader as never);
    return { service, db, inventory, calls };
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
});
