import { convertUsdToCurrency } from '../../integrations/ebay/services/ebay-fx-rate.util.js';
import {
  fromBasePrice,
  marketplaceKeyForEbay,
  marketplaceMultiplier,
  normaliseMarketplace,
  toBasePrice,
} from './marketplace-price.js';

/**
 * What one eBay store asks for a part (docs/product/store-lists.md):
 *   1. a price typed for that store (listing_store_overrides.price_override),
 *   2. else the store's price rule applied to the PIM price in its currency,
 *   3. else the PIM price in its currency.
 */

export const STORE_PRICE_ROUNDINGS = ['none', '0.99', '0.95', 'whole'] as const;
export type StorePriceRounding = (typeof STORE_PRICE_ROUNDINGS)[number];

/** Amounts are in the store's currency. */
export interface StorePriceRule {
  /** Percent added to the PIM price; negative lowers it. */
  percent: number;
  /** Fixed amount added after the percentage; negative lowers it. */
  amount: number;
  /** Always rounds up, to the next price ending in .99 / .95 or whole number. */
  rounding: StorePriceRounding;
  /** The rule never goes below this. */
  minimum: number | null;
}

const cents = (value: number) => Math.round(value * 100) / 100;

function roundUp(price: number, rounding: StorePriceRounding): number {
  if (rounding === 'none') return cents(price);
  // Work in whole cents so 120.99 is not pushed to 121.99 by binary fractions.
  const total = Math.round(price * 100);
  const ending = rounding === 'whole' ? 0 : rounding === '0.99' ? 99 : 95;
  const base = Math.floor(total / 100) * 100 + ending;
  return (base >= total ? base : base + 100) / 100;
}

export function applyStorePriceRule(
  price: number,
  rule: StorePriceRule | null | undefined,
): number {
  if (!rule) return price;
  const raised = price * (1 + rule.percent / 100) + rule.amount;
  const rounded = roundUp(Math.max(raised, 0), rule.rounding);
  return rule.minimum != null ? Math.max(rounded, rule.minimum) : rounded;
}

/**
 * The PIM price in the store's currency, the way the listing builder works it
 * out: the SKU's own marketplace row when its currency already matches, else
 * through the US-dollar base (AU x1.55, DE x0.92, GBP at EBAY_FX_USD_GBP).
 * Null when there is no price or no conversion rate.
 */
export function pimPriceForStore(input: {
  /** Listing row's price, in `rowMarketplace` currency. */
  rowPrice: number | null;
  rowMarketplace: string | null;
  /** catalog_products.price, US dollars. */
  basePrice: number | null;
  marketplaceId: string;
  currency: string;
}): number | null {
  const target = marketplaceKeyForEbay(input.marketplaceId);
  const fromRow = input.rowPrice != null;
  const price = fromRow ? input.rowPrice : input.basePrice;
  const source = fromRow ? normaliseMarketplace(input.rowMarketplace) : 'US';
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (source === target) return cents(price);
  const base = toBasePrice(price, source);
  if (base == null) return null;
  if (input.currency === 'GBP') {
    try {
      return convertUsdToCurrency(base, 'GBP');
    } catch {
      return null;
    }
  }
  return marketplaceMultiplier(target) != null
    ? fromBasePrice(base, target)
    : base;
}
