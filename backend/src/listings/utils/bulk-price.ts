/**
 * Price maths for bulk edits of listing_records (POST /api/listings/bulk).
 *
 * Until 2026-12-19 the bulk "markup / markdown %" never worked: the page sent a
 * `_priceAdjust` field that the DTO rejects. The backend now takes `priceAdjust`
 * and computes each listing's new price from its own current price.
 * (`startPriceNum` follows `startPrice` through applyDerivedNumericFields and a DB trigger.)
 */
export type PriceAdjustMode = 'markup' | 'markdown';

/** Current price of a row, preferring the numeric column. NaN when there is none. */
export function currentPrice(row: { startPriceNum?: number | string | null; startPrice?: string | null }): number {
  const num = row.startPriceNum != null ? Number(row.startPriceNum) : NaN;
  if (Number.isFinite(num) && num > 0) return num;
  const text = row.startPrice != null ? parseFloat(String(row.startPrice).replace(',', '.')) : NaN;
  return Number.isFinite(text) ? text : NaN;
}

/** Apply a % markup or markdown, rounded to cents. Throws when the result is not a positive price. */
export function adjustedPrice(base: number, mode: PriceAdjustMode, percentage: number): number {
  if (!Number.isFinite(base) || base <= 0) throw new Error('This listing has no price to adjust');
  const factor = mode === 'markup' ? 1 + percentage / 100 : 1 - percentage / 100;
  const next = Math.round(base * factor * 100) / 100;
  if (!(next > 0)) throw new Error(`A ${percentage}% ${mode} leaves no price`);
  return next;
}

/** Both price columns for a new price. */
export function priceColumns(price: number): { startPrice: string; startPriceNum: number } {
  return { startPrice: price.toFixed(2), startPriceNum: price };
}
