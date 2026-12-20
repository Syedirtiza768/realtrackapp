import {
  OFFER_QUANTITY_READBACK_DELAYS_MS,
  setOfferQuantitiesVerified,
} from './ebay-offer-quantity.util.js';
import type { EbayOffer } from './ebay-api.types.js';

type Live = {
  quantity: number;
  quantitySold: number;
  listingStatus?: string;
  price?: number;
};

function offer(over: Partial<EbayOffer> = {}): EbayOffer {
  return {
    offerId: 'off-1',
    sku: 'SKU-1',
    marketplaceId: 'EBAY_MOTORS',
    format: 'FIXED_PRICE',
    categoryId: '33615',
    listingDescription: '<p>desc</p>',
    pricingSummary: { price: { value: '82.99', currency: 'USD' } },
    listing: { listingId: '307000000001', listingStatus: 'ACTIVE' },
    status: 'PUBLISHED',
    ...over,
  };
}

/**
 * `reaches`: whether eBay applies the bulk quantity to the live listing
 * (false reproduces R36: the offer changes, the listing does not).
 */
function setup(opts: {
  live: Record<string, Live>;
  reaches?: boolean;
  bulkStatus?: number;
  offers?: Record<string, EbayOffer>;
  putReaches?: boolean;
}) {
  const live = opts.live;
  const offers = opts.offers ?? { 'off-1': offer() };
  const owner: Record<string, string> = {};
  for (const [id, o] of Object.entries(offers))
    owner[id] = o.listing?.listingId ?? '';
  const inventory = {
    bulkUpdatePriceQuantity: jest.fn(
      async (
        _s: string,
        reqs: Array<{
          offers: Array<{ offerId: string; availableQuantity?: number }>;
        }>,
      ) => {
        const out = [];
        for (const r of reqs)
          for (const o of r.offers) {
            offers[o.offerId] = {
              ...offers[o.offerId],
              availableQuantity: o.availableQuantity,
            };
            if (opts.reaches !== false && owner[o.offerId])
              live[owner[o.offerId]].quantity =
                (live[owner[o.offerId]].quantitySold ?? 0) +
                (o.availableQuantity ?? 0);
            out.push({
              offerId: o.offerId,
              statusCode: opts.bulkStatus ?? 200,
              errors:
                (opts.bulkStatus ?? 200) >= 400
                  ? [{ errorId: 25019, message: 'part of a sale' }]
                  : [],
            });
          }
        return { responses: out };
      },
    ),
    getOffer: jest.fn(async (_s: string, id: string) => ({ ...offers[id] })),
    updateOffer: jest.fn(
      async (_s: string, id: string, body: Partial<EbayOffer>) => {
        if (opts.putReaches !== false && owner[id])
          live[owner[id]].quantity =
            (live[owner[id]].quantitySold ?? 0) + (body.availableQuantity ?? 0);
      },
    ),
  };
  const trading = {
    getItemDetails: jest.fn(async (_s: string, itemId: string) => {
      const l = live[itemId];
      return {
        quantity: l.quantity,
        quantitySold: l.quantitySold,
        listingStatus: l.listingStatus ?? 'Active',
        price: l.price ?? 82.99,
        currency: 'USD',
      };
    }),
  };
  const sleep = jest.fn(async () => undefined);
  return { deps: { inventory, trading, sleep }, inventory, trading, sleep };
}

describe('setOfferQuantitiesVerified (R36)', () => {
  it('trusts the bulk call only after GetItem shows the new quantity', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 3, quantitySold: 0 } },
    });
    const [r] = await setOfferQuantitiesVerified(
      t.deps,
      'store-1',
      [{ offerId: 'off-1', itemId: '307000000001' }],
      2,
    );
    expect(r).toEqual(
      expect.objectContaining({ method: 'bulk', liveAvailable: 2 }),
    );
    expect(t.inventory.bulkUpdatePriceQuantity).toHaveBeenCalledWith(
      'store-1',
      [{ offers: [{ offerId: 'off-1', availableQuantity: 2 }] }],
    );
    // price is never part of the bulk request
    expect(
      JSON.stringify(t.inventory.bulkUpdatePriceQuantity.mock.calls[0][1]),
    ).not.toContain('price');
    expect(t.trading.getItemDetails).toHaveBeenCalledTimes(1);
    expect(t.inventory.updateOffer).not.toHaveBeenCalled();
  });

  it('re-saves the offer when the bulk call did not reach the listing', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 3, quantitySold: 1 } },
      reaches: false,
    });
    const [r] = await setOfferQuantitiesVerified(
      t.deps,
      'store-1',
      [{ offerId: 'off-1', itemId: '307000000001' }],
      1,
    );
    expect(r.method).toBe('put_offer');
    // waited and re-read for every delay before falling back
    expect(t.trading.getItemDetails).toHaveBeenCalledTimes(
      OFFER_QUANTITY_READBACK_DELAYS_MS.length + 1,
    );
    const [, offerId, body] = t.inventory.updateOffer.mock.calls[0];
    expect(offerId).toBe('off-1');
    expect(body).toEqual(
      expect.objectContaining({
        availableQuantity: 1,
        listingDescription: '<p>desc</p>',
        pricingSummary: { price: { value: '82.99', currency: 'USD' } },
      }),
    );
    // read-only GET fields are not sent back
    expect(body).not.toHaveProperty('offerId');
    expect(body).not.toHaveProperty('listing');
    expect(body).not.toHaveProperty('status');
  });

  it('never re-saves when that would change the live price', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 3, quantitySold: 0, price: 93.99 } },
      reaches: false,
    });
    await expect(
      setOfferQuantitiesVerified(
        t.deps,
        'store-1',
        [{ offerId: 'off-1', itemId: '307000000001' }],
        2,
      ),
    ).rejects.toThrow(
      /would change the live price 93.99 to the offer price 82.99/,
    );
    expect(t.inventory.updateOffer).not.toHaveBeenCalled();
  });

  it('fails when the listing still disagrees after the re-save', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 3, quantitySold: 0 } },
      reaches: false,
      putReaches: false,
    });
    await expect(
      setOfferQuantitiesVerified(
        t.deps,
        'store-1',
        [{ offerId: 'off-1', itemId: '307000000001' }],
        2,
      ),
    ).rejects.toThrow(/shows 3 available after re-saving offer off-1 with 2/);
  });

  it('verifies a bulk call that answered 4xx but still applied (25019)', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 2, quantitySold: 0 } },
      bulkStatus: 400,
    });
    const [r] = await setOfferQuantitiesVerified(
      t.deps,
      'store-1',
      [{ offerId: 'off-1', itemId: '307000000001' }],
      1,
    );
    expect(r).toEqual(
      expect.objectContaining({
        method: 'bulk',
        bulkError: '25019 part of a sale',
      }),
    );
  });

  it('looks the item number up from the offer when the caller has none', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 3, quantitySold: 0 } },
    });
    const [r] = await setOfferQuantitiesVerified(
      t.deps,
      'store-1',
      [{ offerId: 'off-1' }],
      2,
    );
    expect(t.inventory.getOffer).toHaveBeenCalledWith('store-1', 'off-1');
    expect(r).toEqual(
      expect.objectContaining({ itemId: '307000000001', method: 'bulk' }),
    );
  });

  it('reports an unpublished offer as unverified, or its bulk error', async () => {
    const unpublished = offer({ listing: undefined, status: 'UNPUBLISHED' });
    const ok = setup({ live: {}, offers: { 'off-1': unpublished } });
    const [r] = await setOfferQuantitiesVerified(
      ok.deps,
      's',
      [{ offerId: 'off-1' }],
      1,
    );
    expect(r.method).toBe('unverified');

    const bad = setup({
      live: {},
      offers: { 'off-1': { ...unpublished } },
      bulkStatus: 400,
    });
    await expect(
      setOfferQuantitiesVerified(bad.deps, 's', [{ offerId: 'off-1' }], 1),
    ).rejects.toThrow(/25019/);
  });

  it('leaves an ended listing alone', async () => {
    const t = setup({
      live: {
        '307000000001': {
          quantity: 1,
          quantitySold: 0,
          listingStatus: 'Completed',
        },
      },
      reaches: false,
    });
    const [r] = await setOfferQuantitiesVerified(
      t.deps,
      's',
      [{ offerId: 'off-1', itemId: '307000000001' }],
      0,
    );
    expect(r.method).toBe('listing_not_active');
    expect(t.inventory.updateOffer).not.toHaveBeenCalled();
  });

  it('sends 25 offers per bulk call and names every failed offer', async () => {
    const offers: Record<string, EbayOffer> = {};
    const live: Record<string, Live> = {};
    const targets = [];
    for (let i = 0; i < 27; i++) {
      const id = `off-${i}`;
      const item = `30700000${String(i).padStart(4, '0')}`;
      offers[id] = offer({
        offerId: id,
        listing: { listingId: item, listingStatus: 'ACTIVE' },
      });
      // two listings sit at another price, so their fallback is refused
      live[item] = {
        quantity: 1,
        quantitySold: 0,
        price: i < 2 ? 93.99 : 82.99,
      };
      targets.push({ offerId: id, itemId: item });
    }
    const t = setup({ live, offers, reaches: false });
    await expect(
      setOfferQuantitiesVerified(t.deps, 's', targets, 2),
    ).rejects.toThrow(/offer off-0: .* \| offer off-1: /);
    expect(t.inventory.bulkUpdatePriceQuantity).toHaveBeenCalledTimes(2);
    expect(
      t.inventory.bulkUpdatePriceQuantity.mock.calls[0][1][0].offers,
    ).toHaveLength(25);
    expect(t.inventory.updateOffer).toHaveBeenCalledTimes(25);
  });
});
