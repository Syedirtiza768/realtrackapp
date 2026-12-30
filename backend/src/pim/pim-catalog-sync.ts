import { ITEM_SPECIFICS_KEY } from '../channels/ebay/ebay-listing-aspects.util.js';
import type { PimQuery } from './pim-analysis.js';
import {
  RECORD_COLUMNS,
  toJson,
  toRecord,
  typeKey,
  writeChildRows,
} from './pim-import.js';
import {
  htmlToSegments,
  looksLikeHtml,
  normalizeProduct,
  segmentKey,
  type NormalizeContext,
  type NormalizedPimProduct,
  type RawPimProduct,
} from './pim-normalize.js';
import {
  CATALOG_ORIGIN,
  CATALOG_SYNC_SOURCE,
  UNREACHABLE_IMAGE_URL,
} from './pim-rules.js';
import { pimImageBase } from './pim-sources.js';

/**
 * Catalogue → PIM product sync.
 *
 * The PIM product master was loaded from an export file. Automotive products
 * that exist only in the Omni Core catalogue (`catalog_products`, vertical
 * null or automotive) are added to it here, and products that came from the
 * catalogue (CATALOG_ORIGIN) are rewritten when their catalogue row changed.
 * Products that came from the export file are never touched by this step;
 * the source refresh (pim-sources.ts) brings them the catalogue's photos,
 * condition, item specifics, description and fitment.
 *
 * A value marked in `enriched` (set by an applied enrichment suggestion or a
 * by-hand fix) is kept: the catalogue still carries the old one.
 *
 * Each batch runs through `inTransaction`, so a failure loses one batch, not
 * the run, and nothing holds a long transaction.
 */

export interface CatalogSyncResult {
  batchId: string;
  candidates: number;
  added: number;
  updated: number;
  skipped: number;
  seconds: number;
}

export interface CatalogSyncOptions {
  batchSize?: number;
  /** Only these catalogue products (new listings that should show at once). */
  onlyIds?: string[];
  /** Stop after this many products (for trying the sync out). */
  limit?: number;
  log?: (message: string) => void;
}

type InTransaction = <T>(fn: (query: PimQuery) => Promise<T>) => Promise<T>;

interface CatalogRow {
  id: string;
  sku: string;
  pim_sku: string | null;
  title: string;
  description: string | null;
  brand: string | null;
  mpn: string | null;
  part_type: string | null;
  placement: string | null;
  material: string | null;
  features: string | null;
  country_of_origin: string | null;
  oem_part_number: string | null;
  price: string | number | null;
  quantity: number | null;
  condition_id: string | null;
  condition_label: string | null;
  category_id: string | null;
  category_name: string | null;
  image_urls: string[] | null;
  source_file: string | null;
  /** Item specifics without a column of their own. */
  item_specifics?: Record<string, string[]> | null;
  created_at: string | Date | null;
  updated_at: string | Date | null;
}

/** Automotive catalogue rows, one per SKU (trimmed, upper-cased): the newest. */
const CATALOG_KEYS = `
  SELECT DISTINCT ON (upper(btrim(c.sku))) c.id, upper(btrim(c.sku)) AS k, c."updatedAt" AS updated_at
  FROM catalog_products c
  WHERE coalesce(c.vertical, 'automotive') = 'automotive'
    AND coalesce(btrim(c.sku), '') <> '' AND coalesce(btrim(c.title), '') <> ''
    AND ($1::uuid[] IS NULL OR c.id = ANY($1::uuid[]))
  ORDER BY upper(btrim(c.sku)), c."updatedAt" DESC NULLS LAST, c.id`;

/**
 * Catalogue rows to write: SKUs PIM does not have, and catalogue-origin PIM
 * products whose catalogue row changed after PIM last took it. PIM SKUs that
 * differ only by case or spaces count as the same SKU.
 */
const CANDIDATES_SQL = `
  WITH c AS (${CATALOG_KEYS}),
  p AS (
    SELECT DISTINCT ON (upper(btrim(sku))) id, sku, upper(btrim(sku)) AS k, source,
           source_updated_at, imported_at
    FROM pim_products
    ORDER BY upper(btrim(sku)), id)
  SELECT c.id::text AS id, (p.id IS NULL) AS is_new, p.sku AS pim_sku
  FROM c LEFT JOIN p ON p.k = c.k
  WHERE p.id IS NULL
     OR (${CATALOG_ORIGIN('p')}
         -- PIM keeps the time to the millisecond (it passes through a JS Date).
         AND date_trunc('milliseconds', c.updated_at) > coalesce(p.source_updated_at, p.imported_at))
  ORDER BY c.k`;

/**
 * The catalogue rows of one batch. The PIM spelling of each SKU comes from the
 * candidate query (a hash join): looking it up here per row by upper(sku),
 * which has no index, cost a full PIM scan per row (77 s a batch on production).
 */
const ROWS_SQL = `
  SELECT c.id::text AS id, btrim(c.sku) AS sku, NULL::text AS pim_sku, c.title, c.description, c.brand, c.mpn,
         c.part_type, c.placement, c.material, c.features, c.country_of_origin, c.oem_part_number,
         c.price, c.quantity, c.condition_id, c.condition_label, c.category_id, c.category_name,
         c.image_urls, c.source_file, c.vertical_attributes -> '${ITEM_SPECIFICS_KEY}' AS item_specifics,
         c."createdAt" AS created_at, c."updatedAt" AS updated_at
  FROM catalog_products c
  WHERE c.id = ANY($1::uuid[])`;

/**
 * Columns an enrichment may have set, by the `enriched` key that marks them.
 * On update a marked column keeps the PIM value.
 */
const ENRICHED_KEY: Record<string, string> = {
  title: 'title',
  brand: 'brand',
  mpn: 'mpn',
  car_make: 'car_make',
  category_id: 'category_id',
  category_name: 'category_name',
  category_leaf: 'category_name',
  category_root: 'category_name',
  category_depth: 'category_name',
  images: 'images',
  image_count: 'images',
  image_hosts: 'images',
  item_condition: 'item_condition',
  condition_basis: 'item_condition',
  description_text: 'description_text',
  description_len: 'description_text',
  description_unique_len: 'description_text',
  make: 'make',
};

/** Columns the catalogue may leave empty while PIM has a value: keep PIM's. */
const KEPT_WHEN_EMPTY = new Set([
  'brand',
  'mpn',
  'car_make',
  'category_id',
  'category_name',
]);

const WRITTEN = [
  'title',
  'brand',
  'mpn',
  'car_make',
  'category_id',
  'category_name',
  'category_leaf',
  'category_root',
  'category_depth',
  'price',
  'currency',
  'quantity',
  'images',
  'image_count',
  'image_hosts',
  'source',
  'source_created_at',
  'source_updated_at',
  'description_text',
  'description_kind',
  'description_template',
  'description_len',
  'description_unique_len',
  'description_flags',
  'part_type',
  'part_type_basis',
  'placement',
  'placement_basis',
  'country_of_origin',
  'item_condition',
  'condition_basis',
  'make',
  'year_from',
  'year_to',
  'vin',
  'donor_id',
  'locale',
  'part_numbers',
  'primary_part_number',
  'stock_source',
];

const assignment = (column: string) => {
  // The feed a product came from (catalog-db-…, catalog-sync) stays as it was.
  if (column === 'source') return `source = pim_products.source`;
  // The stock bucket is the owner's call: set once, never replaced.
  if (column === 'stock_source')
    return `stock_source = coalesce(pim_products.stock_source, EXCLUDED.stock_source)`;
  const value = KEPT_WHEN_EMPTY.has(column)
    ? `coalesce(EXCLUDED.${column}, pim_products.${column})`
    : `EXCLUDED.${column}`;
  const key = ENRICHED_KEY[column];
  return key
    ? `${column} = CASE WHEN pim_products.enriched ? '${key}' THEN pim_products.${column} ELSE ${value} END`
    : `${column} = ${value}`;
};

const UPSERT_SQL = `
  WITH data AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb)
      AS x(${RECORD_COLUMNS}, stock_source text))
  INSERT INTO pim_products (
    sku, title, brand, mpn, car_make, category_id, category_name, category_leaf,
    category_root, category_depth, price, currency, quantity, images, image_count,
    image_hosts, specifics, specifics_count, source, enrichment_source,
    source_created_at, source_updated_at, description_text, description_kind,
    description_template, description_len, description_unique_len, description_flags,
    part_type, part_type_basis, placement, placement_basis, country_of_origin,
    item_condition, condition_basis, make, year_from, year_to, vin, donor_id, locale,
    part_numbers, primary_part_number, stock_source, batch_id, imported_at, updated_at)
  SELECT d.sku, d.title, d.brand, d.mpn, d.car_make, d.category_id, d.category_name,
    d.category_leaf, d.category_root, d.category_depth, d.price, d.currency, d.quantity,
    d.images, jsonb_array_length(d.images),
    ARRAY(SELECT jsonb_array_elements_text(d.image_hosts)),
    d.specifics, (SELECT count(*) FROM jsonb_object_keys(d.specifics)),
    d.source, d.enrichment_source, d.source_created_at, d.source_updated_at,
    d.description_text, d.description_kind, d.description_template, d.description_len,
    d.description_unique_len, ARRAY(SELECT jsonb_array_elements_text(d.description_flags)),
    d.part_type, d.part_type_basis, d.placement, d.placement_basis, d.country_of_origin,
    d.item_condition, d.condition_basis, d.make, d.year_from, d.year_to, d.vin,
    d.donor_id, d.locale, ARRAY(SELECT jsonb_array_elements_text(d.part_numbers)),
    d.primary_part_number, d.stock_source, $2::uuid, now(), now()
  FROM data d
  ON CONFLICT (sku) DO UPDATE SET
    ${WRITTEN.map(assignment).join(',\n    ')},
    specifics = (
      SELECT coalesce(jsonb_object_agg(substr(k, 11), pim_products.specifics -> substr(k, 11)), '{}'::jsonb)
      FROM jsonb_object_keys(pim_products.enriched) k
      WHERE k LIKE 'specifics.%' AND pim_products.specifics ? substr(k, 11)
    ) || EXCLUDED.specifics,
    specifics_count = EXCLUDED.specifics_count,
    batch_id = EXCLUDED.batch_id, updated_at = now()
  WHERE ${CATALOG_ORIGIN('pim_products')}
  RETURNING id, sku`;

/** The catalogue's condition (label or eBay condition id) as PIM stores it. */
export function catalogCondition(
  label: string | null,
  conditionId: string | null,
): 'new' | 'used' | 'remanufactured' | null {
  const value = (label?.trim() || conditionId?.trim() || '').toLowerCase();
  if (!value) return null;
  if (
    /^(2000|2010|2020|2030|2500)\b|reman|recondition|refurbish|rebuilt/.test(
      value,
    )
  )
    return 'remanufactured';
  if (
    /^(1000|1500|1750)\b|^(brand )?new\b|new aftermarket|new other|new with/.test(
      value,
    )
  )
    return 'new';
  if (/^(2750|3000|4000|5000|6000)\b|used|pre-owned|second/.test(value))
    return 'used';
  return null;
}

/**
 * The Source picker's business bucket, by the rule used to fill
 * pim_products.stock_source on 2026-12-14 (docs/product/pim.md): FEBEST and
 * the superior_600 batch → New vendor; NAPA and new → AKAA Own Stock; used →
 * Blackline Owned Used; other new → New vendor; anything else not assigned.
 * (`catalog_products.pim_stock_source` uses other codes and is empty.)
 */
export function stockSourceFor(
  brand: string | null,
  condition: string | null,
  sourceFile: string | null,
): string | null {
  if (/febest/i.test(brand ?? '') || /superior_600/i.test(sourceFile ?? ''))
    return 'New vendor';
  if (condition === 'new')
    return /^\s*napa\b/i.test(brand ?? '') ? 'AKAA Own Stock' : 'New vendor';
  if (condition === 'used') return 'Blackline Owned Used';
  return null;
}

const SPECIFIC_COLUMNS: Array<[keyof CatalogRow, string]> = [
  ['brand', 'Brand'],
  ['mpn', 'Manufacturer Part Number'],
  ['part_type', 'Type'],
  ['placement', 'Placement on Vehicle'],
  ['material', 'Material'],
  ['features', 'Features'],
  ['country_of_origin', 'Country of Origin'],
  ['oem_part_number', 'OE/OEM Part Number'],
];

const iso = (v: string | Date | null) =>
  v instanceof Date ? v.toISOString() : v;

/** A catalogue row in the shape of one line of the PIM export. */
export function catalogToRaw(
  row: CatalogRow,
  categoryPaths: Map<string, string>,
  imageBase: string,
): RawPimProduct {
  const unreachable = new RegExp(UNREACHABLE_IMAGE_URL, 'i');
  const images = (row.image_urls ?? [])
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter((u) => /^https?:\/\//i.test(u))
    .map((u) => u.replace(unreachable, imageBase))
    .slice(0, 24);
  const categoryId = row.category_id?.trim() || null;
  return {
    sku: row.pim_sku ?? row.sku,
    title: row.title,
    description: row.description ?? '',
    brand: row.brand,
    mpn: row.mpn,
    category_id: categoryId,
    category_name:
      (categoryId && categoryPaths.get(categoryId)) || row.category_name,
    price: row.price === null ? null : Number(row.price),
    currency: 'USD',
    quantity: row.quantity ?? 0,
    images,
    item_specifics: [
      ...SPECIFIC_COLUMNS.flatMap(([column, name]) => {
        const value = row[column];
        return typeof value === 'string' && value.trim()
          ? [{ Name: name, Value: value.trim() }]
          : [];
      }),
      // The columns, which people edit, win.
      ...Object.entries(row.item_specifics ?? {})
        .filter(([name]) => !SPECIFIC_COLUMNS.some(([column, n]) => n === name && row[column]))
        .map(([Name, Value]) => ({ Name, Value })),
    ],
    source: CATALOG_SYNC_SOURCE,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

/**
 * Template text and part-type vocabulary for normalizing catalogue products:
 * description segments that repeat across a sample of catalogue descriptions,
 * and the part types PIM already uses (at least 5 products).
 */
export async function learnCatalogContext(
  query: PimQuery,
): Promise<NormalizeContext> {
  const partTypes = new Map<string, string>();
  const types = await query(
    `SELECT min(part_type) AS spelling FROM pim_products
      WHERE part_type IS NOT NULL GROUP BY lower(part_type) HAVING count(*) >= 5`,
  );
  for (const t of types) {
    const spelling = typeof t.spelling === 'string' ? t.spelling : '';
    const key = typeKey(spelling);
    if (key.length >= 4 && key.length <= 40) partTypes.set(key, spelling);
  }

  const sample = await query(
    `SELECT description FROM catalog_products TABLESAMPLE SYSTEM (10)
      WHERE coalesce(vertical, 'automotive') = 'automotive' AND coalesce(description, '') <> ''
      LIMIT 4000`,
  );
  const segmentCounts = new Map<string, number>();
  const plainCounts = new Map<string, number>();
  let html = 0;
  for (const r of sample) {
    const d = typeof r.description === 'string' ? r.description.trim() : '';
    if (!d) continue;
    if (looksLikeHtml(d)) {
      html++;
      for (const key of new Set(htmlToSegments(d).map(segmentKey)))
        segmentCounts.set(key, (segmentCounts.get(key) ?? 0) + 1);
    } else {
      const key = segmentKey(d.replace(/\s+/g, ' '));
      plainCounts.set(key, (plainCounts.get(key) ?? 0) + 1);
    }
  }
  // The same thresholds as the file import (learnContext).
  const htmlThreshold = Math.max(8, Math.min(25, Math.ceil(html * 0.001)));
  const boilerplate = new Set<string>();
  for (const [key, n] of segmentCounts)
    if (n >= htmlThreshold) boilerplate.add(key);
  for (const [key, n] of plainCounts) if (n >= 10) boilerplate.add(key);
  return { boilerplate, partTypes };
}

/** eBay Motors category path per category id, as the PIM products use it. */
async function categoryPathsOf(query: PimQuery): Promise<Map<string, string>> {
  const rows = await query(
    `SELECT DISTINCT ON (category_id) category_id, category_name
       FROM (SELECT category_id, category_name, count(*) AS n FROM pim_products
              WHERE category_id IS NOT NULL AND category_name LIKE 'eBay Motors:%'
              GROUP BY 1, 2) t
      ORDER BY category_id, n DESC`,
  );
  return new Map(
    rows.map((r) => [String(r.category_id), String(r.category_name)]),
  );
}

/** Normalize one catalogue row; the catalogue's own condition wins over the title's. */
export function normalizeCatalogRow(
  row: CatalogRow,
  ctx: NormalizeContext,
  categoryPaths: Map<string, string>,
  imageBase: string,
): NormalizedPimProduct | null {
  const product = normalizeProduct(
    catalogToRaw(row, categoryPaths, imageBase),
    ctx,
  );
  if (!product || !product.title) return null;
  const condition = catalogCondition(row.condition_label, row.condition_id);
  if (condition) {
    product.itemCondition = condition;
    product.conditionBasis = 'catalog';
  }
  return product;
}

export async function syncCatalogToPim(
  query: PimQuery,
  inTransaction: InTransaction,
  options: CatalogSyncOptions = {},
): Promise<CatalogSyncResult> {
  const started = Date.now();
  const log = options.log ?? (() => undefined);
  const batchSize = options.batchSize ?? 300;

  const [batchRow] = await query(
    `INSERT INTO pim_import_batches (file_name, file_size, status)
     VALUES ($1, 0, 'running') RETURNING id`,
    [`${CATALOG_SYNC_SOURCE}-${new Date().toISOString().slice(0, 10)}`],
  );
  const batchId = String(batchRow?.id);

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let candidates = 0;
  try {
    const todo = await inTransaction((q) =>
      q(CANDIDATES_SQL, [options.onlyIds ?? null]),
    );
    const ids = todo.slice(0, options.limit ?? todo.length).map((r) => ({
      id: String(r.id),
      isNew: r.is_new === true,
      pimSku: typeof r.pim_sku === 'string' ? r.pim_sku : null,
    }));
    candidates = ids.length;
    log(
      `catalogue sync: ${ids.filter((i) => i.isNew).length} new SKUs, ${ids.filter((i) => !i.isNew).length} changed catalogue products`,
    );
    if (ids.length > 0) {
      const ctx = await inTransaction((q) => learnCatalogContext(q));
      const categoryPaths = await inTransaction((q) => categoryPathsOf(q));
      const imageBase = pimImageBase();
      for (let i = 0; i < ids.length; i += batchSize) {
        const slice = ids.slice(i, i + batchSize);
        const isNew = new Set(slice.filter((x) => x.isNew).map((x) => x.id));
        await inTransaction(async (q) => {
          const pimSku = new Map(slice.map((x) => [x.id, x.pimSku]));
          const rows = (
            (await q(ROWS_SQL, [
              slice.map((x) => x.id),
            ])) as unknown as CatalogRow[]
          ).map((r) => ({ ...r, pim_sku: pimSku.get(r.id) ?? null }));
          const products: NormalizedPimProduct[] = [];
          const records: Array<Record<string, unknown>> = [];
          const seen = new Set<string>();
          for (const row of rows) {
            const product = normalizeCatalogRow(
              row,
              ctx,
              categoryPaths,
              imageBase,
            );
            if (!product || seen.has(product.sku)) {
              skipped++;
              continue;
            }
            seen.add(product.sku);
            products.push(product);
            records.push({
              ...toRecord(product),
              stock_source: stockSourceFor(
                product.brand,
                product.itemCondition,
                row.source_file,
              ),
            });
          }
          if (!records.length) return;
          const written = await q(UPSERT_SQL, [toJson(records), batchId]);
          const writtenSkus = new Set(written.map((w) => String(w.sku)));
          await writeChildRows(
            q,
            written.map((w) => String(w.id)),
            products.filter((p) => writtenSkus.has(p.sku)),
          );
          for (const row of rows) {
            const sku = row.pim_sku ?? row.sku;
            if (!writtenSkus.has(sku)) continue;
            if (isNew.has(row.id)) added++;
            else updated++;
          }
          skipped += records.length - written.length;
        });
      }
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    await query(
      `UPDATE pim_import_batches SET status = 'completed', finished_at = now(),
         rows_read = $2, rows_upserted = $3, rows_skipped = $4,
         stats = $5::jsonb WHERE id = $1`,
      [
        batchId,
        candidates,
        added + updated,
        skipped,
        JSON.stringify({ added, updated }),
      ],
    );
    log(
      `catalogue sync: ${added} added, ${updated} updated, ${skipped} skipped in ${seconds} s`,
    );
    return { batchId, candidates, added, updated, skipped, seconds };
  } catch (error) {
    await query(
      `UPDATE pim_import_batches SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
      [batchId, String((error as Error).message ?? error).slice(0, 2000)],
    ).catch(() => undefined);
    throw error;
  }
}
