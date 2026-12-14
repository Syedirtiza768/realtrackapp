import type { EbayInventoryItem, EbayOffer } from '../channels/ebay/ebay-api.types.js';
import type { StudioPolicyOverrides } from './entities/fashion-publish.entities.js';

/**
 * Publish Studio create-or-update (2026-12-03): a listing that is not live on
 * the store is created; one that is live is updated. Pure rules: what an
 * update may send, and how the chosen parts are laid over the live listing.
 * Whatever is not chosen keeps its live eBay value.
 */
export const LIVE_UPDATE_FIELDS = [
  'title',
  'description',
  /** Item specifics and category together: the category decides which apply. */
  'specifics',
  'photos',
  'price',
  'quantity',
  /**
   * Shipping, payment and return policy, and item location. Never decided by
   * this list: the ones picked for the store are sent (`updateFieldsFor`).
   */
  'policies',
] as const;
export type LiveUpdateField = (typeof LIVE_UPDATE_FIELDS)[number];

/** Price and quantity stay as they are on eBay unless chosen. */
export const DEFAULT_LIVE_UPDATE_FIELDS: LiveUpdateField[] = [
  'title',
  'description',
  'specifics',
  'photos',
];

export type OnExisting = 'skip' | 'update';

export function liveUpdateFields(value?: string[] | null): LiveUpdateField[] {
  const chosen = LIVE_UPDATE_FIELDS.filter((f) => value?.includes(f));
  return chosen.length ? chosen : [...DEFAULT_LIVE_UPDATE_FIELDS];
}

/**
 * What an update of this run sends to this store. A policy or location picked
 * for the store is always sent; "Default" keeps what the listing has on eBay.
 */
export function updateFieldsFor(
  value: string[] | null | undefined,
  picked: StudioPolicyOverrides,
): LiveUpdateField[] {
  const fields = liveUpdateFields(value).filter((f) => f !== 'policies');
  return Object.values(picked).some(Boolean) ? [...fields, 'policies'] : fields;
}

/** Issues that only matter for a part of the listing the update leaves alone. */
const ISSUE_NEEDS: Record<string, LiveUpdateField> = {
  NO_USABLE_IMAGES: 'photos',
  PRICE_MISSING: 'price',
  QUANTITY_ZERO: 'quantity',
  MISSING_REQUIRED_ASPECT: 'specifics',
  MEASUREMENT_UNITS: 'specifics',
};

/** ... or for a policy or location that was not picked, so the live one stays. */
const ISSUE_NEEDS_PICK: Record<string, keyof StudioPolicyOverrides> = {
  RETURN_POLICY: 'returnPolicyId',
  MERCHANT_LOCATION: 'merchantLocationKey',
};

export function dropUnsentIssues<T extends { code: string }>(
  issues: T[],
  fields: LiveUpdateField[],
  picked: StudioPolicyOverrides = {},
): T[] {
  return issues.filter((i) => {
    // An update never sends the condition; the live one stays.
    if (i.code === 'CONDITION_MISSING') return false;
    // A live listing already has policies; only picked ones are replaced.
    if (i.code === 'POLICY_MISSING') return false;
    const pick = ISSUE_NEEDS_PICK[i.code];
    if (pick) return !!picked[pick];
    const needs = ISSUE_NEEDS[i.code];
    return !needs || fields.includes(needs);
  });
}

/** The parts of a listing an update can touch, from eBay or from the catalogue. */
export interface ListingParts {
  title: string;
  description: string;
  categoryId: string;
  aspects: Record<string, string[]>;
  imageUrls: string[];
  price: number | null;
  currency: string | null;
  quantity: number | null;
  fulfillmentPolicyId?: string | null;
  paymentPolicyId?: string | null;
  returnPolicyId?: string | null;
  merchantLocationKey?: string | null;
}

export interface LiveChange {
  field: LiveUpdateField;
  label: string;
  from: string | null;
  to: string | null;
}

export interface LiveUpdatePlan {
  changes: LiveChange[];
  /** Only the parts that really change; undefined = keep the live value. */
  send: Partial<ListingParts>;
}

const clean = (s: string | null | undefined) =>
  (s ?? '').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();
const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plain = (html: string) => clean(html.replace(/<[^>]+>/g, ' '));

/** Catalogue values win; live specifics the catalogue does not have are kept. */
export function mergeAspects(
  live: Record<string, string[]>,
  desired: Record<string, string[]>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = { ...live };
  for (const [name, values] of Object.entries(desired)) {
    const kept = (values ?? []).map((v) => v?.trim()).filter(Boolean);
    if (!kept.length) continue;
    const existing = Object.keys(merged).find((k) => k.toLowerCase() === name.toLowerCase());
    if (existing && existing !== name) delete merged[existing];
    merged[name] = kept;
  }
  return merged;
}

export function planLiveUpdate(
  live: ListingParts,
  desired: ListingParts,
  fields: LiveUpdateField[],
  options: {
    /** Check-only run: new photos are not on eBay yet, so URLs cannot be compared. */
    photosUnhosted?: boolean;
  } = {},
): LiveUpdatePlan {
  const changes: LiveChange[] = [];
  const send: Partial<ListingParts> = {};
  const has = (f: LiveUpdateField) => fields.includes(f);

  if (has('title') && desired.title.trim() && desired.title.trim() !== live.title.trim()) {
    send.title = desired.title.trim();
    changes.push({ field: 'title', label: 'Title', from: live.title, to: send.title });
  }
  if (has('description') && clean(desired.description) && clean(desired.description) !== clean(live.description)) {
    send.description = desired.description;
    changes.push({ field: 'description', label: 'Description', from: clip(plain(live.description)), to: clip(plain(desired.description)) });
  }
  if (has('specifics')) {
    if (desired.categoryId && desired.categoryId !== live.categoryId) {
      send.categoryId = desired.categoryId;
      changes.push({ field: 'specifics', label: 'Category', from: live.categoryId, to: desired.categoryId });
    }
    const merged = mergeAspects(live.aspects, desired.aspects);
    const differing = Object.keys(merged).filter(
      (k) => JSON.stringify(live.aspects[k] ?? null) !== JSON.stringify(merged[k]),
    );
    if (differing.length) {
      send.aspects = merged;
      for (const k of differing)
        changes.push({
          field: 'specifics',
          label: k,
          from: live.aspects[k] ? clip(live.aspects[k].join(', ')) : null,
          to: clip(merged[k].join(', ')),
        });
    }
  }
  if (has('photos') && desired.imageUrls.length) {
    const same =
      live.imageUrls.length === desired.imageUrls.length &&
      live.imageUrls.every((u, i) => u === desired.imageUrls[i]);
    if (!same) {
      send.imageUrls = desired.imageUrls;
      changes.push({
        field: 'photos',
        label: 'Photos',
        from: `${live.imageUrls.length} photo(s)`,
        to: `${desired.imageUrls.length} photo(s)${options.photosUnhosted ? ' (sent again from the catalogue)' : ''}`,
      });
    }
  }
  if (has('price') && desired.price != null && desired.price > 0 && (live.price == null || Math.abs(live.price - desired.price) >= 0.005)) {
    send.price = desired.price;
    send.currency = live.currency ?? desired.currency;
    changes.push({
      field: 'price',
      label: 'Price',
      from: live.price == null ? null : `${live.price.toFixed(2)} ${live.currency ?? ''}`.trim(),
      to: `${desired.price.toFixed(2)} ${send.currency ?? ''}`.trim(),
    });
  }
  if (has('quantity') && desired.quantity != null && desired.quantity > 0 && desired.quantity !== live.quantity) {
    send.quantity = desired.quantity;
    changes.push({ field: 'quantity', label: 'Quantity', from: live.quantity == null ? null : String(live.quantity), to: String(desired.quantity) });
  }
  if (has('policies')) {
    const keys: Array<[keyof ListingParts & ('fulfillmentPolicyId' | 'paymentPolicyId' | 'returnPolicyId' | 'merchantLocationKey'), string]> = [
      ['fulfillmentPolicyId', 'Shipping policy'],
      ['paymentPolicyId', 'Payment policy'],
      ['returnPolicyId', 'Return policy'],
      ['merchantLocationKey', 'Item location'],
    ];
    for (const [key, label] of keys) {
      const to = desired[key];
      if (!to || to === live[key]) continue;
      send[key] = to;
      changes.push({ field: 'policies', label, from: live[key] ?? null, to });
    }
  }
  return { changes, send };
}

type LiveItem = EbayInventoryItem & {
  groupIds?: string[];
  inventoryItemGroupKeys?: string[];
};

/** Is this live item one variation of a multi-variation listing? */
export function isVariationItem(item: EbayInventoryItem): boolean {
  const live = item as LiveItem;
  return !!(live.groupIds?.length || live.inventoryItemGroupKeys?.length);
}

export function partsFromInventory(item: EbayInventoryItem, offer: EbayOffer): ListingParts {
  const price = Number(offer.pricingSummary?.price?.value);
  return {
    title: item.product?.title ?? '',
    // The text buyers see lives on the offer, not on the inventory item.
    description: offer.listingDescription ?? item.product?.description ?? '',
    categoryId: offer.categoryId ?? '',
    aspects: item.product?.aspects ?? {},
    imageUrls: item.product?.imageUrls ?? [],
    price: Number.isFinite(price) && price > 0 ? price : null,
    currency: offer.pricingSummary?.price?.currency ?? null,
    quantity: item.availability?.shipToLocationAvailability?.quantity ?? null,
    fulfillmentPolicyId: offer.listingPolicies?.fulfillmentPolicyId ?? null,
    paymentPolicyId: offer.listingPolicies?.paymentPolicyId ?? null,
    returnPolicyId: offer.listingPolicies?.returnPolicyId ?? null,
    merchantLocationKey: offer.merchantLocationKey ?? null,
  };
}

/** Full inventory item body (PUT replaces it): the live one with the changes on top. */
export function inventoryItemBody(
  live: EbayInventoryItem,
  send: Partial<ListingParts>,
): EbayInventoryItem | null {
  if (
    send.title === undefined &&
    send.description === undefined &&
    send.aspects === undefined &&
    send.imageUrls === undefined &&
    send.quantity === undefined
  )
    return null;
  const body: LiveItem = { ...(live as LiveItem) };
  delete body.sku;
  delete body.locale;
  delete body.groupIds;
  delete body.inventoryItemGroupKeys;
  body.product = {
    ...body.product,
    ...(send.title !== undefined ? { title: send.title } : {}),
    ...(send.description !== undefined ? { description: send.description } : {}),
    ...(send.aspects !== undefined ? { aspects: send.aspects } : {}),
    ...(send.imageUrls !== undefined ? { imageUrls: send.imageUrls } : {}),
  };
  // `product.brand` repeats the Brand specific; keep the two in step.
  const brand = send.aspects?.Brand?.[0];
  if (brand && body.product.brand) body.product.brand = brand;
  if (send.quantity !== undefined && send.quantity !== null)
    body.availability = {
      ...body.availability,
      shipToLocationAvailability: { quantity: send.quantity },
    };
  return body;
}

/** Full offer body (PUT replaces it), or null when the offer does not change. */
export function offerBody(live: EbayOffer, send: Partial<ListingParts>): Partial<EbayOffer> | null {
  const touches =
    send.description !== undefined ||
    send.categoryId !== undefined ||
    send.price !== undefined ||
    send.fulfillmentPolicyId !== undefined ||
    send.paymentPolicyId !== undefined ||
    send.returnPolicyId !== undefined ||
    send.merchantLocationKey !== undefined ||
    (send.quantity !== undefined && live.availableQuantity !== undefined);
  if (!touches) return null;
  const body: Partial<EbayOffer> = { ...live };
  delete body.offerId;
  delete body.listing;
  delete body.listingId;
  delete body.status;
  if (send.description !== undefined) body.listingDescription = send.description;
  if (send.categoryId !== undefined) body.categoryId = send.categoryId;
  if (send.price != null)
    body.pricingSummary = {
      ...live.pricingSummary,
      price: { value: send.price.toFixed(2), currency: send.currency ?? live.pricingSummary.price.currency },
    };
  if (send.quantity != null && live.availableQuantity !== undefined)
    body.availableQuantity = send.quantity;
  if (send.fulfillmentPolicyId || send.paymentPolicyId || send.returnPolicyId)
    body.listingPolicies = {
      ...live.listingPolicies,
      ...(send.fulfillmentPolicyId ? { fulfillmentPolicyId: send.fulfillmentPolicyId } : {}),
      ...(send.paymentPolicyId ? { paymentPolicyId: send.paymentPolicyId } : {}),
      ...(send.returnPolicyId ? { returnPolicyId: send.returnPolicyId } : {}),
    };
  if (send.merchantLocationKey) body.merchantLocationKey = send.merchantLocationKey;
  return body;
}

/** A published offer whose eBay listing has ended is not live. */
export function isLiveOffer(offer: EbayOffer): boolean {
  if (String(offer.status ?? '').toUpperCase() !== 'PUBLISHED') return false;
  const listing = String(offer.listing?.listingStatus ?? '').toUpperCase();
  return !['ENDED', 'INACTIVE'].includes(listing);
}

/**
 * What an Inventory offer says about its listing:
 * `live` (PUBLISHED and not ENDED/INACTIVE), `ended` (eBay clearly reports it
 * as no longer listed) or `unknown` (nothing clear, so leave the row alone).
 */
export function offerLiveness(offer: EbayOffer | null | undefined): 'live' | 'ended' | 'unknown' {
  if (!offer) return 'unknown';
  if (isLiveOffer(offer)) return 'live';
  const status = String(offer.status ?? '').toUpperCase();
  const listing = String(offer.listing?.listingStatus ?? '').toUpperCase();
  if (status === 'UNPUBLISHED' || listing === 'ENDED' || listing === 'INACTIVE') return 'ended';
  return 'unknown';
}

/** eBay refuses any price on a listing that is in a sale (25019). */
export const isSalePriceError = (message: string) =>
  /\b25019\b|part of a sale/i.test(message);
