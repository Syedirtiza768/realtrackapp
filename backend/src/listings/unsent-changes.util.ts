import { truncateEbayTitle } from '../channels/ebay/ebay-listing-text.util.js';

/** One live eBay listing of this SKU, as eBay last received it. */
export interface LiveListingRow {
  storeId: string;
  storeName: string;
  marketplaceId: string | null;
  itemId: string;
  title: string | null;
  price: string | null;
}

export interface UnsentChange {
  storeId: string;
  storeName: string;
  itemId: string;
  title?: { saved: string; onEbay: string };
  price?: { saved: number; onEbay: number };
}

/** The marketplace version (catalogue tab) a marketplace id or code belongs to. */
export function versionOfMarketplace(value: string | null | undefined): string {
  const mkt = (value ?? '').toUpperCase();
  if (mkt.endsWith('_AU') || mkt === 'AU') return 'AU';
  if (mkt.endsWith('_DE') || mkt === 'DE') return 'DE';
  if (mkt.endsWith('_GB') || mkt === 'UK' || mkt === 'GB') return 'UK';
  return 'US';
}

/**
 * Stores of the same version whose live title or price differs from the saved
 * one. A store on another marketplace gets a converted price, so it is left out.
 */
export function findUnsentChanges(
  saved: {
    title: string | null;
    price: string | null;
    marketplace: string | null;
  },
  rows: LiveListingRow[],
): UnsentChange[] {
  const version = versionOfMarketplace(saved.marketplace);
  const title = truncateEbayTitle(saved.title ?? '');
  const price = Number.parseFloat(saved.price ?? '');
  const changes: UnsentChange[] = [];
  for (const row of rows) {
    if (versionOfMarketplace(row.marketplaceId) !== version) continue;
    const change: UnsentChange = {
      storeId: row.storeId,
      storeName: row.storeName,
      itemId: row.itemId,
    };
    const liveTitle = truncateEbayTitle(row.title ?? '');
    if (title && liveTitle && title !== liveTitle)
      change.title = { saved: title, onEbay: liveTitle };
    const livePrice = Number.parseFloat(row.price ?? '');
    if (price > 0 && livePrice > 0 && Math.abs(price - livePrice) >= 0.005)
      change.price = { saved: price, onEbay: livePrice };
    if (change.title || change.price) changes.push(change);
  }
  return changes;
}
