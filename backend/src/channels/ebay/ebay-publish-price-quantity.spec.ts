import { BadGatewayException } from '@nestjs/common';
import { EbayPublishService } from './ebay-publish.service.js';

/**
 * `PATCH /channels/ebay/offers/price-quantity` (KNOWN_ISSUES R36): every
 * offer is read back from its listing, and re-saved where the bulk call
 * missed. Built without the service's constructor, which needs the whole
 * publish stack.
 */
function setup(opts: { reaches: Record<string, boolean> }) {
  const live: Record<
    string,
    { quantity: number; quantitySold: number; startPrice: number }
  > = {
    '307000000001': { quantity: 1, quantitySold: 0, startPrice: 93.99 },
    '307000000002': { quantity: 1, quantitySold: 0, startPrice: 93.99 },
  };
  const itemOf: Record<string, string> = {
    'off-1': '307000000001',
    'off-2': '307000000002',
  };
  const apply = (id: string, price?: { value: string }, qty?: number): void => {
    const l = live[itemOf[id]];
    if (price) l.startPrice = Number(price.value);
    if (qty != null) l.quantity = l.quantitySold + qty;
  };
  const inventoryApi = {
    bulkUpdatePriceQuantity: jest.fn(
      (
        _s: string,
        reqs: Array<{
          offers: Array<{
            offerId: string;
            price?: { value: string };
            availableQuantity?: number;
          }>;
        }>,
      ) => {
        const offers = reqs.flatMap((r) => r.offers);
        for (const o of offers)
          if (opts.reaches[o.offerId])
            apply(o.offerId, o.price, o.availableQuantity);
        return Promise.resolve({
          responses: offers.map((o) => ({
            offerId: o.offerId,
            statusCode: 200,
          })),
        });
      },
    ),
    getOffer: jest.fn((_s: string, id: string) =>
      Promise.resolve({
        offerId: id,
        sku: id,
        marketplaceId: 'EBAY_MOTORS',
        format: 'FIXED_PRICE',
        categoryId: '33615',
        pricingSummary: { price: { value: '93.99', currency: 'USD' } },
        listing: { listingId: itemOf[id], listingStatus: 'ACTIVE' },
        status: 'PUBLISHED',
      }),
    ),
    updateOffer: jest.fn(
      (
        _s: string,
        id: string,
        body: {
          pricingSummary?: { price: { value: string } };
          availableQuantity?: number;
        },
      ) => {
        apply(id, body.pricingSummary?.price, body.availableQuantity);
        return Promise.resolve();
      },
    ),
  };
  const tradingApi = {
    getItemDetails: jest.fn((_s: string, itemId: string) =>
      Promise.resolve({
        ...live[itemId],
        listingStatus: 'Active',
        currency: 'USD',
      }),
    ),
  };
  const service = Object.create(
    EbayPublishService.prototype,
  ) as EbayPublishService;
  Object.assign(service, { inventoryApi, tradingApi });
  service.offerUpdateSleep = () => Promise.resolve();
  return { service, inventoryApi, tradingApi, live };
}

describe('EbayPublishService.updatePriceQuantity (R36)', () => {
  it('returns one verified result per offer and re-saves the one the bulk call missed', async () => {
    const t = setup({ reaches: { 'off-1': true, 'off-2': false } });
    const out = await t.service.updatePriceQuantity('store-1', [
      { offerId: 'off-1', price: 82.99, quantity: 1 },
      { offerId: 'off-2', price: 79, quantity: 1 },
    ]);
    expect(out.results.map((r) => [r.offerId, r.method, r.livePrice])).toEqual([
      ['off-1', 'bulk', 82.99],
      ['off-2', 'put_offer', 79],
    ]);
    expect(t.inventoryApi.updateOffer).toHaveBeenCalledTimes(1);
    expect(t.inventoryApi.updateOffer).toHaveBeenCalledWith(
      'store-1',
      'off-2',
      expect.objectContaining({
        pricingSummary: { price: { value: '79.00', currency: 'USD' } },
        availableQuantity: 1,
      }),
    );
  });

  it('answers 502 when a listing never takes the change', async () => {
    const t = setup({ reaches: { 'off-1': false } });
    t.inventoryApi.updateOffer.mockRejectedValueOnce(new Error('eBay down'));
    await expect(
      t.service.updatePriceQuantity('store-1', [
        { offerId: 'off-1', price: 82.99, quantity: 1 },
      ]),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });
});
