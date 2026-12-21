/**
 * Two rows of the catalogue with one manufacturer part number are the same
 * part, even under two SKUs. A store lists a part once; numbers shorter than
 * this are too generic to tell parts apart ("1", "A12").
 */
export const MIN_PART_KEY = 7;

export function partKeyOf(mpnNormalized: string | null | undefined): string | null {
  const key = (mpnNormalized ?? '').trim();
  return key.length >= MIN_PART_KEY ? key : null;
}

/**
 * Keeps the first product of each part number among those picked together.
 * Products without a usable number always stay.
 */
export function onePerPart<T extends { id: string; mpnNormalized?: string | null }>(
  products: T[],
): { kept: T[]; duplicates: T[] } {
  const seen = new Set<string>();
  const kept: T[] = [];
  const duplicates: T[] = [];
  for (const product of products) {
    const key = partKeyOf(product.mpnNormalized);
    if (key && seen.has(key)) duplicates.push(product);
    else {
      if (key) seen.add(key);
      kept.push(product);
    }
  }
  return { kept, duplicates };
}
