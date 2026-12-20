import {
  ChannelStockSyncService,
  type ChannelTarget,
} from './channel-stock-sync.service.js';

/** Unit cover for the eBay offer push (KNOWN_ISSUES R36 read-back). */
function setup(opts: {
  bulkReaches: Record<string, boolean>;
  livePrice?: number;
}) {
  const live: Record<string, { quantity: number; quantitySold: number }> = {
    '307000000001': { quantity: 5, quantitySold: 0 },
    '307000000002': { quantity: 5, quantitySold: 0 },
  };
  const itemOf: Record<string, string> = {
    'off-1': '307000000001',
    'off-2': '307000000002',
  };
  const db = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('SELECT channel FROM stores'))
        return [{ channel: 'ebay' }];
      if (sql.includes('FROM ebay_published_listings p'))
        return [
          {
            id: 'pl-1',
            offer_id: 'off-1',
            ebay_item_id: '307000000001',
            sku: 'S1',
            marketplace_id: 'EBAY_MOTORS_US',
            quantity_available: 5,
          },
          {
            id: 'pl-2',
            offer_id: null,
            ebay_item_id: '287000000009',
            sku: 'S1',
            marketplace_id: 'EBAY_US',
            quantity_available: 5,
          },
        ];
      return [];
    }),
  };
  const ebayInventory = {
    bulkUpdatePriceQuantity: jest.fn(
      async (
        _s: string,
        reqs: Array<{
          offers: Array<{ offerId: string; availableQuantity: number }>;
        }>,
      ) => ({
        responses: reqs[0].offers.map((o) => {
          if (opts.bulkReaches[o.offerId])
            live[itemOf[o.offerId]].quantity = o.availableQuantity;
          return { offerId: o.offerId, statusCode: 200 };
        }),
      }),
    ),
    getOffer: jest.fn(async (_s: string, id: string) => ({
      offerId: id,
      sku: 'S1',
      marketplaceId: 'EBAY_MOTORS',
      format: 'FIXED_PRICE',
      categoryId: '33615',
      pricingSummary: { price: { value: '82.99', currency: 'USD' } },
      listing: { listingId: itemOf[id], listingStatus: 'ACTIVE' },
      status: 'PUBLISHED',
    })),
    updateOffer: jest.fn(
      async (_s: string, id: string, body: { availableQuantity: number }) => {
        live[itemOf[id]].quantity = body.availableQuantity;
      },
    ),
  };
  const ebayTrading = {
    getItemDetails: jest.fn(async (_s: string, itemId: string) => ({
      ...live[itemId],
      listingStatus: 'Active',
      price: opts.livePrice ?? 82.99,
      currency: 'USD',
    })),
    reviseFixedPriceItem: jest.fn(async () => undefined),
  };
  const service = new ChannelStockSyncService(
    db as never,
    {} as never,
    {} as never,
    ebayInventory as never,
    ebayTrading as never,
    {} as never,
    {} as never,
  );
  service.offerQuantitySleep = async () => undefined;
  const push = (targets: ChannelTarget[], qty: number) =>
    (
      service as unknown as {
        push(s: string, t: ChannelTarget[], q: number): Promise<void>;
      }
    ).push('store-1', targets, qty);
  return { service, db, ebayInventory, ebayTrading, live, push };
}

const offerTarget = (
  offerId: string,
  itemId: string,
  pl: string,
): ChannelTarget => ({
  kind: 'ebay_offer',
  offerId,
  sku: 'S1',
  itemId,
  marketplaceId: 'EBAY_MOTORS_US',
  publishedListingId: pl,
  channelQty: 5,
});

describe('ChannelStockSyncService eBay offer push (R36)', () => {
  it('passes the item number and marketplace of an offer target on', async () => {
    const t = setup({ bulkReaches: {} });
    await expect(t.service.findTargets('store-1', 'inv-1')).resolves.toEqual([
      expect.objectContaining({
        kind: 'ebay_offer',
        offerId: 'off-1',
        itemId: '307000000001',
        marketplaceId: 'EBAY_MOTORS_US',
      }),
      expect.objectContaining({ kind: 'ebay_item', itemId: '287000000009' }),
    ]);
  });

  it('verifies each listing and re-saves only the offer the bulk call missed', async () => {
    const t = setup({ bulkReaches: { 'off-1': true, 'off-2': false } });
    await t.push(
      [
        offerTarget('off-1', '307000000001', 'pl-1'),
        offerTarget('off-2', '307000000002', 'pl-2'),
      ],
      3,
    );
    expect(t.ebayInventory.bulkUpdatePriceQuantity).toHaveBeenCalledTimes(1);
    expect(t.ebayInventory.updateOffer).toHaveBeenCalledTimes(1);
    expect(t.ebayInventory.updateOffer).toHaveBeenCalledWith(
      'store-1',
      'off-2',
      expect.objectContaining({ availableQuantity: 3 }),
    );
    expect(t.live['307000000001'].quantity).toBe(3);
    expect(t.live['307000000002'].quantity).toBe(3);
    const mirror = t.db.query.mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE ebay_published_listings'),
    );
    expect(mirror?.[1]).toEqual([['pl-1', 'pl-2'], 3]);
  });

  it('fails the push, and leaves the mirror, when a fix would move a live price', async () => {
    const t = setup({ bulkReaches: { 'off-1': false }, livePrice: 93.99 });
    await expect(
      t.push([offerTarget('off-1', '307000000001', 'pl-1')], 3),
    ).rejects.toThrow(/would change the live price/);
    expect(t.ebayInventory.updateOffer).not.toHaveBeenCalled();
    expect(
      t.db.query.mock.calls.some(([sql]) =>
        String(sql).includes('UPDATE ebay_published_listings'),
      ),
    ).toBe(false);
  });
});
