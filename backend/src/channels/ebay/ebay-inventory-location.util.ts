import type { ConfigService } from '@nestjs/config';
import type { Store } from '../entities/store.entity.js';
import type { EbayLocation } from './ebay-api.types.js';

/** Preferred key for Dubai-based warehouses (matches live eBay inventory locations). */
export const DEFAULT_MERCHANT_LOCATION_KEY = 'AE_Dubai';

/**
 * Values written by older integrations to mean "use the account default".
 * They are not safe eBay merchant-location keys: in production, eBay can
 * resolve them to the seller's old US location.
 */
const LEGACY_DEFAULT_LOCATION_KEYS = new Set([
  'default',
  'usa',
  'us',
  'us_77001',
  'houston',
]);

export interface InventoryLocationAddress {
  addressLine1?: string;
  city: string;
  stateOrProvince?: string;
  postalCode?: string;
  country: string;
}

export interface InventoryLocationCandidate {
  merchantLocationKey: string;
  name?: string;
  location?: {
    address?: {
      city?: string;
      country?: string;
      postalCode?: string;
    };
  };
}

export function isLegacyDefaultMerchantLocationKey(
  value?: string | null,
): boolean {
  const normalized = value?.trim().toLowerCase();
  return Boolean(normalized && LEGACY_DEFAULT_LOCATION_KEYS.has(normalized));
}

/** Only UAE locations are valid for the Dubai default ship-from policy. */
export function isUaeInventoryLocation(
  location: InventoryLocationCandidate,
): boolean {
  const key = location.merchantLocationKey?.trim() ?? '';
  const country = (location.location?.address?.country ?? '')
    .trim()
    .toUpperCase();
  if (country) {
    return (
      country === 'AE' ||
      country === 'ARE' ||
      country === 'UNITED ARAB EMIRATES'
    );
  }
  // Some older eBay responses omit country on the list endpoint. Keep the
  // explicit UAE key safe in that case, but never infer UAE from a US key.
  return (
    key === DEFAULT_MERCHANT_LOCATION_KEY || key.toUpperCase().startsWith('AE_')
  );
}

/** Resolve ship-from address from store config, then env defaults (Dubai / AE). */
export function resolveInventoryLocationAddress(
  config: ConfigService,
  store?: Pick<Store, 'storeName' | 'config'> | null,
): InventoryLocationAddress {
  const storeConfig = store?.config ?? {};
  const shipFrom =
    storeConfig.shipFromAddress &&
    typeof storeConfig.shipFromAddress === 'object'
      ? (storeConfig.shipFromAddress as Record<string, unknown>)
      : null;

  const pick = (shipKey: string, envKey: string, fallback: string): string => {
    const fromShip = shipFrom?.[shipKey];
    if (typeof fromShip === 'string' && fromShip.trim()) return fromShip.trim();
    const fromEnv = config.get<string>(envKey, '').trim();
    if (fromEnv) return fromEnv;
    return fallback;
  };

  const address: InventoryLocationAddress = {
    city: pick('city', 'EBAY_DEFAULT_INVENTORY_CITY', 'Dubai'),
    country: pick('country', 'EBAY_DEFAULT_INVENTORY_COUNTRY', 'AE'),
  };

  const addressLine1 = pick(
    'addressLine1',
    'EBAY_DEFAULT_INVENTORY_ADDRESS_LINE1',
    'Dubai Warehouse',
  );
  if (addressLine1) address.addressLine1 = addressLine1;

  // Never emit US state/ZIP when country is AE (or generally for Dubai defaults).
  // Empty env/store values stay omitted so eBay does not keep Houston leftovers.
  const countryUpper = address.country.toUpperCase();
  if (countryUpper === 'AE') {
    delete address.stateOrProvince;
    delete address.postalCode;
  } else {
    const stateOrProvince = pick(
      'stateOrProvince',
      'EBAY_DEFAULT_INVENTORY_STATE',
      '',
    );
    if (stateOrProvince) address.stateOrProvince = stateOrProvince;

    const postalCode = pick(
      'postalCode',
      'EBAY_DEFAULT_INVENTORY_POSTAL_CODE',
      '',
    );
    if (postalCode) address.postalCode = postalCode;
  }

  return address;
}

export function resolvePreferredMerchantLocationKey(
  config: ConfigService,
  store?: Pick<Store, 'locationKey' | 'config'> | null,
  explicit?: string | null,
): string {
  const normalizeKey = (value?: string | null): string | undefined => {
    const key = value?.trim();
    // "default" is a legacy placeholder, not the Dubai merchant location.
    // Passing it through makes eBay evaluate the wrong country/location.
    return key && !isLegacyDefaultMerchantLocationKey(key) ? key : undefined;
  };

  const explicitKey = normalizeKey(explicit);
  if (explicitKey) return explicitKey;

  const configuredDefault = normalizeKey(
    config.get<string>('EBAY_DEFAULT_MERCHANT_LOCATION_KEY', ''),
  );
  const fallbackKey = configuredDefault || DEFAULT_MERCHANT_LOCATION_KEY;
  // An explicit legacy value must not fall through to an unrelated store key.
  // That would preserve the very US/default mapping this resolver is meant to
  // repair.
  if (explicit?.trim() && isLegacyDefaultMerchantLocationKey(explicit)) {
    return DEFAULT_MERCHANT_LOCATION_KEY;
  }

  const storeKey = normalizeKey(store?.locationKey);
  if (storeKey) return storeKey;

  const storeConfig = store?.config ?? {};
  const configKey = normalizeKey(
    typeof storeConfig.locationKey === 'string'
      ? storeConfig.locationKey
      : undefined,
  );
  if (configKey) return configKey;

  return fallbackKey;
}

/**
 * Pick the best inventory location from an eBay list.
 * Prefers an explicit key hint, then AE/Dubai warehouses, and deprioritizes
 * legacy Houston (US_77001) keys that were auto-provisioned incorrectly.
 */
export function pickPreferredInventoryLocationKey(
  locations: InventoryLocationCandidate[],
  keyHint?: string | null,
): string | undefined {
  const uaeLocations = locations.filter(isUaeInventoryLocation);
  if (!uaeLocations.length) return undefined;

  const rawHint = keyHint?.trim();
  const hint =
    rawHint && !isLegacyDefaultMerchantLocationKey(rawHint)
      ? rawHint
      : undefined;
  if (hint) {
    const exact = uaeLocations.find((l) => l.merchantLocationKey === hint);
    if (exact) return exact.merchantLocationKey;
  }

  const score = (loc: InventoryLocationCandidate): number => {
    const key = loc.merchantLocationKey ?? '';
    const country = (loc.location?.address?.country ?? '').toUpperCase();
    const city = (loc.location?.address?.city ?? '').toLowerCase();
    let s = 0;
    if (key === DEFAULT_MERCHANT_LOCATION_KEY) s += 100;
    if (key.startsWith('AE_')) s += 50;
    if (country === 'AE') s += 40;
    if (city === 'dubai') s += 20;
    if (country === 'AE' && city === 'dubai') s += 20;
    return s;
  };

  const ranked = [...uaeLocations].sort((a, b) => score(b) - score(a));
  return ranked[0]?.merchantLocationKey;
}

export interface TradingItemLocation {
  /** Trading <Location>: the city buyers see, e.g. "Dubai". */
  location: string;
  /** Trading <Country>: ISO 3166 alpha-2, e.g. "AE". */
  country: string;
  /** Trading <PostalCode>; omitted for UAE, which has no postal codes. */
  postalCode: string | null;
}

/**
 * Item location for a Trading AddItem listing.
 *
 * The listing's city and country come from the eBay inventory location's
 * address, else from the store's ship-from address and the env defaults
 * (Dubai, AE). Two mistakes this replaces (2026-12-17):
 * - the location *name* ("Parts Bazar 360 - Dubai") was sent as the city,
 *   so buyers saw the store name in the item location;
 * - when the location could not be read, the country fell back to the
 *   marketplace's country (US for eBay US/Motors), so the item showed as
 *   "Dubai, United States".
 * The marketplace never decides the item's country.
 */
export function resolveTradingItemLocation(
  config: ConfigService,
  store?: Pick<Store, 'storeName' | 'config'> | null,
  liveLocation?: Pick<EbayLocation, 'location'> | null,
): TradingItemLocation {
  const fallback = resolveInventoryLocationAddress(config, store);
  const live = liveLocation?.location?.address;
  const liveCountry = normalizeCountryCode(live?.country);
  const liveCity = live?.city?.trim();

  // Use the live address only when it is complete and in the UAE, the same
  // rule ensureMerchantLocation applies to non-fashion stores. A half-filled
  // eBay location must not pair its city with the fallback country, and a
  // leftover US location (Houston) must not decide where the item is.
  const useLive = Boolean(liveCountry === 'AE' && liveCity);
  const country = useLive
    ? liveCountry!
    : (normalizeCountryCode(fallback.country) ?? 'AE');
  const location = (useLive ? liveCity! : fallback.city) || 'Dubai';
  const rawPostal = useLive ? live?.postalCode : fallback.postalCode;
  const postalCode =
    country === 'AE' ? null : rawPostal?.trim() ? rawPostal.trim() : null;
  return { location, country, postalCode };
}

/**
 * A listing whose city is Dubai (or another UAE emirate) is in the UAE, so its
 * country is AE whatever an older upload stored (live listings on 2026-12-17
 * showed "Dubai, US"). Used when an existing listing's location is copied.
 */
export function correctUaeCityCountry<
  T extends { location?: string | null; country?: string | null; postalCode?: string | null },
>(input: T): T {
  const city = input.location?.trim().toLowerCase() ?? '';
  const isUaeCity = /\b(dubai|sharjah|abu dhabi|ajman|ras al khaimah|fujairah|umm al quwain)\b/.test(
    city,
  );
  if (!isUaeCity || normalizeCountryCode(input.country) === 'AE') return input;
  return { ...input, country: 'AE', postalCode: null };
}

function normalizeCountryCode(value?: string | null): string | undefined {
  const upper = value?.trim().toUpperCase();
  if (!upper) return undefined;
  if (upper === 'ARE' || upper === 'UNITED ARAB EMIRATES') return 'AE';
  return /^[A-Z]{2}$/.test(upper) ? upper : undefined;
}

/** Payload for POST /sell/inventory/v1/location/{merchantLocationKey} */
export function buildDefaultInventoryLocationPayload(
  config: ConfigService,
  store?: Pick<Store, 'storeName' | 'config'> | null,
): Omit<EbayLocation, 'merchantLocationKey'> {
  const address = resolveInventoryLocationAddress(config, store);
  return {
    location: { address },
    locationTypes: ['WAREHOUSE'],
    name: store?.storeName?.trim()
      ? `${store.storeName.trim()} - Dubai`
      : 'Dubai Warehouse',
    merchantLocationStatus: 'ENABLED',
  };
}
