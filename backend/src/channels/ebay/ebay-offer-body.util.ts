import type { EbayOffer } from './ebay-api.types.js';

/**
 * Body for `PUT /offer/{offerId}` that changes only `changes`.
 *
 * eBay's updateOffer "does a complete replacement of the existing offer
 * object": a field left out of the body is cleared, and a published offer
 * missing price, quantity, category, location or policies is rejected. So
 * every caller sends the offer it just read with `getOffer`, minus the
 * read-only fields eBay returns (id, status, listing), plus its own change.
 */
export function offerReplaceBody(
  current: EbayOffer,
  changes: Partial<EbayOffer>,
): Partial<EbayOffer> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { offerId, listing, listingId, status, ...rest } = current;
  return { ...rest, ...changes };
}
