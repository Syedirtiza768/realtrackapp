/**
 * The PIM analysis rules: what counts as a gap, an anomaly or an eBay problem.
 *
 * Every rule is one set-based SELECT that returns `(product_id, detail)`.
 * `ebay: 'blocker'` means eBay would reject the listing or the item cannot be
 * sold as it stands; `ebay: 'optimize'` means it can be listed but loses
 * search visibility or breaks a best practice. `weight` is what the finding
 * takes off the 0–100 quality score.
 *
 * eBay facts behind the thresholds (ebay.com, Parts & Accessories): titles
 * hold 80 characters; a listing takes up to 24 pictures and needs at least
 * one; pictures and description content must be served over HTTPS; active
 * content (script, forms, frames) is removed from descriptions; links that
 * leave eBay and contact details are against the links policy; Brand and
 * Manufacturer Part Number are required item specifics in parts categories.
 */

export type PimSeverity = 'critical' | 'warning' | 'info';
export type PimIssueKind = 'gap' | 'anomaly' | 'ebay';
export type PimEbayImpact = 'blocker' | 'optimize' | null;

export interface PimRule {
  code: string;
  label: string;
  kind: PimIssueKind;
  severity: PimSeverity;
  ebay: PimEbayImpact;
  weight: number;
  /** What to do about it, in one sentence. */
  fix: string;
  sql: string;
}

const NORM = (expr: string) =>
  `regexp_replace(lower(${expr}), '[^a-z0-9]', '', 'g')`;

/** Hosts the business controls or eBay serves; anything else can disappear. */
const TRUSTED_IMAGE_HOST =
  '(ebayimg\\.com|ebaystatic\\.com|ebaymag\\.com|gridxconnect\\.io|omnicoreholding\\.com|amazonaws\\.com)$';

export const PIM_RULES: PimRule[] = [
  // ── Identity ──
  {
    code: 'missing_brand',
    label: 'No brand',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 15,
    fix: 'Set the brand. eBay requires Brand in parts categories.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE coalesce(btrim(brand), '') = ''`,
  },
  {
    code: 'placeholder_brand',
    label: 'Brand is a placeholder',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 6,
    fix: 'Replace "Unbranded" / "Does not apply" with the real maker when it is known.',
    sql: `SELECT id, jsonb_build_object('brand', brand) FROM pim_products
          WHERE brand ~* '^(unbranded|does not apply|n/?a|unknown|generic|no brand|none|aftermarket)$'`,
  },
  {
    code: 'missing_mpn',
    label: 'No part number',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 15,
    fix: 'Add the manufacturer or OE part number. Buyers of parts search by number.',
    sql: `SELECT p.id, NULL::jsonb FROM pim_products p
          WHERE NOT EXISTS (SELECT 1 FROM pim_product_part_numbers n
                            WHERE n.product_id = p.id AND n.kind IN ('mpn', 'mpn_spec', 'oem'))`,
  },
  {
    code: 'brand_mismatch',
    label: 'Brand differs from the Brand item specific',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 6,
    fix: 'Decide which brand is right and make the field and the item specific agree.',
    sql: `SELECT p.id, jsonb_build_object('brand', p.brand, 'specific', p.specifics -> 'Brand')
          FROM pim_products p
          WHERE p.brand IS NOT NULL AND p.specifics ? 'Brand'
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(p.specifics -> 'Brand') v
              WHERE ${NORM('v')} = ${NORM('p.brand')})`,
  },
  {
    code: 'mpn_mismatch',
    label: 'Part-number field and MPN item specific share no number',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 6,
    fix: 'Keep the maker\'s own number as MPN. Vendor feeds fill the field with OE cross-references ("TOYOTA 04465-02061"); those belong in OE/OEM Part Number.',
    sql: `SELECT p.id, jsonb_build_object('mpn', p.mpn,
                   'specific', p.specifics -> 'Manufacturer Part Number')
          FROM pim_products p
          WHERE EXISTS (SELECT 1 FROM pim_product_part_numbers a
                        WHERE a.product_id = p.id AND a.kind = 'mpn')
            AND EXISTS (SELECT 1 FROM pim_product_part_numbers b
                        WHERE b.product_id = p.id AND b.kind = 'mpn_spec')
            AND NOT EXISTS (
              SELECT 1 FROM pim_product_part_numbers a
              JOIN pim_product_part_numbers b
                ON b.product_id = a.product_id AND b.number = a.number AND b.kind = 'mpn_spec'
              WHERE a.product_id = p.id AND a.kind = 'mpn')`,
  },
  {
    code: 'brand_spelling_variant',
    label: 'Brand spelled differently from the usual form',
    kind: 'anomaly',
    severity: 'info',
    ebay: 'optimize',
    weight: 1,
    fix: 'Use one spelling per brand so filters and reports group it together.',
    sql: `WITH s AS (SELECT lower(btrim(brand)) AS k, brand, count(*) AS n
                     FROM pim_products WHERE brand IS NOT NULL GROUP BY 1, 2),
               best AS (SELECT DISTINCT ON (k) k, brand FROM s ORDER BY k, n DESC, brand)
          SELECT p.id, jsonb_build_object('brand', p.brand, 'usual', best.brand)
          FROM pim_products p JOIN best ON best.k = lower(btrim(p.brand))
          WHERE p.brand <> best.brand`,
  },
  {
    code: 'no_oem_reference',
    label: 'No OE or interchange numbers',
    kind: 'gap',
    severity: 'info',
    ebay: 'optimize',
    weight: 1,
    fix: 'Add OE/OEM and interchange numbers; each one is another way buyers find the part.',
    sql: `SELECT p.id, NULL::jsonb FROM pim_products p
          WHERE p.specifics_count > 0
            AND NOT EXISTS (SELECT 1 FROM pim_product_part_numbers n
                            WHERE n.product_id = p.id
                              AND n.kind IN ('oem', 'interchange', 'superseded'))`,
  },

  // ── Category ──
  {
    code: 'missing_category',
    label: 'No eBay category',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 12,
    fix: 'Assign an eBay leaf category.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE category_id IS NULL`,
  },
  {
    code: 'category_not_leaf',
    label: 'Category is not a leaf category',
    kind: 'ebay',
    severity: 'critical',
    ebay: 'blocker',
    weight: 10,
    fix: 'Pick a leaf category under this one; eBay only accepts listings in leaf categories.',
    sql: `SELECT p.id, jsonb_build_object('categoryId', p.category_id)
          FROM pim_products p
          WHERE EXISTS (SELECT 1 FROM ebay_categories c
                        WHERE c.ebay_category_id = p.category_id AND c.tree_id IN ('100', '0'))
            AND NOT EXISTS (SELECT 1 FROM ebay_categories c
                            WHERE c.ebay_category_id = p.category_id
                              AND c.tree_id IN ('100', '0') AND c.is_leaf)`,
  },
  {
    code: 'category_path_missing',
    label: 'Category has no full path',
    kind: 'gap',
    severity: 'info',
    ebay: null,
    weight: 2,
    fix: 'Store the full category path; only the last level is recorded.',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE category_id IS NOT NULL AND category_depth <= 1`,
  },
  {
    code: 'generic_category',
    label: 'Filed under a catch-all "Other" category',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 5,
    fix: 'Move to the specific category for the part type; "Other" categories get less search traffic and fewer item-specific filters.',
    sql: `SELECT id, jsonb_build_object('category', category_leaf) FROM pim_products
          WHERE category_leaf ~* '^(other|sonstige|altro|autres)\\M'`,
  },
  {
    code: 'non_us_category',
    label: 'Category comes from a non-US eBay site',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Map to the ebay.com Motors category; this id belongs to the UK, German or Italian tree.',
    sql: `SELECT id, jsonb_build_object('root', category_root) FROM pim_products
          WHERE category_root IS NOT NULL AND category_root <> 'eBay Motors'`,
  },

  // ── Photos ──
  {
    code: 'no_images',
    label: 'No photos',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 25,
    fix: 'Add photos. eBay needs at least one.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE image_count = 0`,
  },
  {
    code: 'single_image',
    label: 'Only one photo',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 7,
    fix: 'Add more angles and the part-number label; used parts sell on photos.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE image_count = 1`,
  },
  {
    code: 'few_images',
    label: 'Two or three photos',
    kind: 'gap',
    severity: 'info',
    ebay: 'optimize',
    weight: 2,
    fix: 'Aim for at least four photos.',
    sql: `SELECT id, jsonb_build_object('photos', image_count) FROM pim_products
          WHERE image_count BETWEEN 2 AND 3`,
  },
  {
    code: 'too_many_images',
    label: 'More than 24 photos',
    kind: 'ebay',
    severity: 'critical',
    ebay: 'blocker',
    weight: 4,
    fix: 'Cut to 24 photos, the eBay maximum.',
    sql: `SELECT id, jsonb_build_object('photos', image_count) FROM pim_products
          WHERE image_count > 24`,
  },
  {
    code: 'insecure_image',
    label: 'Photo served over http://',
    kind: 'ebay',
    severity: 'critical',
    ebay: 'blocker',
    weight: 8,
    fix: 'Serve every photo over https://.',
    sql: `SELECT p.id, NULL::jsonb FROM pim_products p
          WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(p.images) u
                        WHERE u ILIKE 'http://%')`,
  },
  {
    code: 'fragile_image_host',
    label: 'Photos on a free or third-party host',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Copy the photos to your own storage; free image hosts delete files.',
    sql: `SELECT p.id, jsonb_build_object('hosts', to_jsonb(p.image_hosts)) FROM pim_products p
          WHERE EXISTS (SELECT 1 FROM unnest(p.image_hosts) h
                        WHERE h !~ '${TRUSTED_IMAGE_HOST}')`,
  },
  {
    code: 'shared_images',
    label: 'Same photos used for different products',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 6,
    fix: 'Check the photos show this part; several SKUs with different titles share them.',
    sql: `WITH g AS (SELECT images ->> 0 AS img, count(*) AS n
                     FROM pim_products WHERE image_count > 0
                     GROUP BY 1
                     HAVING count(*) > 1 AND count(DISTINCT lower(title)) > 1
                        AND count(DISTINCT coalesce(primary_part_number, sku)) > 1)
          SELECT p.id, jsonb_build_object('skus', g.n)
          FROM pim_products p JOIN g ON g.img = p.images ->> 0
          WHERE p.image_count > 0`,
  },

  // ── Item specifics ──
  {
    code: 'no_specifics',
    label: 'No item specifics',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 15,
    fix: 'Add item specifics; Brand and Manufacturer Part Number are required.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE specifics_count = 0`,
  },
  {
    code: 'required_specific_missing',
    label: 'Required item specific missing',
    kind: 'ebay',
    severity: 'critical',
    ebay: 'blocker',
    weight: 10,
    fix: 'Fill the listed item specifics; eBay rejects the listing without them.',
    sql: `WITH req AS (
            SELECT DISTINCT ON (c.ebay_category_id) c.ebay_category_id AS category_id,
                   ARRAY(SELECT e ->> 'localizedAspectName'
                         FROM jsonb_array_elements(c.required_aspects) e
                         WHERE jsonb_typeof(e) = 'object'
                           AND e ->> 'localizedAspectName' IS NOT NULL) AS names
            FROM ebay_categories c
            WHERE jsonb_typeof(c.required_aspects) = 'array'
              AND jsonb_array_length(c.required_aspects) > 0
            ORDER BY c.ebay_category_id, (c.tree_id = '100') DESC, (c.tree_id = '0') DESC)
          SELECT p.id, jsonb_build_object('missing', to_jsonb(m.names),
                   'basis', CASE WHEN req.category_id IS NULL THEN 'parts baseline'
                                 ELSE 'eBay category' END)
          FROM pim_products p
          LEFT JOIN req ON req.category_id = p.category_id AND cardinality(req.names) > 0
          CROSS JOIN LATERAL (
            SELECT array_agg(r) AS names
            FROM unnest(coalesce(req.names, ARRAY['Brand', 'Manufacturer Part Number'])) r
            WHERE NOT p.specifics ? r) m
          WHERE p.specifics_count > 0 AND m.names IS NOT NULL`,
  },
  {
    code: 'few_specifics',
    label: 'Three or fewer item specifics',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 5,
    fix: 'Add Type, Placement, OE numbers and the other specifics buyers filter on.',
    sql: `SELECT id, jsonb_build_object('specifics', specifics_count) FROM pim_products
          WHERE specifics_count BETWEEN 1 AND 3`,
  },
  {
    code: 'missing_part_type',
    label: 'No Type item specific',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Set Type (the part name). It drives the eBay left-hand filters.',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE specifics_count > 0 AND NOT specifics ? 'Type'`,
  },
  {
    code: 'expected_specific_missing',
    label: 'Item specific that similar products have',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Fill the listed specifics; at least 80% of products in the same category carry them.',
    sql: `WITH cat AS (SELECT category_id, count(*) AS n FROM pim_products
                       WHERE specifics_count > 0 AND category_id IS NOT NULL
                       GROUP BY 1 HAVING count(*) >= 30),
               cov AS (SELECT p.category_id, s.name, count(DISTINCT s.product_id) AS c
                       FROM pim_product_specifics s
                       JOIN pim_products p ON p.id = s.product_id
                       JOIN cat ON cat.category_id = p.category_id
                       GROUP BY 1, 2),
               expected AS (SELECT cov.category_id, cov.name
                            FROM cov JOIN cat ON cat.category_id = cov.category_id
                            WHERE cov.c >= 0.8 * cat.n
                              AND cov.name NOT IN ('Brand', 'Manufacturer Part Number', 'Type'))
          SELECT p.id, jsonb_build_object('missing', jsonb_agg(e.name ORDER BY e.name))
          FROM pim_products p JOIN expected e ON e.category_id = p.category_id
          WHERE p.specifics_count > 0 AND NOT p.specifics ? e.name
          GROUP BY p.id`,
  },
  {
    code: 'non_english_content',
    label: 'Item specifics in German, Italian, French or Spanish',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 5,
    fix: 'Translate the values for ebay.com. Names are already mapped to English here; the values are not.',
    sql: `SELECT id, jsonb_build_object('locale', locale) FROM pim_products
          WHERE locale NOT IN ('en')`,
  },
  {
    code: 'invalid_vin',
    label: 'Donor VIN is not 17 valid characters',
    kind: 'anomaly',
    severity: 'info',
    ebay: null,
    weight: 1,
    fix: 'Re-read the VIN from the donor vehicle.',
    sql: `SELECT id, jsonb_build_object('vin', vin) FROM pim_products
          WHERE vin IS NOT NULL AND vin !~ '^[A-HJ-NPR-Z0-9]{17}$'`,
  },

  // ── Description ──
  {
    code: 'missing_description',
    label: 'No description',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 12,
    fix: 'Write a description.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE description_len < 10`,
  },
  {
    code: 'thin_description',
    label: 'Description says nothing specific about the part',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 6,
    fix: 'Add condition notes, what is included and what it fits. Only store-template or generic text was found.',
    sql: `SELECT id, jsonb_build_object('specificChars', description_unique_len) FROM pim_products
          WHERE description_len >= 10 AND description_unique_len < 80`,
  },
  {
    code: 'description_active_content',
    label: 'Description contains script, form or frame',
    kind: 'ebay',
    severity: 'critical',
    ebay: 'blocker',
    weight: 8,
    fix: 'Remove JavaScript, forms, frames and inline event handlers; eBay strips or rejects them.',
    sql: `SELECT id, jsonb_build_object('found', to_jsonb(description_flags)) FROM pim_products
          WHERE description_flags && ARRAY['script', 'iframe', 'form', 'event_handler']`,
  },
  {
    code: 'description_external_link',
    label: 'Description links outside eBay',
    kind: 'ebay',
    severity: 'warning',
    ebay: 'optimize',
    weight: 5,
    fix: 'Remove links to sites other than eBay; they break the eBay links policy.',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE description_flags && ARRAY['external_link']`,
  },
  {
    code: 'description_contact_info',
    label: 'Description shows an email or phone number',
    kind: 'ebay',
    severity: 'warning',
    ebay: 'optimize',
    weight: 5,
    fix: 'Remove email addresses and phone numbers; eBay does not allow contact details in listings.',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE description_flags && ARRAY['contact_info']`,
  },
  {
    code: 'description_insecure_content',
    label: 'Description loads content over http://',
    kind: 'ebay',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Change http:// images and links in the description to https://.',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE description_flags && ARRAY['insecure_content']`,
  },

  // ── Title ──
  {
    code: 'title_too_long',
    label: 'Title longer than 80 characters',
    kind: 'ebay',
    severity: 'critical',
    ebay: 'blocker',
    weight: 10,
    fix: 'Shorten to 80 characters, the eBay limit.',
    sql: `SELECT id, jsonb_build_object('length', char_length(title)) FROM pim_products
          WHERE char_length(title) > 80`,
  },
  {
    code: 'title_too_short',
    label: 'Title uses under half of the 80 characters',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 5,
    fix: 'Use the space: year range, make, model, part name, position, part number.',
    sql: `SELECT id, jsonb_build_object('length', char_length(title)) FROM pim_products
          WHERE char_length(title) < 40`,
  },
  {
    code: 'title_missing_vehicle',
    label: 'Title names no vehicle make or year',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Put the year range and make at the start of the title.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE make IS NULL AND year_from IS NULL`,
  },
  {
    code: 'title_missing_part_number',
    label: 'Title does not contain the part number',
    kind: 'gap',
    severity: 'info',
    ebay: 'optimize',
    weight: 2,
    fix: 'Add the main part number to the title.',
    sql: `SELECT id, jsonb_build_object('partNumber', primary_part_number) FROM pim_products
          WHERE primary_part_number IS NOT NULL
            AND position(primary_part_number IN
                  regexp_replace(upper(title), '[^A-Z0-9]', '', 'g')) = 0`,
  },
  {
    code: 'title_shouting',
    label: 'Title in capitals or with promotional filler',
    kind: 'anomaly',
    severity: 'info',
    ebay: 'optimize',
    weight: 2,
    fix: 'Use normal capitalization and drop filler such as "L@@K" or "!!!".',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE (char_length(title) > 20 AND title = upper(title) AND title ~ '[A-Z]{4}.*[A-Z]{4}.*[A-Z]{4}')
             OR title ~* '(l@@k|!!|\\*\\*|free shipping|best price|wow)'`,
  },
  {
    code: 'title_encoding_damage',
    label: 'Title has damaged characters',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 3,
    fix: 'Retype the damaged character; a dash or accent was lost ("09?20" for "09-20").',
    sql: `SELECT id, NULL::jsonb FROM pim_products
          WHERE title ~ '[0-9]\\?[0-9]|\uFFFD|Ã[^ ]|â€'`,
  },
  {
    code: 'duplicate_title',
    label: 'Same title on more than one SKU',
    kind: 'anomaly',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Make each title distinct or merge the SKUs; eBay hides duplicate listings.',
    sql: `WITH g AS (SELECT lower(title) AS t, count(*) AS n FROM pim_products
                     GROUP BY 1 HAVING count(*) > 1)
          SELECT p.id, jsonb_build_object('skus', g.n)
          FROM pim_products p JOIN g ON g.t = lower(p.title)`,
  },

  // ── Price, stock, condition ──
  {
    code: 'invalid_price',
    label: 'No price or price under 0.99',
    kind: 'gap',
    severity: 'critical',
    ebay: 'blocker',
    weight: 15,
    fix: 'Set a price.',
    sql: `SELECT id, jsonb_build_object('price', price) FROM pim_products
          WHERE price IS NULL OR price < 0.99`,
  },
  {
    code: 'out_of_stock',
    label: 'Quantity is zero',
    kind: 'gap',
    severity: 'warning',
    ebay: 'blocker',
    weight: 0,
    fix: 'Nothing to sell until stock arrives; not a data fault.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE quantity <= 0`,
  },
  {
    code: 'condition_unknown',
    label: 'Condition is not stated anywhere',
    kind: 'gap',
    severity: 'warning',
    ebay: 'optimize',
    weight: 4,
    fix: 'Record New, Used or Remanufactured. The export has no condition field; the title and source do not say either.',
    sql: `SELECT id, NULL::jsonb FROM pim_products WHERE item_condition IS NULL`,
  },
  {
    code: 'price_outlier',
    label: 'Price far from others in the category',
    kind: 'anomaly',
    severity: 'warning',
    ebay: null,
    weight: 3,
    fix: 'Check the price; it is more than ten times above or below the category median.',
    sql: `WITH g AS (SELECT category_id,
                            percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS med
                     FROM pim_products WHERE price > 0 AND category_id IS NOT NULL
                     GROUP BY 1 HAVING count(*) >= 20)
          SELECT p.id, jsonb_build_object('price', p.price,
                   'categoryMedian', round(g.med::numeric, 2))
          FROM pim_products p JOIN g ON g.category_id = p.category_id
          WHERE p.price > g.med * 10 OR p.price < g.med / 10`,
  },
  {
    code: 'price_inconsistent',
    label: 'Same part priced very differently on other SKUs',
    kind: 'anomaly',
    severity: 'warning',
    ebay: null,
    weight: 3,
    fix: 'Compare with the other SKUs of this part number, brand and condition.',
    sql: `WITH g AS (SELECT primary_part_number AS pn, lower(brand) AS b,
                            coalesce(item_condition, '') AS c,
                            percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS med,
                            min(price) AS lo, max(price) AS hi, count(*) AS n
                     FROM pim_products
                     WHERE primary_part_number IS NOT NULL AND price > 0
                     GROUP BY 1, 2, 3
                     HAVING count(*) >= 2 AND max(price) >= 2 * min(price))
          SELECT p.id, jsonb_build_object('price', p.price, 'median', round(g.med::numeric, 2),
                   'low', g.lo, 'high', g.hi, 'skus', g.n)
          FROM pim_products p
          JOIN g ON g.pn = p.primary_part_number
                AND g.b IS NOT DISTINCT FROM lower(p.brand)
                AND g.c = coalesce(p.item_condition, '')
          WHERE p.price > g.med * 1.5 OR p.price < g.med / 1.5`,
  },
  {
    code: 'bulk_price',
    label: 'Price shared by over 1% of the catalogue',
    kind: 'anomaly',
    severity: 'info',
    ebay: null,
    weight: 0,
    fix: 'Looks like a default price applied in bulk; confirm it was meant for this part.',
    sql: `WITH g AS (SELECT source, price, count(*) AS n FROM pim_products
                     WHERE price IS NOT NULL GROUP BY 1, 2
                     HAVING count(*) >= greatest(500, (SELECT count(*) FROM pim_products) / 100))
          SELECT p.id, jsonb_build_object('price', p.price, 'products', g.n)
          FROM pim_products p
          JOIN g ON g.source IS NOT DISTINCT FROM p.source AND g.price = p.price`,
  },
  {
    code: 'duplicate_part',
    label: 'Same part number, brand and condition on other SKUs',
    kind: 'anomaly',
    severity: 'info',
    ebay: null,
    weight: 0,
    fix: 'Fine for separate units. Merge into one multi-quantity listing if they are identical stock.',
    sql: `WITH g AS (SELECT primary_part_number AS pn, lower(brand) AS b,
                            coalesce(item_condition, '') AS c, count(*) AS n,
                            min(price) AS lo, max(price) AS hi
                     FROM pim_products WHERE primary_part_number IS NOT NULL
                     GROUP BY 1, 2, 3 HAVING count(*) > 1)
          SELECT p.id, jsonb_build_object('skus', g.n, 'low', g.lo, 'high', g.hi)
          FROM pim_products p
          JOIN g ON g.pn = p.primary_part_number
                AND g.b IS NOT DISTINCT FROM lower(p.brand)
                AND g.c = coalesce(p.item_condition, '')`,
  },
];

export const PIM_RULES_BY_CODE = new Map(
  PIM_RULES.map((rule) => [rule.code, rule]),
);

// ── Enrichment ────────────────────────────────────────────────────────────

export interface PimSuggestionRule {
  rule: string;
  label: string;
  /** Column name, or `specifics.<Name>` for an item specific. */
  field: string;
  /** Why the value can be trusted, shown next to the suggestion. */
  basis: string;
  /** SELECT product_id, field, current_value, suggested_value, confidence. */
  sql: string;
}

/** Columns a suggestion may write. Anything else is refused. */
export const PIM_ENRICHABLE_COLUMNS = [
  'brand',
  'mpn',
  'car_make',
  'category_id',
  'category_name',
] as const;

const hasNoSpecific = (name: string) => `NOT p.specifics ? '${name}'`;

export const PIM_SUGGESTION_RULES: PimSuggestionRule[] = [
  {
    rule: 'brand_from_specific',
    label: 'Brand from the Brand item specific',
    field: 'brand',
    basis: 'The listing already states the brand as an item specific.',
    sql: `SELECT p.id, 'brand', p.brand, p.specifics -> 'Brand' ->> 0, 0.95
          FROM pim_products p
          WHERE coalesce(btrim(p.brand), '') = '' AND p.specifics ? 'Brand'`,
  },
  {
    rule: 'brand_from_title',
    label: 'Brand from the vehicle make in the title',
    field: 'brand',
    basis:
      'The title names the make and nothing else states a brand. Right for genuine parts, wrong for aftermarket ones.',
    sql: `SELECT p.id, 'brand', p.brand, p.make, 0.6
          FROM pim_products p
          WHERE coalesce(btrim(p.brand), '') = '' AND NOT p.specifics ? 'Brand'
            AND p.make IS NOT NULL`,
  },
  {
    rule: 'brand_usual_spelling',
    label: 'Brand in its usual spelling',
    field: 'brand',
    basis: 'Most products of this brand use this spelling.',
    sql: `WITH s AS (SELECT lower(btrim(brand)) AS k, brand, count(*) AS n
                     FROM pim_products WHERE brand IS NOT NULL GROUP BY 1, 2),
               best AS (SELECT DISTINCT ON (k) k, brand FROM s ORDER BY k, n DESC, brand)
          SELECT p.id, 'brand', p.brand, best.brand, 0.9
          FROM pim_products p JOIN best ON best.k = lower(btrim(p.brand))
          WHERE p.brand <> best.brand`,
  },
  {
    rule: 'mpn_from_specific',
    label: 'Part number from the MPN item specific',
    field: 'mpn',
    basis: 'The listing already states it as Manufacturer Part Number.',
    sql: `SELECT p.id, 'mpn', p.mpn, p.specifics -> 'Manufacturer Part Number' ->> 0, 0.95
          FROM pim_products p
          WHERE coalesce(btrim(p.mpn), '') = '' AND p.specifics ? 'Manufacturer Part Number'`,
  },
  {
    rule: 'mpn_from_oem',
    label: 'Part number from the OE/OEM number',
    field: 'mpn',
    basis:
      'No manufacturer part number is recorded; the OE number identifies the part.',
    sql: `SELECT p.id, 'mpn', p.mpn, p.specifics -> 'OE/OEM Part Number' ->> 0, 0.7
          FROM pim_products p
          WHERE coalesce(btrim(p.mpn), '') = ''
            AND NOT p.specifics ? 'Manufacturer Part Number'
            AND p.specifics ? 'OE/OEM Part Number'`,
  },
  {
    rule: 'car_make_from_title',
    label: 'Vehicle make from the title',
    field: 'car_make',
    basis: 'The title names this make.',
    sql: `SELECT p.id, 'car_make', p.car_make, p.make, 0.85
          FROM pim_products p
          WHERE coalesce(btrim(p.car_make), '') = '' AND p.make IS NOT NULL`,
  },
  {
    rule: 'category_path_from_peers',
    label: 'Full category path',
    field: 'category_name',
    basis: 'Other products with the same category id carry this path.',
    sql: `WITH paths AS (SELECT category_id, category_name, count(*) AS n
                         FROM pim_products
                         WHERE category_id IS NOT NULL AND category_depth > 1
                         GROUP BY 1, 2),
               best AS (SELECT DISTINCT ON (category_id) category_id, category_name
                        FROM paths
                        ORDER BY category_id, (category_name LIKE 'eBay Motors:%') DESC, n DESC)
          SELECT p.id, 'category_name', p.category_name, best.category_name, 0.9
          FROM pim_products p JOIN best ON best.category_id = p.category_id
          WHERE p.category_depth <= 1`,
  },
  {
    rule: 'category_id_from_name',
    label: 'Category id from the category name',
    field: 'category_id',
    basis: 'Other products with exactly this category name use this id.',
    sql: `WITH ids AS (SELECT category_name, category_id, count(*) AS n
                       FROM pim_products
                       WHERE category_id IS NOT NULL AND category_name IS NOT NULL
                       GROUP BY 1, 2),
               best AS (SELECT DISTINCT ON (category_name) category_name, category_id
                        FROM ids ORDER BY category_name, n DESC)
          SELECT p.id, 'category_id', p.category_id, best.category_id, 0.85
          FROM pim_products p JOIN best ON best.category_name = p.category_name
          WHERE p.category_id IS NULL`,
  },
  {
    rule: 'specific_brand',
    label: 'Brand item specific',
    field: 'specifics.Brand',
    basis: 'Copied from the brand field. eBay requires this item specific.',
    sql: `SELECT p.id, 'specifics.Brand', NULL, p.brand, 0.95
          FROM pim_products p
          WHERE ${hasNoSpecific('Brand')} AND coalesce(btrim(p.brand), '') <> ''
            AND p.brand !~* '^(unbranded|does not apply|n/?a|unknown)$'`,
  },
  {
    rule: 'specific_mpn',
    label: 'Manufacturer Part Number item specific',
    field: 'specifics.Manufacturer Part Number',
    basis:
      'First number of the part-number field. eBay requires this item specific.',
    sql: `SELECT p.id, 'specifics.Manufacturer Part Number', NULL, n.raw, 0.9
          FROM pim_products p
          JOIN LATERAL (SELECT raw FROM pim_product_part_numbers x
                        WHERE x.product_id = p.id AND x.kind = 'mpn'
                          AND x.number = p.primary_part_number
                        LIMIT 1) n ON true
          WHERE ${hasNoSpecific('Manufacturer Part Number')}`,
  },
  {
    rule: 'specific_type',
    label: 'Type item specific from the title',
    field: 'specifics.Type',
    basis:
      'The title contains this part name, and other products use it as their Type.',
    sql: `SELECT p.id, 'specifics.Type', NULL, p.part_type, 0.7
          FROM pim_products p
          WHERE ${hasNoSpecific('Type')} AND p.part_type IS NOT NULL
            AND p.part_type_basis = 'title'`,
  },
  {
    rule: 'specific_placement',
    label: 'Placement on Vehicle from the title',
    field: 'specifics.Placement on Vehicle',
    basis: 'The title states the position.',
    sql: `SELECT p.id, 'specifics.Placement on Vehicle', NULL, p.placement, 0.7
          FROM pim_products p
          WHERE ${hasNoSpecific('Placement on Vehicle')} AND p.placement IS NOT NULL
            AND p.placement_basis = 'title'`,
  },
];

export const PIM_SUGGESTION_RULES_BY_KEY = new Map(
  PIM_SUGGESTION_RULES.map((rule) => [rule.rule, rule]),
);
