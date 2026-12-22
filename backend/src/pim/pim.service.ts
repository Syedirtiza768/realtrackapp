import { EbayMvlService } from '../fitment/ebay-mvl.service.js';
import { checkAgainstVehicleList } from '../fitment/listing-fitment.js';
import { Optional,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { statfsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import {
  syncCatalogToPim,
  type CatalogSyncResult,
} from './pim-catalog-sync.js';
import {
  refreshPimSourcesInChunks,
  type PimSourceStats,
} from './pim-sources.js';
import {
  readPimSummary,
  runPimAnalysis,
  withRefreshStats,
  type PimQuery,
  type PimRow,
} from './pim-analysis.js';
import { applyPimSuggestions } from './pim-apply.js';
import { normalizePartNumber } from './pim-normalize.js';
import {
  CATALOG_SYNC_SOURCE,
  PIM_RULES,
  PIM_RULES_BY_CODE,
  PIM_SUGGESTION_RULES,
  PIM_SUGGESTION_RULES_BY_KEY,
} from './pim-rules.js';
import type {
  PimAggregateDto,
  PimEbayExportDto,
  PimFilterDto,
  PimSearchDto,
  PimSuggestionDecisionDto,
  PimSuggestionQueryDto,
} from './pim.dto.js';
import {
  actionHeader,
  chooseSpecificColumns,
  headerColumns,
  hubCell,
  infoLines,
  listingBlock,
  MAX_EXPORT_FILES,
  SellerHubFileSplitter,
  type FitmentRange,
  type PimExportProduct,
  type SellerHubOptions,
} from './pim-ebay-export.js';
import {
  buildPolicyIndex,
  resolveListingPolicies,
  type PolicyIndex,
  type StoreDefaults,
  type StoredOverride,
  type StoredProfiles,
} from './pim-export-policies.js';

/** A connected eBay store as the Seller Hub export sees it. */
export type SellerHubStore = {
  id: string;
  name: string;
  marketplaceId: string | null;
  accountId: string | null;
  accountName: string | null;
  /** Can be exported to right now; otherwise `reason` says why not. */
  usable: boolean;
  reason: string | null;
  defaults: StoreDefaults;
};

/** The Seller Hub template is eBay Motors US; other marketplaces need their own template. */
export const SELLER_HUB_MARKETPLACE = 'EBAY_MOTORS_US';

/**
 * Days the studio photographed an item: the day folders of its Google Drive
 * (docs/architecture/PHOTO_LISTINGS.md). Items under review have no product yet.
 */
const STUDIO_DAYS = `photo_listing_items i CROSS JOIN LATERAL unnest(i.production_days) AS day
  WHERE i.outcome IN ('created', 'existing')`;

/** Field name in the API → SQL expression. Also the whitelist for `fields`. */
const FIELDS: Record<string, string> = {
  id: 'p.id::text',
  sku: 'p.sku',
  title: 'p.title',
  brand: 'p.brand',
  mpn: 'p.mpn',
  primaryPartNumber: 'p.primary_part_number',
  carMake: 'p.car_make',
  price: 'p.price::float8',
  currency: 'p.currency',
  quantity: 'p.quantity',
  source: 'p.source',
  stockSource: 'p.stock_source',
  make: 'p.make',
  yearFrom: 'p.year_from',
  yearTo: 'p.year_to',
  partType: 'p.part_type',
  placement: 'p.placement',
  condition: 'p.item_condition',
  country: 'p.country_of_origin',
  categoryId: 'p.category_id',
  category: 'p.category_leaf',
  categoryPath: 'p.category_name',
  imageCount: 'p.image_count',
  image: 'p.images ->> 0',
  specificsCount: 'p.specifics_count',
  descriptionChars: 'p.description_unique_len',
  locale: 'p.locale',
  qualityScore: 'p.quality_score',
  ebayStatus: 'p.ebay_status',
  issues: 'p.issue_codes',
  fitmentCount: 'p.fitment_count',
  fitmentYears: `p.fitment_year_from || '-' || p.fitment_year_to`,
  fitmentMakes: 'p.fitment_makes',
  liveListings: 'p.live_listings',
  importedAt: 'p.imported_at',
  sourceUpdatedAt: 'p.source_updated_at',
  driveDate: `(SELECT string_agg(DISTINCT day::text, ', ' ORDER BY day::text) FROM ${STUDIO_DAYS} AND i.sku = p.sku)`,
};

const LIST_FIELDS = [
  'id',
  'sku',
  'title',
  'brand',
  'mpn',
  'price',
  'currency',
  'quantity',
  'source',
  'stockSource',
  'make',
  'yearFrom',
  'yearTo',
  'partType',
  'condition',
  'categoryId',
  'category',
  'imageCount',
  'image',
  'specificsCount',
  'qualityScore',
  'ebayStatus',
  'issues',
  'liveListings',
  'importedAt',
  'sourceUpdatedAt',
  'driveDate',
];

const COMPACT_DEFAULT_FIELDS = [
  'sku',
  'title',
  'brand',
  'mpn',
  'price',
  'quantity',
  'qualityScore',
  'ebayStatus',
  'issues',
];

const SORTS: Record<string, string> = {
  quality_asc: 'p.quality_score ASC NULLS LAST, p.id',
  quality_desc: 'p.quality_score DESC NULLS LAST, p.id',
  issues_desc: 'p.blocker_count DESC, p.issue_count DESC, p.id',
  price_asc: 'p.price ASC NULLS LAST, p.id',
  price_desc: 'p.price DESC NULLS LAST, p.id',
  quantity_asc: 'p.quantity ASC, p.id',
  quantity_desc: 'p.quantity DESC, p.id',
  title_asc: 'p.title, p.id',
  title_desc: 'p.title DESC, p.id',
  sku_asc: 'p.sku',
  sku_desc: 'p.sku DESC',
  created_asc: 'p.imported_at ASC, p.id',
  created_desc: 'p.imported_at DESC, p.id',
  updated_asc: 'p.source_updated_at ASC NULLS LAST, p.id',
  updated_desc: 'p.source_updated_at DESC NULLS LAST, p.id',
};

/** Columns of the CSV export, in order, with their headings. */
const EXPORT_FIELDS = [
  'sku',
  'title',
  'brand',
  'mpn',
  'condition',
  'price',
  'currency',
  'quantity',
  'source',
  'stockSource',
  'categoryId',
  'categoryPath',
  'partType',
  'ebayStatus',
  'qualityScore',
  'imageCount',
  'liveListings',
  'importedAt',
  'sourceUpdatedAt',
  'driveDate',
  'issues',
] as const;
const EXPORT_LABELS: Record<(typeof EXPORT_FIELDS)[number], string> = {
  sku: 'SKU',
  title: 'Title',
  brand: 'Brand',
  mpn: 'Part number',
  condition: 'Condition',
  price: 'Price',
  currency: 'Currency',
  quantity: 'Quantity',
  source: 'Feed',
  stockSource: 'Stock source',
  categoryId: 'eBay category id',
  categoryPath: 'Category',
  partType: 'Part type',
  ebayStatus: 'eBay status',
  qualityScore: 'Quality',
  imageCount: 'Photos',
  liveListings: 'Live listings',
  importedAt: 'Imported',
  sourceUpdatedAt: 'Source updated',
  driveDate: 'Google Drive date',
  issues: 'Findings',
};
/** Largest export, and rows read per query. */
export const PIM_EXPORT_CAP = 100_000;
const EXPORT_BATCH = 1_000;

/** One CSV cell: quoted when needed, and text that a spreadsheet would run as a formula is prefixed. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = Array.isArray(value)
    ? value.join(', ')
    : value instanceof Date
      ? value.toISOString()
      : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Facets, in the order of the GROUPING() bit mask (leftmost = highest bit). */
const FACETS = [
  ['brand', 'p.brand'],
  ['source', 'p.source'],
  ['stockSource', 'p.stock_source'],
  ['make', 'p.make'],
  ['partType', 'p.part_type'],
  ['condition', 'p.item_condition'],
  ['ebayStatus', 'p.ebay_status'],
  ['locale', 'p.locale'],
  ['categoryId', 'p.category_id'],
] as const;

interface Dimension {
  key: string;
  label?: string;
  join?: string;
}

const band = (expr: string, steps: Array<[number, string]>, last: string) =>
  `CASE ${steps.map(([limit, name]) => `WHEN ${expr} < ${limit} THEN '${name}'`).join(' ')} ELSE '${last}' END`;

const DIMENSIONS: Record<string, Dimension> = {
  brand: { key: `coalesce(p.brand, '(none)')` },
  source: { key: `coalesce(p.source, '(none)')` },
  stockSource: { key: `coalesce(p.stock_source, '(none)')` },
  make: { key: `coalesce(p.make, '(none)')` },
  partType: { key: `coalesce(p.part_type, '(none)')` },
  condition: { key: `coalesce(p.item_condition, 'unknown')` },
  ebayStatus: { key: `coalesce(p.ebay_status, '(not analysed)')` },
  locale: { key: 'p.locale' },
  category: {
    key: `coalesce(p.category_id, '(none)')`,
    label: 'max(p.category_leaf)',
  },
  categoryRoot: { key: `coalesce(p.category_root, '(no path)')` },
  country: { key: `coalesce(p.country_of_origin, '(none)')` },
  descriptionTemplate: {
    key: `coalesce(p.description_template, '(no template)')`,
  },
  descriptionKind: { key: 'p.description_kind' },
  year: { key: `coalesce(p.year_from::text, '(none)')` },
  qualityBand: {
    key: band(
      'p.quality_score',
      [
        [50, 'D (under 50)'],
        [75, 'C (50-74)'],
        [90, 'B (75-89)'],
      ],
      'A (90-100)',
    ),
  },
  priceBand: {
    key: band(
      'p.price',
      [
        [25, '0-25'],
        [50, '25-50'],
        [100, '50-100'],
        [250, '100-250'],
        [500, '250-500'],
        [1000, '500-1000'],
      ],
      '1000+',
    ),
  },
  photos: {
    key: band(
      'p.image_count',
      [
        [1, '0'],
        [2, '1'],
        [4, '2-3'],
        [8, '4-7'],
        [13, '8-12'],
        [25, '13-24'],
      ],
      '25+',
    ),
  },
  specificsBand: {
    key: band(
      'p.specifics_count',
      [
        [1, '0'],
        [4, '1-3'],
        [7, '4-6'],
        [11, '7-10'],
      ],
      '11+',
    ),
  },
  titleLength: {
    key: band(
      'char_length(p.title)',
      [
        [40, 'under 40'],
        [60, '40-59'],
        [71, '60-70'],
        [81, '71-80'],
      ],
      'over 80',
    ),
  },
  issue: {
    key: 'd.v',
    join: 'CROSS JOIN LATERAL unnest(p.issue_codes) AS d(v)',
  },
  imageHost: {
    key: 'd.v',
    join: 'CROSS JOIN LATERAL unnest(p.image_hosts) AS d(v)',
  },
};

const METRICS: Array<[string, string]> = [
  ['products', 'count(*)::int'],
  ['units', 'coalesce(sum(p.quantity), 0)::float8'],
  ['stockValue', 'round(coalesce(sum(p.price * p.quantity), 0), 2)::float8'],
  ['avgPrice', 'round(avg(p.price), 2)::float8'],
  [
    'medianPrice',
    'round((percentile_cont(0.5) WITHIN GROUP (ORDER BY p.price))::numeric, 2)::float8',
  ],
  ['avgQuality', 'round(avg(p.quality_score), 1)::float8'],
  ['ready', `count(*) FILTER (WHERE p.ebay_status = 'ready')::int`],
  ['optimize', `count(*) FILTER (WHERE p.ebay_status = 'optimize')::int`],
  ['blocked', `count(*) FILTER (WHERE p.ebay_status = 'blocked')::int`],
];

/** What the export does not carry at all; no rule can find these per product. */
const NOT_IN_SOURCE = [
  'Condition: the export has no condition field. It is read from the title ("Used", "New"), the vendor source, or the same SKU in Omni Core (eBay listing, catalogue, listing record) through the condition suggestions.',
  'Fitment: the export has no vehicle compatibility list. It is copied from Omni Core (catalogue fitment, the eBay compatibility of the same SKU, listing-record fitment, or another SKU with the same part number and brand); products with none are listed under "No vehicle fitment".',
  'Shipping, return and payment policies, handling time and item location.',
  'Package weight and dimensions.',
  'Cost price, so margin cannot be worked out.',
  'Which eBay store a SKU is live on (Omni Core knows how many live listings it has: see "Live on eBay").',
];

/** Triggers whose run syncs the catalogue and refreshes sources first. */
const REFRESHING_TRIGGERS = new Set(['manual', 'daily']);

/**
 * A run still 'running' after this is taken as dead (a sync, a sliced
 * refresh and the analysis take about half an hour on production).
 */
const RUN_STALE_AFTER = '3 hours';

/** PIM_TEMP_FILE_LIMIT (Postgres size, e.g. 5GB): temporary files per transaction. */
function pimTempFileLimit(): string {
  const v = process.env.PIM_TEMP_FILE_LIMIT?.trim();
  return v && /^\d+\s*(kB|MB|GB|TB)$/.test(v) ? v : '5GB';
}

/** PIM_SOURCE_CHUNK: products per source-refresh transaction. */
function pimSourceChunk(): number {
  const n = Number(process.env.PIM_SOURCE_CHUNK);
  return Number.isFinite(n) && n >= 500 ? Math.trunc(n) : 10_000;
}

/**
 * Stop when the disk holding the server's data has less free space than
 * PIM_MIN_FREE_DISK_GB (default 8). PIM_DISK_PATH names the path to check
 * (default /, the host disk the database shares on production).
 */
export function assertFreeDisk(): void {
  const min = Number(process.env.PIM_MIN_FREE_DISK_GB ?? 8);
  if (!Number.isFinite(min) || min <= 0) return;
  let freeGb: number;
  try {
    const st = statfsSync(process.env.PIM_DISK_PATH || '/');
    freeGb = (Number(st.bavail) * Number(st.bsize)) / 1e9;
  } catch {
    return;
  }
  if (freeGb < min)
    throw new Error(
      `only ${freeGb.toFixed(1)} GB free on the server disk, at least ${min} GB needed (PIM_MIN_FREE_DISK_GB)`,
    );
}

@Injectable()
export class PimService implements OnModuleInit {
  private readonly logger = new Logger(PimService.name);
  private readonly facetCache = new Map<
    string,
    { at: number; value: unknown }
  >();

  /** Set when an analysis was asked for while one was running. */
  private rerun: { requested: boolean; refresh: boolean } = {
    requested: false,
    refresh: false,
  };

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly leader: SchedulerLeaderService,
    @Optional() private readonly mvl?: EbayMvlService,
  ) {}

  /**
   * Daily: catalogue → PIM sync, source refresh, analysis (one run, trigger
   * 'daily'). PIM_DAILY_SYNC_CRON changes the time (UTC);
   * PIM_DAILY_SYNC_DISABLED=true turns it off.
   */
  @Cron(process.env.PIM_DAILY_SYNC_CRON ?? '30 1 * * *', {
    name: 'pim-daily-sync',
  })
  async scheduledSync(): Promise<void> {
    const off = process.env.PIM_DAILY_SYNC_DISABLED;
    if (off === 'true' || off === '1') return;
    await this.leader.runIfLeader('pim-daily-sync', 60 * 60, async () => {
      const started = await this.startAnalysis(null, 'daily');
      this.logger.log(
        `PIM daily sync: ${started.started ? `run ${started.runId} started` : `queued after run ${started.runId}`}`,
      );
    });
  }

  /**
   * A run started by this process cannot survive a restart: its transaction
   * is gone, so the row would say 'running' for ever and block new runs.
   * Runs of the import script are left alone; it is a separate process.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.rows(
        `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(),
                error = 'Interrupted by a server restart'
         WHERE status = 'running' AND trigger <> 'import'`,
      );
    } catch (error) {
      // The table does not exist until migration 1793100000000 has run.
      this.logger.warn(
        `PIM startup check skipped: ${(error as Error).message}`,
      );
    }
  }

  /** Rows of a raw query. Values are `unknown` until a caller narrows them. */
  private rows(sql: string, params?: unknown[]): Promise<PimRow[]> {
    return this.db.query<PimRow[]>(sql, params);
  }

  // ── Filters ───────────────────────────────────────────────────────────

  private where(
    f: PimFilterDto,
    fuzzy = false,
  ): { sql: string; params: unknown[]; rank: string | null } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    let rank: string | null = null;

    const q = f.q?.replace(/\s+/g, ' ').trim();
    if (q && fuzzy) {
      // Typo-tolerant: the query resembles some stretch of SKU, title, brand or
      // number (trigram word similarity, served by the same GIN index).
      const pq = add(q.toLowerCase());
      clauses.push(`${pq} <% p.search_text`);
      rank = `word_similarity(${pq}, p.search_text)`;
    } else if (q) {
      // Three ways to match, each with its own index: words (stemmed full
      // text), a fragment of SKU/title/brand/number (trigram), and a part
      // number in any notation (normalized, exact).
      const pq = add(q);
      const arms = [
        `p.search_tsv @@ websearch_to_tsquery('english', ${pq})`,
        `p.search_tsv @@ plainto_tsquery('simple', ${pq})`,
      ];
      const ranks = [
        // Ranked on the title alone: reading the stored document of every
        // match (descriptions included) made broad searches three times slower.
        `ts_rank(to_tsvector('english', p.title), websearch_to_tsquery('english', ${pq})) * 4`,
        // A title that holds every word beats one that matched through its
        // specifics or description.
        `CASE WHEN to_tsvector('english', p.title) @@ websearch_to_tsquery('english', ${pq}) THEN 2 ELSE 0 END`,
        `CASE WHEN lower(p.sku) = lower(${pq}) THEN 20 ELSE 0 END`,
      ];
      if (q.length >= 3) {
        const lowered = q.toLowerCase();
        arms.push(
          `p.search_text LIKE ${add(`%${lowered.replace(/[\\%_]/g, '\\$&')}%`)}`,
        );
        // No parameter of its own: the count and facet queries share these
        // parameters but not the ranking.
        ranks.push(`similarity(p.search_text, lower(${pq}))`);
      }
      const number = normalizePartNumber(q);
      if (number.length >= 4 && number.length <= 30 && /\d/.test(number)) {
        const pn = add(number);
        arms.push(`p.part_numbers && ARRAY[${pn}]::text[]`);
        ranks.push(
          `CASE WHEN p.primary_part_number = ${pn} THEN 10 WHEN p.part_numbers && ARRAY[${pn}]::text[] THEN 6 ELSE 0 END`,
        );
      }
      clauses.push(`(${arms.join(' OR ')})`);
      rank = ranks.join(' + ');
    }

    const exact = (column: string, value: string | undefined) => {
      if (value === undefined || value === '') return;
      if (value === '(none)') clauses.push(`${column} IS NULL`);
      else clauses.push(`${column} = ${add(value)}`);
    };
    exact('p.brand', f.brand);
    exact('p.category_id', f.categoryId);
    exact('p.source', f.source);
    exact('p.stock_source', f.stockSource);
    exact('p.make', f.make);
    exact('p.part_type', f.partType);
    exact('p.locale', f.locale);
    exact('p.ebay_status', f.ebayStatus);
    if (f.condition === 'unknown') clauses.push('p.item_condition IS NULL');
    else exact('p.item_condition', f.condition);
    if (f.issue)
      clauses.push(`p.issue_codes @> ${add(f.issue.split(','))}::text[]`);
    if (f.minScore !== undefined)
      clauses.push(`p.quality_score >= ${add(f.minScore)}`);
    if (f.maxScore !== undefined)
      clauses.push(`p.quality_score <= ${add(f.maxScore)}`);
    if (f.priceMin !== undefined) clauses.push(`p.price >= ${add(f.priceMin)}`);
    if (f.priceMax !== undefined) clauses.push(`p.price <= ${add(f.priceMax)}`);
    if (f.year !== undefined) {
      const y = add(f.year);
      // The year in the title, or any fitment row that covers it.
      clauses.push(
        `((p.year_from <= ${y} AND p.year_to >= ${y}) OR (p.fitment_year_from <= ${y} AND p.fitment_year_to >= ${y}
          AND EXISTS (SELECT 1 FROM pim_product_fitments f WHERE f.product_id = p.id AND f.year_from <= ${y} AND f.year_to >= ${y})))`,
      );
    }
    if (f.inStock !== undefined)
      clauses.push(f.inStock ? 'p.quantity > 0' : 'p.quantity <= 0');
    if (f.hasImages !== undefined)
      clauses.push(f.hasImages ? 'p.image_count > 0' : 'p.image_count = 0');

    // SellerPundit parity: exact SKU and part number (case-sensitive), word
    // and fragment matches (case-insensitive), quantity and date ranges, and
    // the "not listed anywhere" toggle.
    const like = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;
    if (f.sku) clauses.push(`p.sku = ${add(f.sku)}`);
    if (f.mpn) clauses.push(`p.mpn = ${add(f.mpn)}`);
    if (f.title) {
      for (const word of f.title.split(/\s+/).filter(Boolean).slice(0, 8))
        clauses.push(`p.title ILIKE ${add(like(word))}`);
    }
    if (f.brandText?.trim())
      clauses.push(`p.brand ILIKE ${add(like(f.brandText.trim()))}`);
    if (f.categoryText?.trim()) {
      const pattern = add(like(f.categoryText.trim()));
      clauses.push(
        `(p.category_name ILIKE ${pattern} OR p.category_leaf ILIKE ${pattern})`,
      );
    }
    if (f.quantityMin !== undefined)
      clauses.push(`p.quantity >= ${add(f.quantityMin)}`);
    if (f.quantityMax !== undefined)
      clauses.push(`p.quantity <= ${add(f.quantityMax)}`);
    const day = (value: string) => {
      const parsed = new Date(`${value}T00:00:00Z`);
      if (
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== value
      )
        throw new BadRequestException(`Not a valid date: ${value}`);
      return add(value);
    };
    if (f.createdFrom)
      clauses.push(`p.imported_at >= ${day(f.createdFrom)}::date`);
    if (f.createdTo)
      clauses.push(`p.imported_at < (${day(f.createdTo)}::date + 1)`);
    if (f.driveFrom || f.driveTo) {
      const range = [
        f.driveFrom && `day >= ${day(f.driveFrom)}::date`,
        f.driveTo && `day <= ${day(f.driveTo)}::date`,
      ].filter(Boolean);
      clauses.push(
        `p.sku IN (SELECT i.sku FROM ${STUDIO_DAYS} AND ${range.join(' AND ')})`,
      );
    }
    if (f.notListed !== undefined)
      clauses.push(f.notListed ? 'p.live_listings = 0' : 'p.live_listings > 0');

    return {
      sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
      rank,
    };
  }

  // ── Export ────────────────────────────────────────────────────────────

  /**
   * Every product matching the filters, as CSV, read a batch at a time in id
   * order. The filters are checked before the first chunk (the header) is
   * yielded, so a bad filter still gets an ordinary error response.
   */
  async *exportRows(f: PimFilterDto): AsyncGenerator<string> {
    const { sql: where, params } = this.where(f);
    yield `${EXPORT_FIELDS.map((n) => csvCell(EXPORT_LABELS[n])).join(',')}\r\n`;

    const select = [
      'p.id AS "cursor"',
      ...EXPORT_FIELDS.map((n) => `${FIELDS[n]} AS "${n}"`),
    ];
    let last = 0;
    let written = 0;
    for (;;) {
      const take = Math.min(EXPORT_BATCH, PIM_EXPORT_CAP - written);
      if (take <= 0) break;
      const cursor = `$${params.length + 1}`;
      const limit = `$${params.length + 2}`;
      const cond = where
        ? `${where} AND p.id > ${cursor}`
        : `WHERE p.id > ${cursor}`;
      const rows = await this.rows(
        `SELECT ${select.join(', ')} FROM pim_products p ${cond} ORDER BY p.id LIMIT ${limit}`,
        [...params, last, take],
      );
      if (rows.length === 0) break;
      yield rows
        .map((r) => EXPORT_FIELDS.map((n) => csvCell(r[n])).join(',') + '\r\n')
        .join('');
      written += rows.length;
      last = Number(rows[rows.length - 1].cursor);
      if (rows.length < take) break;
    }
  }

  /**
   * Connected eBay stores for the Seller Hub export (active stores only), each
   * with the reason it cannot be used, if it cannot.
   */
  async sellerHubStores(): Promise<SellerHubStore[]> {
    const rows = await this.storeRows(`s.status = 'active'`, []);
    return rows.map((r) => this.toSellerHubStore(r));
  }

  private async sellerHubStoreOrThrow(
    storeId: string,
  ): Promise<SellerHubStore & { accountId: string; marketplaceId: string }> {
    const rows = await this.storeRows('s.id = $1', [storeId]);
    if (!rows.length) throw new NotFoundException(`Store ${storeId} not found`);
    const store = this.toSellerHubStore(rows[0]);
    if (!store.usable || !store.accountId || !store.marketplaceId)
      throw new BadRequestException(store.reason ?? 'This store cannot be used for the Seller Hub export.');
    return store as SellerHubStore & { accountId: string; marketplaceId: string };
  }

  private storeRows(where: string, params: unknown[]): Promise<PimRow[]> {
    return this.rows(
      `SELECT s.id, s.store_name, s.status, s.ebay_marketplace_id, s.is_primary,
              a.id AS account_id, a.account_display_name, a.connection_status,
              m.default_fulfillment_policy_id, m.default_payment_policy_id, m.default_return_policy_id
         FROM stores s
         LEFT JOIN connected_ebay_accounts a ON a.channel_connection_id = s.connection_id
         LEFT JOIN ebay_account_marketplaces m
                ON m.ebay_account_id = a.id AND m.marketplace_id = s.ebay_marketplace_id
        WHERE s.channel = 'ebay' AND ${where}
        ORDER BY s.is_primary DESC, s.store_name`,
      params,
    );
  }

  private toSellerHubStore(r: PimRow): SellerHubStore {
    const marketplaceId = r.ebay_marketplace_id ? String(r.ebay_marketplace_id) : null;
    const accountId = r.account_id ? String(r.account_id) : null;
    let reason: string | null = null;
    if (r.status !== 'active') {
      reason = 'This store is not active.';
    } else if (!accountId) {
      reason = 'No eBay account is connected to this store.';
    } else if (r.connection_status !== 'active') {
      reason =
        r.connection_status === 'reconnect_required'
          ? 'The eBay sign-in has expired. Reconnect the account in Settings → eBay Integrations.'
          : `The eBay account is ${String(r.connection_status).replace(/_/g, ' ')}.`;
    } else if (marketplaceId !== SELLER_HUB_MARKETPLACE) {
      reason = `The Seller Hub file is for ${SELLER_HUB_MARKETPLACE}; this store is on ${marketplaceId ?? 'no marketplace'}.`;
    }
    return {
      id: String(r.id),
      name: String(r.store_name ?? ''),
      marketplaceId,
      accountId,
      accountName: r.account_display_name ? String(r.account_display_name) : null,
      usable: reason === null,
      reason,
      defaults: {
        fulfillment: r.default_fulfillment_policy_id ? String(r.default_fulfillment_policy_id) : null,
        payment: r.default_payment_policy_id ? String(r.default_payment_policy_id) : null,
        return: r.default_return_policy_id ? String(r.default_return_policy_id) : null,
      },
    };
  }

  /**
   * eBay Seller Hub upload files for every product matching the filters (or
   * the given ids): CSV parts under eBay's size limits, then a per-SKU report
   * and a README. Products are read a batch at a time with their vehicle
   * compatibility. Layout and rules: pim-ebay-export.ts.
   */
  async *sellerHubFiles(
    f: PimEbayExportDto,
    stamp = new Date().toISOString().slice(0, 10),
  ): AsyncGenerator<{ name: string; content: string }> {
    // With a store, every listing's policies come from its stored data (see
    // pim-export-policies.ts); without one, the typed policy names are used.
    const store = f.storeId ? await this.sellerHubStoreOrThrow(f.storeId) : null;
    const policyIndex: PolicyIndex | null = store
      ? buildPolicyIndex(
          (await this.rows(
            `SELECT policy_type, ebay_policy_id, name FROM ebay_business_policies
              WHERE ebay_account_id = $1 AND marketplace_id = $2`,
            [store.accountId, store.marketplaceId],
          )) as never,
        )
      : null;
    const policySources = { override: 0, profile: 0, 'store default': 0 };
    const opts: SellerHubOptions = {
      country: f.country ?? 'AE',
      location: f.location?.trim() || 'Dubai',
      shippingProfile: store ? undefined : f.shippingProfile?.trim() || undefined,
      returnProfile: store ? undefined : f.returnProfile?.trim() || undefined,
      paymentProfile: store ? undefined : f.paymentProfile?.trim() || undefined,
      skipProblems: f.skipProblems ?? true,
      fitment: f.fitment ?? true,
      zeroQtyAsOne: f.zeroQtyAsOne ?? false,
    };
    const base = this.where(f);
    const params = [...base.params];
    const clauses = base.sql ? [base.sql.replace(/^WHERE\s+/i, '')] : [];
    if (f.ids) {
      params.push(f.ids.split(',').map(Number));
      clauses.push(`p.id = ANY($${params.length}::bigint[])`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const counts = await this.rows(
      `SELECT k AS name, count(*)::int AS count
         FROM pim_products p
         CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(p.specifics) = 'object' THEN p.specifics ELSE '{}'::jsonb END) k
         ${where} GROUP BY k`,
      params,
    );
    const { columns: specificColumns, dropped: droppedColumns } =
      chooseSpecificColumns(
        counts.map((c) => ({ name: String(c.name), count: Number(c.count) })),
      );
    const columns = headerColumns(specificColumns);
    const header = [
      ...infoLines(columns.length),
      [actionHeader(opts.country), ...columns.slice(1)].map(hubCell).join(','),
    ];
    const splitter = new SellerHubFileSplitter(header);
    const report: string[] = [
      ['SKU', 'File', 'Status', 'Problems (Seller Hub would reject)', 'Warnings', 'Photos', 'Compatibility rows written', 'Compatibility rows in PIM']
        .map(hubCell)
        .join(','),
    ];
    /** Report rows (by index) of listings in the file being filled. */
    const pending: number[] = [];
    let part = 0;
    let stopped = false;
    let exported = 0;
    let leftOut = 0;
    let compat = 0;
    const partName = (n: number) =>
      `pim-ebay-seller-hub-${stamp}-part${String(n).padStart(2, '0')}.csv`;
    const finish = (file: string) => {
      part++;
      for (const i of pending)
        report[i] = report[i].replace('\u0000FILE\u0000', hubCell(partName(part)));
      pending.length = 0;
      return { name: partName(part), content: file };
    };

    let last = 0;
    let read = 0;
    /** Vehicle-list answers, shared by every product of this export. */
    const checkedYears = new Map<string, FitmentRange[]>();
    outer: for (;;) {
      const take = Math.min(200, PIM_EXPORT_CAP - read);
      if (take <= 0) break;
      const cursor = `$${params.length + 1}`;
      const products = await this.rows(
        `SELECT p.id, p.sku, p.title, p.brand, p.mpn, p.category_id, coalesce(p.category_leaf, p.category_name) AS category_name,
                p.price, p.currency, p.quantity, p.images, p.specifics, p.description_text, p.part_type, p.placement,
                p.country_of_origin, p.item_condition, p.primary_part_number, p.locale
           FROM pim_products p ${where ? `${where} AND` : 'WHERE'} p.id > ${cursor}
          ORDER BY p.id LIMIT ${take}`,
        [...params, last],
      );
      if (!products.length) break;
      const ids = products.map((p) => p.id);
      const fits = opts.fitment
        ? await this.rows(
            `SELECT product_id, year_from, year_to, make, model, trim, engine, source FROM pim_product_fitments
              WHERE product_id = ANY($1::bigint[])`,
            [ids],
          )
        : [];
      const byProduct = new Map<string, FitmentRange[]>();
      for (const r of fits) {
        const key = String(r.product_id);
        const list = byProduct.get(key) ?? [];
        list.push(r as unknown as FitmentRange);
        byProduct.set(key, list);
      }
      // The stored policy data of this batch: catalogue profile names by SKU,
      // and the store's policy overrides by catalogue product.
      const catalog = store
        ? await this.rows(
            `SELECT DISTINCT ON (c.sku) c.id, c.sku, c.shipping_profile, c.return_profile, c.payment_profile
               FROM catalog_products c
              WHERE c.sku = ANY($1::text[])
              ORDER BY c.sku, c."updatedAt" DESC NULLS LAST`,
            [products.map((p) => String(p.sku))],
          )
        : [];
      const catalogBySku = new Map(catalog.map((c) => [String(c.sku), c]));
      const overrides = store && catalog.length
        ? await this.rows(
            `SELECT catalog_product_id, policy_overrides FROM listing_store_overrides
              WHERE ebay_account_id = $1 AND marketplace_id = $2 AND catalog_product_id = ANY($3::uuid[])`,
            [store.accountId, store.marketplaceId, catalog.map((c) => String(c.id))],
          )
        : [];
      const overrideByCatalog = new Map(
        overrides.map((o) => [String(o.catalog_product_id), o.policy_overrides as StoredOverride | null]),
      );

      for (const p of products) {
        read++;
        last = Number(p.id);
        const product = p as unknown as PimExportProduct;
        let productOpts = opts;
        let picked: ReturnType<typeof resolveListingPolicies> | null = null;
        const policyProblems: string[] = [];
        if (store && policyIndex) {
          const cat = catalogBySku.get(String(p.sku));
          picked = resolveListingPolicies({
            index: policyIndex,
            override: cat ? overrideByCatalog.get(String(cat.id)) : null,
            profile: cat as StoredProfiles | undefined,
            defaults: store.defaults,
            useDefaults: f.policyFallback ?? false,
          });
          productOpts = {
            ...opts,
            shippingProfile: picked.shipping?.name ?? '',
            returnProfile: picked.returns?.name ?? '',
            paymentProfile: picked.payment?.name ?? '',
          };
          if (!picked.shipping) policyProblems.push('no shipping policy stored for this store');
          if (!picked.returns) policyProblems.push('no return policy stored for this store');
          if (!picked.payment) policyProblems.push('no payment policy stored for this store');
        }
        const stored = byProduct.get(String(p.id)) ?? [];
        const vehicles = await this.checkedVehicles(
          stored,
          String(p.category_id ?? ''),
          checkedYears,
        );
        const block = listingBlock(
          product,
          vehicles.ranges,
          specificColumns,
          productOpts,
        );
        if (vehicles.dropped)
          block.warnings.push(
            `${vehicles.dropped} vehicle year(s) left out: ` +
              (vehicles.unavailable
                ? "eBay's vehicle list could not be read"
                : "not in eBay's vehicle list"),
          );
        block.problems.push(...policyProblems);
        const rowOf = (file: string, status: string) =>
          [
            hubCell(product.sku),
            file,
            hubCell(status),
            hubCell(block.problems.join('; ')),
            hubCell(block.warnings.join('; ')),
            block.photos,
            block.fitmentWritten,
            block.fitmentTotal,
          ].join(',');
        if (stopped) {
          report.push(rowOf('', 'not exported: file limit reached'));
          continue;
        }
        if (block.problems.length && opts.skipProblems) {
          leftOut++;
          report.push(rowOf('', 'left out'));
          continue;
        }
        const done = splitter.add(block.lines);
        if (done) {
          yield finish(done);
          if (part >= MAX_EXPORT_FILES) {
            stopped = true;
            // The block just added starts a file that will not be written.
            splitter.flush();
            report.push(rowOf('', 'not exported: file limit reached'));
            continue;
          }
        }
        exported++;
        compat += block.fitmentWritten;
        if (picked) {
          for (const r of [picked.shipping, picked.returns, picked.payment])
            if (r) policySources[r.source]++;
        }
        pending.push(
          report.push(
            rowOf('\u0000FILE\u0000', block.problems.length ? 'exported with problems' : 'exported'),
          ) - 1,
        );
      }
      if (products.length < take) break;
      if (read >= PIM_EXPORT_CAP) break outer;
    }
    const lastFile = splitter.flush();
    if (lastFile) yield finish(lastFile);

    yield {
      name: `pim-ebay-seller-hub-${stamp}-report.csv`,
      content: `\uFEFF${report.join('\r\n')}\r\n`,
    };
    yield {
      name: 'README.txt',
      content: [
        `eBay Seller Hub upload files from Omni Core PIM (${stamp})`,
        '',
        `Listings in the files: ${exported} (${compat} vehicle compatibility rows), in ${part} file(s).`,
        `Left out because Seller Hub would reject them: ${leftOut} (reasons in the report).`,
        stopped
          ? `Stopped after ${MAX_EXPORT_FILES} files; the rest are marked "not exported" in the report. Narrow the filters and export again.`
          : '',
        read >= PIM_EXPORT_CAP
          ? `Only the first ${PIM_EXPORT_CAP} matching products were read. Narrow the filters for the rest.`
          : '',
        '',
        'Upload: Seller Hub > Reports > Uploads > Upload template, one part file at a time.',
        'Each file uses Action=Add on eBay Motors (US site, prices in USD).',
        `Item location: ${opts.location}, ${opts.country}. ` +
          (store
            ? `Business policies: each listing's own stored policies for "${store.name}" (${store.marketplaceId}): ` +
              `${policySources.override} from the store override, ${policySources.profile} from the catalogue profile, ` +
              `${policySources['store default']} from the store default. A listing without one is left out (see the report).`
            : `Business policies: ` +
              (opts.shippingProfile || opts.returnProfile || opts.paymentProfile
                ? `shipping "${opts.shippingProfile ?? ''}", returns "${opts.returnProfile ?? ''}", payment "${opts.paymentProfile ?? ''}".`
                : 'not set; Seller Hub uses the account defaults, or set them in the files before uploading.')),
        'Vehicle compatibility: one row per year (Relationship = Compatibility), at most 2,999 per listing (eBay limit 3,000, less one row: Seller Hub counts the listing row too).',
        `Item specifics: ${specificColumns.length} C: columns (the most common names${droppedColumns ? `; ${droppedColumns} rarer names left out` : ''}).`,
        'eBay photos are linked at full size ($_57). Uploading lists real items: check a few rows on the eBay preview first.',
      ]
        .filter((l, i, a) => l !== '' || a[i - 1] !== '')
        .join('\r\n'),
    };
  }

  /**
   * The vehicle years that may be written to a file. The live eBay list is
   * kept as it is; everything else is checked against eBay's vehicle list,
   * one row per year.
   */
  private async checkedVehicles(
    ranges: Array<FitmentRange & { source?: string }>,
    categoryId: string,
    cache: Map<string, FitmentRange[]>,
  ): Promise<{
    ranges: FitmentRange[];
    dropped: number;
    unavailable: boolean;
  }> {
    const mvl = this.mvl;
    const out: FitmentRange[] = [];
    let dropped = 0;
    let unavailable = false;
    if (!mvl) return { ranges, dropped, unavailable };
    for (const range of ranges) {
      if (range.source === 'listing') {
        out.push(range);
        continue;
      }
      const from = Number(range.year_from);
      const to = Number(range.year_to);
      for (let year = from; year <= Math.min(to, from + 100); year++) {
        const row = {
          Year: String(year),
          Make: range.make,
          Model: range.model,
          ...(range.trim ? { Trim: range.trim } : {}),
          ...(range.engine ? { Engine: range.engine } : {}),
        };
        const key = `${categoryId}|${Object.values(row).join('|')}`.toLowerCase();
        let found = cache.get(key);
        if (!found) {
          const checked = await checkAgainstVehicleList(
            [row],
            categoryId,
            (rows, category, options) =>
              mvl.validateFitmentData(rows, category, options),
          );
          found = checked.accepted.map((a) => ({
            year_from: year,
            year_to: year,
            make: String(a.Make ?? a.make ?? ''),
            model: String(a.Model ?? a.model ?? ''),
            trim: String(a.Trim ?? a.trim ?? ''),
            engine: String(a.Engine ?? a.engine ?? ''),
          })) as FitmentRange[];
          // A failed lookup is not an answer; ask again next time.
          if (!checked.apiUnavailable) cache.set(key, found);
          unavailable ||= checked.apiUnavailable;
        }
        if (found.length) out.push(...found);
        else dropped++;
      }
    }
    return { ranges: out, dropped, unavailable };
  }

  // ── Search ────────────────────────────────────────────────────────────

  async search(
    dto: PimSearchDto,
    fuzzy = false,
  ): Promise<Record<string, unknown>> {
    const { sql: where, params, rank } = this.where(dto, fuzzy);
    const pageSize = dto.pageSize ?? 50;
    const page = dto.page ?? 1;

    const names = dto.compact
      ? (dto.fields?.split(',') ?? COMPACT_DEFAULT_FIELDS)
      : LIST_FIELDS;
    const unknown = names.filter((n) => !FIELDS[n]);
    if (unknown.length)
      throw new BadRequestException(
        `Unknown field(s): ${unknown.join(', ')}. Allowed: ${Object.keys(FIELDS).join(', ')}`,
      );
    const select = names.map((n) => `${FIELDS[n]} AS "${n}"`);

    // With exactly one finding selected, show what the rule found per product.
    const singleIssue =
      dto.issue && !dto.issue.includes(',') ? dto.issue : null;
    let join = '';
    const listParams = [...params];
    if (singleIssue && !dto.compact) {
      listParams.push(singleIssue);
      join = `LEFT JOIN pim_product_issues i ON i.product_id = p.id AND i.code = $${listParams.length}`;
      select.push('i.detail AS "issueDetail"');
    }

    const sort =
      dto.sort && dto.sort !== 'relevance'
        ? SORTS[dto.sort]
        : rank
          ? `(${rank}) DESC, p.quality_score DESC NULLS LAST, p.id`
          : 'p.id';
    listParams.push(pageSize, (page - 1) * pageSize);

    const [rows, [{ n }]] = await Promise.all([
      this.rows(
        `SELECT ${select.join(', ')} FROM pim_products p ${join} ${where}
         ORDER BY ${sort} LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      ),
      this.rows(
        `SELECT count(*)::int AS n FROM pim_products p ${where}`,
        params,
      ),
    ]);

    // Nothing matched as typed: try once more allowing for typos.
    if (n === 0 && !fuzzy && dto.q && dto.q.trim().length >= 4) {
      const retry = await this.search(dto, true);
      return { ...retry, fuzzy: true };
    }

    if (dto.compact) {
      return {
        total: n,
        page,
        pageSize,
        columns: names,
        rows: rows.map((r: Record<string, unknown>) =>
          names.map((name) => r[name]),
        ),
      };
    }
    return { total: n, page, pageSize, items: rows };
  }

  async facets(dto: PimFilterDto) {
    const cacheKey = JSON.stringify(dto);
    const cached = this.facetCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30_000) return cached.value;

    const { sql: where, params } = this.where(dto);
    const columns = FACETS.map(([, column]) => column);
    const [rows, issueRows] = await Promise.all([
      this.rows(
        `SELECT GROUPING(${columns.join(', ')}) AS g, ${columns
          .map((c, i) => `${c} AS f${i}`)
          .join(', ')}, max(p.category_leaf) AS leaf, count(*)::int AS n
         FROM pim_products p ${where}
         GROUP BY GROUPING SETS (${columns.map((c) => `(${c})`).join(', ')})`,
        params,
      ),
      this.rows(
        `SELECT c AS value, count(*)::int AS n
         FROM pim_products p CROSS JOIN LATERAL unnest(p.issue_codes) AS c ${where}
         GROUP BY 1 ORDER BY n DESC`,
        params,
      ),
    ]);

    const out: Record<
      string,
      Array<{ value: string; label?: string; count: number }>
    > = {};
    for (const [name] of FACETS) out[name] = [];
    const bits = FACETS.length;
    for (const row of rows as Array<Record<string, unknown>>) {
      const g = Number(row.g);
      const index = FACETS.findIndex(
        (_, i) => (g & (1 << (bits - 1 - i))) === 0,
      );
      if (index < 0) continue;
      const [name] = FACETS[index];
      const value = row[`f${index}`] as string | null;
      out[name].push({
        value: value ?? '(none)',
        ...(name === 'categoryId' && typeof row.leaf === 'string'
          ? { label: row.leaf }
          : {}),
        count: Number(row.n),
      });
    }
    for (const name of Object.keys(out)) {
      out[name].sort((a, b) => b.count - a.count);
      out[name] = out[name].slice(0, 60);
    }
    out.issue = (issueRows as Array<{ value: string; n: number }>).map((r) => ({
      value: r.value,
      label: PIM_RULES_BY_CODE.get(r.value)?.label,
      count: r.n,
    }));

    if (this.facetCache.size > 200) this.facetCache.clear();
    this.facetCache.set(cacheKey, { at: Date.now(), value: out });
    return out;
  }

  /**
   * Grouped numbers for a question such as "average price and readiness per
   * brand". Returns columns and rows, never products, so an AI can analyse
   * the catalogue in a few hundred tokens.
   */
  async aggregate(dto: PimAggregateDto) {
    const { sql: where, params } = this.where(dto);
    let dimension: Dimension | undefined = DIMENSIONS[dto.groupBy];
    if (!dimension && dto.groupBy.startsWith('specific:')) {
      const name = dto.groupBy.slice('specific:'.length).trim();
      if (!name)
        throw new BadRequestException('specific: needs an item specific name');
      params.push(name);
      dimension = {
        key: 'd.value',
        join: `JOIN pim_product_specifics d ON d.product_id = p.id AND d.name = $${params.length}`,
      };
    }
    if (!dimension) {
      throw new BadRequestException(
        `Unknown groupBy. Allowed: ${Object.keys(DIMENSIONS).join(', ')}, specific:<name>`,
      );
    }
    const limit = dto.limit ?? 50;
    const sortKey = dto.sort ?? 'products';
    const order = dto.order === 'asc' ? 'ASC' : 'DESC';
    const orderBy =
      sortKey === 'key' ? `1 ${order}` : `"${sortKey}" ${order} NULLS LAST, 1`;
    params.push(limit);

    const rows = (await this.rows(
      `SELECT ${dimension.key} AS key${dimension.label ? `, ${dimension.label} AS label` : ''},
              ${METRICS.map(([name, expr]) => `${expr} AS "${name}"`).join(', ')},
              count(*) OVER ()::int AS groups
       FROM pim_products p ${dimension.join ?? ''} ${where}
       GROUP BY 1 ORDER BY ${orderBy} LIMIT $${params.length}`,
      params,
    )) as Array<Record<string, unknown>>;

    const columns = [
      'key',
      ...(dimension.label ? ['label'] : []),
      ...METRICS.map(([n]) => n),
    ];
    return {
      groupBy: dto.groupBy,
      groups: rows.length ? Number(rows[0].groups) : 0,
      columns,
      rows: rows.map((r) =>
        columns.map((c) => (typeof r[c] === 'bigint' ? Number(r[c]) : r[c])),
      ),
    };
  }

  // ── One product ───────────────────────────────────────────────────────

  async detail(id: string) {
    const [product] = await this.rows(
      `SELECT p.id::text AS id, p.sku, p.title, p.brand, p.mpn, p.car_make AS "carMake",
              p.category_id AS "categoryId", p.category_name AS "categoryPath",
              p.category_leaf AS category, p.price::float8 AS price, p.currency, p.quantity,
              p.images, p.image_count AS "imageCount", p.image_hosts AS "imageHosts",
              p.specifics, p.specifics_count AS "specificsCount", p.source,
              p.enrichment_source AS "enrichmentSource",
              p.source_created_at AS "sourceCreatedAt", p.source_updated_at AS "sourceUpdatedAt",
              p.description_text AS "descriptionText", p.description_kind AS "descriptionKind",
              p.description_template AS "descriptionTemplate", p.description_len AS "descriptionLength",
              p.description_unique_len AS "descriptionSpecificLength",
              p.description_flags AS "descriptionFlags", p.part_type AS "partType",
              p.part_type_basis AS "partTypeBasis", p.placement, p.country_of_origin AS country,
              p.item_condition AS condition, p.condition_basis AS "conditionBasis", p.make,
              p.year_from AS "yearFrom", p.year_to AS "yearTo", p.vin, p.donor_id AS "donorId",
              p.locale, p.primary_part_number AS "primaryPartNumber",
              p.quality_score AS "qualityScore", p.ebay_status AS "ebayStatus",
              p.enriched, p.imported_at AS "importedAt",
              p.fitment_count AS "fitmentCount", p.fitment_year_from AS "fitmentYearFrom",
              p.fitment_year_to AS "fitmentYearTo", p.live_listings AS "liveListings"
       FROM pim_products p WHERE p.id = $1`,
      [id],
    );
    if (!product) throw new NotFoundException('Product not found');

    const [issues, suggestions, partNumbers, siblings, fitments, sources] =
      await Promise.all([
        this.rows(
          `SELECT code, detail FROM pim_product_issues WHERE product_id = $1`,
          [id],
        ),
        this.rows(
          `SELECT id::text AS id, field, rule, current_value AS "currentValue",
                suggested_value AS "suggestedValue", confidence::float8 AS confidence, status
         FROM pim_enrichment_suggestions WHERE product_id = $1 ORDER BY status, confidence DESC`,
          [id],
        ),
        this.rows(
          `SELECT number, kind, raw FROM pim_product_part_numbers WHERE product_id = $1 ORDER BY kind, number`,
          [id],
        ),
        product.primaryPartNumber
          ? this.rows(
              `SELECT p.id::text AS id, p.sku, p.title, p.brand, p.price::float8 AS price,
                    p.quantity, p.source, p.ebay_status AS "ebayStatus", p.quality_score AS "qualityScore"
             FROM pim_products p
             WHERE p.part_numbers && ARRAY[$1]::text[] AND p.id <> $2
             ORDER BY p.price NULLS LAST LIMIT 25`,
              [product.primaryPartNumber, id],
            )
          : [],
        this.rows(
          `SELECT year_from AS "yearFrom", year_to AS "yearTo", make, model, trim, engine, source
         FROM pim_product_fitments WHERE product_id = $1
         ORDER BY make, model, year_from, trim, engine LIMIT 300`,
          [id],
        ),
        this.rows(
          `SELECT source, ref, marketplace, listings, live_listings AS "liveListings",
                item_condition AS condition, condition_raw AS "conditionRaw", image_count AS "imageCount",
                specifics_count AS "specificsCount", fitment_count AS "fitmentCount",
                category_id AS "categoryId", category_name AS "categoryName", synced_at AS "syncedAt"
         FROM pim_product_sources WHERE product_id = $1 ORDER BY source`,
          [id],
        ),
      ]);

    return {
      ...product,
      issues: (issues as Array<{ code: string; detail: unknown }>)
        .map((i) => ({ ...publicRule(i.code), detail: i.detail }))
        .sort((a, b) => severityOrder(a) - severityOrder(b)),
      suggestions: (suggestions as Array<Record<string, unknown>>).map((s) => ({
        ...s,
        label: PIM_SUGGESTION_RULES_BY_KEY.get(String(s.rule))?.label ?? s.rule,
        basis: PIM_SUGGESTION_RULES_BY_KEY.get(String(s.rule))?.basis ?? null,
      })),
      partNumbers,
      samePartOtherSkus: siblings,
      fitments,
      sources,
    };
  }

  // ── Overview ──────────────────────────────────────────────────────────

  async overview() {
    const [[run], [running], [lastImport], [{ n: products }], [catalogSync]] =
      await Promise.all([
        this.rows(
          `SELECT id, summary, finished_at AS "finishedAt", trigger FROM pim_analysis_runs
         WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1`,
        ),
        this.rows(
          `SELECT id, started_at AS "startedAt" FROM pim_analysis_runs
         WHERE status = 'running' AND started_at > now() - interval '${RUN_STALE_AFTER}'
         ORDER BY started_at DESC LIMIT 1`,
        ),
        this.rows(
          `SELECT file_name AS "fileName", file_size::float8 AS "fileSize", status,
                rows_read AS "rowsRead", rows_upserted AS "rowsUpserted",
                rows_skipped AS "rowsSkipped", started_at AS "startedAt",
                finished_at AS "finishedAt"
         FROM pim_import_batches WHERE file_name NOT LIKE 'catalog-%'
         ORDER BY started_at DESC LIMIT 1`,
        ),
        this.rows(`SELECT count(*)::int AS n FROM pim_products`),
        // The latest finished catalogue → PIM sync (pim-catalog-sync.ts).
        this.rows(
          `SELECT finished_at AS "finishedAt", coalesce((stats ->> 'added')::int, 0) AS added,
                  coalesce((stats ->> 'updated')::int, 0) AS updated
             FROM pim_import_batches
            WHERE file_name LIKE '${CATALOG_SYNC_SOURCE}-%' AND status = 'completed'
            ORDER BY started_at DESC LIMIT 1`,
        ),
      ]);
    return {
      products,
      summary: readPimSummary(run?.summary),
      analysis: {
        finishedAt: run?.finishedAt ?? null,
        running: Boolean(running),
        runningSince: running?.startedAt ?? null,
      },
      lastImport: lastImport ?? null,
      catalogSync: catalogSync ?? null,
      rules: PIM_RULES.map((r) => publicRule(r.code)),
      suggestionRules: PIM_SUGGESTION_RULES.map(
        ({ rule, label, field, basis }) => ({
          rule,
          label,
          field,
          basis,
        }),
      ),
      notInSource: NOT_IN_SOURCE,
    };
  }

  // ── Analysis run ──────────────────────────────────────────────────────

  async startAnalysis(userId: string | null, trigger = 'manual') {
    await this.rows(
      `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(),
              error = 'Did not finish (server restarted or timed out)'
       WHERE status = 'running' AND started_at <= now() - interval '${RUN_STALE_AFTER}'`,
    );
    const [active] = await this.rows(
      `SELECT id FROM pim_analysis_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1`,
    );
    if (active) {
      // Values written while a run is going may be read only partly by it,
      // so a second run follows once it ends.
      this.rerun.requested = true;
      this.rerun.refresh ||= REFRESHING_TRIGGERS.has(trigger);
      return { started: false, queued: true, runId: active.id as string };
    }

    const [{ id }] = await this.rows(
      `INSERT INTO pim_analysis_runs (status, trigger, started_by) VALUES ('running', $1, $2) RETURNING id`,
      [trigger, userId],
    );
    // A manual or daily run first syncs the catalogue into PIM and re-reads
    // the catalogue, eBay listings and listing records; a run after an
    // enrichment apply does not need to.
    void this.executeAnalysis(id as string, REFRESHING_TRIGGERS.has(trigger));
    return { started: true, queued: false, runId: id as string };
  }

  /**
   * Run fn in its own transaction with the long-run settings: no statement
   * timeout, and a cap on temporary files so one query cannot fill the disk.
   * Only SET LOCAL: the app reaches Postgres through pgbouncer, where a
   * session setting would leak to other clients.
   */
  private async inTransaction<T>(
    fn: (query: PimQuery) => Promise<T>,
  ): Promise<T> {
    const runner = this.db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await runner.query(`SET LOCAL statement_timeout = 0`);
      await runner.query(`SET LOCAL work_mem = '32MB'`);
      await runner.query(`SET LOCAL temp_file_limit = '${pimTempFileLimit()}'`);
      const result = await fn((sql, params) => runner.query(sql, params));
      await runner.commitTransaction();
      return result;
    } catch (error) {
      if (runner.isTransactionActive)
        await runner.rollbackTransaction().catch(() => undefined);
      throw error;
    } finally {
      await runner.release().catch(() => undefined);
    }
  }

  /** Bring these catalogue products into PIM now; the nightly run analyses them. */
  async syncCatalogProducts(ids: string[]): Promise<CatalogSyncResult> {
    return syncCatalogToPim(
      (sql, params) => this.rows(sql, params),
      (fn) => this.inTransaction(fn),
      { onlyIds: ids },
    );
  }

  /**
   * Catalogue → PIM sync and the source refresh, outside the analysis
   * transaction and in small transactions, so they need little disk. Stops
   * before a slice when the server disk has less free space than
   * PIM_MIN_FREE_DISK_GB.
   */
  private async syncAndRefresh(runId: string): Promise<{
    catalogSync: CatalogSyncResult;
    sources: PimSourceStats;
  }> {
    const log = (m: string) => this.logger.log(`PIM analysis ${runId}: ${m}`);
    assertFreeDisk();
    const catalogSync = await syncCatalogToPim(
      (sql, params) => this.rows(sql, params),
      (fn) => this.inTransaction(fn),
      { log },
    );
    const sources = await refreshPimSourcesInChunks(
      (fn) => this.inTransaction(fn),
      {
        chunkSize: pimSourceChunk(),
        log,
        beforeChunk: () => assertFreeDisk(),
      },
    );
    return { catalogSync, sources };
  }

  private async executeAnalysis(runId: string, refreshSources = false) {
    let refreshed: Awaited<ReturnType<PimService['syncAndRefresh']>> | null =
      null;
    if (refreshSources) {
      try {
        refreshed = await this.syncAndRefresh(runId);
      } catch (error) {
        const message = String((error as Error).message ?? error).slice(
          0,
          2000,
        );
        this.logger.error(`PIM analysis ${runId} sync failed: ${message}`);
        await this.rows(
          `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
          [runId, `Catalogue sync or source refresh: ${message}`],
        ).catch(() => undefined);
        this.afterRun();
        return;
      }
    }
    const runner = this.db.createQueryRunner();
    try {
      await runner.connect();
      await runner.startTransaction();
      // One transaction: readers keep the previous findings until the new set
      // is complete. The pool's 30 s statement timeout is lifted for it.
      await runner.query(`SET LOCAL statement_timeout = 0`);
      await runner.query(`SET LOCAL work_mem = '32MB'`);
      const lock = (await runner.query(
        `SELECT pg_try_advisory_xact_lock(hashtext('pim_analysis')) AS locked`,
      )) as PimRow[];
      if (lock[0]?.locked !== true)
        throw new Error('Another analysis run holds the lock');
      const query: PimQuery = (sql, params) => runner.query(sql, params);
      // Sources were refreshed above, in slices.
      const result = await runPimAnalysis(query, {
        refreshSources: false,
        log: (m) => this.logger.log(`PIM analysis ${runId}: ${m}`),
      });
      await runner.commitTransaction();
      await this.rows(
        `UPDATE pim_analysis_runs SET status = 'completed', finished_at = now(),
           product_count = $2, issue_count = $3, suggestion_count = $4, summary = $5::jsonb
         WHERE id = $1`,
        [
          runId,
          result.productCount,
          result.issueCount,
          result.suggestionCount,
          JSON.stringify(withRefreshStats(result.summary, refreshed)),
        ],
      );
      this.facetCache.clear();
      this.logger.log(
        `PIM analysis ${runId}: ${result.productCount} products, ${result.issueCount} findings, ${result.suggestionCount} suggestions`,
      );
    } catch (error) {
      if (runner.isTransactionActive)
        await runner.rollbackTransaction().catch(() => undefined);
      const message = String((error as Error).message ?? error).slice(0, 2000);
      this.logger.error(`PIM analysis ${runId} failed: ${message}`);
      await this.rows(
        `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
        [runId, message],
      ).catch(() => undefined);
    } finally {
      await runner.release().catch(() => undefined);
      this.afterRun();
    }
  }

  /** Start the run that was asked for while this one was going, if any. */
  private afterRun() {
    if (!this.rerun.requested) return;
    const refresh = this.rerun.refresh;
    this.rerun = { requested: false, refresh: false };
    void this.startAnalysis(null, refresh ? 'manual' : 'rerun').catch(
      (error: Error) =>
        this.logger.error(
          `PIM follow-up analysis failed to start: ${error.message}`,
        ),
    );
  }

  // ── Enrichment ────────────────────────────────────────────────────────

  async suggestions(dto: PimSuggestionQueryDto) {
    const clauses = [`s.status = $1`];
    const params: unknown[] = [dto.status ?? 'pending'];
    if (dto.rule) {
      params.push(dto.rule);
      clauses.push(`s.rule = $${params.length}`);
    }
    const where = `WHERE ${clauses.join(' AND ')}`;
    const pageSize = dto.pageSize ?? 50;
    const page = dto.page ?? 1;
    const [rows, [{ n }], groups] = await Promise.all([
      this.rows(
        `SELECT s.id::text AS id, s.product_id::text AS "productId", p.sku, p.title,
                s.field, s.rule, s.current_value AS "currentValue",
                s.suggested_value AS "suggestedValue", s.confidence::float8 AS confidence,
                s.status, s.decided_at AS "decidedAt"
         FROM pim_enrichment_suggestions s JOIN pim_products p ON p.id = s.product_id
         ${where} ORDER BY s.confidence DESC, s.id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, (page - 1) * pageSize],
      ),
      this.rows(
        `SELECT count(*)::int AS n FROM pim_enrichment_suggestions s ${where}`,
        params,
      ),
      this.rows(
        `SELECT rule, count(*) FILTER (WHERE status = 'pending')::int AS pending,
                count(*) FILTER (WHERE status = 'applied')::int AS applied,
                count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
                round(avg(confidence)::numeric, 2)::float8 AS confidence
         FROM pim_enrichment_suggestions GROUP BY rule`,
      ),
    ]);
    const byRule = new Map(
      (groups as Array<Record<string, unknown>>).map((g) => [
        String(g.rule),
        g,
      ]),
    );
    return {
      total: n,
      page,
      pageSize,
      items: rows,
      rules: PIM_SUGGESTION_RULES.map(({ rule, label, field, basis }) => ({
        rule,
        label,
        field,
        basis,
        pending: Number(byRule.get(rule)?.pending ?? 0),
        applied: Number(byRule.get(rule)?.applied ?? 0),
        rejected: Number(byRule.get(rule)?.rejected ?? 0),
        confidence:
          (byRule.get(rule)?.confidence as number | undefined) ?? null,
      })),
    };
  }

  private selection(dto: PimSuggestionDecisionDto): {
    sql: string;
    params: unknown[];
  } {
    const hasIds = Array.isArray(dto.ids) && dto.ids.length > 0;
    if (hasIds === Boolean(dto.rule))
      throw new BadRequestException('Give either ids or rule');
    if (dto.rule && !PIM_SUGGESTION_RULES_BY_KEY.has(dto.rule))
      throw new BadRequestException('Unknown rule');
    const params: unknown[] = [hasIds ? dto.ids : dto.rule];
    let sql = hasIds ? `id = ANY($1::bigint[])` : `rule = $1`;
    if (dto.minConfidence !== undefined) {
      params.push(dto.minConfidence);
      sql += ` AND confidence >= $2`;
    }
    return { sql, params };
  }

  async rejectSuggestions(
    dto: PimSuggestionDecisionDto,
    userId: string | null,
  ) {
    const { sql, params } = this.selection(dto);
    const rows = await this.rows(
      `UPDATE pim_enrichment_suggestions SET status = 'rejected', decided_by = $${params.length + 1},
              decided_at = now() WHERE status = 'pending' AND ${sql} RETURNING id`,
      [...params, userId],
    );
    return { rejected: rowCount(rows) };
  }

  /**
   * Writes the chosen suggestions into the products. Set-based, one
   * transaction. `enriched` records which rule filled which field, so the
   * value is shown as enriched and a later import does not blank it.
   */
  async applySuggestions(dto: PimSuggestionDecisionDto, userId: string | null) {
    const { sql, params } = this.selection(dto);
    const runner = this.db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      // A whole rule can touch 100,000 products.
      await runner.query(`SET LOCAL statement_timeout = '600s'`);
      const query: PimQuery = (q, p) => runner.query(q, p);
      const applied = await applyPimSuggestions(query, sql, params, userId);
      await runner.commitTransaction();
      this.facetCache.clear();
      // Findings and scores depend on the values just written.
      const analysis =
        applied > 0 ? await this.startAnalysis(userId, 'enrichment') : null;
      return {
        applied,
        analysisStarted: analysis?.started ?? false,
        analysisQueued: analysis?.queued ?? false,
      };
    } catch (error) {
      await runner.rollbackTransaction().catch(() => undefined);
      throw error;
    } finally {
      await runner.release();
    }
  }
}

/** node-postgres returns `[rows, count]` for UPDATE … RETURNING through TypeORM. */
function rowCount(result: unknown): number {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  )
    return result[1];
  return Array.isArray(result) ? result.length : 0;
}

function publicRule(code: string) {
  const rule = PIM_RULES_BY_CODE.get(code);
  return rule
    ? {
        code,
        label: rule.label,
        kind: rule.kind,
        severity: rule.severity,
        ebay: rule.ebay,
        weight: rule.weight,
        fix: rule.fix,
      }
    : {
        code,
        label: code,
        kind: 'anomaly',
        severity: 'info',
        ebay: null,
        weight: 0,
        fix: '',
      };
}

const severityOrder = (rule: { ebay: string | null; severity: string }) =>
  (rule.ebay === 'blocker' ? 0 : rule.ebay === 'optimize' ? 10 : 20) +
  (rule.severity === 'critical' ? 0 : rule.severity === 'warning' ? 1 : 2);
