import type { CatalogSyncResult } from './pim-catalog-sync.js';
import {
  PIM_LONG_VALUE_FIELDS,
  PIM_RULES,
  PIM_SUGGESTION_RULES,
} from './pim-rules.js';
import {
  pimImageBase,
  refreshPimSources,
  type PimSourceStats,
} from './pim-sources.js';

/**
 * Runs the PIM analysis: findings, scores, eBay status, enrichment
 * suggestions and the digest. Everything is set-based SQL, so a run over
 * 100,000 products takes seconds and costs no AI tokens.
 *
 * The caller supplies `query`, so the Nest service (inside one transaction)
 * and the import script (a plain connection) share this code.
 */

export type PimRow = Record<string, unknown>;
export type PimQuery = (sql: string, params?: unknown[]) => Promise<PimRow[]>;

export interface PimAnalysisOptions {
  /** Re-read the catalogue, eBay listings and listing records first. */
  refreshSources?: boolean;
  log?: (message: string) => void;
}

export interface PimAnalysisResult {
  sources?: PimSourceStats;
  productCount: number;
  issueCount: number;
  suggestionCount: number;
  summary: PimSummary;
}

export interface PimSummary {
  generatedAt: string;
  products: number;
  ebay: { ready: number; optimize: number; blocked: number };
  quality: {
    average: number;
    bands: { A: number; B: number; C: number; D: number };
  };
  stock: { units: number; value: number; outOfStock: number };
  price: {
    min: number;
    p25: number;
    median: number;
    p75: number;
    max: number;
  } | null;
  sources: Array<{
    source: string;
    products: number;
    units: number;
    value: number;
    ready: number;
    blocked: number;
    avgQuality: number;
  }>;
  coverage: Array<{
    field: string;
    label: string;
    filled: number;
    pct: number;
  }>;
  issues: Array<{ code: string; products: number }>;
  suggestions: Array<{
    rule: string;
    pending: number;
    applied: number;
    rejected: number;
  }>;
  brands: Array<{
    brand: string;
    products: number;
    avgQuality: number;
    blocked: number;
    ready: number;
  }>;
  categories: Array<{
    categoryId: string;
    category: string;
    products: number;
    avgQuality: number;
    blocked: number;
    ready: number;
  }>;
  locales: Array<{ locale: string; products: number }>;
  imageHosts: Array<{ host: string; products: number }>;
  descriptionTemplates: number;
  /** Only after a run that synced the catalogue and refreshed the sources. */
  catalogSync?: CatalogSyncResult;
  /** What that refresh read. Not `sources`, which is the by-source list. */
  sourceRefresh?: PimSourceStats;
}

/** The digest to store for a run, with what its sync and refresh did. */
export function withRefreshStats(
  summary: PimSummary,
  refreshed: { catalogSync: CatalogSyncResult; sources: PimSourceStats } | null,
): PimSummary {
  if (!refreshed) return summary;
  return {
    ...summary,
    catalogSync: refreshed.catalogSync,
    sourceRefresh: refreshed.sources,
  };
}

/**
 * A stored digest as readers expect it. Runs of 2026-12-19 to 2026-12-21
 * saved the refresh counts over the by-source list; those give an empty list.
 */
export function readPimSummary(stored: unknown): PimSummary | null {
  if (!stored) return null;
  const summary = stored as PimSummary;
  if (Array.isArray(summary.sources)) return summary;
  return {
    ...summary,
    sources: [],
    sourceRefresh: summary.sources as unknown as PimSourceStats,
  };
}

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;

const SEVERITY_RANK = { info: 1, warning: 2, critical: 3 } as const;

export async function runPimAnalysis(
  query: PimQuery,
  options: PimAnalysisOptions = {},
): Promise<PimAnalysisResult> {
  // 0. Omni Core data matched by SKU: fitment, condition, photos, specifics.
  // (Without a range the refresh always returns its totals.)
  const sources = options.refreshSources
    ? ((await refreshPimSources(query, options.log)) ?? undefined)
    : undefined;

  // Fresh statistics: the sync and enrichment rewrite many product rows, and
  // stale estimates turned a one-second rule into a two-minute one.
  await query(`ANALYZE pim_products`);

  // 1. Findings.
  await query(`DELETE FROM pim_product_issues`);
  const fill = (sql: string) =>
    sql.split('{{IMAGE_BASE}}').join(pimImageBase().replace(/'/g, "''"));
  const timed = async (name: string, sql: string) => {
    const started = Date.now();
    await query(fill(sql));
    const seconds = (Date.now() - started) / 1000;
    if (seconds >= 5) options.log?.(`${name} took ${seconds.toFixed(1)} s`);
  };
  for (const rule of PIM_RULES) {
    await timed(
      `finding ${rule.code}`,
      `INSERT INTO pim_product_issues (product_id, code, detail)
       SELECT x.id, ${sqlText(rule.code)}, x.detail
       FROM (${rule.sql}) AS x(id, detail)
       ON CONFLICT DO NOTHING`,
    );
  }

  // 2. Score and eBay status per product. Info-level findings do not hold a
  //    product back from "ready".
  const ruleValues = PIM_RULES.map(
    (r) =>
      `(${sqlText(r.code)}, ${r.weight}, ${sqlText(r.ebay ?? '')}, ${SEVERITY_RANK[r.severity]})`,
  ).join(', ');
  await query(
    `WITH r(code, weight, ebay, sev) AS (VALUES ${ruleValues}),
          agg AS (
            SELECT i.product_id,
                   array_agg(i.code ORDER BY i.code) AS codes,
                   sum(r.weight) AS weight,
                   count(*) AS n,
                   count(*) FILTER (WHERE r.ebay = 'blocker') AS blockers,
                   count(*) FILTER (WHERE r.ebay = 'optimize' AND r.sev >= 2) AS optimize
            FROM pim_product_issues i JOIN r ON r.code = i.code
            GROUP BY i.product_id)
     UPDATE pim_products p SET
       issue_codes = coalesce(agg.codes, '{}'),
       issue_count = coalesce(agg.n, 0),
       blocker_count = coalesce(agg.blockers, 0),
       quality_score = greatest(0, 100 - coalesce(agg.weight, 0)),
       ebay_status = CASE WHEN coalesce(agg.blockers, 0) > 0 THEN 'blocked'
                          WHEN coalesce(agg.optimize, 0) > 0 THEN 'optimize'
                          ELSE 'ready' END
     FROM pim_products base LEFT JOIN agg ON agg.product_id = base.id
     WHERE p.id = base.id`,
  );

  // 3. Suggestions. Collected first, then merged, so a suggestion keeps its
  //    id from run to run (the page holds ids while a run is in progress).
  //    Decisions already taken are kept: a rejected suggestion stays rejected,
  //    and an applied one comes back only if the value it filled is missing
  //    again (a later import removed it).
  await query(`DROP TABLE IF EXISTS pim_new_suggestions`);
  await query(
    `CREATE TEMP TABLE pim_new_suggestions (
       product_id bigint NOT NULL, field text NOT NULL, rule text NOT NULL,
       current_value text, suggested_value text NOT NULL, confidence real NOT NULL,
       PRIMARY KEY (product_id, field, rule))`,
  );
  for (const rule of PIM_SUGGESTION_RULES) {
    await timed(
      `suggestion ${rule.rule}`,
      `INSERT INTO pim_new_suggestions
         (product_id, field, rule, current_value, suggested_value, confidence)
       SELECT x.id, x.field, ${sqlText(rule.rule)}, x.current_value,
              left(btrim(x.suggested_value),
                   CASE WHEN x.field IN (${PIM_LONG_VALUE_FIELDS.map((v) => sqlText(v)).join(', ')}) THEN 20000 ELSE 500 END),
              x.confidence
       FROM (${rule.sql}) AS x(id, field, current_value, suggested_value, confidence)
       WHERE coalesce(btrim(x.suggested_value), '') <> ''
         AND btrim(x.suggested_value) IS DISTINCT FROM btrim(x.current_value)
       ON CONFLICT DO NOTHING`,
    );
  }
  await query(`ANALYZE pim_new_suggestions`);
  await query(
    `DELETE FROM pim_enrichment_suggestions s
     WHERE s.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM pim_new_suggestions n
                       WHERE n.product_id = s.product_id AND n.field = s.field
                         AND n.rule = s.rule)`,
  );
  await query(
    `INSERT INTO pim_enrichment_suggestions
       (product_id, field, rule, current_value, suggested_value, confidence)
     SELECT product_id, field, rule, current_value, suggested_value, confidence
     FROM pim_new_suggestions
     ON CONFLICT (product_id, field, rule) DO UPDATE
       SET status = 'pending', suggested_value = EXCLUDED.suggested_value,
           current_value = EXCLUDED.current_value, confidence = EXCLUDED.confidence,
           decided_by = NULL, decided_at = NULL
       WHERE pim_enrichment_suggestions.status IN ('applied', 'superseded')
          OR (pim_enrichment_suggestions.status = 'pending'
              AND (pim_enrichment_suggestions.suggested_value,
                   pim_enrichment_suggestions.current_value)
                  IS DISTINCT FROM (EXCLUDED.suggested_value, EXCLUDED.current_value))`,
  );
  await query(`DROP TABLE pim_new_suggestions`);

  await query(`ANALYZE pim_products`);
  await query(`ANALYZE pim_product_issues`);
  await query(`ANALYZE pim_enrichment_suggestions`);

  const summary = await buildPimSummary(query);
  const [pending] = await query(
    `SELECT count(*)::int AS n FROM pim_enrichment_suggestions WHERE status = 'pending'`,
  );
  return {
    sources,
    productCount: summary.products,
    issueCount: summary.issues.reduce((sum, i) => sum + i.products, 0),
    suggestionCount: num(pending?.n),
    summary,
  };
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * The digest: every headline number in a few kilobytes. The overview page and
 * the AI tools read this stored JSON instead of scanning products.
 */
export async function buildPimSummary(query: PimQuery): Promise<PimSummary> {
  const [totals] = await query(`
    SELECT count(*)::int AS products,
           count(*) FILTER (WHERE ebay_status = 'ready')::int AS ready,
           count(*) FILTER (WHERE ebay_status = 'optimize')::int AS optimize,
           count(*) FILTER (WHERE ebay_status = 'blocked')::int AS blocked,
           round(avg(quality_score), 1) AS avg_quality,
           count(*) FILTER (WHERE quality_score >= 90)::int AS band_a,
           count(*) FILTER (WHERE quality_score >= 75 AND quality_score < 90)::int AS band_b,
           count(*) FILTER (WHERE quality_score >= 50 AND quality_score < 75)::int AS band_c,
           count(*) FILTER (WHERE quality_score < 50)::int AS band_d,
           coalesce(sum(quantity), 0)::bigint AS units,
           round(coalesce(sum(price * quantity), 0), 2) AS value,
           count(*) FILTER (WHERE quantity <= 0)::int AS out_of_stock,
           min(price) AS price_min, max(price) AS price_max,
           percentile_cont(0.25) WITHIN GROUP (ORDER BY price) AS p25,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS p50,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY price) AS p75,
           count(DISTINCT description_template)::int AS templates
    FROM pim_products`);
  const products = num(totals.products);

  const [cov] = await query(`
    SELECT count(*) FILTER (WHERE coalesce(btrim(brand), '') <> '')::int AS brand,
           count(*) FILTER (WHERE coalesce(btrim(mpn), '') <> '')::int AS mpn,
           count(*) FILTER (WHERE category_id IS NOT NULL)::int AS category_id,
           count(*) FILTER (WHERE category_depth > 1)::int AS category_path,
           count(*) FILTER (WHERE coalesce(btrim(car_make), '') <> '')::int AS car_make,
           count(*) FILTER (WHERE make IS NOT NULL)::int AS make_in_title,
           count(*) FILTER (WHERE year_from IS NOT NULL)::int AS year_in_title,
           count(*) FILTER (WHERE item_condition IS NOT NULL)::int AS item_condition,
           count(*) FILTER (WHERE image_count >= 1)::int AS images_1,
           count(*) FILTER (WHERE image_count >= 4)::int AS images_4,
           count(*) FILTER (WHERE specifics_count >= 1)::int AS specifics,
           count(*) FILTER (WHERE specifics ? 'Brand')::int AS spec_brand,
           count(*) FILTER (WHERE specifics ? 'Manufacturer Part Number')::int AS spec_mpn,
           count(*) FILTER (WHERE specifics ? 'Type')::int AS spec_type,
           count(*) FILTER (WHERE specifics ? 'Placement on Vehicle')::int AS spec_placement,
           count(*) FILTER (WHERE specifics ? 'OE/OEM Part Number')::int AS spec_oem,
           count(*) FILTER (WHERE specifics ? 'Country of Origin')::int AS spec_origin,
           count(*) FILTER (WHERE description_len >= 10)::int AS description,
           count(*) FILTER (WHERE description_unique_len >= 80)::int AS description_specific,
           count(*) FILTER (WHERE vin IS NOT NULL)::int AS donor_vin,
           count(*) FILTER (WHERE fitment_count > 0)::int AS fitment,
           count(*) FILTER (WHERE live_listings > 0)::int AS live_listing
    FROM pim_products`);
  const coverageLabels: Array<[string, string]> = [
    ['brand', 'Brand'],
    ['mpn', 'Part number (MPN)'],
    ['category_id', 'eBay category id'],
    ['category_path', 'Full category path'],
    ['car_make', 'Vehicle make field'],
    ['make_in_title', 'Make named in title'],
    ['year_in_title', 'Year named in title'],
    ['item_condition', 'Condition known'],
    ['images_1', 'At least 1 photo'],
    ['images_4', 'At least 4 photos'],
    ['specifics', 'Any item specifics'],
    ['spec_brand', 'Brand item specific'],
    ['spec_mpn', 'MPN item specific'],
    ['spec_type', 'Type item specific'],
    ['spec_placement', 'Placement item specific'],
    ['spec_oem', 'OE/OEM number item specific'],
    ['spec_origin', 'Country of origin'],
    ['description', 'Has a description'],
    ['description_specific', 'Description with part-specific text'],
    ['donor_vin', 'Donor VIN'],
    ['fitment', 'Vehicle fitment'],
    ['live_listing', 'Live on eBay'],
  ];
  const coverage = coverageLabels.map(([field, label]) => ({
    field,
    label,
    filled: num(cov[field]),
    pct: products ? Math.round((num(cov[field]) / products) * 1000) / 10 : 0,
  }));

  const group = (column: string, extra = '') => `
    count(*)::int AS products, round(avg(quality_score), 1) AS avg_quality,
    count(*) FILTER (WHERE ebay_status = 'blocked')::int AS blocked,
    count(*) FILTER (WHERE ebay_status = 'ready')::int AS ready${extra}
    FROM pim_products GROUP BY ${column}`;

  const sources = await query(
    `SELECT coalesce(source, '(none)') AS source, ${group(
      '1',
      `,
       coalesce(sum(quantity), 0)::bigint AS units,
       round(coalesce(sum(price * quantity), 0), 2) AS value`,
    )}
     ORDER BY products DESC`,
  );
  const brands = await query(
    `SELECT coalesce(brand, '(no brand)') AS brand, ${group('1')}
     ORDER BY products DESC LIMIT 20`,
  );
  const categories = await query(
    `SELECT coalesce(category_id, '') AS category_id,
            coalesce(max(category_leaf), '(no category)') AS category, ${group('1')}
     ORDER BY products DESC LIMIT 20`,
  );
  const issues = await query(
    `SELECT code, count(*)::int AS products FROM pim_product_issues
     GROUP BY code ORDER BY products DESC`,
  );
  const suggestions = await query(
    `SELECT rule,
            count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'applied')::int AS applied,
            count(*) FILTER (WHERE status = 'rejected')::int AS rejected
     FROM pim_enrichment_suggestions GROUP BY rule ORDER BY pending DESC`,
  );
  const locales = await query(
    `SELECT locale, count(*)::int AS products FROM pim_products
     GROUP BY 1 ORDER BY products DESC`,
  );
  const imageHosts = await query(
    `SELECT h AS host, count(*)::int AS products
     FROM pim_products, unnest(image_hosts) h GROUP BY 1 ORDER BY products DESC LIMIT 12`,
  );

  return {
    generatedAt: new Date().toISOString(),
    products,
    ebay: {
      ready: num(totals.ready),
      optimize: num(totals.optimize),
      blocked: num(totals.blocked),
    },
    quality: {
      average: num(totals.avg_quality),
      bands: {
        A: num(totals.band_a),
        B: num(totals.band_b),
        C: num(totals.band_c),
        D: num(totals.band_d),
      },
    },
    stock: {
      units: num(totals.units),
      value: num(totals.value),
      outOfStock: num(totals.out_of_stock),
    },
    price:
      totals.price_min === null
        ? null
        : {
            min: num(totals.price_min),
            p25: Math.round(num(totals.p25) * 100) / 100,
            median: Math.round(num(totals.p50) * 100) / 100,
            p75: Math.round(num(totals.p75) * 100) / 100,
            max: num(totals.price_max),
          },
    sources: sources.map((r) => ({
      source: str(r.source),
      products: num(r.products),
      units: num(r.units),
      value: num(r.value),
      ready: num(r.ready),
      blocked: num(r.blocked),
      avgQuality: num(r.avg_quality),
    })),
    coverage,
    issues: issues.map((r) => ({
      code: str(r.code),
      products: num(r.products),
    })),
    suggestions: suggestions.map((r) => ({
      rule: str(r.rule),
      pending: num(r.pending),
      applied: num(r.applied),
      rejected: num(r.rejected),
    })),
    brands: brands.map((r) => ({
      brand: str(r.brand),
      products: num(r.products),
      avgQuality: num(r.avg_quality),
      blocked: num(r.blocked),
      ready: num(r.ready),
    })),
    categories: categories.map((r) => ({
      categoryId: str(r.category_id),
      category: str(r.category),
      products: num(r.products),
      avgQuality: num(r.avg_quality),
      blocked: num(r.blocked),
      ready: num(r.ready),
    })),
    locales: locales.map((r) => ({
      locale: str(r.locale),
      products: num(r.products),
    })),
    imageHosts: imageHosts.map((r) => ({
      host: str(r.host),
      products: num(r.products),
    })),
    descriptionTemplates: num(totals.templates),
  };
}
