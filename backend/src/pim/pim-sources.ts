import { ITEM_SPECIFICS_KEY } from '../channels/ebay/ebay-listing-aspects.util.js';
import type { PimQuery } from './pim-analysis.js';
import { SPECIFIC_ALIASES } from './pim-normalize.js';
import { UNREACHABLE_IMAGE_URL } from './pim-rules.js';

/**
 * Where the app serves stored photos to the public. Unreachable bucket URLs
 * are rewritten to it (see UNREACHABLE_IMAGE_URL).
 */
export function pimImageBase(): string {
  const origin = (
    process.env.PIM_IMAGE_BASE_URL?.trim() ||
    process.env.FRONTEND_BASE_URL?.trim() ||
    'https://app.omnicoreholding.com'
  ).replace(/\/+$/, '');
  return origin.endsWith('/api/storage/serve')
    ? `${origin}/`
    : `${origin}/api/storage/serve/`;
}

const sqlLiteral = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Item-specific names in German, Italian, French or Spanish (some English-site listings carry them). */
const FOREIGN_NAME = `'(platzierung|fahrzeug|fabricant|emplacement|couleur|modèle|pièce|ersatzteil|artikel|qualität|lado de|posición|hersteller|marke|^typ$|herkunft|einbau|teilenummer|referenznummer|vergleichsnummer|besonderheit|oberfl|produktart|ursprungsland|farbe|zustand|garantie|^numero|^número|paese|produttore|^marca$|^tipo$|modello|colore|posizione|lato di|^pays|^marque$|^numéro|^país|fabricante|referencia|garanzia|garantía|[^\\x01-\\x7e])'`;

/**
 * Source sync: copies what Omni Core already knows about each PIM product,
 * matched by SKU, into `pim_product_sources` and `pim_product_fitments`.
 *
 * Sources (production, 2026-12-13):
 * - `catalog`: `catalog_products` (34,343 PIM SKUs). Condition, photos,
 *   specifics from its typed columns, the AI-written `optimized_description`
 *   and `fitment_rows` (1.79 million year rows).
 * - `listing`: `ebay_published_listings`, the synced eBay listings (102,447
 *   PIM SKUs, often several per SKU across eBay sites). Photos, condition,
 *   item specifics and the eBay compatibility list. Specifics and category
 *   are taken from an English-language site only.
 * - `record`: `listing_records` (30,891 PIM SKUs) and their `part_fitments`.
 *
 * Fitment comes from one source per product, the best that has rows: the
 * live eBay compatibility list, then the catalogue, then listing records.
 * Catalogue and record rows are held to the years in the title, because they
 * often cover a whole model range. Rows are collapsed into year ranges per
 * make, model, trim and engine. Products still without fitment then take the rows
 * of another PIM product with the same primary part number and brand
 * (source `same_part`): a genuine part number identifies the part.
 *
 * MVL (the eBay Motor Vehicle List, US): products that still have no fitment
 * take the vehicles their title names, when the title names exactly one model.
 *
 * Runs inside the analysis (import and manual re-run), not after each
 * enrichment apply. Any source table that does not exist is skipped.
 */

/** Fitment a product has from its own sources (not copied or guessed). */
const OWN_FITMENT = `('listing', 'catalog', 'record')`;

const ENGLISH_SITES = `('EBAY_MOTORS_US', 'EBAY_US', 'EBAY_MOTORS', 'EBAY_GB', 'EBAY_AU', 'EBAY_CA', 'EBAY_IE')`;

/** eBay condition text (any language) or condition id → new / used / remanufactured. */
const conditionOf = (expr: string) => `(CASE
  WHEN ${expr} IS NULL OR btrim(${expr}) = '' THEN NULL
  WHEN ${expr} ~* '^(2000|2010|2020|2030|2500)\\M|reman|recondition|refurbish|rebuilt|generalüberholt|ricondizionat|reacondicionad|reconditionn|überholt' THEN 'remanufactured'
  WHEN ${expr} ~* '^(1000|1500|1750)\\M|^(brand )?new\\M|^new |^neu\\M|^neuf|^nuovo|^nuevo|new aftermarket|new other|new with' THEN 'new'
  WHEN ${expr} ~* '^(2750|3000|4000|5000|6000)\\M|used|gebraucht|usato|usado|occasion|pre-owned|second' THEN 'used'
  ELSE NULL END)`;

/** Visible text of an HTML fragment: style and script blocks, tags and common entities removed. */
const htmlText = (expr: string) => `btrim(regexp_replace(
  replace(replace(replace(
    regexp_replace(regexp_replace(${expr}, '<(style|script|head)[^>]*>.*?</\\1\\s*>', ' ', 'gi'), '<[^>]+>', ' ', 'g'),
  '&nbsp;', ' '), '&amp;', '&'), '&#39;', ''''),
  '\\s+', ' ', 'g'))`;

/** Item-specific names in the listing that the PIM stores under another name. */
/**
 * The importer's name mapping (SPECIFIC_ALIASES) as SQL, so a specific from
 * Omni Core lands under the same name as in the export ("VIN Number", "vin"
 * and "VIN#" are all "VIN"; "MPN" is "Manufacturer Part Number").
 */
const ALIASES: Record<string, string> = {
  ...SPECIFIC_ALIASES,
  'oem part number': 'OE/OEM Part Number',
  'country/region of manufacture': 'Country of Origin',
};
const canonicalName = (expr: string) =>
  `(CASE lower(btrim(${expr})) ${Object.entries(ALIASES)
    .map(([from, to]) => `WHEN ${sqlLiteral(from)} THEN ${sqlLiteral(to)}`)
    .join(' ')} ELSE btrim(${expr}) END)`;

export interface PimSourceStats {
  catalog: number;
  listing: number;
  record: number;
  fitmentRows: number;
  productsWithFitment: number;
  samePartProducts: number;
}

async function tableExists(query: PimQuery, name: string): Promise<boolean> {
  const [row] = await query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [
    `public.${name}`,
  ]);
  return row?.ok === true;
}

const count = async (query: PimQuery, sql: string, params?: unknown[]) => {
  const [row] = await query(sql, params);
  return Number(row?.n ?? 0);
};

/** A slice of pim_products ids, both ends included. */
export interface PimIdRange {
  from: number;
  to: number;
}

/**
 * Refresh the sources and fitment of every product, or of the products whose
 * id is in `range`. With a range the caller runs one transaction per range
 * (refreshPimSourcesInChunks), so the rebuild never holds the whole table's
 * old and new rows, or one huge sort, at once. Same-part fitment is taken
 * only from products' own sources (listing, catalogue, record), so a donor in
 * a range done earlier or later gives the same rows.
 */
export async function refreshPimSources(
  query: PimQuery,
  log: (message: string) => void = () => undefined,
  range?: PimIdRange,
): Promise<PimSourceStats | null> {
  const inRange = (column: string) =>
    range
      ? `${column} BETWEEN ${Math.trunc(range.from)} AND ${Math.trunc(range.to)}`
      : 'true';
  await query(`DELETE FROM pim_product_sources WHERE ${inRange('product_id')}`);
  await query(
    `DELETE FROM pim_product_fitments WHERE ${inRange('product_id')}`,
  );

  const has = {
    supplierKtypes: await tableExists(query, 'pim_supplier_ktypes'),
    mvl: await tableExists(query, 'ebay_mvl_entries'),
    catalog: await tableExists(query, 'catalog_products'),
    listing: await tableExists(query, 'ebay_published_listings'),
    record: await tableExists(query, 'listing_records'),
    partFitments:
      (await tableExists(query, 'part_fitments')) &&
      (await tableExists(query, 'fitment_makes')) &&
      (await tableExists(query, 'fitment_models')),
  };

  // ── catalog_products ──
  if (has.catalog) {
    await query(`
      INSERT INTO pim_product_sources (product_id, source, ref, brand, mpn, item_condition, condition_raw,
        category_id, category_name, images, image_count, specifics, specifics_count, description_text, fitment_count)
      SELECT DISTINCT ON (p.id)
        p.id, 'catalog', c.id::text,
        nullif(btrim(c.brand), ''), nullif(btrim(c.mpn), ''),
        ${conditionOf(`coalesce(nullif(btrim(c.condition_label), ''), c.condition_id)`)},
        nullif(concat_ws(' / ', c.condition_label, c.condition_id), ''),
        nullif(btrim(c.category_id), ''), nullif(btrim(c.category_name), ''),
        coalesce((SELECT jsonb_agg(u ORDER BY i) FROM unnest(c.image_urls) WITH ORDINALITY t(u, i)
                  WHERE i <= 24 AND u ~* '^https?://'), '[]'::jsonb),
        least(coalesce(array_length(c.image_urls, 1), 0), 24),
        more.specifics || sp.specifics,
        (SELECT count(*)::int FROM jsonb_object_keys(more.specifics || sp.specifics)),
        CASE WHEN length(${htmlText('c.optimized_description')}) >= 200
             THEN left(${htmlText('c.optimized_description')}, 6000) END,
        CASE WHEN jsonb_typeof(c.fitment_rows) = 'array' THEN jsonb_array_length(c.fitment_rows) ELSE 0 END
      FROM pim_products p
      JOIN catalog_products c ON upper(btrim(c.sku)) = upper(p.sku)
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_object_agg(k, jsonb_build_array(btrim(v))), '{}'::jsonb) AS specifics, count(*)::int AS n
        FROM (VALUES ('Brand', c.brand), ('Manufacturer Part Number', c.mpn), ('Type', c.part_type),
                     ('Placement on Vehicle', c.placement), ('Material', c.material), ('Features', c.features),
                     ('Country of Origin', c.country_of_origin), ('OE/OEM Part Number', c.oem_part_number)) t(k, v)
        WHERE coalesce(btrim(v), '') <> '') sp
      CROSS JOIN LATERAL (
        SELECT CASE WHEN jsonb_typeof(c.vertical_attributes -> '${ITEM_SPECIFICS_KEY}') = 'object'
                    THEN c.vertical_attributes -> '${ITEM_SPECIFICS_KEY}' ELSE '{}'::jsonb END AS specifics) more
      WHERE ${inRange('p.id')}
      ORDER BY p.id, (jsonb_typeof(c.fitment_rows) = 'array') DESC, c."updatedAt" DESC`);
  }

  // ── ebay_published_listings ──
  if (has.listing) {
    await query(`
      WITH e AS (
        SELECT p.id AS product_id, e.id, e.ebay_item_id, e.marketplace_id, e.listing_status, e.condition,
          e.category_id, e.category_name, e.updated_at,
          CASE WHEN jsonb_typeof(e.image_urls) = 'array' THEN e.image_urls ELSE '[]'::jsonb END AS images,
          CASE WHEN jsonb_typeof(e.image_urls) = 'array' THEN jsonb_array_length(e.image_urls) ELSE 0 END AS n_img,
          CASE WHEN jsonb_typeof(e.item_specifics) = 'object' THEN e.item_specifics ELSE '{}'::jsonb END AS specifics,
          CASE WHEN jsonb_typeof(e.compatibility -> 'compatibleProducts') = 'array'
               THEN jsonb_array_length(e.compatibility -> 'compatibleProducts')
               WHEN jsonb_typeof(e.compatibility) = 'array' THEN jsonb_array_length(e.compatibility) ELSE 0 END AS n_fit,
          e.marketplace_id IN ${ENGLISH_SITES} AS english
        FROM pim_products p
        JOIN ebay_published_listings e ON e.sku = p.sku
        WHERE coalesce(e.is_test_listing, false) = false AND ${inRange('p.id')}),
      agg AS (
        SELECT product_id, count(*)::int AS listings,
          count(*) FILTER (WHERE listing_status = 'active')::int AS live,
          mode() WITHIN GROUP (ORDER BY ${conditionOf('condition')}) FILTER (WHERE ${conditionOf('condition')} IS NOT NULL) AS cond,
          max(n_fit) AS n_fit
        FROM e GROUP BY product_id),
      best AS (
        SELECT DISTINCT ON (product_id) * FROM e
        ORDER BY product_id, english DESC, (listing_status = 'active') DESC,
          (SELECT count(*) FROM jsonb_object_keys(specifics)) DESC, updated_at DESC),
      pics AS (
        SELECT DISTINCT ON (product_id) product_id, images, n_img FROM e
        ORDER BY product_id, n_img DESC, (listing_status = 'active') DESC, updated_at DESC)
      INSERT INTO pim_product_sources (product_id, source, ref, marketplace, listings, live_listings, item_condition,
        condition_raw, category_id, category_name, images, image_count, specifics, specifics_count, fitment_count)
      SELECT b.product_id, 'listing', b.ebay_item_id, b.marketplace_id, a.listings, a.live, a.cond, b.condition,
        CASE WHEN b.english THEN nullif(btrim(b.category_id), '') END,
        CASE WHEN b.english THEN nullif(btrim(b.category_name), '') END,
        coalesce((SELECT jsonb_agg(u ORDER BY i) FROM jsonb_array_elements_text(pc.images) WITH ORDINALITY t(u, i)
                  WHERE i <= 24 AND u ~* '^https?://'), '[]'::jsonb),
        least(pc.n_img, 24),
        CASE WHEN b.english THEN sp.specifics ELSE '{}'::jsonb END,
        CASE WHEN b.english THEN sp.n ELSE 0 END,
        a.n_fit
      FROM best b
      JOIN agg a ON a.product_id = b.product_id
      JOIN pics pc ON pc.product_id = b.product_id
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_object_agg(name, vals), '{}'::jsonb) AS specifics, count(*)::int AS n
        FROM (SELECT DISTINCT ON (${canonicalName('k')}) ${canonicalName('k')} AS name,
                CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE jsonb_build_array(v #>> '{}') END AS vals
              FROM jsonb_each(b.specifics) s(k, v)
              WHERE length(k) <= 65 AND k !~* ${FOREIGN_NAME}
                AND coalesce(btrim(v #>> '{}'), '') NOT IN ('', '[]')) z) sp`);
  }

  // ── listing_records ──
  if (has.record) {
    await query(`
      INSERT INTO pim_product_sources (product_id, source, ref, brand, mpn, item_condition, condition_raw,
        category_id, category_name, images, image_count, specifics, specifics_count, fitment_count)
      SELECT DISTINCT ON (p.id)
        p.id, 'record', l.id::text, nullif(btrim(l."cBrand"), ''), nullif(btrim(l."cManufacturerPartNumber"), ''),
        ${conditionOf('l."conditionId"')}, l."conditionId",
        nullif(btrim(l."categoryId"), ''), nullif(btrim(l."categoryName"), ''),
        coalesce((SELECT jsonb_agg(btrim(u) ORDER BY i)
                  FROM regexp_split_to_table(coalesce(l."itemPhotoUrl", ''), '\\s*\\|\\s*') WITH ORDINALITY t(u, i)
                  WHERE i <= 24 AND btrim(u) ~* '^https?://'), '[]'::jsonb),
        least(coalesce(array_length(regexp_split_to_array(nullif(btrim(l."itemPhotoUrl"), ''), '\\s*\\|\\s*'), 1), 0), 24),
        sp.specifics, sp.n,
        0
      FROM pim_products p
      JOIN listing_records l ON upper(btrim(l."customLabelSku")) = upper(p.sku) AND l."deletedAt" IS NULL
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_object_agg(k, jsonb_build_array(btrim(v))), '{}'::jsonb) AS specifics, count(*)::int AS n
        FROM (VALUES ('Brand', l."cBrand"), ('Manufacturer Part Number', l."cManufacturerPartNumber"),
                     ('Type', l."cType"), ('Placement on Vehicle', l."cPlacement"), ('Material', l."cMaterial"),
                     ('Features', l."cFeatures"), ('OE/OEM Part Number', l."cOeOemPartNumber"),
                     ('Fuel Type', l."cFuelType"), ('Drive Type', l."cDriveType")) t(k, v)
        WHERE coalesce(btrim(v), '') <> '') sp
      WHERE ${inRange('p.id')}
      ORDER BY p.id, l."updatedAt" DESC NULLS LAST`);
  }

  // Photos on unreachable buckets → the app's image route, which serves them.
  await query(`
    UPDATE pim_product_sources s
    SET images = (SELECT coalesce(jsonb_agg(regexp_replace(u, '${UNREACHABLE_IMAGE_URL}', ${sqlLiteral(pimImageBase())}) ORDER BY i), '[]'::jsonb)
                  FROM jsonb_array_elements_text(s.images) WITH ORDINALITY t(u, i))
    WHERE ${inRange('s.product_id')}
      AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(s.images) u WHERE u ~* '${UNREACHABLE_IMAGE_URL}')`);

  // ── Fitment: year rows from every source, collapsed into ranges ──
  const parts: string[] = [];
  if (has.catalog) {
    parts.push(`
      SELECT s.product_id, 2 AS prio, 'catalog' AS source,
        coalesce(r ->> 'year', r ->> 'Year') AS year,
        coalesce(r ->> 'make', r ->> 'Make') AS make, coalesce(r ->> 'model', r ->> 'Model') AS model,
        coalesce(r ->> 'trim', r ->> 'Trim', '') AS trim, coalesce(r ->> 'engine', r ->> 'Engine', '') AS engine
      FROM pim_product_sources s
      JOIN catalog_products c ON c.id::text = s.ref
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.fitment_rows) = 'array' THEN c.fitment_rows ELSE '[]'::jsonb END) r
      WHERE s.source = 'catalog' AND s.fitment_count > 0 AND jsonb_typeof(r) = 'object'
        AND ${inRange('s.product_id')}`);
  }
  if (has.listing) {
    parts.push(`
      SELECT p.id, 1, 'listing', f ->> 'year', f ->> 'make', f ->> 'model', coalesce(f ->> 'trim', ''), coalesce(f ->> 'engine', '')
      FROM pim_products p
      JOIN pim_product_sources s ON s.product_id = p.id AND s.source = 'listing' AND s.fitment_count > 0
      JOIN ebay_published_listings e ON e.sku = p.sku
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.compatibility -> 'compatibleProducts') = 'array'
                                                   THEN e.compatibility -> 'compatibleProducts'
                                                   WHEN jsonb_typeof(e.compatibility) = 'array' THEN e.compatibility
                                                   ELSE '[]'::jsonb END) cp
      CROSS JOIN LATERAL (
        SELECT CASE WHEN jsonb_typeof(cp -> 'productFamilyProperties') = 'object' THEN cp -> 'productFamilyProperties'
                    ELSE (SELECT jsonb_object_agg(lower(x ->> 'name'), x ->> 'value')
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(cp -> 'compatibilityProperties') = 'array'
                                                         THEN cp -> 'compatibilityProperties' ELSE '[]'::jsonb END) x
                          WHERE jsonb_typeof(x) = 'object') END AS f) ff
      WHERE jsonb_typeof(cp) = 'object' AND f IS NOT NULL AND ${inRange('p.id')}`);
  }
  if (has.record && has.partFitments) {
    parts.push(`
      SELECT p.id, 3, 'record', y::text, mk.name, md.name, coalesce(sm.name, ''), coalesce(en.code, '')
      FROM pim_products p
      JOIN listing_records l ON upper(btrim(l."customLabelSku")) = upper(p.sku) AND l."deletedAt" IS NULL
      JOIN part_fitments pf ON pf.listing_id = l.id
      JOIN fitment_makes mk ON mk.id = pf.make_id
      JOIN fitment_models md ON md.id = pf.model_id
      LEFT JOIN fitment_submodels sm ON sm.id = pf.submodel_id
      LEFT JOIN fitment_engines en ON en.id = pf.engine_id
      CROSS JOIN LATERAL generate_series(pf.year_start, least(pf.year_end, pf.year_start + 40)) y
      WHERE ${inRange('p.id')}`);
  }
  if (parts.length) {
    await query(`
      INSERT INTO pim_product_fitments (product_id, year_from, year_to, make, model, trim, engine, source)
      WITH raw AS (${parts.join(' UNION ALL ')}),
      parsed AS (
        SELECT product_id, prio, year::int AS year, btrim(make) AS make, btrim(model) AS model,
          left(btrim(trim), 200) AS trim, left(btrim(engine), 200) AS engine
        FROM raw
        WHERE year ~ '^\\s*(19|20)[0-9]{2}\\s*$' AND coalesce(btrim(make), '') <> '' AND coalesce(btrim(model), '') <> ''),
      -- The live eBay list is kept as it is. Catalogue and listing-record
      -- fitment is often broader than the part (whole model ranges), so it is
      -- held to the years the title states, when it states any.
      clean AS (
        SELECT r.* FROM parsed r JOIN pim_products tp ON tp.id = r.product_id
        WHERE r.prio = 1 OR tp.year_from IS NULL OR r.year BETWEEN tp.year_from AND tp.year_to),
      -- One source per product, the best one that has rows: eBay, catalogue, record.
      best AS (SELECT product_id, min(prio) AS prio FROM clean GROUP BY product_id),
      yrs AS (
        SELECT c.product_id, c.make, c.model, c.trim, c.engine, c.year, min(c.prio) AS prio
        FROM clean c JOIN best b ON b.product_id = c.product_id AND b.prio = c.prio
        GROUP BY 1, 2, 3, 4, 5, 6),
      grp AS (
        SELECT *, year - row_number() OVER (PARTITION BY product_id, make, model, trim, engine ORDER BY year) AS g
        FROM yrs)
      SELECT product_id, min(year), max(year), make, model, trim, engine,
        CASE min(prio) WHEN 1 THEN 'listing' WHEN 2 THEN 'catalog' ELSE 'record' END
      FROM grp GROUP BY product_id, make, model, trim, engine, g`);

    // Same part number and brand: copy fitment to products that have none.
    await query(`
      INSERT INTO pim_product_fitments (product_id, year_from, year_to, make, model, trim, engine, source)
      SELECT t.id, greatest(f.year_from, coalesce(t.year_from, f.year_from)),
             least(f.year_to, coalesce(t.year_to, f.year_to)), f.make, f.model, f.trim, f.engine, 'same_part'
      FROM pim_products t
      JOIN LATERAL (
        SELECT d.id FROM pim_products d
        WHERE d.primary_part_number = t.primary_part_number AND d.id <> t.id
          AND lower(btrim(d.brand)) = lower(btrim(t.brand))
          AND EXISTS (SELECT 1 FROM pim_product_fitments x WHERE x.product_id = d.id AND x.source IN ${OWN_FITMENT})
        ORDER BY (SELECT count(*) FROM pim_product_fitments x WHERE x.product_id = d.id AND x.source IN ${OWN_FITMENT}) DESC, d.id
        LIMIT 1) donor ON true
      JOIN pim_product_fitments f ON f.product_id = donor.id AND f.source IN ${OWN_FITMENT}
      WHERE t.primary_part_number IS NOT NULL AND length(t.primary_part_number) >= 5
        AND ${inRange('t.id')}
        AND coalesce(btrim(t.brand), '') <> ''
        AND (t.year_from IS NULL OR (f.year_to >= t.year_from AND f.year_from <= t.year_to))
        AND NOT EXISTS (SELECT 1 FROM pim_product_fitments x WHERE x.product_id = t.id)`);
  }

  // ── FEBEST KTYPE: the supplier's vehicle identifiers, mapped to MVL vehicles.
  // Only FEBEST products that have no fitment yet (after the sources above);
  // the years are grouped like the other sources. Runs before the MVL title
  // match, since the supplier's fitment is curated and the title is a guess.
  if (has.supplierKtypes && has.mvl) {
    await query(`
      WITH veh AS (
        SELECT DISTINCT p.id AS product_id, e.make, e.model, e.year::int AS year,
               coalesce(e.trim, '') AS trim, coalesce(e.engine, '') AS engine
        FROM pim_products p
        JOIN pim_supplier_ktypes s ON s.sku = upper(btrim(p.sku))
        JOIN ebay_mvl_entries e ON e.ktype = s.ktype
        WHERE p.brand ILIKE '%febest%' AND ${inRange('p.id')}
          AND e.make IS NOT NULL AND e.model IS NOT NULL AND e.year IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM pim_product_fitments f WHERE f.product_id = p.id)),
      grp AS (
        SELECT *, year - row_number() OVER (PARTITION BY product_id, make, model, trim, engine ORDER BY year) AS g
        FROM veh)
      INSERT INTO pim_product_fitments (product_id, year_from, year_to, make, model, trim, engine, source)
      SELECT product_id, min(year), max(year), make, model, trim, engine, 'febest_ktype'
      FROM grp GROUP BY product_id, make, model, trim, engine, g`);
  }

  // ── MVL: vehicles from the title, for products that still have no fitment.
  // Only the active US release counts (superseded or interrupted imports are
  // left out). A title must name exactly ONE model, after dropping a model that
  // is a word-part of a longer model it also names (Cherokee in Grand Cherokee).
  // Make and model are compared on normalized spellings (Ford / FORD). Numeric
  // and generic one-word models are skipped (they match ordinary title text).
  // Fitment is the model's years inside the title's years, without trim or
  // engine, which the title does not state.
  if (has.mvl) {
    await query(`
      WITH todo AS (
        SELECT p.id, p.year_from, p.year_to,
               regexp_replace(lower(p.make), '[^a-z0-9]', '', 'g') AS mk,
               string_to_array(btrim(regexp_replace(lower(p.title), '[^a-z0-9]+', ' ', 'g')), ' ') AS w
        FROM pim_products p
        WHERE p.year_from IS NOT NULL AND p.year_to IS NOT NULL AND p.make IS NOT NULL
          AND ${inRange('p.id')}
          AND p.title ~* '[a-z0-9]'
          AND NOT EXISTS (SELECT 1 FROM pim_product_fitments f WHERE f.product_id = p.id)),
      ng AS (
        SELECT DISTINCT t.id, t.year_from, t.year_to, t.mk,
               array_to_string(t.w[i:i + n - 1], ' ') AS ng
        FROM todo t
        CROSS JOIN generate_series(1, 4) n
        CROSS JOIN LATERAL generate_series(1, array_length(t.w, 1)) i
        WHERE i + n - 1 <= array_length(t.w, 1)),
      models AS (
        SELECT DISTINCT regexp_replace(lower(e.make), '[^a-z0-9]', '', 'g') AS mk,
               btrim(regexp_replace(lower(e.model), '[^a-z0-9]+', ' ', 'g')) AS mn
        FROM ebay_mvl_entries e
        JOIN ebay_mvl_releases r ON r.id = e.release_id
        WHERE r.marketplace = 'US' AND r.status = 'active' AND e.model IS NOT NULL
          AND btrim(regexp_replace(lower(e.model), '[^a-z0-9]+', ' ', 'g')) ~ '[a-z]'
          AND length(btrim(regexp_replace(lower(e.model), '[^a-z0-9]+', ' ', 'g'))) >= 2
          AND btrim(regexp_replace(lower(e.model), '[^a-z0-9]+', ' ', 'g')) NOT IN ('fit', 'edge', 'escape', 'express', 'matrix', 'soul', 'sport', 'base', 'limited', 'elite', 'trim', 'cover', 'bumper', 'panel', 'body', 'wheel', 'engine', 'door')),
      hits AS (
        SELECT DISTINCT g.id, g.year_from, g.year_to, m.mk, m.mn
        FROM ng g JOIN models m ON m.mk = g.mk AND m.mn = g.ng
        WHERE length(g.ng) >= 2),
      longest AS (
        SELECT h.* FROM hits h
        WHERE NOT EXISTS (
          SELECT 1 FROM hits h2
          WHERE h2.id = h.id AND h2.mk = h.mk AND h2.mn <> h.mn
            AND (' ' || h2.mn || ' ') LIKE ('% ' || h.mn || ' %'))),
      single AS (
        SELECT id FROM longest GROUP BY id HAVING count(DISTINCT (mk, mn)) = 1),
      yrs AS (
        SELECT DISTINCT l.id, l.mk, l.mn, e.year::int AS year, e.make, e.model
        FROM longest l
        JOIN single s ON s.id = l.id
        JOIN ebay_mvl_entries e
          ON regexp_replace(lower(e.make), '[^a-z0-9]', '', 'g') = l.mk
         AND btrim(regexp_replace(lower(e.model), '[^a-z0-9]+', ' ', 'g')) = l.mn
        JOIN ebay_mvl_releases r ON r.id = e.release_id AND r.marketplace = 'US' AND r.status = 'active'
        WHERE e.year BETWEEN l.year_from AND l.year_to),
      y2 AS (
        SELECT id, mk, mn, year, min(make) AS make, min(model) AS model
        FROM yrs GROUP BY id, mk, mn, year),
      grp AS (
        SELECT *, year - row_number() OVER (PARTITION BY id, mk, mn ORDER BY year) AS g
        FROM y2)
      INSERT INTO pim_product_fitments (product_id, year_from, year_to, make, model, trim, engine, source)
      SELECT id, min(year), max(year), min(make), min(model), '', '', 'mvl'
      FROM grp GROUP BY id, mk, mn, g`);
  }

  await query(`
    UPDATE pim_products p SET
      fitment_count = coalesce(f.n, 0),
      fitment_year_from = f.y0,
      fitment_year_to = f.y1,
      fitment_makes = coalesce(f.makes, '{}'),
      live_listings = coalesce(s.live, 0)
    FROM pim_products b
    LEFT JOIN (SELECT product_id, count(*)::int AS n, min(year_from) AS y0, max(year_to) AS y1,
                      array_agg(DISTINCT make ORDER BY make) AS makes
               FROM pim_product_fitments GROUP BY product_id) f ON f.product_id = b.id
    LEFT JOIN (SELECT product_id, live_listings AS live FROM pim_product_sources WHERE source = 'listing') s ON s.product_id = b.id
    WHERE p.id = b.id AND ${inRange('b.id')}
      AND (p.fitment_count, p.fitment_year_from, p.fitment_year_to, p.fitment_makes, p.live_listings)
          IS DISTINCT FROM (coalesce(f.n, 0), f.y0, f.y1, coalesce(f.makes, '{}'), coalesce(s.live, 0))`);

  // A chunked refresh analyzes and counts once, after the last chunk.
  if (range) return null;
  return sourceStats(query, log);
}

/** Totals after a refresh (and fresh planner statistics). */
export async function sourceStats(
  query: PimQuery,
  log: (message: string) => void = () => undefined,
): Promise<PimSourceStats> {
  await query(`ANALYZE pim_product_sources`);
  await query(`ANALYZE pim_product_fitments`);

  const stats: PimSourceStats = {
    catalog: await count(
      query,
      `SELECT count(*) AS n FROM pim_product_sources WHERE source = 'catalog'`,
    ),
    listing: await count(
      query,
      `SELECT count(*) AS n FROM pim_product_sources WHERE source = 'listing'`,
    ),
    record: await count(
      query,
      `SELECT count(*) AS n FROM pim_product_sources WHERE source = 'record'`,
    ),
    fitmentRows: await count(
      query,
      `SELECT count(*) AS n FROM pim_product_fitments`,
    ),
    productsWithFitment: await count(
      query,
      `SELECT count(*) AS n FROM pim_products WHERE fitment_count > 0`,
    ),
    samePartProducts: await count(
      query,
      `SELECT count(DISTINCT product_id) AS n FROM pim_product_fitments WHERE source = 'same_part'`,
    ),
  };
  log(
    `sources: catalog ${stats.catalog}, listing ${stats.listing}, record ${stats.record}; fitment ${stats.fitmentRows} ranges on ${stats.productsWithFitment} products (${stats.samePartProducts} via same part number)`,
  );
  return stats;
}

export interface ChunkedRefreshOptions {
  /** Products per transaction. Default 10,000. */
  chunkSize?: number;
  log?: (message: string) => void;
  /** Called before each chunk; throw to stop (e.g. too little free disk). */
  beforeChunk?: () => Promise<void> | void;
}

/**
 * The source refresh one slice of products at a time, each slice in its own
 * transaction (`inTransaction`). A failed or stopped run leaves every product
 * either refreshed or as it was, never half done, and readers keep working
 * throughout. Products added while it runs are covered by the last slice.
 */
export async function refreshPimSourcesInChunks(
  inTransaction: <T>(fn: (query: PimQuery) => Promise<T>) => Promise<T>,
  options: ChunkedRefreshOptions = {},
): Promise<PimSourceStats> {
  const log = options.log ?? (() => undefined);
  const size = Math.max(1, options.chunkSize ?? 10_000);
  const rows = await inTransaction((q) =>
    q(`SELECT id FROM pim_products ORDER BY id`),
  );
  const ids = rows.map((r) => Number(r.id));
  const ranges: PimIdRange[] = [];
  for (let i = 0; i < ids.length; i += size) {
    const last = i + size >= ids.length;
    ranges.push({
      from: i === 0 ? 0 : ids[i],
      to: last ? Number.MAX_SAFE_INTEGER : ids[i + size] - 1,
    });
  }
  if (ranges.length === 0)
    ranges.push({ from: 0, to: Number.MAX_SAFE_INTEGER });
  const started = Date.now();
  for (const [n, range] of ranges.entries()) {
    await options.beforeChunk?.();
    await inTransaction((q) => refreshPimSources(q, () => undefined, range));
    log(
      `sources: slice ${n + 1}/${ranges.length} done (${Math.round((Date.now() - started) / 1000)} s)`,
    );
  }
  return inTransaction((q) => sourceStats(q, log));
}
