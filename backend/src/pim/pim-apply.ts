import type { PimQuery } from './pim-analysis.js';
import { PIM_ENRICHABLE_COLUMNS } from './pim-rules.js';

/**
 * Writes pending suggestions into the product master. The caller selects
 * them (`where` over pim_enrichment_suggestions, without the status check)
 * and owns the transaction: the Nest service wraps one apply request, the
 * `pim:run` script one rule at a time.
 *
 * `enriched` records which rule filled which field, so the page marks the
 * value as enriched and a later import does not blank it. When two rules
 * offer the same field, the more confident one wins.
 */
export async function applyPimSuggestions(
  query: PimQuery,
  where: string,
  params: unknown[],
  userId: string | null,
): Promise<number> {
  const marked = await query(
    `WITH m AS (UPDATE pim_enrichment_suggestions SET status = 'applying'
                WHERE status = 'pending' AND ${where} RETURNING 1)
     SELECT count(*)::int AS n FROM m`,
    params,
  );
  const applied = Number(marked[0]?.n ?? 0);
  if (applied === 0) return 0;

  // One value per product and field: the most confident suggestion being
  // applied wins. The others, being applied now or still pending from other
  // rules, would overwrite it later, so they are set aside ("superseded").
  // The next analysis proposes them again if they still differ.
  await query(
    `UPDATE pim_enrichment_suggestions o SET status = 'superseded', decided_by = $1, decided_at = now()
     FROM (SELECT DISTINCT ON (product_id, field) id, product_id, field
           FROM pim_enrichment_suggestions WHERE status = 'applying'
           ORDER BY product_id, field, confidence DESC, id) w
     WHERE o.product_id = w.product_id AND o.field = w.field AND o.id <> w.id
       AND o.status IN ('applying', 'pending')`,
    [userId],
  );

  const pick = (field: string) => `
    SELECT DISTINCT ON (product_id) product_id, suggested_value, rule
    FROM pim_enrichment_suggestions
    WHERE status = 'applying' AND field = '${field}'
    ORDER BY product_id, confidence DESC`;

  const extraSet: Record<string, string> = {
    category_name: `,
      category_leaf = (string_to_array(s.suggested_value, ':'))[array_length(string_to_array(s.suggested_value, ':'), 1)],
      category_root = CASE WHEN position(':' IN s.suggested_value) > 0 THEN split_part(s.suggested_value, ':', 1) END,
      category_depth = array_length(string_to_array(s.suggested_value, ':'), 1)`,
    item_condition: `, condition_basis = 'omni'`,
    description_text: `,
      description_unique_len = length(s.suggested_value),
      description_len = greatest(p.description_len, length(s.suggested_value))`,
    images: `,
      image_count = jsonb_array_length(s.suggested_value::jsonb),
      image_hosts = ARRAY(SELECT DISTINCT lower(substring(u FROM '^https?://([^/:?#]+)'))
                          FROM jsonb_array_elements_text(s.suggested_value::jsonb) u)`,
  };
  const valueOf = (column: string) =>
    column === 'images' ? `s.suggested_value::jsonb` : `s.suggested_value`;

  for (const column of PIM_ENRICHABLE_COLUMNS) {
    await query(
      `UPDATE pim_products p
       SET ${column} = ${valueOf(column)}${extraSet[column] ?? ''},
           enriched = p.enriched || jsonb_build_object('${column}', s.rule),
           updated_at = now()
       FROM (${pick(column)}) s WHERE s.product_id = p.id`,
    );
  }

  // A new mpn is also a new searchable part number.
  await query(
    `INSERT INTO pim_product_part_numbers (product_id, number, kind, raw)
     SELECT s.product_id, regexp_replace(upper(part), '[^A-Z0-9]', '', 'g'), 'mpn', btrim(part)
     FROM (${pick('mpn')}) s, regexp_split_to_table(s.suggested_value, '[,;|]') AS part
     WHERE length(regexp_replace(upper(part), '[^A-Z0-9]', '', 'g')) BETWEEN 4 AND 30
     ON CONFLICT DO NOTHING`,
  );
  await query(
    `UPDATE pim_products p
     SET part_numbers = n.numbers,
         primary_part_number = coalesce(p.primary_part_number, n.numbers[1])
     FROM (SELECT x.product_id, array_agg(DISTINCT x.number) AS numbers
           FROM pim_product_part_numbers x
           WHERE x.product_id IN (SELECT product_id FROM (${pick('mpn')}) m)
           GROUP BY x.product_id) n
     WHERE n.product_id = p.id`,
  );

  const specifics = `
    SELECT DISTINCT ON (product_id, field) product_id, substr(field, 11) AS name,
           field, suggested_value, rule
    FROM pim_enrichment_suggestions
    WHERE status = 'applying' AND field LIKE 'specifics.%'
    ORDER BY product_id, field, confidence DESC`;
  await query(
    `UPDATE pim_products p
     SET specifics = p.specifics || s.obj,
         specifics_count = (SELECT count(*) FROM jsonb_object_keys(p.specifics || s.obj)),
         enriched = p.enriched || s.marks,
         updated_at = now()
     FROM (SELECT product_id,
                  jsonb_object_agg(name, jsonb_build_array(suggested_value)) AS obj,
                  jsonb_object_agg(field, rule) AS marks
           FROM (${specifics}) t GROUP BY product_id) s
     WHERE s.product_id = p.id`,
  );
  await query(
    `INSERT INTO pim_product_specifics (product_id, name, value)
     SELECT product_id, name, left(suggested_value, 500) FROM (${specifics}) t
     ON CONFLICT DO NOTHING`,
  );
  await query(
    `UPDATE pim_enrichment_suggestions SET status = 'applied', decided_by = $1, decided_at = now()
     WHERE status = 'applying'`,
    [userId],
  );
  return applied;
}
