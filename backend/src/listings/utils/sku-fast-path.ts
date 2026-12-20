/**
 * Whole-SKU fast path for the Catalog search (2026-12-20).
 *
 * A typed search normally matches full text plus fuzzy (trigram) similarity on
 * every listing's title and SKU, which reads the whole table. When the query
 * is exactly an existing SKU, the list, its filter counts and the suggestions
 * match that SKU (and SKUs that start with it) only, through the
 * `idx_listing_records_lower_sku` index (lower("customLabelSku")
 * text_pattern_ops). Free text still takes the fuzzy path.
 */

/** A query that could be a whole SKU: one token, no spaces. */
export function looksLikeWholeSku(q: string): boolean {
  const t = q.trim();
  return t.length >= 4 && t.length <= 100 && !/\s/.test(t);
}

function escapeLike(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * WHERE for the fast path: the SKU itself or SKUs that start with it.
 * Values are lowered here so the planner sees a constant prefix and uses the
 * index.
 */
export function skuOnlyMatchWhere(
  q: string,
  alias = 'r',
): { sql: string; params: Record<string, string> } {
  const lower = q.trim().toLowerCase();
  return {
    sql: `(LOWER(${alias}."customLabelSku") = :skuExact OR LOWER(${alias}."customLabelSku") LIKE :skuPrefix ESCAPE '\\')`,
    params: { skuExact: lower, skuPrefix: `${escapeLike(lower)}%` },
  };
}
