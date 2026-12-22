/**
 * The eBay site a listing is on, as a country code. `marketplace_id` on
 * ebay_published_listings is the store's own marketplace and is the same for
 * all its listings, so it cannot tell a store's US listings from its German
 * ones; this can. eBay Motors is part of the US site.
 */
const SITE_CODES: Record<string, string> = {
  us: 'US',
  ebaymotors: 'US',
  uk: 'GB',
  gb: 'GB',
  australia: 'AU',
  germany: 'DE',
  france: 'FR',
  italy: 'IT',
  spain: 'ES',
  canada: 'CA',
  canadafrench: 'CA',
};

/** `Site` as the Trading API returns it → a country code; null when absent. */
export function listingSiteCode(
  site: string | null | undefined,
): string | null {
  const name = site?.trim();
  if (!name) return null;
  return SITE_CODES[name.toLowerCase()] ?? name.slice(0, 20);
}

/** Values of the `site` filter: one group of sites, or one country code. */
export const LISTING_SITE_FILTERS = [
  'us',
  'other',
  'GB',
  'AU',
  'DE',
  'FR',
  'IT',
  'ES',
  'CA',
] as const;
export type ListingSiteFilter = (typeof LISTING_SITE_FILTERS)[number];
