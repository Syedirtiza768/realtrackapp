import type { EbayInventoryItem, EbayOffer } from '../channels/ebay/ebay-api.types.js';
import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { FashionPublishBatch } from './entities/fashion-publish.entities.js';
import {
  DEFAULT_LIVE_UPDATE_FIELDS,
  dropUnsentIssues,
  inventoryItemBody,
  isLiveOffer,
  isSalePriceError,
  liveUpdateFields,
  mergeAspects,
  offerBody,
  partsFromInventory,
  planLiveUpdate,
  updateFieldsFor,
  type LiveUpdateField,
} from './fashion-live-update.rules.js';
import { FashionLiveUpdateService, type LiveListing } from './fashion-live-update.service.js';

const liveItem = (): EbayInventoryItem =>
  ({
    sku: 'AV1',
    locale: 'en_US',
    product: {
      title: 'Old title',
      description: 'Old text',
      imageUrls: ['https://i.ebayimg.com/a.jpg'],
      aspects: { Brand: ['Nike'], Style: ['Casual'] },
      brand: 'Nike',
    },
    condition: 'USED_GOOD',
    conditionDescription: 'Light wear',
    availability: { shipToLocationAvailability: { quantity: 2 } },
  }) as EbayInventoryItem;

const liveOffer = (extra: Partial<EbayOffer> = {}): EbayOffer => ({
  offerId: 'off1',
  sku: 'AV1',
  marketplaceId: 'EBAY_US',
  status: 'PUBLISHED',
  listing: { listingId: '111', listingStatus: 'ACTIVE' },
  format: 'FIXED_PRICE',
  listingDescription: '<p>Old text</p>',
  categoryId: '15687',
  merchantLocationKey: 'AE_Dubai',
  pricingSummary: { price: { value: '30.00', currency: 'USD' } },
  listingPolicies: { fulfillmentPolicyId: 'f1', paymentPolicyId: 'p1', returnPolicyId: 'r1' },
  ...extra,
});

const desired = () => ({
  title: 'New title',
  description: '<p>New text</p>',
  categoryId: '15687',
  aspects: { Brand: ['Adidas'], Size: ['M'] },
  imageUrls: ['https://i.ebayimg.com/a.jpg', 'https://i.ebayimg.com/b.jpg'],
  price: 45,
  currency: 'USD',
  quantity: 1,
  fulfillmentPolicyId: 'f2',
  paymentPolicyId: 'p1',
  returnPolicyId: 'r1',
  merchantLocationKey: 'KARACHI_PK',
});

describe('live update rules', () => {
  it('defaults to text, specifics and photos; never price, quantity or policies', () => {
    expect(liveUpdateFields([])).toEqual(DEFAULT_LIVE_UPDATE_FIELDS);
    expect(liveUpdateFields(['price', 'nonsense'])).toEqual(['price']);
    expect(DEFAULT_LIVE_UPDATE_FIELDS).not.toContain('price');
  });

  it('sends only the chosen parts that differ', () => {
    const live = partsFromInventory(liveItem(), liveOffer());
    expect(live.description).toBe('<p>Old text</p>');
    const plan = planLiveUpdate(live, desired(), DEFAULT_LIVE_UPDATE_FIELDS);
    expect(plan.send).toEqual({
      title: 'New title',
      description: '<p>New text</p>',
      aspects: { Brand: ['Adidas'], Style: ['Casual'], Size: ['M'] },
      imageUrls: desired().imageUrls,
    });
    expect(plan.changes.map((c) => c.label)).toEqual(['Title', 'Description', 'Brand', 'Size', 'Photos']);
    const all = planLiveUpdate(live, desired(), ['price', 'quantity', 'policies']);
    expect(all.changes.map((c) => c.label)).toEqual(['Price', 'Quantity', 'Shipping policy', 'Item location']);
    expect(all.send.title).toBeUndefined();
  });

  it('finds nothing to send when the listing already matches', () => {
    const live = partsFromInventory(liveItem(), liveOffer());
    expect(planLiveUpdate(live, live, ['title', 'description', 'specifics', 'photos', 'price', 'quantity', 'policies']).changes).toEqual([]);
  });

  it('never sends a missing price or a quantity of 0', () => {
    const live = partsFromInventory(liveItem(), liveOffer());
    const plan = planLiveUpdate(live, { ...desired(), price: 0, quantity: 0 }, ['price', 'quantity']);
    expect(plan.send).toEqual({});
  });

  it('keeps live specifics the catalogue does not have', () => {
    expect(mergeAspects({ Brand: ['Nike'], Style: ['Casual'] }, { brand: ['Puma'], Size: [''] })).toEqual({ Style: ['Casual'], brand: ['Puma'] });
  });

  it('lays the changes over the full live bodies', () => {
    const item = inventoryItemBody(liveItem(), { title: 'New', aspects: { Brand: ['Adidas'] } })!;
    expect(item.sku).toBeUndefined();
    expect(item.locale).toBeUndefined();
    expect(item.conditionDescription).toBe('Light wear');
    expect(item.product).toMatchObject({ title: 'New', brand: 'Adidas', imageUrls: ['https://i.ebayimg.com/a.jpg'] });
    expect(item.availability.shipToLocationAvailability.quantity).toBe(2);
    expect(inventoryItemBody(liveItem(), { price: 5 })).toBeNull();

    const offer = offerBody(liveOffer(), { description: '<p>x</p>', fulfillmentPolicyId: 'f2' })!;
    expect(offer).not.toHaveProperty('offerId');
    expect(offer).not.toHaveProperty('listing');
    expect(offer).not.toHaveProperty('status');
    expect(offer.pricingSummary?.price.value).toBe('30.00');
    expect(offer.listingPolicies).toEqual({ fulfillmentPolicyId: 'f2', paymentPolicyId: 'p1', returnPolicyId: 'r1' });
    expect(offerBody(liveOffer(), { title: 'New' })).toBeNull();
  });

  it('drops issues about parts the update does not send', () => {
    const issues = ['PRICE_MISSING', 'QUANTITY_ZERO', 'POLICY_MISSING', 'MISSING_REQUIRED_ASPECT', 'CONDITION_MISSING', 'AUTHENTICITY_RISK'].map((code) => ({ code }));
    expect(dropUnsentIssues(issues, ['title', 'specifics']).map((i) => i.code)).toEqual(['MISSING_REQUIRED_ASPECT', 'AUTHENTICITY_RISK']);
    expect(dropUnsentIssues(issues, ['price']).map((i) => i.code)).toEqual(['PRICE_MISSING', 'AUTHENTICITY_RISK']);
  });

  it('sends policies exactly when something was picked for the store', () => {
    expect(updateFieldsFor(['title'], { returnPolicyId: 'r2' })).toEqual(['title', 'policies']);
    expect(updateFieldsFor(['title', 'policies'], {})).toEqual(['title']);
    expect(updateFieldsFor(['policies'], { merchantLocationKey: 'KARACHI_PK' })).toEqual(['policies']);
    expect(updateFieldsFor(['policies'], {})).toEqual([]);
    expect(updateFieldsFor([], {})).toEqual(DEFAULT_LIVE_UPDATE_FIELDS);
  });

  it('ignores policy issues of an update unless that one was picked', () => {
    const issues = ['POLICY_MISSING', 'RETURN_POLICY', 'MERCHANT_LOCATION'].map((code) => ({ code }));
    expect(dropUnsentIssues(issues, ['title'])).toEqual([]);
    expect(dropUnsentIssues(issues, ['policies'], { merchantLocationKey: 'K' }).map((i) => i.code)).toEqual(['MERCHANT_LOCATION']);
  });

  it('knows a live offer and a sale price refusal', () => {
    expect(isLiveOffer(liveOffer())).toBe(true);
    expect(isLiveOffer(liveOffer({ listing: { listingId: '1', listingStatus: 'OUT_OF_STOCK' } }))).toBe(true);
    expect(isLiveOffer(liveOffer({ listing: { listingId: '1', listingStatus: 'ENDED' } }))).toBe(false);
    expect(isLiveOffer(liveOffer({ status: 'UNPUBLISHED' }))).toBe(false);
    expect(isSalePriceError('25019: price cannot be updated since it is a part of a sale')).toBe(true);
  });
});

const product = { id: 'p1', sku: 'AV1', title: 'New title', description: '<p>New text</p>' } as CatalogProduct;
const batch = { id: 'b1', mode: 'studio', organizationId: 'o1', ebayAccountId: 'acc', marketplaceId: 'EBAY_US', policyOverrides: {} } as unknown as FashionPublishBatch;

function setup(
  o: {
    channel?: Record<string, unknown> | null;
    offers?: EbayOffer[];
    otherOwner?: boolean;
    tradingItems?: Array<{ itemId: string; sku: string; listingStatus: string; site: string | null; title: string | null }>;
    blocking?: string[];
    picks?: Record<string, string>;
  } = {},
) {
  const saved: Array<Record<string, unknown>> = [];
  const channelRepo = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((x: object) => ({ ...x })),
    save: jest.fn((x: Record<string, unknown>) => { saved.push(x); return Promise.resolve(x); }),
    update: jest.fn(),
  };
  const db = {
    query: jest.fn((sql: string) => {
      if (sql.includes('SELECT id, offer_id')) return Promise.resolve(o.channel ? [o.channel] : []);
      if (sql.includes('ebay_business_policies')) return Promise.resolve([{ id: 'f1', name: 'Free shipping' }, { id: 'f9', name: 'Express' }]);
      if (sql.includes('SELECT p.sku FROM')) return Promise.resolve(o.otherOwner ? [{ sku: 'OTHER' }] : []);
      return Promise.resolve([{ sku: 'AV1' }]);
    }),
    getRepository: () => channelRepo,
  };
  const inventory = {
    getOffersBySku: jest.fn((_s: string, sku: string) => Promise.resolve({ offers: sku === 'AV1' ? (o.offers ?? []) : [], total: 0 })),
    getOffer: jest.fn(() => Promise.resolve(liveOffer())),
    getItem: jest.fn(() => Promise.resolve(liveItem())),
    createOrReplaceItem: jest.fn((_s: string, _k: string, body: EbayInventoryItem) => { inventory.getItem.mockResolvedValue({ ...body }); return Promise.resolve(); }),
    updateOffer: jest.fn().mockResolvedValue(undefined),
  };
  const trading = {
    findLiveItemsBySku: jest.fn().mockResolvedValue(o.tradingItems ?? []),
    getItemDetails: jest.fn().mockResolvedValue({ listingStatus: 'Active', title: 'Old title', description: 'Old', categoryId: '15687', itemSpecifics: { Style: ['Casual'] }, imageUrls: [], price: 30, currency: 'USD', quantity: 3, quantitySold: 1 }),
    reviseFixedPriceItem: jest.fn().mockResolvedValue(undefined),
  };
  const media = {
    hostImages: jest.fn((_s: string, urls: string[]) => Promise.resolve(urls.map((u) => `hosted:${u}`))),
    removeNewConditionImages: jest.fn((u: string[]) => Promise.resolve(u)),
  };
  const builder = {
    build: jest.fn().mockResolvedValue({
      blockingErrors: o.blocking ?? [],
      warnings: [],
      publishRequest: { ...desired(), sku: 'AV1', imageUrls: ['s1', 's2'] },
    }),
  };
  const hosted = { find: jest.fn().mockResolvedValue([]) };
  const service = new FashionLiveUpdateService(db as never, inventory as never, trading as never, media as never, builder as never, hosted as never);
  const update = (listing: LiveListing, fields: LiveUpdateField[], dryRun = false, onSnapshot?: jest.Mock) =>
    service.update({ product, candidate: product, batch: { ...batch, policyOverrides: o.picks ?? {} } as FashionPublishBatch, storeId: 'st', listing, fields, dryRun, onSnapshot });
  return { service, inventory, trading, media, channelRepo, saved, update };
}

const inv = (): LiveListing => ({ api: 'inventory', listingId: '111', sku: 'AV1', offer: liveOffer() });

describe('find: is the SKU live on the store?', () => {
  it('finds an Inventory offer by SKU, linked in Omni or not, and never asks Trading', async () => {
    const t = setup({ offers: [liveOffer()] });
    const r = await t.service.find(product, batch, 'st');
    expect(r.listing).toMatchObject({ api: 'inventory', listingId: '111', sku: 'AV1' });
    expect(t.trading.findLiveItemsBySku).not.toHaveBeenCalled();
    expect(t.trading.getItemDetails).not.toHaveBeenCalled();
  });

  it('falls to a Trading listing only when there is no live offer', async () => {
    const t = setup({ tradingItems: [{ itemId: '222', sku: 'av1', listingStatus: 'Active', site: 'US', title: null }] });
    const r = await t.service.find(product, batch, 'st');
    expect(r.listing).toMatchObject({ api: 'trading', listingId: '222' });
  });

  it('asks Trading once per run, not once per SKU', async () => {
    const t = setup();
    await t.service.find(product, batch, 'st');
    await t.service.find(product, batch, 'st');
    expect(t.trading.findLiveItemsBySku).toHaveBeenCalledTimes(1);
    expect(t.trading.findLiveItemsBySku).toHaveBeenCalledWith('st', ['AV1'], 'EBAY_US');
  });

  it('is new when nothing is live, also when Omni still says published', async () => {
    expect((await setup().service.find(product, batch, 'st')).listing).toBeNull();
    const ended = setup({
      channel: { id: 'c1', offerId: 'off1', listingId: '111', inventorySku: 'AV1' },
      offers: [liveOffer({ status: 'UNPUBLISHED', listing: undefined })],
    });
    const r = await ended.service.find(product, batch, 'st');
    expect(r).toMatchObject({ listing: null, checkError: null, conflict: null });
    expect(ended.trading.getItemDetails).not.toHaveBeenCalled();
  });

  it('releases an ended Trading listing so the new one goes through Inventory', async () => {
    const t = setup({ channel: { id: 'c1', offerId: null, listingId: '333', inventorySku: null } });
    t.trading.getItemDetails.mockResolvedValue({ listingStatus: 'Completed' });
    expect(await t.service.find(product, batch, 'st')).toMatchObject({ listing: null, endedTradingChannelId: 'c1' });
  });

  it('ignores the same SKU on another eBay site', async () => {
    const t = setup({ tradingItems: [{ itemId: '222', sku: 'AV1', listingStatus: 'Active', site: 'UK', title: null }] });
    expect((await t.service.find(product, batch, 'st')).listing).toBeNull();
  });

  it('stops on two live listings, another item’s offer, or an eBay error', async () => {
    const two = setup({ tradingItems: ['1', '2'].map((itemId) => ({ itemId, sku: 'AV1', listingStatus: 'Active', site: 'US', title: null })) });
    expect((await two.service.find(product, batch, 'st')).conflict).toMatch(/more than once/);
    const other = setup({ offers: [liveOffer()], otherOwner: true });
    expect((await other.service.find(product, batch, 'st')).conflict).toMatch(/another catalogue item/);
    const down = setup();
    down.inventory.getOffersBySku.mockRejectedValue(Object.assign(new Error('boom'), { response: { status: 401 } }));
    expect((await down.service.find(product, batch, 'st')).checkError).toBeTruthy();
  });

  it('does not count as new when Trading cannot confirm a listing Omni knows', async () => {
    const t = setup({ channel: { id: 'c1', offerId: null, listingId: '333', inventorySku: null } });
    t.trading.findLiveItemsBySku.mockRejectedValue(new Error('usage limit'));
    t.trading.getItemDetails.mockRejectedValue(new Error('usage limit'));
    expect((await t.service.find(product, batch, 'st')).checkError).toMatch(/usage limit/);
    const unknown = setup();
    unknown.trading.findLiveItemsBySku.mockRejectedValue(new Error('usage limit'));
    expect(await unknown.service.find(product, batch, 'st')).toMatchObject({ checkError: null, note: expect.stringMatching(/usage limit/) });
  });
});

describe('update', () => {
  it('updates through the Inventory API, keeps price and policies, and links the listing', async () => {
    const t = setup();
    const snapshot = jest.fn().mockResolvedValue(undefined);
    const r = await t.update(inv(), DEFAULT_LIVE_UPDATE_FIELDS, false, snapshot);
    const item = t.inventory.createOrReplaceItem.mock.calls[0][2];
    expect(item.product).toMatchObject({ title: 'New title', imageUrls: ['hosted:s1', 'hosted:s2'] });
    expect(item.availability.shipToLocationAvailability.quantity).toBe(2);
    const offer = t.inventory.updateOffer.mock.calls[0][2] as Partial<EbayOffer>;
    expect(offer.listingDescription).toContain('New text');
    expect(offer.pricingSummary?.price.value).toBe('30.00');
    expect(offer.listingPolicies?.fulfillmentPolicyId).toBe('f1');
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(t.saved[0]).toMatchObject({ offerId: 'off1', listingId: '111', ebayInventorySku: 'AV1', listingStatus: 'published' });
    expect(t.trading.reviseFixedPriceItem).not.toHaveBeenCalled();
    expect(r.changes.length).toBeGreaterThan(0);
  });

  it('a check-only run shows the changes and sends nothing', async () => {
    const t = setup();
    const r = await t.update(inv(), ['title', 'photos', 'price'], true);
    expect(r.changes.map((c) => c.label)).toEqual(['Title', 'Photos', 'Price']);
    expect(t.inventory.createOrReplaceItem).not.toHaveBeenCalled();
    expect(t.inventory.updateOffer).not.toHaveBeenCalled();
    expect(t.media.hostImages).not.toHaveBeenCalled();
    expect(t.saved).toEqual([]);
  });

  it('keeps going without the price when the listing is in a sale', async () => {
    const t = setup();
    t.inventory.updateOffer.mockRejectedValueOnce(new Error('25019 part of a sale'));
    const r = await t.update(inv(), ['description', 'price']);
    expect(t.inventory.updateOffer.mock.calls[1][2]).not.toHaveProperty('pricingSummary');
    expect(r.changes.map((c) => c.label)).toEqual(['Description']);
    expect(r.notes.join()).toMatch(/in a sale/);
  });

  it('does not send anything when the copy of the live listing cannot be saved', async () => {
    const t = setup();
    await expect(t.update(inv(), ['title'], false, jest.fn().mockRejectedValue(new Error('db')))).rejects.toThrow('db');
    expect(t.inventory.createOrReplaceItem).not.toHaveBeenCalled();
  });

  it('holds variation listings, ended listings and builder errors', async () => {
    const v = setup();
    v.inventory.getItem.mockResolvedValue({ ...liveItem(), inventoryItemGroupKeys: ['g1'] } as never);
    await expect(v.update(inv(), ['title'])).rejects.toMatchObject({ code: 'LIVE_VARIATION' });
    const e = setup();
    e.inventory.getOffer.mockResolvedValue(liveOffer({ status: 'UNPUBLISHED' }));
    await expect(e.update(inv(), ['title'])).rejects.toMatchObject({ code: 'LIVE_CHECK_FAILED' });
    const b = setup({ blocking: ['Missing fulfillment, payment, or return policy IDs'] });
    await expect(b.update(inv(), ['title'])).resolves.toBeTruthy();
  });

  it('sends a picked policy and location to a live listing and keeps the rest', async () => {
    const t = setup({ picks: { fulfillmentPolicyId: 'f9', merchantLocationKey: 'KARACHI_PK' } });
    const r = await t.update(inv(), ['policies']);
    const offer = t.inventory.updateOffer.mock.calls[0][2] as Partial<EbayOffer>;
    expect(offer.listingPolicies).toEqual({ fulfillmentPolicyId: 'f9', paymentPolicyId: 'p1', returnPolicyId: 'r1' });
    expect(offer.merchantLocationKey).toBe('KARACHI_PK');
    expect(offer.pricingSummary?.price.value).toBe('30.00');
    expect(t.inventory.createOrReplaceItem).not.toHaveBeenCalled();
    expect(r.changes).toEqual([
      { field: 'policies', label: 'Shipping policy', from: 'Free shipping', to: 'Express' },
      { field: 'policies', label: 'Item location', from: 'AE_Dubai', to: 'KARACHI_PK' },
    ]);
  });

  it('never replaces live policies with the store defaults', async () => {
    const t = setup();
    const r = await t.update(inv(), ['policies']);
    expect(r.changes).toEqual([]);
    expect(t.inventory.updateOffer).not.toHaveBeenCalled();
  });

  it('sends a picked policy to a Trading listing with its other two policies', async () => {
    const t = setup({ picks: { returnPolicyId: 'r9', merchantLocationKey: 'KARACHI_PK' } });
    const details = { ...(await t.trading.getItemDetails()), shippingProfileId: 's1', paymentProfileId: 'p1', returnProfileId: 'r1' };
    const r = await t.update({ api: 'trading', listingId: '222', details }, ['policies']);
    expect(t.trading.reviseFixedPriceItem).toHaveBeenCalledWith('st', '222', { shippingProfileId: 's1', paymentProfileId: 'p1', returnProfileId: 'r9' }, 'EBAY_US');
    expect(r.notes.join()).toMatch(/location stays/);
    const bare = setup({ picks: { returnPolicyId: 'r9' } });
    const none = await bare.update({ api: 'trading', listingId: '222', details: await bare.trading.getItemDetails() }, ['policies']);
    expect(bare.trading.reviseFixedPriceItem).not.toHaveBeenCalled();
    expect(none.notes.join()).toMatch(/does not use eBay business policies/);
  });

  it('uses Trading for a listing with no offer, sending only the chosen parts', async () => {
    const t = setup();
    const details = await t.trading.getItemDetails();
    const r = await t.update({ api: 'trading', listingId: '222', details }, ['title', 'specifics']);
    expect(t.trading.reviseFixedPriceItem).toHaveBeenCalledWith(
      'st', '222',
      { title: 'New title', itemSpecifics: { Style: ['Casual'], Brand: ['Adidas'], Size: ['M'] } },
      'EBAY_US',
    );
    expect(t.inventory.createOrReplaceItem).not.toHaveBeenCalled();
    expect(t.saved[0]).toMatchObject({ offerId: null, ebayInventorySku: null, listingId: '222' });
    expect(r.notes.join()).toMatch(/Trading API/);
  });
});
