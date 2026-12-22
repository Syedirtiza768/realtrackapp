/**
 * One price per SKU, shown in each marketplace's own currency.
 *
 * Owner decision 2026-12-19 (Phase 3 slice 3, D1): price and quantity are
 * shared by every marketplace version (US / AU / DE) of a SKU. The shared price
 * is the US-dollar base price kept on `catalog_products.price`. Each listing
 * row stores it in its marketplace's currency at these fixed rates, the same
 * rates the Seller Hub templates use. On prod (2026-12-19) AU rows sat at a
 * median 1.55 x US and DE rows at 0.92 x US.
 *
 * Rows without a marketplace are the US/intake row. Marketplaces not listed
 * here have no known rate, so their prices are never rewritten.
 */
export const MARKETPLACE_PRICE_MULTIPLIERS: Readonly<Record<string, number>> = {
  US: 1,
  AU: 1.55,
  DE: 0.92,
};

export function normaliseMarketplace(
  marketplace: string | null | undefined,
): string {
  const key = (marketplace ?? '').trim().toUpperCase().replace(/^EBAY_/, '');
  // The pipeline and catalogue write UK; eBay and most lookups say GB.
  if (key === 'UK') return 'GB';
  return key || 'US';
}

/**
 * The listing-row marketplace key for an eBay marketplace id: `EBAY_AU` is
 * `AU`, and both `EBAY_US` and `EBAY_MOTORS_US` are the US version.
 */
export function marketplaceKeyForEbay(
  marketplaceId: string | null | undefined,
): string {
  const key = normaliseMarketplace(marketplaceId);
  return key === 'MOTORS_US' ? 'US' : key;
}

/**
 * A price stored in one marketplace's currency, restated in another's
 * through the US-dollar base (AU x1.55, DE x0.92). Returns null when either
 * marketplace has no known rate.
 */
export function convertMarketplacePrice(
  price: number | null | undefined,
  from: string | null | undefined,
  to: string | null | undefined,
): number | null {
  const base = toBasePrice(price, from);
  return base == null ? null : fromBasePrice(base, to);
}

/** Currency multiplier from US dollars, or null when the marketplace is unknown. */
export function marketplaceMultiplier(
  marketplace: string | null | undefined,
): number | null {
  return MARKETPLACE_PRICE_MULTIPLIERS[normaliseMarketplace(marketplace)] ?? null;
}

/** The primary version (US or no marketplace) carries the product master's title, description and policies. */
export function isPrimaryMarketplace(
  marketplace: string | null | undefined,
): boolean {
  return normaliseMarketplace(marketplace) === 'US';
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A price in this marketplace's currency, converted to the US-dollar base. */
export function toBasePrice(
  price: number | null | undefined,
  marketplace: string | null | undefined,
): number | null {
  if (price == null || !Number.isFinite(price)) return null;
  const multiplier = marketplaceMultiplier(marketplace);
  if (!multiplier) return null;
  return round2(price / multiplier);
}

/** The US-dollar base price in this marketplace's currency. */
export function fromBasePrice(
  base: number | null | undefined,
  marketplace: string | null | undefined,
): number | null {
  if (base == null || !Number.isFinite(base)) return null;
  const multiplier = marketplaceMultiplier(marketplace);
  if (!multiplier) return null;
  return round2(base * multiplier);
}

/**
 * startPrice / startPriceNum for a marketplace version made from the US row.
 * The US (or no-marketplace) version keeps the base fields untouched. Other
 * versions get the base price converted to their currency; when the base is
 * missing or the marketplace has no known rate, both fields are null rather
 * than an unconverted US number.
 */
export function marketplacePriceFields(
  baseText: string | null | undefined,
  baseNum: number | string | null | undefined,
  marketplace: string | null | undefined,
): { startPrice: string | null; startPriceNum: number | null } {
  if (isPrimaryMarketplace(marketplace)) {
    return {
      startPrice: baseText ?? null,
      startPriceNum: baseNum == null || baseNum === '' ? null : Number(baseNum),
    };
  }
  let base: number | null = null;
  if (baseNum != null && baseNum !== '') base = Number(baseNum);
  else if (baseText?.trim()) base = Number(baseText.trim().replace(',', '.'));
  const converted = fromBasePrice(base, marketplace);
  return {
    startPrice: converted == null ? null : String(converted),
    startPriceNum: converted,
  };
}
