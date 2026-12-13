-- Reverts category names that the PIM applied from a non-eBay-Motors tree
-- (root other than "eBay Motors"), restoring the value each suggestion stored
-- in current_value, and the fields derived from it. Rejects the matching
-- suggestions so the analysis does not propose them again.
--
-- Run:  psql -v expected=<N> -f revert-foreign-categories.sql
-- Commits only when the number of affected suggestions equals <N>; otherwise
-- it rolls back and changes nothing.

\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE foreign_cat AS
SELECT s.id AS sid, s.product_id, s.rule, s.current_value
FROM pim_enrichment_suggestions s
WHERE s.field = 'category_name'
  AND s.status = 'applied'
  AND position(':' IN s.suggested_value) > 0
  AND split_part(s.suggested_value, ':', 1) <> 'eBay Motors';

SELECT (count(*) = :expected) AS ok, count(*) AS n FROM foreign_cat \gset
\echo foreign applied suggestions found: :n (expected :expected)

\if :ok
  -- 1. The category name and the fields derived from it, as they were before.
  UPDATE pim_products p SET
    category_name = f.current_value,
    category_leaf = CASE WHEN f.current_value IS NULL THEN NULL
                         ELSE (string_to_array(f.current_value, ':'))[array_length(string_to_array(f.current_value, ':'), 1)] END,
    category_root = CASE WHEN f.current_value LIKE '%:%' THEN split_part(f.current_value, ':', 1) END,
    category_depth = CASE WHEN f.current_value IS NULL THEN 0
                          ELSE array_length(string_to_array(f.current_value, ':'), 1) END,
    enriched = p.enriched - 'category_name',
    updated_at = now()
  FROM foreign_cat f
  WHERE f.product_id = p.id;

  -- 2. Where the name came from a listing that also set the category id, put the id back too.
  UPDATE pim_products p SET
    category_id = c.current_value,
    enriched = p.enriched - 'category_id',
    updated_at = now()
  FROM (SELECT product_id, current_value FROM pim_enrichment_suggestions
        WHERE field = 'category_id' AND rule = 'category_from_omni' AND status = 'applied'
          AND product_id IN (SELECT product_id FROM foreign_cat WHERE rule = 'category_name_from_omni')) c
  WHERE c.product_id = p.id;

  UPDATE pim_enrichment_suggestions SET status = 'rejected', decided_at = now()
  WHERE field = 'category_id' AND rule = 'category_from_omni' AND status = 'applied'
    AND product_id IN (SELECT product_id FROM foreign_cat WHERE rule = 'category_name_from_omni');

  -- 3. The reverted suggestions and any still-pending foreign name are rejected.
  UPDATE pim_enrichment_suggestions s SET status = 'rejected', decided_at = now()
  FROM foreign_cat f WHERE s.id = f.sid;

  UPDATE pim_enrichment_suggestions SET status = 'rejected', decided_at = now()
  WHERE field = 'category_name' AND status = 'pending'
    AND position(':' IN suggested_value) > 0
    AND split_part(suggested_value, ':', 1) <> 'eBay Motors';

  COMMIT;
  \echo committed
\else
  ROLLBACK;
  \echo MISMATCH: nothing was changed
\endif
