/**
 * One SKU is one item: letter case and surrounding whitespace never make a
 * second one. The database indexes use the same rule (skuKeySql).
 */
export const skuKey = (sku: string | null | undefined): string =>
  (sku ?? '').trim().toUpperCase();

export const skuKeySql = (column: string): string =>
  `upper(btrim(${column}, E' \\t\\r\\n'))`;
