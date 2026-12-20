import type {
  EbayBulkResponse,
  EbayOffer,
  EbayPriceQuantityUpdate,
} from './ebay-api.types.js';
import type { TradingItemDetails } from './ebay-trading-get-item.util.js';

/**
 * Sets the available quantity of Inventory API offers and proves it reached
 * the live listing (KNOWN_ISSUES R36).
 *
 * `bulk_update_price_quantity` can answer 200 and change the offer while the
 * live listing keeps its old value (seen for price on eBay Motors listings,
 * 2026-12-20), and an answer of 4xx (e.g. 25019 during a markdown sale) can
 * still have changed the offer. So after the bulk call each listing is read
 * back with Trading GetItem. When the quantity did not land, the offer is
 * re-saved with `PUT /offer/{offerId}`, which revises the listing.
 *
 * The re-save sends the offer's stored price, so it would put that price live.
 * It runs only when the offer's price equals the live price; otherwise it
 * throws and leaves the listing alone, because a price change needs a person
 * (owner rule).
 */

export interface OfferQuantityDeps {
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
        'quantity' | 'quantitySold' | 'listingStatus' | 'price' | 'currency'
      >
    >;
  };
  /** Waits between read-backs; injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export interface OfferQuantityTarget {
  offerId: string;
  /** eBay item number; looked up from the offer when absent. */
  itemId?: string | null;
  marketplaceId?: string | null;
}

export type OfferQuantityMethod =
  | 'bulk'
  | 'put_offer'
  | 'listing_not_active'
  | 'unverified';

export interface OfferQuantityResult {
  offerId: string;
  itemId: string | null;
  method: OfferQuantityMethod;
  /** Live available quantity after the update (null when not read). */
  liveAvailable: number | null;
  /** The bulk call's per-offer error, if any (it may still have applied). */
  bulkError: string | null;
}

/** Delays before each GetItem read-back after the bulk call. */
export const OFFER_QUANTITY_READBACK_DELAYS_MS = [3_000, 10_000];
/** Delay before the read-back after a `PUT /offer` re-save. */
export const OFFER_QUANTITY_PUT_READBACK_DELAY_MS = 5_000;
const BULK_CHUNK = 25;

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function available(d: {
  quantity: number | null;
  quantitySold: number | null;
}): number {
  return Math.max(0, (d.quantity ?? 0) - (d.quantitySold ?? 0));
}

function isActive(status: string | null | undefined): boolean {
  return (status ?? 'Active').toLowerCase() === 'active';
}

function samePrice(a: unknown, b: unknown): boolean {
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

/** The fields eBay returns on GET /offer but does not accept on PUT. */
function putBody(offer: EbayOffer, quantity: number): Partial<EbayOffer> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { offerId, listing, listingId, status, ...rest } = offer;
  return { ...rest, availableQuantity: quantity };
}

/**
 * Sets each offer's available quantity to `quantity`, verifies every listing
 * with GetItem and re-saves the offer where the bulk call did not reach it.
 * Throws when any listing still shows another quantity (message names each).
 */
export async function setOfferQuantitiesVerified(
  deps: OfferQuantityDeps,
  storeId: string,
  targets: OfferQuantityTarget[],
  quantity: number,
): Promise<OfferQuantityResult[]> {
  const sleep = deps.sleep ?? defaultSleep;
  const results: OfferQuantityResult[] = [];
  const failures: string[] = [];

  for (let i = 0; i < targets.length; i += BULK_CHUNK) {
    const chunk = targets.slice(i, i + BULK_CHUNK);
    const res = await deps.inventory.bulkUpdatePriceQuantity(storeId, [
      {
        offers: chunk.map((t) => ({
          offerId: t.offerId,
          availableQuantity: quantity,
        })),
      },
    ]);
    const byOffer = new Map(
      (res?.responses ?? []).map((r) => [r.offerId ?? '', r]),
    );

    for (const t of chunk) {
      const bulkError = errorText(byOffer.get(t.offerId));
      try {
        results.push(
          await verifyOne(deps, sleep, storeId, t, quantity, bulkError),
        );
      } catch (err) {
        failures.push(`offer ${t.offerId}: ${(err as Error).message}`);
      }
    }
  }

  if (failures.length) throw new Error(failures.join(' | '));
  return results;
}

async function verifyOne(
  deps: OfferQuantityDeps,
  sleep: (ms: number) => Promise<void>,
  storeId: string,
  t: OfferQuantityTarget,
  quantity: number,
  bulkError: string | null,
): Promise<OfferQuantityResult> {
  let offer: EbayOffer | null = null;
  let itemId = t.itemId ?? null;
  if (!itemId) {
    offer = await deps.inventory.getOffer(storeId, t.offerId);
    itemId = offer.listing?.listingId ?? offer.listingId ?? null;
  }
  if (!itemId) {
    // No listing to read; the offer's own state is all eBay gives us.
    if (bulkError) throw new Error(bulkError);
    return {
      offerId: t.offerId,
      itemId: null,
      method: 'unverified',
      liveAvailable: null,
      bulkError,
    };
  }

  let live = null as Awaited<
    ReturnType<OfferQuantityDeps['trading']['getItemDetails']>
  > | null;
  for (const delay of OFFER_QUANTITY_READBACK_DELAYS_MS) {
    await sleep(delay);
    live = await deps.trading.getItemDetails(storeId, itemId, t.marketplaceId);
    if (!isActive(live.listingStatus)) {
      return {
        offerId: t.offerId,
        itemId,
        method: 'listing_not_active',
        liveAvailable: available(live),
        bulkError,
      };
    }
    if (available(live) === quantity) {
      return {
        offerId: t.offerId,
        itemId,
        method: 'bulk',
        liveAvailable: quantity,
        bulkError,
      };
    }
  }

  // The bulk call did not reach the listing: re-save the offer, which
  // revises it. Only when that cannot move the price.
  offer = await deps.inventory.getOffer(storeId, t.offerId);
  const offerPrice = offer.pricingSummary?.price?.value;
  if (!samePrice(offerPrice, live?.price)) {
    throw new Error(
      `listing ${itemId} shows ${available(live!)} available after the bulk update to ${quantity}, ` +
        `and re-saving the offer would change the live price ${live?.price ?? '?'} to the offer price ${offerPrice ?? '?'}; left for a person` +
        (bulkError ? ` (bulk: ${bulkError})` : ''),
    );
  }
  await deps.inventory.updateOffer(
    storeId,
    t.offerId,
    putBody(offer, quantity),
  );
  await sleep(OFFER_QUANTITY_PUT_READBACK_DELAY_MS);
  const after = await deps.trading.getItemDetails(
    storeId,
    itemId,
    t.marketplaceId,
  );
  if (available(after) !== quantity) {
    throw new Error(
      `listing ${itemId} shows ${available(after)} available after re-saving offer ${t.offerId} with ${quantity}`,
    );
  }
  return {
    offerId: t.offerId,
    itemId,
    method: 'put_offer',
    liveAvailable: quantity,
    bulkError,
  };
}
