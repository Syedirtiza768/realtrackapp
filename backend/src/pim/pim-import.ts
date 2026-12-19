import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import * as zlib from 'zlib';
import { runPimAnalysis, type PimQuery } from './pim-analysis.js';
import { CATALOG_ORIGIN } from './pim-rules.js';
import { refreshPimSourcesInChunks } from './pim-sources.js';
import {
  canonicalSpecificName,
  htmlToSegments,
  isVehicleMake,
  looksLikeHtml,
  normalizeProduct,
  parseExportLine,
  segmentKey,
  type NormalizeContext,
  type NormalizedPimProduct,
  type RawPimProduct,
} from './pim-normalize.js';

/**
 * Streaming import of a PIM export (`pim_products.json`, a JSON array with one
 * product per line, 2.8 GB in December 2026).
 *
 * The file is read twice, one line at a time, so memory stays flat whatever
 * its size:
 *   pass 1 learns which description text is store template (it repeats across
 *          products) and which part-type names the catalogue uses;
 *   pass 2 normalizes each product and upserts it by SKU in batches.
 * Then the analysis runs once. Re-importing the same or a newer export is
 * safe: rows are matched by SKU, and a value filled in by an applied
 * enrichment suggestion is not overwritten by an empty one.
 */

export interface PimImportOptions {
  /**
   * Delete products that are not in this file. Default: keep them. Products
   * that came from the Omni Core catalogue (see CATALOG_ORIGIN) are always kept.
   */
  prune?: boolean;
  skipAnalysis?: boolean;
  batchSize?: number;
  /** Stop after this many products (for trying the import out). */
  limit?: number;
}

export interface PimImportResult {
  batchId: string;
  rowsRead: number;
  rowsUpserted: number;
  rowsSkipped: number;
  rowsNotInFile: number;
  rowsRemoved: number;
  boilerplateSegments: number;
  partTypes: number;
  seconds: number;
}

type Log = (message: string) => void;

const memoryMb = () => Math.round(process.memoryUsage().rss / 1e6);

/**
 * Lines of the export. A `.gz` file is unpacked on the fly, so the server
 * never needs the 2.8 GB of plain JSON on disk (gzip brings it to a fraction).
 */
async function* exportLines(file: string): AsyncGenerator<string> {
  const raw = fs.createReadStream(file, { highWaterMark: 1 << 20 });
  const input = file.toLowerCase().endsWith('.gz')
    ? raw.pipe(zlib.createGunzip())
    : raw;
  input.setEncoding('utf8');
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

/** Words that are a Type value somewhere but say nothing when found in a title. */
const TYPE_STOPWORDS = new Set([
  'oem',
  'genuine',
  'used',
  'new',
  'left',
  'right',
  'front',
  'rear',
  'upper',
  'lower',
  'set',
  'kit',
  'assembly',
  'unit',
  'part',
  'parts',
  'original',
  'other',
  'standard',
  'replacement',
  'aftermarket',
  'direct replacement',
  'direct fit',
  'universal',
]);

export const typeKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9/&' -]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');

/** Pass 1: template text and the part-type vocabulary. */
export async function learnContext(
  file: string,
  log: Log,
  limit?: number,
): Promise<NormalizeContext & { products: number }> {
  const segmentCounts = new Map<string, number>();
  const plainCounts = new Map<string, number>();
  const typeCounts = new Map<string, { n: number; spelling: string }>();
  let products = 0;
  let sampledHtml = 0;

  for await (const line of exportLines(file)) {
    let raw: RawPimProduct | null;
    try {
      raw = parseExportLine(line);
    } catch {
      continue;
    }
    if (!raw) continue;
    products++;
    if (limit && products > limit) break;

    const specifics = Array.isArray(raw.item_specifics)
      ? raw.item_specifics
      : [];
    for (const item of specifics) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const named = typeof (o.Name ?? o.name) === 'string';
      const entries: Array<[string, unknown]> = named
        ? [[String(o.Name ?? o.name), o.Value ?? o.value]]
        : Object.entries(o);
      for (const [name, value] of entries) {
        if (canonicalSpecificName(name) !== 'Type') continue;
        for (const v of Array.isArray(value) ? value : [value]) {
          if (typeof v !== 'string') continue;
          const key = typeKey(v);
          if (key.length < 4 || key.length > 40 || key.split(' ').length > 5)
            continue;
          if (TYPE_STOPWORDS.has(key) || isVehicleMake(key)) continue;
          const entry = typeCounts.get(key);
          if (entry) entry.n++;
          else
            typeCounts.set(key, {
              n: 1,
              spelling: v.replace(/\s+/g, ' ').trim(),
            });
        }
      }
    }

    const description =
      typeof raw.description === 'string' ? raw.description.trim() : '';
    if (!description) continue;
    if (looksLikeHtml(description)) {
      // One document in three is enough to see what repeats, and keeps this
      // pass fast: the HTML is 2.5 GB.
      if (products % 3 !== 0) continue;
      sampledHtml++;
      for (const key of new Set(htmlToSegments(description).map(segmentKey))) {
        segmentCounts.set(key, (segmentCounts.get(key) ?? 0) + 1);
      }
      if (segmentCounts.size > 1_500_000) {
        for (const [key, n] of segmentCounts)
          if (n <= 1) segmentCounts.delete(key);
      }
    } else {
      const key = segmentKey(description.replace(/\s+/g, ' '));
      plainCounts.set(key, (plainCounts.get(key) ?? 0) + 1);
    }
    if (products % 20000 === 0)
      log(`pass 1: ${products} products read (${memoryMb()} MB in use)`);
  }

  // Template text shows up in dozens of sampled documents; text about one
  // part shows up in one, or in the few SKUs of the same part.
  const htmlThreshold = Math.max(
    8,
    Math.min(25, Math.ceil(sampledHtml * 0.001)),
  );
  const boilerplate = new Set<string>();
  for (const [key, n] of segmentCounts)
    if (n >= htmlThreshold) boilerplate.add(key);
  for (const [key, n] of plainCounts) if (n >= 10) boilerplate.add(key);

  const partTypes = new Map<string, string>();
  for (const [key, { n, spelling }] of typeCounts)
    if (n >= 5) partTypes.set(key, spelling);

  log(
    `pass 1 done: ${products} products, ${boilerplate.size} template text segments, ${partTypes.size} part types`,
  );
  return { boilerplate, partTypes, products };
}

export const RECORD_COLUMNS = `
  sku text, title text, brand text, mpn text, car_make text,
  category_id text, category_name text, category_leaf text, category_root text,
  category_depth int, price numeric, currency text, quantity int,
  images jsonb, image_hosts jsonb, specifics jsonb,
  source text, enrichment_source text,
  source_created_at timestamptz, source_updated_at timestamptz,
  description_text text, description_kind text, description_template text,
  description_len int, description_unique_len int, description_flags jsonb,
  part_type text, part_type_basis text, placement text, placement_basis text,
  country_of_origin text, item_condition text, condition_basis text,
  make text, year_from int, year_to int, vin text, donor_id text, locale text,
  part_numbers jsonb, primary_part_number text`;

/** Columns replaced by the file on every import. */
const REPLACED = [
  'title',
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
  'enrichment_source',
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
];
/**
 * Columns an enrichment suggestion may have replaced, by the enriched key that
 * marks it. On re-import the enriched value stays: the file still carries the
 * old one.
 */
const ENRICHED_GROUPS: Record<string, string[]> = {
  images: ['images', 'image_count', 'image_hosts'],
  item_condition: ['item_condition', 'condition_basis'],
  description_text: [
    'description_text',
    'description_unique_len',
    'description_len',
  ],
  category_name: ['category_leaf', 'category_root', 'category_depth'],
  title: ['title'],
};
const keepEnriched = (column: string) => {
  const key = Object.keys(ENRICHED_GROUPS).find((k) =>
    ENRICHED_GROUPS[k].includes(column),
  );
  return key
    ? `CASE WHEN pim_products.enriched ? '${key}' THEN pim_products.${column} ELSE EXCLUDED.${column} END`
    : `EXCLUDED.${column}`;
};

/** Columns an applied suggestion may have filled: an empty file value keeps them. */
const KEPT_WHEN_EMPTY = [
  'brand',
  'mpn',
  'car_make',
  'category_id',
  'category_name',
];

const UPSERT_SQL = `
  WITH data AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(${RECORD_COLUMNS}))
  INSERT INTO pim_products (
    sku, title, brand, mpn, car_make, category_id, category_name, category_leaf,
    category_root, category_depth, price, currency, quantity, images, image_count,
    image_hosts, specifics, specifics_count, source, enrichment_source,
    source_created_at, source_updated_at, description_text, description_kind,
    description_template, description_len, description_unique_len, description_flags,
    part_type, part_type_basis, placement, placement_basis, country_of_origin,
    item_condition, condition_basis, make, year_from, year_to, vin, donor_id, locale,
    part_numbers, primary_part_number, batch_id, imported_at, updated_at)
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
    d.primary_part_number, $2::uuid, now(), now()
  FROM data d
  ON CONFLICT (sku) DO UPDATE SET
    ${REPLACED.map((c) => `${c} = ${keepEnriched(c)}`).join(', ')},
    ${KEPT_WHEN_EMPTY.map((c) => `${c} = coalesce(EXCLUDED.${c}, pim_products.${c})`).join(', ')},
    specifics = (
      SELECT coalesce(jsonb_object_agg(substr(k, 11), pim_products.specifics -> substr(k, 11)), '{}'::jsonb)
      FROM jsonb_object_keys(pim_products.enriched) k
      WHERE k LIKE 'specifics.%' AND pim_products.specifics ? substr(k, 11)
    ) || EXCLUDED.specifics,
    specifics_count = EXCLUDED.specifics_count,
    batch_id = EXCLUDED.batch_id, updated_at = now()
  RETURNING id`;

export function toRecord(p: NormalizedPimProduct) {
  return {
    sku: p.sku,
    title: p.title,
    brand: p.brand,
    mpn: p.mpn,
    car_make: p.carMake,
    category_id: p.categoryId?.slice(0, 20) ?? null,
    category_name: p.categoryName,
    category_leaf: p.categoryLeaf,
    category_root: p.categoryRoot,
    category_depth: p.categoryDepth,
    price: p.price,
    currency: p.currency,
    quantity: p.quantity,
    images: p.images,
    image_hosts: p.imageHosts,
    specifics: p.specifics,
    source: p.source?.slice(0, 32) ?? null,
    enrichment_source: p.enrichmentSource?.slice(0, 64) ?? null,
    source_created_at: p.sourceCreatedAt,
    source_updated_at: p.sourceUpdatedAt,
    description_text: p.descriptionText || null,
    description_kind: p.descriptionKind,
    description_template: p.descriptionTemplate,
    description_len: p.descriptionLen,
    description_unique_len: p.descriptionUniqueLen,
    description_flags: p.descriptionFlags,
    part_type: p.partType,
    part_type_basis: p.partTypeBasis,
    placement: p.placement,
    placement_basis: p.placementBasis,
    country_of_origin: p.countryOfOrigin,
    item_condition: p.itemCondition,
    condition_basis: p.conditionBasis,
    make: p.make,
    year_from: p.yearFrom,
    year_to: p.yearTo,
    vin: p.vin,
    donor_id: p.donorId,
    locale: p.locale,
    part_numbers: [...new Set(p.partNumbers.map((n) => n.number))],
    primary_part_number: p.primaryPartNumber,
  };
}

const asText = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : '';

/** PostgreSQL jsonb cannot hold U+0000; a few scraped values contain it. */
export const toJson = (value: unknown) =>
  JSON.stringify(value).replace(/\\u0000/g, '');

async function writeBatch(
  query: PimQuery,
  batchId: string,
  products: NormalizedPimProduct[],
): Promise<number> {
  const rows = await query(UPSERT_SQL, [
    toJson(products.map(toRecord)),
    batchId,
  ]);
  const ids = rows.map((r) => asText(r.id));
  await writeChildRows(query, ids, products);
  return ids.length;
}

/**
 * Part-number and item-specific rows of products just written (`ids` are
 * their pim_products ids). Shared by the file import and the catalogue sync.
 */
export async function writeChildRows(
  query: PimQuery,
  ids: string[],
  products: NormalizedPimProduct[],
): Promise<void> {
  if (ids.length === 0) return;
  const numbers = products.flatMap((p) =>
    p.partNumbers.map((n) => ({
      sku: p.sku,
      number: n.number,
      kind: n.kind,
      raw: n.raw,
    })),
  );
  const rawNames = products.flatMap((p) =>
    Object.entries(p.rawSpecificNames).map(([name, raw_name]) => ({
      sku: p.sku,
      name,
      raw_name,
    })),
  );
  await query(
    `DELETE FROM pim_product_part_numbers WHERE product_id = ANY($1::bigint[])`,
    [ids],
  );
  await query(
    `INSERT INTO pim_product_part_numbers (product_id, number, kind, raw)
     SELECT p.id, x.number, x.kind, x.raw
     FROM jsonb_to_recordset($1::jsonb) AS x(sku text, number text, kind text, raw text)
     JOIN pim_products p ON p.sku = x.sku
     ON CONFLICT DO NOTHING`,
    [toJson(numbers)],
  );
  await query(
    `DELETE FROM pim_product_specifics WHERE product_id = ANY($1::bigint[])`,
    [ids],
  );
  // Rows come from the stored specifics, so values kept from applied
  // suggestions are included.
  await query(
    `INSERT INTO pim_product_specifics (product_id, name, value, raw_name)
     SELECT p.id, e.key, left(v.value, 500), r.raw_name
     FROM pim_products p
     CROSS JOIN LATERAL jsonb_each(p.specifics) e
     CROSS JOIN LATERAL jsonb_array_elements_text(e.value) AS v(value)
     LEFT JOIN jsonb_to_recordset($2::jsonb) AS r(sku text, name text, raw_name text)
       ON r.sku = p.sku AND r.name = e.key
     WHERE p.id = ANY($1::bigint[])
     ON CONFLICT DO NOTHING`,
    [ids, toJson(rawNames)],
  );
  await query(
    `UPDATE pim_products SET specifics_count = (SELECT count(*) FROM jsonb_object_keys(specifics))
     WHERE id = ANY($1::bigint[]) AND enriched <> '{}'::jsonb`,
    [ids],
  );
}

/**
 * Transactions on one database session (the import script's query runner,
 * which talks to Postgres directly): BEGIN … COMMIT around fn, with the
 * temporary-file cap of the app's runs.
 */
export function sessionTransaction(query: PimQuery) {
  return async <T>(fn: (q: PimQuery) => Promise<T>): Promise<T> => {
    await query('BEGIN');
    try {
      await query(`SET LOCAL temp_file_limit = '5GB'`);
      const result = await fn(query);
      await query('COMMIT');
      return result;
    } catch (error) {
      await query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  };
}

export async function importPimFile(
  query: PimQuery,
  file: string,
  options: PimImportOptions = {},
  log: Log = () => undefined,
): Promise<PimImportResult> {
  const started = Date.now();
  const stat = fs.statSync(file);
  const [batchRow] = await query(
    `INSERT INTO pim_import_batches (file_name, file_size, status)
     VALUES ($1, $2, 'running') RETURNING id`,
    [path.basename(file), stat.size],
  );
  const batchId = asText(batchRow?.id);

  let rowsRead = 0;
  let rowsUpserted = 0;
  let rowsSkipped = 0;
  try {
    const context = await learnContext(file, log, options.limit);
    const batchSize = options.batchSize ?? 300;
    let batch: NormalizedPimProduct[] = [];
    const seen = new Set<string>();
    const flush = async () => {
      if (batch.length === 0) return;
      rowsUpserted += await writeBatch(query, batchId, batch);
      batch = [];
    };

    for await (const line of exportLines(file)) {
      let raw: RawPimProduct | null;
      try {
        raw = parseExportLine(line);
      } catch {
        rowsSkipped++;
        continue;
      }
      if (!raw) continue;
      rowsRead++;
      if (options.limit && rowsRead > options.limit) {
        rowsRead--;
        break;
      }
      const product = normalizeProduct(raw, context);
      // One INSERT cannot touch the same SKU twice, so a repeat is skipped.
      if (!product || !product.title || seen.has(product.sku)) {
        rowsSkipped++;
        continue;
      }
      seen.add(product.sku);
      batch.push(product);
      if (batch.length >= batchSize) await flush();
      if (rowsRead % 10000 === 0)
        log(`pass 2: ${rowsRead} products written (${memoryMb()} MB in use)`);
    }
    await flush();

    const [missingRow] = await query(
      `SELECT count(*)::int AS n FROM pim_products
        WHERE batch_id IS DISTINCT FROM $1::uuid AND NOT ${CATALOG_ORIGIN('pim_products')}`,
      [batchId],
    );
    const rowsNotInFile = Number(missingRow?.n ?? 0);
    let rowsRemoved = 0;
    if (options.prune && !options.limit && rowsNotInFile > 0) {
      await query(
        // Products the catalogue sync added are not in the file and are kept.
        `DELETE FROM pim_products
          WHERE batch_id IS DISTINCT FROM $1::uuid AND NOT ${CATALOG_ORIGIN('pim_products')}`,
        [batchId],
      );
      rowsRemoved = rowsNotInFile;
    }

    await query(`ANALYZE pim_products`);
    await query(`ANALYZE pim_product_part_numbers`);
    await query(`ANALYZE pim_product_specifics`);

    if (!options.skipAnalysis) {
      log('running analysis');
      const [runRow] = await query(
        `INSERT INTO pim_analysis_runs (status, trigger) VALUES ('running', 'import') RETURNING id`,
      );
      const runId = asText(runRow?.id);
      try {
        // Sources in slices, one transaction each, so the rebuild needs
        // little disk (the whole-table rebuild ran out of space in Dec 2026).
        const sources = await refreshPimSourcesInChunks(
          sessionTransaction(query),
          { log },
        );
        const result = await runPimAnalysis(query, {
          refreshSources: false,
          log,
        });
        result.sources = sources;
        await query(
          `UPDATE pim_analysis_runs SET status = 'completed', finished_at = now(),
             product_count = $2, issue_count = $3, suggestion_count = $4, summary = $5::jsonb
           WHERE id = $1`,
          [
            runId,
            result.productCount,
            result.issueCount,
            result.suggestionCount,
            toJson(result.summary),
          ],
        );
        log(
          `analysis done: ${result.issueCount} findings, ${result.suggestionCount} suggestions`,
        );
      } catch (error) {
        await query(
          `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
          [runId, String((error as Error).message ?? error).slice(0, 2000)],
        );
        throw error;
      }
    }

    const result: PimImportResult = {
      batchId,
      rowsRead,
      rowsUpserted,
      rowsSkipped,
      rowsNotInFile,
      rowsRemoved,
      boilerplateSegments: context.boilerplate.size,
      partTypes: context.partTypes.size,
      seconds: Math.round((Date.now() - started) / 1000),
    };
    await query(
      `UPDATE pim_import_batches SET status = 'completed', finished_at = now(),
         rows_read = $2, rows_upserted = $3, rows_skipped = $4, rows_removed = $5, stats = $6::jsonb
       WHERE id = $1`,
      [
        batchId,
        rowsRead,
        rowsUpserted,
        rowsSkipped,
        rowsRemoved,
        toJson(result),
      ],
    );
    return result;
  } catch (error) {
    await query(
      `UPDATE pim_import_batches SET status = 'failed', finished_at = now(),
         rows_read = $2, rows_upserted = $3, rows_skipped = $4, error = $5
       WHERE id = $1`,
      [
        batchId,
        rowsRead,
        rowsUpserted,
        rowsSkipped,
        String((error as Error).message ?? error).slice(0, 2000),
      ],
    );
    throw error;
  }
}
