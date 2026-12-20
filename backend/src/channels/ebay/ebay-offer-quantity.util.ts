import type {
  EbayBulkResponse,
  EbayOffer,
  EbayPriceQuantityUpdate,
} from './ebay-api.types.js';
import type { TradingItemDetails } from './ebay-trading-get-item.util.js';

/**
 * Price and quantity updates on Inventory API offers, proven on the live
 * listing (KNOWN_ISSUES R36).
 *
 * `bulk_update_price_quantity` can answer 200 and change the offer while the
 * live listing keeps its old value (101 BLACKLINE Motors listings, price,
 * 2026-12-20), and an answer of 4xx (e.g. 25019 during a markdown sale) can
 * still have changed the offer. So after the bulk call each listing is read
 * back with Trading GetItem: price as StartPrice (CurrentPrice can be a
 * markdown price), quantity as Quantity - QuantitySold. Where the change did
 * not land, the offer is re-saved with `PUT /offer/{offerId}`, which revises
 * the listing.
 *
 * The re-save sends the whole offer, so it must not move anything the caller
 * did not ask to change:
 * - quantity not requested: the offer's own availableQuantity, or the live
 *   available quantity when the offer has none, is sent and checked after;
 * - price not requested: the offer's stored price would go live, so the
 *   re-save runs only when it equals the live price (owner rule: price
 *   changes need a person).
 *
 * When a requested price still does not show on the listing, the offer's
 * price is set back to the live price (bulk, price only), so a refused update
 * does not leave the offer and the listing disagreeing.
 */

export interface OfferUpdateDeps {
  inventory: {
    bulkUpdatePriceQuantity(
      storeId: string,
      updates: EbayPriceQuantityUpdate[],
    ): Promise<EbayBulkResponse>;
    getOffer(storeId: string, offerId: string): Promise<EbayOffer>;
    updateOffer(
      storeId: string,
      offerId: string,
      offer: Partial<EbayOffer>,
    ): Promise<void>;
  };
  trading: {
    getItemDetails(
      storeId: string,
      itemId: string,
      marketplaceId?: string | null,
    ): Promise<
      Pick<
        TradingItemDetails,
        'quantity' | 'quantitySold' | 'listingStatus' | 'currency'
      > &
        Partial<Pick<TradingItemDetails, 'startPrice' | 'price'>>
    >;
  };
  /** Waits between read-backs; injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Kept for callers of the quantity-only helper. */
export type OfferQuantityDeps = OfferUpdateDeps;

export interface OfferQuantityTarget {
  offerId: string;
  /** eBay item number; looked up from the offer when absent. */
  itemId?: string | null;
  marketplaceId?: string | null;
}

export interface OfferUpdate extends OfferQuantityTarget {
  price?: { value: string; currency: string };
  quantity?: number;
}

export type OfferUpdateMethod =
  | 'bulk'
  | 'put_offer'
  | 'listing_not_active'
  | 'unverified';
/** @deprecated name kept for existing imports */
export type OfferQuantityMethod = OfferUpdateMethod;

export interface OfferUpdateResult {
  offerId: string;
  itemId: string | null;
  method: OfferUpdateMethod;
  /** Live available quantity after the update (null when not read). */
  liveAvailable: number | null;
  /** Live StartPrice after the update (null when not read). */
  livePrice: number | null;
  /** The bulk call's per-offer error, if any (it may still have applied). */
  bulkError: string | null;
}
export type OfferQuantityResult = OfferUpdateResult;

/** Delays before each GetItem read-back after the bulk call. */
export const OFFER_QUANTITY_READBACK_DELAYS_MS = [3_000, 10_000];
export const OFFER_UPDATE_READBACK_DELAYS_MS =
  OFFER_QUANTITY_READBACK_DELAYS_MS;
/** Delay before the read-back after a `PUT /offer` re-save. */
export const OFFER_QUANTITY_PUT_READBACK_DELAY_MS = 5_000;
const BULK_CHUNK = 25;

type Live = Awaited<ReturnType<OfferUpdateDeps['trading']['getItemDetails']>>;

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function available(d: {
  quantity: number | null;
  quantitySold: number | null;
}): number {
  return Math.max(0, (d.quantity ?? 0) - (d.quantitySold ?? 0));
}

/** The listing's own price; `price` only for callers that do not parse it. */
function liveStartPrice(d: Live | null): number | null {
  if (!d) return null;
  return d.startPrice ?? d.price ?? null;
}

function isActive(status: string | null | undefined): boolean {
  return (status ?? 'Active').toLowerCase() === 'active';
}

function samePrice(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return false;
  const x = Number(a);
  const y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.005;
}

function errorText(
  r: EbayBulkResponse['responses'][number] | undefined,
): string | null {
  if (!r || r.statusCode < 400) return null;
  return (
    (r.errors ?? [])
      .map((e) => [e.errorId, e.message].filter(Boolean).join(' '))
      .join('; ') || `HTTP ${r.statusCode}`
  );
}

function landed(u: OfferUpdate, live: Live): boolean {
  if (u.quantity != null && available(live) !== u.quantity) return false;
  if (u.price && !samePrice(liveStartPrice(live), u.price.value)) return false;
  return true;
}

function describeLive(live: Live | null): string {
  if (!live) return 'nothing';
  return `price ${liveStartPrice(live) ?? '?'}, ${available(live)} available`;
}

function wanted(u: OfferUpdate): string {
  return [
    u.price ? `price ${u.price.value}` : null,
    u.quantity != null ? `${u.quantity} available` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Applies each update (price and/or quantity) to its offer, verifies every
 * listing with GetItem and re-saves the offer where the bulk call did not
 * reach it. Throws when any listing still disagrees (message names each).
 */
export async function updateOffersVerified(
  deps: OfferUpdateDeps,
  storeId: string,
  updates: OfferUpdate[],
): Promise<OfferUpdateResult[]> {
  const sleep = deps.sleep ?? defaultSleep;
  const results: OfferUpdateResult[] = [];
  const failures: string[] = [];

  for (const u of updates)
    if (u.price == null && u.quantity == null)
      throw new Error(`offer ${u.offerId}: nothing to update`);

  for (let i = 0; i < updates.length; i += BULK_CHUNK) {
    const chunk = updates.slice(i, i + BULK_CHUNK);
    const res = await deps.inventory.bulkUpdatePriceQuantity(storeId, [
      {
        offers: chunk.map((u) => ({
          offerId: u.offerId,
          ...(u.price ? { price: u.price } : {}),
          ...(u.quantity != null ? { availableQuantity: u.quantity } : {}),
        })),
      },
    ]);
    const byOffer = new Map(
      (res?.responses ?? []).map((r) => [r.offerId ?? '', r]),
    );

    for (const u of chunk) {
      const bulkError = errorText(byOffer.get(u.offerId));
      try {
        results.push(await verifyOne(deps, sleep, storeId, u, bulkError));
      } catch (err) {
        failures.push(`offer ${u.offerId}: ${(err as Error).message}`);
      }
    }
  }

  if (failures.length) throw new Error(failures.join(' | '));
  return results;
}

/**
 * Sets each offer's available quantity to `quantity` (price untouched) and
 * proves it on the live listing; see `updateOffersVerified`.
 */
export async function setOfferQuantitiesVerified(
  deps: OfferUpdateDeps,
  storeId: string,
  targets: OfferQuantityTarget[],
  quantity: number,
): Promise<OfferUpdateResult[]> {
  return updateOffersVerified(
    deps,
    storeId,
    targets.map((t) => ({ ...t, quantity })),
  );
}

/** The fields eBay returns on GET /offer but does not accept on PUT. */
function putBody(
  offer: EbayOffer,
  price: { value: string; currency: string } | undefined,
  quantity: number,
): Partial<EbayOffer> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { offerId, listing, listingId, status, ...rest } = offer;
  return {
    ...rest,
    ...(price
      ? { pricingSummary: { ...(offer.pricingSummary ?? {}), price } }
      : {}),
    availableQuantity: quantity,
  };
}

async function verifyOne(
  deps: OfferUpdateDeps,
  sleep: (ms: number) => Promise<void>,
  storeId: string,
  u: OfferUpdate,
  bulkError: string | null,
): Promise<OfferUpdateResult> {
  let offer: EbayOffer | null = null;
  let itemId = u.itemId ?? null;
  if (!itemId) {
    offer = await deps.inventory.getOffer(storeId, u.offerId);
    itemId = offer.listing?.listingId ?? offer.listingId ?? null;
  }
  const result = (
    method: OfferUpdateMethod,
    live: Live | null,
  ): OfferUpdateResult => ({
    offerId: u.offerId,
    itemId,
    method,
    liveAvailable: live ? available(live) : null,
    livePrice: liveStartPrice(live),
    bulkError,
  });
  if (!itemId) {
    // No listing to read; the offer's own state is all eBay gives us.
    if (bulkError) throw new Error(bulkError);
    return result('unverified', null);
  }

  let live: Live | null = null;
  for (const delay of OFFER_UPDATE_READBACK_DELAYS_MS) {
    await sleep(delay);
    live = await deps.trading.getItemDetails(storeId, itemId, u.marketplaceId);
    if (!isActive(live.listingStatus))
      return result('listing_not_active', live);
    if (landed(u, live)) return result('bulk', live);
  }

  // The bulk call did not reach the listing: re-save the offer, which
  // revises it, without moving anything the caller did not ask to change.
  offer = await deps.inventory.getOffer(storeId, u.offerId);
  const offerPrice = offer.pricingSummary?.price?.value;
  const livePrice = liveStartPrice(live);
  if (!u.price && !samePrice(offerPrice, livePrice)) {
    throw new Error(
      `listing ${itemId} shows ${describeLive(live)} after the bulk update to ${wanted(u)}, ` +
        `and re-saving the offer would change the live price ${livePrice ?? '?'} to the offer price ${offerPrice ?? '?'}; left for a person` +
        (bulkError ? ` (bulk: ${bulkError})` : ''),
    );
  }
  const keepQuantity =
    u.quantity ?? offer.availableQuantity ?? (live ? available(live) : 0);
  try {
    await deps.inventory.updateOffer(
      storeId,
      u.offerId,
      putBody(offer, u.price, keepQuantity),
    );
  } catch (err) {
    throw new Error(
      `listing ${itemId} shows ${describeLive(live)} after the bulk update to ${wanted(u)}; ` +
        `re-saving the offer failed: ${(err as Error).message}` +
        (await restorePrice(deps, storeId, u, livePrice)) +
        (bulkError ? ` (bulk: ${bulkError})` : ''),
    );
  }
  await sleep(OFFER_QUANTITY_PUT_READBACK_DELAY_MS);
  const after = await deps.trading.getItemDetails(
    storeId,
    itemId,
    u.marketplaceId,
  );
  if (!landed({ ...u, quantity: keepQuantity }, after)) {
    throw new Error(
      `listing ${itemId} shows ${describeLive(after)} after re-saving offer ${u.offerId} with ` +
        `${wanted({ ...u, quantity: keepQuantity })}` +
        (await restorePrice(deps, storeId, u, liveStartPrice(after))),
    );
  }
  return result('put_offer', after);
}

/**
 * A requested price that never reached the listing: set the offer back to the
 * live price, so offer and listing agree. Price only, at the price buyers
 * already see, so it cannot change the listing. Returns a note for the error.
 */
async function restorePrice(
  deps: OfferUpdateDeps,
  storeId: string,
  u: OfferUpdate,
  livePrice: number | null,
): Promise<string> {
  if (!u.price || livePrice == null || samePrice(livePrice, u.price.value))
    return '';
  try {
    const res = await deps.inventory.bulkUpdatePriceQuantity(storeId, [
      {
        offers: [
          {
            offerId: u.offerId,
            price: {
              value: livePrice.toFixed(2),
              currency: u.price.currency,
            },
          },
        ],
      },
    ]);
    const err = errorText(res?.responses?.[0]);
    return err
      ? `; setting the offer back to the live price ${livePrice.toFixed(2)} failed: ${err}`
      : `; offer price set back to the live price ${livePrice.toFixed(2)}`;
  } catch (e) {
    return `; setting the offer back to the live price ${livePrice.toFixed(2)} failed: ${(e as Error).message}`;
  }
}
