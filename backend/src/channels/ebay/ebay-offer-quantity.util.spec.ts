import {
  OFFER_QUANTITY_READBACK_DELAYS_MS,
  setOfferQuantitiesVerified,
  updateOffersVerified,
} from './ebay-offer-quantity.util.js';
import type { EbayOffer } from './ebay-api.types.js';

type Live = {
  quantity: number;
  quantitySold: number;
  listingStatus?: string;
  /** StartPrice: the listing's own price. */
  price?: number;
  /** CurrentPrice when a markdown sale discounts it. */
  cur?: number;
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
  /** eBay refuses the PUT (e.g. 25019 price increase during a sale). */
  putError?: string;
}) {
  const live = opts.live;
  const offers = opts.offers ?? { 'off-1': offer() };
  const owner: Record<string, string> = {};
  for (const [id, o] of Object.entries(offers))
    owner[id] = o.listing?.listingId ?? '';
  let bulkCalls = 0;
  const inventory = {
    bulkUpdatePriceQuantity: jest.fn(
      async (
        _s: string,
        reqs: Array<{
          offers: Array<{
            offerId: string;
            availableQuantity?: number;
            price?: { value: string; currency: string };
          }>;
        }>,
      ) => {
        const out = [];
        // the error is eBay's answer to the update itself; a later call
        // (setting the offer back to the live price) goes through
        const status = bulkCalls++ === 0 ? (opts.bulkStatus ?? 200) : 200;
        for (const r of reqs)
          for (const o of r.offers) {
            offers[o.offerId] = {
              ...offers[o.offerId],
              ...(o.availableQuantity != null
                ? { availableQuantity: o.availableQuantity }
                : {}),
              ...(o.price
                ? {
                    pricingSummary: {
                      ...offers[o.offerId].pricingSummary,
                      price: o.price,
                    },
                  }
                : {}),
            };
            const l = live[owner[o.offerId]];
            if (opts.reaches !== false && l) {
              if (o.availableQuantity != null)
                l.quantity = (l.quantitySold ?? 0) + o.availableQuantity;
              if (o.price) l.price = Number(o.price.value);
            }
            out.push({
              offerId: o.offerId,
              statusCode: status,
              errors:
                status >= 400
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
        if (opts.putError) throw new Error(opts.putError);
        const l = live[owner[id]];
        if (opts.putReaches !== false && l) {
          l.quantity = (l.quantitySold ?? 0) + (body.availableQuantity ?? 0);
          if (body.pricingSummary?.price)
            l.price = Number(body.pricingSummary.price.value);
        }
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
        startPrice: l.price ?? 82.99,
        price: l.cur ?? l.price ?? 82.99,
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
    ).rejects.toThrow(
      /shows price 82.99, 3 available after re-saving offer off-1 with 2 available/,
    );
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

describe('updateOffersVerified: price (R36)', () => {
  const at = (price: number, extra: Partial<Live> = {}) => ({
    '307000000001': { quantity: 1, quantitySold: 0, price, ...extra },
  });
  const usd = (value: string) => ({ value, currency: 'USD' });

  it('accepts a price the listing shows as its StartPrice', async () => {
    const t = setup({ live: at(93.99) });
    const [r] = await updateOffersVerified(t.deps, 's', [
      { offerId: 'off-1', itemId: '307000000001', price: usd('82.99') },
    ]);
    expect(r).toEqual(
      expect.objectContaining({ method: 'bulk', livePrice: 82.99 }),
    );
    // price-only: quantity is not part of the bulk request
    expect(t.inventory.bulkUpdatePriceQuantity).toHaveBeenCalledWith('s', [
      { offers: [{ offerId: 'off-1', price: usd('82.99') }] },
    ]);
    expect(t.inventory.updateOffer).not.toHaveBeenCalled();
  });

  it('does not take a markdown CurrentPrice for a missed update', async () => {
    // StartPrice took the new price; CurrentPrice shows it 10% off.
    const t = setup({ live: at(41.99, { cur: 37.79 }) });
    const [r] = await updateOffersVerified(t.deps, 's', [
      { offerId: 'off-1', itemId: '307000000001', price: usd('49.99') },
    ]);
    expect(r.method).toBe('bulk');
    expect(r.livePrice).toBe(49.99);
  });

  it('re-saves the offer at the new price when the bulk call missed, keeping quantity', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 4, quantitySold: 1, price: 93.99 } },
      reaches: false,
    });
    const [r] = await updateOffersVerified(t.deps, 's', [
      { offerId: 'off-1', itemId: '307000000001', price: usd('82.99') },
    ]);
    expect(r).toEqual(
      expect.objectContaining({
        method: 'put_offer',
        livePrice: 82.99,
        liveAvailable: 3,
      }),
    );
    const body = t.inventory.updateOffer.mock.calls[0][2];
    expect(body.pricingSummary).toEqual({ price: usd('82.99') });
    // the offer had no availableQuantity: the live 3 is sent, not 0
    expect(body.availableQuantity).toBe(3);
  });

  it('keeps the offer quantity it already has on a price re-save', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 2, quantitySold: 0, price: 93.99 } },
      offers: { 'off-1': offer({ availableQuantity: 2 }) },
      reaches: false,
    });
    await updateOffersVerified(t.deps, 's', [
      { offerId: 'off-1', itemId: '307000000001', price: usd('82.99') },
    ]);
    expect(t.inventory.updateOffer.mock.calls[0][2].availableQuantity).toBe(2);
  });

  it('sets the offer back to the live price when eBay refuses the re-save', async () => {
    const t = setup({
      live: at(37.79),
      reaches: false,
      bulkStatus: 400,
      putError: '25019 Cannot revise listing ... part of a sale',
    });
    await expect(
      updateOffersVerified(t.deps, 's', [
        { offerId: 'off-1', itemId: '307000000001', price: usd('65.00') },
      ]),
    ).rejects.toThrow(
      /re-saving the offer failed: 25019.*offer price set back to the live price 37.79/,
    );
    const calls = t.inventory.bulkUpdatePriceQuantity.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][1]).toEqual([
      { offers: [{ offerId: 'off-1', price: usd('37.79') }] },
    ]);
    expect(t.trading.getItemDetails).toHaveBeenCalled();
  });

  it('updates price and quantity together and checks both', async () => {
    const t = setup({
      live: { '307000000001': { quantity: 5, quantitySold: 0, price: 93.99 } },
      reaches: false,
    });
    const [r] = await updateOffersVerified(t.deps, 's', [
      {
        offerId: 'off-1',
        itemId: '307000000001',
        price: usd('82.99'),
        quantity: 2,
      },
    ]);
    expect(r).toEqual(
      expect.objectContaining({
        method: 'put_offer',
        livePrice: 82.99,
        liveAvailable: 2,
      }),
    );
  });

  it('refuses an update with nothing to change', async () => {
    const t = setup({ live: at(82.99) });
    await expect(
      updateOffersVerified(t.deps, 's', [{ offerId: 'off-1' }]),
    ).rejects.toThrow(/nothing to update/);
    expect(t.inventory.bulkUpdatePriceQuantity).not.toHaveBeenCalled();
  });
});
