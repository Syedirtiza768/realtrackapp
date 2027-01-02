import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { SearchQueryDto } from './dto/search-query.dto';
import { ListingRecord } from './listing-record.entity';
import { StoreAccessService } from '../channels/store-access.service.js';
import { User } from '../auth/entities/user.entity.js';
import { TeamsService } from '../teams/teams.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import { listingVerticalFilter } from './utils/listing-vertical-filter.js';
import { studioDayFilter } from './utils/studio-day-filter.js';
import { looksLikeWholeSku, skuOnlyMatchWhere } from './utils/sku-fast-path.js';
import { AutomotiveAccessScopeService } from '../auth/automotive-access-scope.service.js';
import {
  computeMissingFields,
  ENRICHMENT_STATUS_SQL,
  enrichmentStatusFromState,
  MISSING_FIELD_COUNT_SQL,
  parsePhotoUrls,
  PHOTO_COUNT_SQL,
  type EnrichmentStatus,
} from './utils/intake-fields.js';

/* ── Simple in-memory cache ───────────────────────────────── */
interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

class MemCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private maxSize = 200;

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.data as T;
  }

  set<T>(key: string, data: T, ttlMs: number): void {
    // Evict oldest entries if over limit
    if (this.store.size >= this.maxSize) {
      const firstKey = this.store.keys().next().value;
      if (firstKey) this.store.delete(firstKey);
    }
    this.store.set(key, { data, expiresAt: Date.now() + ttlMs });
  }
}

/* ── Types ────────────────────────────────────────────────── */

export interface SearchResult {
  total: number;
  limit: number;
  offset: number;
  nextCursor: string | null;
  queryTimeMs: number;
  items: SearchItem[];
}

export interface SearchItem {
  id: string;
  customLabelSku: string | null;
  title: string | null;
  cBrand: string | null;
  cType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  startPrice: string | null;
  quantity: string | null;
  conditionId: string | null;
  itemPhotoUrl: string | null;
  cManufacturerPartNumber: string | null;
  cOeOemPartNumber: string | null;
  location: string | null;
  format: string | null;
  sourceFileName: string | null;
  importedAt: string;
  description: string | null;
  cFeatures: string | null;
  pEpid: string | null;
  pUpc: string | null;
  marketplace: string | null;
  /** All marketplaces this SKU appears in (set when groupBySku is on). */
  marketplaces: string[] | null;
  pipelineJobId: string | null;
  teamId: string | null;
  teamName: string | null;
  teamColor: string | null;
  /** Workflow status for catalog table, including catalog review holds. */
  catalogStatus: CatalogListingStatus;
  /** True when the linked catalog product is on review or lifecycle hold. */
  publishBlocked: boolean;
  shippingProfileName: string | null;
  /** FTS relevance score (0-1+), null if no search query */
  relevanceScore: number | null;
  /** Headline with <mark> tags around matched terms */
  titleHighlight: string | null;
  /** Workbench columns, only with `include=intake` (Phase 3 slice 3f). */
  intake?: IntakeFields | null;
}

/** The Intake view's per-row columns (`include=intake`). */
export interface IntakeFields {
  origin: string | null;
  weight: number | null;
  version: number | null;
  photoCount: number;
  missingFields: string[];
  enrichmentStatus: EnrichmentStatus;
  failureReason: string | null;
  fitmentCount: number;
  pipelineJobStatus: string | null;
}

export type CatalogListingStatus =
  | 'published'
  | 'ready_to_publish'
  | 'need_images'
  | 'needs_review';

/** Most parts the review list loads at once. */
export const REVIEW_ROW_LIMIT = 10_000;

export interface ReviewRow {
  id: string;
  version: number;
  sku: string | null;
  title: string | null;
  price: string | null;
  quantity: string | null;
  conditionId: string | null;
  brand: string | null;
  mpn: string | null;
  oem: string | null;
  partType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  location: string | null;
  marketplace: string | null;
  marketplaces: string[] | null;
  photo: string | null;
  photoCount: number;
  hasDescription: boolean;
  catalogStatus: CatalogListingStatus;
  reviewStatus: 'reviewed' | 'follow_up' | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export interface ReviewRows {
  total: number;
  limit: number;
  rows: ReviewRow[];
}

const REVIEW_COLUMNS = [
  'id',
  'version',
  'customLabelSku',
  'title',
  'startPrice',
  'quantity',
  'conditionId',
  'cBrand',
  'cManufacturerPartNumber',
  'cOeOemPartNumber',
  'cType',
  'categoryId',
  'categoryName',
  'location',
  'marketplace',
  'itemPhotoUrl',
  'status',
  'publishedAt',
  'ebayListingId',
  'shopifyProductId',
];

export interface SuggestionResult {
  suggestions: Suggestion[];
  queryTimeMs: number;
}

export interface Suggestion {
  type: 'sku' | 'title' | 'brand' | 'category' | 'mpn';
  value: string;
  label: string;
  /** How many listings match */
  count?: number;
  /** match score */
  score: number;
}

export interface DynamicFacets {
  brands: FacetBucket[];
  categories: CategoryFacetBucket[];
  conditions: FacetBucket[];
  types: FacetBucket[];
  sourceFiles: FacetBucket[];
  formats: FacetBucket[];
  locations: FacetBucket[];
  mpns: FacetBucket[];
  makes: FacetBucket[];
  models: FacetBucket[];
  pipelineJobs: FacetBucket[];
  marketplaces: FacetBucket[];
  teams: TeamFacetBucket[];
  shippingProfiles: FacetBucket[];
  priceRange: { min: number | null; max: number | null };
  totalFiltered: number;
  queryTimeMs: number;
}

export interface TeamFacetBucket extends FacetBucket {
  label: string;
  color?: string;
}

export interface FacetBucket {
  value: string;
  count: number;
}

export interface CategoryFacetBucket extends FacetBucket {
  id: string;
}

/** A facet filter as a condition on `r`; each facet skips its own. */
interface FacetFilter {
  key: FacetFilterKey;
  sql: string;
  params: Record<string, string | string[]>;
}

type FacetFilterKey =
  | 'brand'
  | 'category'
  | 'categoryName'
  | 'condition'
  | 'type'
  | 'sourceFile'
  | 'format'
  | 'location'
  | 'mpn'
  | 'make'
  | 'model'
  | 'pipelineJob'
  | 'marketplace'
  | 'team'
  | 'shippingProfile';

/** The one row the facet query returns. */
type FacetRow = Omit<
  DynamicFacets,
  'priceRange' | 'totalFiltered' | 'queryTimeMs'
> & { totals: { min: number | null; max: number | null; total: number } };

/* ── Helper: split comma-separated filter into trimmed array ── */
function splitFilter(val: string | undefined): string[] {
  if (!val?.trim()) return [];
  return val
    .split(',')
    .map((v) => v.trim().replace(/^[\s.]+|[\s.]+$/g, ''))
    .filter(Boolean);
}

/** Safely cast startPrice to numeric, handling European comma format ("139,99" → 139.99) */
const SAFE_PRICE = `NULLIF(REPLACE(r."startPrice", ',', '.'), '')::numeric`;

/** Escape `%`, `_`, and `\` for use in `ILIKE ... ESCAPE '\\'` */
function escapeForLike(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

const PUBLISHED_SQL = `(
  r.status = 'published'
  OR r."publishedAt" IS NOT NULL
  OR (r."ebayListingId" IS NOT NULL AND r."ebayListingId" != '')
  OR (r."shopifyProductId" IS NOT NULL AND r."shopifyProductId" != '')
  OR EXISTS (
    SELECT 1 FROM listing_channel_instances lci
    WHERE lci.listing_id = r.id AND lci.sync_status = 'synced'
  )
  OR EXISTS (
    SELECT 1 FROM ebay_published_listings epl
    WHERE epl.sku = r."customLabelSku" AND epl.listing_status = 'active'
      AND r."ebayListingId" IS NOT NULL AND r."ebayListingId" != ''
  )
)`;

const HAS_IMAGE_SQL = `(r."itemPhotoUrl" IS NOT NULL AND r."itemPhotoUrl" != '')`;

const HAS_CHANNEL_INSTANCE_SQL = `(SELECT EXISTS(SELECT 1 FROM listing_channel_instances lci WHERE lci.listing_id = r.id AND lci.sync_status = 'synced'))`;

const HAS_EBAY_PUBLISHED_SQL = `(SELECT EXISTS(SELECT 1 FROM ebay_published_listings epl WHERE epl.sku = r."customLabelSku" AND epl.listing_status = 'active' AND r."ebayListingId" IS NOT NULL AND r."ebayListingId" != ''))`;

/** Fitment count the workbench showed: max(part_fitments rows, catalogue fitment entries). */
const FITMENT_COUNT_SQL = `GREATEST(
  (SELECT COUNT(*) FROM part_fitments f WHERE f.listing_id = r.id),
  COALESCE((
    SELECT MAX(CASE WHEN jsonb_typeof(cp.fitment_data) = 'array' THEN jsonb_array_length(cp.fitment_data) ELSE 0 END)
    FROM catalog_products cp WHERE cp.sku = r."customLabelSku"
  ), 0)
)::int`;

/**
 * Full-text match as an index lookup (`idx_listing_search_vector`). Inside an
 * OR with SKU and fuzzy conditions Postgres cannot use the index, so a plain
 * `r."searchVector" @@ ...` unpacked the stored vector of every listing
 * (6.9 s on production against 0.15 s, same rows).
 */
const FULL_TEXT_MATCH_SQL = `r.id IN (
  SELECT fts.id FROM listing_records fts
  WHERE fts."searchVector" @@ websearch_to_tsquery('english', :q)
     OR fts."searchVector" @@ to_tsquery('english', :prefixQ)
)`;

const RELEVANCE_SQL = `GREATEST(
  ts_rank_cd(COALESCE(r."searchVector", ''::tsvector), websearch_to_tsquery('english', :q), 32),
  ts_rank_cd(COALESCE(r."searchVector", ''::tsvector), to_tsquery('english', :prefixQ), 32)
)`;

const SKU_BOOST_SQL = `CASE WHEN LOWER(r."customLabelSku") = LOWER(:q) THEN 100
  WHEN LOWER(r."customLabelSku") LIKE LOWER(:qPrefix) THEN 50
  ELSE 0
END`;

/**
 * The list's text match: full text, exact/prefix SKU, fuzzy title/SKU
 * (similarity), and an ILIKE fallback for rows without a searchVector.
 * Unchanged by slice 3f. Trigram indexes were tried on a copy of prod
 * (2026-12-19): at the 0.15 title threshold the title index returns ~25k
 * candidate rows to recheck, so a typed search was no faster. Making it fast
 * needs a search behaviour change (higher threshold or word similarity).
 */
function textMatchWhere(
  q: string,
  skuOnly = false,
): {
  sql: string;
  params: Record<string, string>;
} {
  const prefixTerms = q
    .replace(/[^\w\s-]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `${t}:*`)
    .join(' & ');
  // The sort selects (relevance, SKU boost, title similarity) still use these.
  const sortParams = {
    q,
    prefixQ: prefixTerms || q,
    qPrefix: `${q}%`,
    qContains: `%${escapeForLike(q)}%`,
  };
  if (skuOnly) {
    // Whole-SKU fast path: index lookup instead of the fuzzy table scan.
    const sku = skuOnlyMatchWhere(q);
    return { sql: sku.sql, params: { ...sortParams, ...sku.params } };
  }
  return {
    sql: `(
      ${FULL_TEXT_MATCH_SQL}
      OR LOWER(r."customLabelSku") = LOWER(:q)
      OR LOWER(r."customLabelSku") LIKE LOWER(:qPrefix)
      OR COALESCE(similarity(COALESCE(r.title, ''), :q), 0) > 0.15
      OR COALESCE(similarity(COALESCE(r."customLabelSku", ''), :q), 0) > 0.3
      OR (
        r."searchVector" IS NULL AND (
          COALESCE(r.title, '') ILIKE :qContains ESCAPE '\\'
          OR COALESCE(r."cBrand", '') ILIKE :qContains ESCAPE '\\'
          OR COALESCE(r."customLabelSku", '') ILIKE :qContains ESCAPE '\\'
          OR COALESCE(r."cManufacturerPartNumber", '') ILIKE :qContains ESCAPE '\\'
        )
      )
    )`,
    params: sortParams,
  };
}

/** Catalog review and lifecycle holds make an automotive listing ineligible to publish. */
const PUBLISH_BLOCKED_SQL = `EXISTS (
  SELECT 1
  FROM catalog_products cp
  WHERE cp.sku = r."customLabelSku"
    AND (cp.organization_id IS NULL OR cp.organization_id = r.organization_id)
    AND (cp.vertical IS NULL OR cp.vertical = 'automotive')
    AND (
      cp.manual_review = TRUE
      OR cp.vertical_validation_status IN (
        'needs_review', 'deleted', 'quarantined', 'blocked', 'rejected'
      )
    )
)`;

const SAFE_QTY = `COALESCE(
  r."quantityNum",
  NULLIF(REPLACE(r.quantity, ',', '.'), '')::numeric,
  0
)`;

/** Rows in any of the chosen stock levels, or null when none is chosen. */
function stockLevelSql(levels: string[]): string | null {
  const clauses: string[] = [];
  if (levels.includes('in_stock')) clauses.push(`${SAFE_QTY} > 0`);
  if (levels.includes('out_of_stock')) clauses.push(`${SAFE_QTY} <= 0`);
  if (levels.includes('low_stock')) {
    clauses.push(`(${SAFE_QTY} > 0 AND ${SAFE_QTY} <= 2)`);
  }
  return clauses.length ? `(${clauses.join(' OR ')})` : null;
}

/** Rows in any of the chosen catalogue statuses, or null when none is chosen. */
function catalogStatusSql(statuses: string[]): string | null {
  const clauses: string[] = [];
  if (statuses.includes('needs_review')) clauses.push(PUBLISH_BLOCKED_SQL);
  if (statuses.includes('published')) {
    clauses.push(`(${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL})`);
  }
  if (statuses.includes('need_images')) {
    clauses.push(
      `(NOT ${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL} AND NOT ${HAS_IMAGE_SQL})`,
    );
  }
  if (statuses.includes('ready_to_publish')) {
    clauses.push(
      `(NOT ${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL} AND ${HAS_IMAGE_SQL})`,
    );
  }
  return clauses.length ? `(${clauses.join(' OR ')})` : null;
}

/**
 * Dedup key for SKU grouping: rows sharing a (trimmed) customLabelSku collapse
 * into one; rows without a SKU key on their own id so they never merge.
 */
const DEDUP_KEY = `CASE
  WHEN btrim(COALESCE(r."customLabelSku", '')) = '' THEN 'ID:' || r.id::text
  ELSE 'SKU:' || btrim(r."customLabelSku")
END`;

/**
 * Which sibling row represents the SKU: prefer the US marketplace, then rows
 * that actually carry a title / image / marketplace / team, then stable by id.
 * Mirrors the previous client-side dedup preference.
 */
const DEDUP_PREF = `(r.marketplace = 'US') DESC,
  (NULLIF(r.title, '') IS NOT NULL) DESC,
  (NULLIF(r."itemPhotoUrl", '') IS NOT NULL) DESC,
  (NULLIF(r.marketplace, '') IS NOT NULL) DESC,
  (r.team_id IS NOT NULL) DESC,
  r.id ASC`;

/** Parse a Postgres text[] of sibling marketplaces into a clean sorted list. */
function parseSkuMarketplaces(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const cleaned = [
    ...new Set(
      v.filter((x): x is string => typeof x === 'string' && x.trim() !== ''),
    ),
  ].sort();
  return cleaned.length ? cleaned : null;
}

function deriveCatalogStatus(row: {
  status?: string | null;
  publishedAt?: Date | string | null;
  ebayListingId?: string | null;
  shopifyProductId?: string | null;
  itemPhotoUrl?: string | null;
  hasChannelInstance?: boolean;
  hasEbayPublishedListing?: boolean;
  publishBlocked?: boolean;
}): CatalogListingStatus {
  if (row.publishBlocked === true) return 'needs_review';

  const isPublished =
    row.status === 'published' ||
    row.publishedAt != null ||
    (row.ebayListingId != null && String(row.ebayListingId).trim() !== '') ||
    (row.shopifyProductId != null &&
      String(row.shopifyProductId).trim() !== '') ||
    row.hasChannelInstance === true ||
    row.hasEbayPublishedListing === true;

  if (isPublished) return 'published';

  const hasImage =
    row.itemPhotoUrl != null && String(row.itemPhotoUrl).trim() !== '';
  if (!hasImage) return 'need_images';

  return 'ready_to_publish';
}

/* ────────────────────────────────────────────────────────────── */

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
  private readonly facetCache = new MemCache();
  private readonly searchCache = new MemCache();
  private readonly facetsInFlight = new Map<string, Promise<DynamicFacets>>();

  constructor(
    @InjectRepository(ListingRecord)
    private readonly repo: Repository<ListingRecord>,
    private readonly storeAccess: StoreAccessService,
    private readonly teamsService: TeamsService,
    private readonly rbac: RbacService,
    private readonly automotiveScope: AutomotiveAccessScopeService,
  ) {}

  /**
   * True when the query is exactly an existing SKU (any listing, not deleted):
   * the search then takes the whole-SKU fast path (`sku-fast-path.ts`).
   * One index lookup on `idx_listing_records_lower_sku`.
   */
  private async isWholeSku(q: string): Promise<boolean> {
    if (!looksLikeWholeSku(q)) return false;
    const rows: unknown[] = await this.repo.query(
      `SELECT 1 FROM listing_records WHERE LOWER("customLabelSku") = $1 AND "deletedAt" IS NULL LIMIT 1`,
      [q.trim().toLowerCase()],
    );
    return rows.length > 0;
  }

  /* ──────────────────────────────────────────────────────────
   * SEARCH — main search endpoint
   * Combines: FTS ranking, exact SKU boost, fuzzy fallback,
   *           multi-select filters, range filters, sorting
   * ──────────────────────────────────────────────────────── */
  async search(dto: SearchQueryDto, user?: User): Promise<SearchResult> {
    const start = Date.now();
    const limit = Math.min(Number(dto.limit ?? 60), 500);
    const offset = Number(dto.offset ?? 0);
    const groupBySku = dto.groupBySku === '1';
    const includeIntake = dto.include === 'intake';
    const { q, hasQuery, sort, text, filtered } = await this.prepareFilter(
      dto,
      user,
    );

    /** The full item columns plus the per-row status checks. */
    const selectFull = (qb: SelectQueryBuilder<ListingRecord>) => {
      qb.select([
        'r.id',
        'r.customLabelSku',
        'r.title',
        'r.cBrand',
        'r.cType',
        'r.categoryId',
        'r.categoryName',
        'r.startPrice',
        'r.quantity',
        'r.conditionId',
        'r.itemPhotoUrl',
        'r.cManufacturerPartNumber',
        'r.cOeOemPartNumber',
        'r.location',
        'r.format',
        'r.sourceFileName',
        'r.importedAt',
        'r.description',
        'r.cFeatures',
        'r.pEpid',
        'r.pUpc',
        'r.marketplace',
        'r.pipelineJobId',
        'r.teamId',
        'r.status',
        'r.publishedAt',
        'r.ebayListingId',
        'r.shopifyProductId',
        'r.shippingProfileName',
        ...(includeIntake
          ? [
              'r.origin',
              'r.weight',
              'r.version',
              'r.enrichmentStage',
              'r.enrichmentLastFailureReason',
              'r.startPriceNum',
              'r.quantityNum',
            ]
          : []),
      ]);
      qb.addSelect('tm.name', 'teamName');
      qb.addSelect('tm.color', 'teamColor');
      qb.addSelect(HAS_CHANNEL_INSTANCE_SQL, 'hasChannelInstance');
      qb.addSelect(HAS_EBAY_PUBLISHED_SQL, 'hasEbayPublishedListing');
      qb.addSelect(PUBLISH_BLOCKED_SQL, 'publishBlocked');
      if (text) {
        qb.addSelect(RELEVANCE_SQL, 'relevanceScore');
        qb.addSelect(
          `ts_headline('english', COALESCE(r.title, ''),
            websearch_to_tsquery('english', :q),
            'StartSel=<mark>, StopSel=</mark>, MaxWords=60, MinWords=20, MaxFragments=1')`,
          'titleHighlight',
        );
        qb.addSelect(SKU_BOOST_SQL, 'skuBoost');
        qb.setParameters(text.params);
      }
      return qb;
    };

    const run = async (
      repo: Repository<ListingRecord>,
    ): Promise<{
      // Raw rows keep TypeORM's `r_<column>` aliases; mapped to SearchItem below.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      raw: Record<string, any>[];
      total: number;
      marketplacesById: Map<string, unknown>;
    }> => {
      if (!groupBySku) {
        /* -- Raw-row path (no SKU grouping) -------------------- */
        const qb = selectFull(filtered(repo));
        switch (sort) {
          case 'relevance':
            if (hasQuery) {
              qb.orderBy('"skuBoost"', 'DESC');
              qb.addOrderBy('"relevanceScore"', 'DESC');
              qb.addOrderBy(`similarity(r.title, :q)`, 'DESC');
            } else {
              qb.orderBy('r.importedAt', 'DESC');
            }
            break;
          case 'price_asc':
            qb.orderBy(SAFE_PRICE, 'ASC', 'NULLS LAST');
            break;
          case 'price_desc':
            qb.orderBy(SAFE_PRICE, 'DESC', 'NULLS LAST');
            break;
          case 'oldest':
            qb.orderBy('r.importedAt', 'ASC');
            break;
          case 'title_asc':
            qb.orderBy('r.title', 'ASC', 'NULLS LAST');
            break;
          case 'title_desc':
            qb.orderBy('r.title', 'DESC', 'NULLS LAST');
            break;
          case 'sku_asc':
            qb.orderBy('r."customLabelSku"', 'ASC', 'NULLS LAST');
            break;
          case 'sku_desc':
            qb.orderBy('r."customLabelSku"', 'DESC', 'NULLS LAST');
            break;
          // team / condition / stock / status / ebay / image / Intake sorts are
          // only implemented for the SKU-grouped path the catalog grid uses;
          // other (ungrouped) callers fall back to newest-first.
          case 'newest':
          default:
            qb.orderBy('r.importedAt', 'DESC');
            break;
        }
        qb.addOrderBy('r.id', 'ASC'); // stable tie-breaker
        qb.offset(offset).limit(limit);
        qb.addSelect('COUNT(*) OVER()', 'totalCount');
        const rows: Array<Record<string, unknown>> = await qb.getRawMany();
        return {
          raw: rows,
          total: rows.length > 0 ? parseInt(String(rows[0].totalCount), 10) : 0,
          marketplacesById: new Map<string, unknown>(),
        };
      }

      /* -- SKU-grouped path (the catalog grid) -----------------
       * Siblings of one SKU collapse into one row, so `total` and paging
       * count unique SKUs. Step 1 picks the page on narrow rows: only the
       * id, the sort key and the window functions, never descriptions or
       * the per-row status checks. On prod (48k automotive rows) this took
       * the default list from ~4.7 s (wide rows sorted on disk) to ~0.9 s.
       * Step 2 loads the full columns for the page's rows only.
       * ----------------------------------------------------- */
      const pageRows = await this.pageOfSkus(
        repo,
        filtered,
        sort,
        hasQuery,
        text,
        offset,
        limit,
      );
      if (pageRows.length === 0) {
        return {
          raw: [],
          total: 0,
          marketplacesById: new Map<string, unknown>(),
        };
      }

      const pageIds = pageRows.map((p) => p.id);
      const full = selectFull(
        repo
          .createQueryBuilder('r')
          .leftJoin('teams', 'tm', 'tm.id = r.team_id'),
      );
      full.where('r.id IN (:...pageIds)', { pageIds });
      const fullRows: Array<Record<string, unknown>> = await full.getRawMany();
      const byId = new Map(fullRows.map((row) => [String(row.r_id), row]));
      return {
        raw: pageIds.map((id) => byId.get(id)).filter(Boolean) as Array<
          Record<string, unknown>
        >,
        total: parseInt(pageRows[0].totalCount, 10),
        marketplacesById: new Map(
          pageRows.map((p) => [p.id, p.skuMarketplaces]),
        ),
      };
    };
    const { raw, total, marketplacesById } = await run(this.repo);

    const intakeById = includeIntake
      ? await this.loadIntakeFields(raw)
      : new Map<string, IntakeFields>();

    // Map raw results into typed items
    const items: SearchItem[] = raw.map((row) => ({
      id: row.r_id,
      customLabelSku: row.r_customLabelSku ?? null,
      title: row.r_title ?? null,
      cBrand: row.r_cBrand ?? null,
      cType: row.r_cType ?? null,
      categoryId: row.r_categoryId ?? null,
      categoryName: row.r_categoryName ?? null,
      startPrice: row.r_startPrice ?? null,
      quantity: row.r_quantity ?? null,
      conditionId: row.r_conditionId ?? null,
      itemPhotoUrl: row.r_itemPhotoUrl ?? null,
      cManufacturerPartNumber: row.r_cManufacturerPartNumber ?? null,
      cOeOemPartNumber: row.r_cOeOemPartNumber ?? null,
      location: row.r_location ?? null,
      format: row.r_format ?? null,
      sourceFileName: row.r_sourceFileName ?? null,
      importedAt: String(row.r_importedAt ?? ''),
      description: row.r_description ?? null,
      cFeatures: row.r_cFeatures ?? null,
      pEpid: row.r_pEpid ?? null,
      pUpc: row.r_pUpc ?? null,
      marketplace: row.r_marketplace ?? null,
      marketplaces: groupBySku
        ? parseSkuMarketplaces(marketplacesById.get(row.r_id))
        : null,
      pipelineJobId: row.r_pipelineJobId ?? row.r_pipeline_job_id ?? null,
      teamId: row.r_teamId ?? row.r_team_id ?? null,
      teamName: row.teamName ?? null,
      teamColor: row.teamColor ?? null,
      shippingProfileName: row.r_shippingProfileName ?? null,
      ebayListingId: row.r_ebayListingId ?? null,
      publishBlocked: row.publishBlocked === true,
      catalogStatus: deriveCatalogStatus({
        status: row.r_status,
        publishedAt: row.r_publishedAt,
        ebayListingId: row.r_ebayListingId,
        shopifyProductId: row.r_shopifyProductId,
        itemPhotoUrl: row.r_itemPhotoUrl,
        hasChannelInstance: row.hasChannelInstance === true,
        hasEbayPublishedListing: row.hasEbayPublishedListing === true,
        publishBlocked: row.publishBlocked === true,
      }),
      relevanceScore: hasQuery ? parseFloat(row.relevanceScore ?? '0') : null,
      titleHighlight: hasQuery ? (row.titleHighlight ?? null) : null,
      ...(includeIntake ? { intake: intakeById.get(row.r_id) ?? null } : {}),
    }));

    // Next cursor for infinite scroll
    const nextCursor = items.length === limit ? String(offset + limit) : null;

    return {
      total,
      limit,
      offset,
      nextCursor,
      queryTimeMs: Date.now() - start,
      items,
    };
  }

  /** Every WHERE of a search, ready to apply to a fresh query builder. */
  private async prepareFilter(dto: SearchQueryDto, user?: User) {
    const q = dto.q?.trim() || '';
    const hasQuery = q.length > 0;
    const sort = dto.sort ?? (hasQuery ? 'relevance' : 'newest');
    const text = hasQuery ? textMatchWhere(q, await this.isWholeSku(q)) : null;
    const needsPipelineJoin =
      splitFilter(dto.enrichment).length > 0 || sort.startsWith('enrichment_');

    // Access scope is resolved before the (optional) transaction opens.
    const accessFilter = await this.buildStoreFilterSql(user);
    const verticalFilter = listingVerticalFilter(dto.vertical);
    const teamScope = await this.resolveTeamScopeIds(dto, user);

    const filtered = (repo: Repository<ListingRecord>) => {
      const qb = repo.createQueryBuilder('r');
      qb.leftJoin('teams', 'tm', 'tm.id = r.team_id');
      if (needsPipelineJoin) {
        qb.leftJoin('pipeline_jobs', 'pj', 'pj.id = r.pipeline_job_id');
      }
      qb.where('r."deletedAt" IS NULL');
      if (text) qb.andWhere(text.sql, text.params);
      if (dto.exactSku?.trim()) {
        qb.andWhere('LOWER(r."customLabelSku") = LOWER(:exactSku)', {
          exactSku: dto.exactSku.trim(),
        });
      }
      this.applyMultiFilters(qb, dto);
      this.applyExtendedFilters(qb, dto);
      this.applyIntakeFilters(qb, dto);
      if (dto.minPrice != null) {
        qb.andWhere(`${SAFE_PRICE} >= :minPrice`, { minPrice: dto.minPrice });
      }
      if (dto.maxPrice != null) {
        qb.andWhere(`${SAFE_PRICE} <= :maxPrice`, { maxPrice: dto.maxPrice });
      }
      if (dto.hasImage === '1') {
        qb.andWhere(`r."itemPhotoUrl" IS NOT NULL AND r."itemPhotoUrl" != ''`);
      }
      if (dto.hasPrice === '1') {
        qb.andWhere(`r."startPrice" IS NOT NULL AND r."startPrice" != ''`);
      }
      // Organization, vertical (Auto Parts sends vertical=automotive) and store access.
      if (accessFilter) qb.andWhere(accessFilter.sql, accessFilter.params);
      if (verticalFilter)
        qb.andWhere(verticalFilter.sql, verticalFilter.params);
      if (teamScope !== null) {
        if (teamScope.length === 0) qb.andWhere('1 = 0');
        else
          qb.andWhere('r.team_id IN (:...teamScopeIds)', {
            teamScopeIds: teamScope,
          });
      }
      return qb;
    };

    return { q, hasQuery, sort, text, filtered };
  }

  /* -- SKU-grouped paging (the catalog grid and the review list) ------
   * Siblings of one SKU collapse into one row, so `total` and paging
   * count unique SKUs. This picks the page on narrow rows: only the id, the
   * sort key and the window functions, never descriptions or the per-row
   * status checks. On prod (48k automotive rows) this took the default list
   * from ~4.7 s (wide rows sorted on disk) to ~0.9 s.
   * ------------------------------------------------------------------- */
  private async pageOfSkus(
    repo: Repository<ListingRecord>,
    filtered: (
      repo: Repository<ListingRecord>,
    ) => SelectQueryBuilder<ListingRecord>,
    sort: string,
    hasQuery: boolean,
    text: ReturnType<typeof textMatchWhere> | null,
    offset: number,
    limit: number,
  ): Promise<
    Array<{ id: string; skuMarketplaces: unknown; totalCount: string }>
  > {
    const inner = filtered(repo);
    inner.select(['r.id', 'r.importedAt']);
    this.addSortKeySelects(inner, sort, hasQuery);
    if (text) inner.setParameters(text.params);
    inner.addSelect(
      `ROW_NUMBER() OVER (PARTITION BY ${DEDUP_KEY} ORDER BY ${DEDUP_PREF})`,
      'rn',
    );
    inner.addSelect(
      `array_agg(r.marketplace) OVER (PARTITION BY ${DEDUP_KEY})`,
      'skuMarketplaces',
    );
    const [innerSql, innerParams] = inner.getQueryAndParameters() as [
      string,
      unknown[],
    ];
    const orderSql = this.buildDedupOrderSql(sort, hasQuery);
    const offIdx = innerParams.length + 1;
    const limIdx = innerParams.length + 2;
    return repo.query(
      `SELECT sub."r_id" AS "id", sub."skuMarketplaces", COUNT(*) OVER() AS "totalCount" ` +
        `FROM (${innerSql}) sub ` +
        `WHERE sub."rn" = 1 ` +
        `ORDER BY ${orderSql} ` +
        `OFFSET $${offIdx} LIMIT $${limIdx}`,
      [...innerParams, offset, limit],
    );
  }

  /**
   * Every part matching the filters, one row per SKU, as the narrow rows the
   * review list edits in place. No descriptions: 10,000 of them would not fit
   * in one response.
   */
  async reviewRows(dto: SearchQueryDto, user?: User): Promise<ReviewRows> {
    const { hasQuery, sort, text, filtered } = await this.prepareFilter(
      dto,
      user,
    );
    const picked = await this.pageOfSkus(
      this.repo,
      filtered,
      sort,
      hasQuery,
      text,
      0,
      REVIEW_ROW_LIMIT,
    );
    const total = picked.length ? parseInt(picked[0].totalCount, 10) : 0;
    if (!picked.length) return { total, limit: REVIEW_ROW_LIMIT, rows: [] };

    const qb = this.repo.createQueryBuilder('r');
    qb.leftJoin('listing_reviews', 'lr', 'lr.listing_id = r.id');
    qb.leftJoin('users', 'u', 'u.id = lr.reviewed_by');
    qb.select(REVIEW_COLUMNS.map((c) => `r.${c}`));
    qb.addSelect(
      `(NULLIF(btrim(r.description), '') IS NOT NULL)`,
      'hasDescription',
    );
    qb.addSelect(HAS_CHANNEL_INSTANCE_SQL, 'hasChannelInstance');
    qb.addSelect(HAS_EBAY_PUBLISHED_SQL, 'hasEbayPublishedListing');
    qb.addSelect(PUBLISH_BLOCKED_SQL, 'publishBlocked');
    qb.addSelect('lr.status', 'reviewStatus');
    qb.addSelect('lr.reviewed_at', 'reviewedAt');
    qb.addSelect('COALESCE(u.name, u.email)', 'reviewedBy');
    qb.where('r.id IN (:...ids)', { ids: picked.map((p) => p.id) });
    const raw: Array<Record<string, unknown>> = await qb.getRawMany();
    const byId = new Map(raw.map((row) => [String(row.r_id), row]));

    const text_ = (v: unknown) => (v == null ? null : String(v as string));
    const rows: ReviewRow[] = [];
    for (const pick of picked) {
      const row = byId.get(pick.id);
      if (!row) continue;
      const photos = parsePhotoUrls(text_(row.r_itemPhotoUrl));
      rows.push({
        id: pick.id,
        version: Number(row.r_version),
        sku: text_(row.r_customLabelSku),
        title: text_(row.r_title),
        price: text_(row.r_startPrice),
        quantity: text_(row.r_quantity),
        conditionId: text_(row.r_conditionId),
        brand: text_(row.r_cBrand),
        mpn: text_(row.r_cManufacturerPartNumber),
        oem: text_(row.r_cOeOemPartNumber),
        partType: text_(row.r_cType),
        categoryId: text_(row.r_categoryId),
        categoryName: text_(row.r_categoryName),
        location: text_(row.r_location),
        marketplace: text_(row.r_marketplace),
        marketplaces: parseSkuMarketplaces(pick.skuMarketplaces),
        photo: photos[0] ?? null,
        photoCount: photos.length,
        hasDescription: row.hasDescription === true,
        catalogStatus: deriveCatalogStatus({
          status: text_(row.r_status),
          publishedAt: row.r_publishedAt as Date | null,
          ebayListingId: text_(row.r_ebayListingId),
          shopifyProductId: text_(row.r_shopifyProductId),
          itemPhotoUrl: text_(row.r_itemPhotoUrl),
          hasChannelInstance: row.hasChannelInstance === true,
          hasEbayPublishedListing: row.hasEbayPublishedListing === true,
          publishBlocked: row.publishBlocked === true,
        }),
        reviewStatus: text_(row.reviewStatus) as ReviewRow['reviewStatus'],
        reviewedBy: text_(row.reviewedBy),
        reviewedAt:
          row.reviewedAt == null
            ? null
            : new Date(row.reviewedAt as string).toISOString(),
      });
    }
    return { total, limit: REVIEW_ROW_LIMIT, rows };
  }

  /** Columns step 1 of the grouped path must carry for its ORDER BY. */
  private addSortKeySelects(
    qb: SelectQueryBuilder<ListingRecord>,
    sort: string,
    hasQuery: boolean,
  ) {
    const col = sort.replace(/_(asc|desc)$/, '');
    switch (col) {
      case 'relevance':
        if (hasQuery) {
          qb.addSelect(SKU_BOOST_SQL, 'skuBoost');
          qb.addSelect(RELEVANCE_SQL, 'relevanceScore');
          qb.addSelect(`similarity(r.title, :q)`, 'titleSim');
        }
        break;
      case 'price':
        qb.addSelect('r.startPrice');
        break;
      case 'title':
        qb.addSelect('r.title');
        break;
      case 'sku':
        qb.addSelect('r.customLabelSku');
        break;
      case 'team':
        qb.addSelect('tm.name', 'teamName');
        break;
      case 'condition':
        qb.addSelect('r.conditionId');
        break;
      case 'stock':
        qb.addSelect(SAFE_QTY, 'sortQty');
        break;
      case 'ebay':
        qb.addSelect('r.ebayListingId');
        break;
      case 'image':
        qb.addSelect('r.itemPhotoUrl');
        break;
      case 'status':
        qb.addSelect([
          'r.status',
          'r.publishedAt',
          'r.ebayListingId',
          'r.shopifyProductId',
          'r.itemPhotoUrl',
        ]);
        qb.addSelect(HAS_CHANNEL_INSTANCE_SQL, 'hasChannelInstance');
        qb.addSelect(HAS_EBAY_PUBLISHED_SQL, 'hasEbayPublishedListing');
        qb.addSelect(PUBLISH_BLOCKED_SQL, 'publishBlocked');
        break;
      case 'location':
        qb.addSelect(`LOWER(NULLIF(btrim(r.location), ''))`, 'sortLocation');
        break;
      case 'validation':
        qb.addSelect(MISSING_FIELD_COUNT_SQL('r'), 'sortValidation');
        break;
      case 'enrichment':
        qb.addSelect(
          `(CASE ${ENRICHMENT_STATUS_SQL('r', 'pj')}
            WHEN 'idle' THEN 0 WHEN 'ready' THEN 1 WHEN 'enriching' THEN 2
            WHEN 'needs_review' THEN 3 WHEN 'completed' THEN 4 ELSE 5 END)`,
          'sortEnrichment',
        );
        break;
      case 'fitments':
        qb.addSelect(FITMENT_COUNT_SQL, 'sortFitments');
        break;
      default:
        break;
    }
  }

  /**
   * The workbench columns for a page of rows (`include=intake`): photo count,
   * missing fields, enrichment status, fitment count, pipeline job status.
   * One query for the page; the rules come from listings/utils/intake-fields.
   */
  private async loadIntakeFields(
    rows: Array<Record<string, unknown>>,
  ): Promise<Map<string, IntakeFields>> {
    const text = (v: unknown): string | null =>
      v == null ? null : typeof v === 'string' ? v : String(v as number);
    const num = (v: unknown): number | null =>
      v == null || v === '' ? null : Number(v);
    const ids = rows
      .map((r) => text(r.r_id))
      .filter((id): id is string => !!id);
    if (ids.length === 0) return new Map();
    const extra: Array<{
      id: string;
      pj_status: string | null;
      pj_opt: string | null;
      fitments: number | null;
    }> = await this.repo.query(
      `SELECT r.id, pj.status AS pj_status, pj.optimization_status AS pj_opt,
              ${FITMENT_COUNT_SQL} AS fitments
         FROM listing_records r
         LEFT JOIN pipeline_jobs pj ON pj.id = r.pipeline_job_id
        WHERE r.id = ANY($1::uuid[])`,
      [ids],
    );
    const extraById = new Map(extra.map((e) => [e.id, e]));
    const out = new Map<string, IntakeFields>();
    for (const row of rows) {
      const id = text(row.r_id);
      if (!id) continue;
      const e = extraById.get(id);
      const photos = text(row.r_itemPhotoUrl);
      const failureReason = text(row.r_enrichmentLastFailureReason);
      const enrichmentStatus = enrichmentStatusFromState(
        {
          itemPhotoUrl: photos,
          enrichmentStage: text(row.r_enrichmentStage),
          enrichmentLastFailureReason: failureReason,
        },
        text(row.r_pipelineJobId) && e && (e.pj_status || e.pj_opt)
          ? { status: e.pj_status, optimizationStatus: e.pj_opt }
          : null,
      );
      out.set(id, {
        origin: text(row.r_origin),
        weight: num(row.r_weight),
        version: num(row.r_version),
        photoCount: parsePhotoUrls(photos).length,
        missingFields: computeMissingFields({
          title: text(row.r_title),
          cBrand: text(row.r_cBrand),
          cOeOemPartNumber: text(row.r_cOeOemPartNumber),
          cManufacturerPartNumber: text(row.r_cManufacturerPartNumber),
          itemPhotoUrl: photos,
          startPrice: text(row.r_startPrice),
          startPriceNum: num(row.r_startPriceNum),
          quantity: text(row.r_quantity),
          quantityNum: num(row.r_quantityNum),
          categoryId: text(row.r_categoryId),
          categoryName: text(row.r_categoryName),
          description: text(row.r_description),
        }),
        enrichmentStatus,
        failureReason:
          enrichmentStatus === 'failed' || enrichmentStatus === 'needs_review'
            ? failureReason
            : null,
        fitmentCount: Number(e?.fitments ?? 0),
        pipelineJobStatus: e?.pj_status ?? null,
      });
    }
    return out;
  }

  /** Intake filters (Phase 3 slice 3f): origin, missing photos, weight, enrichment. */
  private applyIntakeFilters(
    qb: SelectQueryBuilder<ListingRecord>,
    dto: SearchQueryDto,
  ) {
    if (dto.origin) {
      qb.andWhere('r.origin = :intakeOrigin', { intakeOrigin: dto.origin });
    }
    if (dto.missingPhotos === '1') {
      qb.andWhere(`${PHOTO_COUNT_SQL('r')} < 2`);
    }
    if (dto.minWeight != null) {
      qb.andWhere('r.weight >= :minWeight', { minWeight: dto.minWeight });
    }
    if (dto.maxWeight != null) {
      qb.andWhere('r.weight <= :maxWeight', { maxWeight: dto.maxWeight });
    }
    const enrichment = splitFilter(dto.enrichment);
    if (enrichment.length) {
      // Needs `pj` joined; search() and dynamicFacets() join it when this filter is set.
      qb.andWhere(
        `${ENRICHMENT_STATUS_SQL('r', 'pj')} IN (:...intakeEnrichment)`,
        {
          intakeEnrichment: enrichment,
        },
      );
    }
  }

  /* ──────────────────────────────────────────────────────────
   * SUGGEST — auto-complete / search suggestions
   * Returns ranked suggestions from SKUs, titles, brands,
   * categories, and MPNs.
   * ──────────────────────────────────────────────────────── */
  async suggest(
    q: string,
    limitNum = 10,
    user?: User,
  ): Promise<SuggestionResult> {
    const start = Date.now();
    const term = q.trim();
    if (!term) return { suggestions: [], queryTimeMs: 0 };

    const maxPerType = Math.ceil(limitNum / 3);

    // Pre-compute store filter for suggest queries
    const sf = await this.buildStoreFilterSql(user);

    if (await this.isWholeSku(term)) {
      // Whole-SKU fast path: suggest that SKU (and SKUs starting with it) only.
      const sku = skuOnlyMatchWhere(term);
      const qb = this.repo.createQueryBuilder('r');
      if (sf) qb.andWhere(sf.sql, sf.params);
      const rows = await qb
        .select('r."customLabelSku"', 'value')
        .addSelect('COUNT(*)', 'count')
        .addSelect(`similarity(r."customLabelSku", :q)`, 'score')
        .andWhere(sku.sql, sku.params)
        .andWhere('r."deletedAt" IS NULL')
        .groupBy('r."customLabelSku"')
        .orderBy('score', 'DESC')
        .limit(limitNum)
        .setParameter('q', term)
        .getRawMany<{ value: string; count: string; score: string }>();
      return {
        suggestions: rows.map((r) => ({
          type: 'sku' as const,
          value: r.value,
          label: `SKU: ${r.value}`,
          count: Number(r.count),
          score: parseFloat(r.score) + 10,
        })),
        queryTimeMs: Date.now() - start,
      };
    }

    const applyStoreFilter = (
      qb: SelectQueryBuilder<ListingRecord>,
    ): SelectQueryBuilder<ListingRecord> => {
      if (sf) qb.andWhere(sf.sql, sf.params);
      return qb;
    };

    // Helper: create suggest query with store filter applied
    const suggestQb = () => applyStoreFilter(this.repo.createQueryBuilder('r'));

    // Run all suggestion queries in parallel
    const [skus, titles, brands, categories, mpns] = await Promise.all([
      // Exact / prefix SKU matches (highest priority)
      suggestQb()
        .select('r."customLabelSku"', 'value')
        .addSelect('COUNT(*)', 'count')
        .addSelect(`similarity(r."customLabelSku", :q)`, 'score')
        .where(
          `(
          LOWER(r."customLabelSku") = LOWER(:q)
          OR LOWER(r."customLabelSku") LIKE LOWER(:prefix)
          OR similarity(r."customLabelSku", :q) > 0.25
        )`,
        )
        .andWhere(`r."customLabelSku" IS NOT NULL AND r."customLabelSku" != ''`)
        .groupBy('r."customLabelSku"')
        .orderBy('score', 'DESC')
        .limit(maxPerType)
        .setParameters({ q: term, prefix: `${term}%` })
        .getRawMany<{ value: string; count: string; score: string }>(),

      // Title matches via FTS
      suggestQb()
        .select('r.title', 'value')
        .addSelect('COUNT(*)', 'count')
        .addSelect(
          `MAX(ts_rank_cd(r."searchVector", websearch_to_tsquery('english', :q), 32))`,
          'score',
        )
        .where(`r."searchVector" @@ websearch_to_tsquery('english', :q)`)
        .andWhere(`r.title IS NOT NULL AND r.title != ''`)
        .groupBy('r.title')
        .orderBy('score', 'DESC')
        .limit(maxPerType)
        .setParameters({ q: term })
        .getRawMany<{ value: string; count: string; score: string }>(),

      // Brand matches (trigram)
      suggestQb()
        .select('r."cBrand"', 'value')
        .addSelect('COUNT(*)', 'count')
        .addSelect(`similarity(r."cBrand", :q)`, 'score')
        .where(
          `(
          LOWER(r."cBrand") LIKE LOWER(:prefix)
          OR similarity(r."cBrand", :q) > 0.2
        )`,
        )
        .andWhere(`r."cBrand" IS NOT NULL AND r."cBrand" != ''`)
        .groupBy('r."cBrand"')
        .orderBy('score', 'DESC')
        .limit(maxPerType)
        .setParameters({ q: term, prefix: `${term}%` })
        .getRawMany<{ value: string; count: string; score: string }>(),

      // Category name matches
      suggestQb()
        .select('r."categoryName"', 'value')
        .addSelect('r."categoryId"', 'id')
        .addSelect('COUNT(*)', 'count')
        .addSelect(`similarity(r."categoryName", :q)`, 'score')
        .where(
          `(
          LOWER(r."categoryName") LIKE LOWER(:anywhere)
          OR similarity(r."categoryName", :q) > 0.15
        )`,
        )
        .andWhere(`r."categoryName" IS NOT NULL AND r."categoryName" != ''`)
        .groupBy('r."categoryName"')
        .addGroupBy('r."categoryId"')
        .orderBy('score', 'DESC')
        .limit(maxPerType)
        .setParameters({ q: term, anywhere: `%${term}%` })
        .getRawMany<{
          value: string;
          id: string;
          count: string;
          score: string;
        }>(),

      // MPN matches
      suggestQb()
        .select('r."cManufacturerPartNumber"', 'value')
        .addSelect('COUNT(*)', 'count')
        .addSelect(`similarity(r."cManufacturerPartNumber", :q)`, 'score')
        .where(
          `(
          LOWER(r."cManufacturerPartNumber") LIKE LOWER(:prefix)
          OR similarity(r."cManufacturerPartNumber", :q) > 0.3
        )`,
        )
        .andWhere(
          `r."cManufacturerPartNumber" IS NOT NULL AND r."cManufacturerPartNumber" != ''`,
        )
        .groupBy('r."cManufacturerPartNumber"')
        .orderBy('score', 'DESC')
        .limit(maxPerType)
        .setParameters({ q: term, prefix: `${term}%` })
        .getRawMany<{ value: string; count: string; score: string }>(),
    ]);

    const suggestions: Suggestion[] = [
      ...skus.map((r) => ({
        type: 'sku' as const,
        value: r.value,
        label: `SKU: ${r.value}`,
        count: Number(r.count),
        score: parseFloat(r.score) + 10, // SKU boost
      })),
      ...brands.map((r) => ({
        type: 'brand' as const,
        value: r.value,
        label: `Brand: ${r.value}`,
        count: Number(r.count),
        score: parseFloat(r.score) + 5,
      })),
      ...categories.map((r) => ({
        type: 'category' as const,
        value: r.value,
        label: `Category: ${r.value}`,
        count: Number(r.count),
        score: parseFloat(r.score) + 3,
      })),
      ...mpns.map((r) => ({
        type: 'mpn' as const,
        value: r.value,
        label: `MPN: ${r.value}`,
        count: Number(r.count),
        score: parseFloat(r.score) + 2,
      })),
      ...titles.map((r) => ({
        type: 'title' as const,
        value: r.value,
        label: r.value,
        count: Number(r.count),
        score: parseFloat(r.score),
      })),
    ];

    // Sort by score descending, take top `limitNum`
    suggestions.sort((a, b) => b.score - a.score);

    return {
      suggestions: suggestions.slice(0, limitNum),
      queryTimeMs: Date.now() - start,
    };
  }

  /* ──────────────────────────────────────────────────────────
   * DYNAMIC FACETS — counts that reflect current filters/query
   * Cached for 30s per unique query to avoid repeated heavy queries
   * ──────────────────────────────────────────────────────── */
  async dynamicFacets(
    dto: SearchQueryDto,
    user?: User,
  ): Promise<DynamicFacets> {
    const storeFilter = await this.buildStoreFilterSql(user);
    const teamScopeIds = await this.resolveTeamScopeIds(dto, user);

    // Keyed by what the user may see, not by who asks, so colleagues with the
    // same access share a result. Paging and sorting do not change the facets.
    const cacheKey = JSON.stringify({
      ...dto,
      limit: undefined,
      offset: undefined,
      sort: undefined,
      groupBySku: undefined,
      include: undefined,
      storeFilter,
      teamScopeIds,
    });
    const cached = this.facetCache.get<DynamicFacets>(cacheKey);
    if (cached) return { ...cached, queryTimeMs: 0 };

    const running = this.facetsInFlight.get(cacheKey);
    if (running) return running;
    const work = this.computeFacets(dto, storeFilter, teamScopeIds)
      .then((result) => {
        this.facetCache.set(cacheKey, result, 30_000);
        return result;
      })
      .finally(() => this.facetsInFlight.delete(cacheKey));
    this.facetsInFlight.set(cacheKey, work);
    return work;
  }

  /**
   * All facets from one read of the table. They were 16 parallel queries that
   * each scanned every listing: about 3 s of processor time per page load, and
   * enough parallel workers to exhaust the database's shared memory.
   *
   * `base` holds the rows that pass the filters every facet shares, plus one
   * boolean per active facet filter, so each facet can apply all filters
   * except its own.
   */
  private async computeFacets(
    dto: SearchQueryDto,
    storeFilter: {
      sql: string;
      params: Record<string, string | string[]>;
    } | null,
    teamScopeIds: string[] | null,
  ): Promise<DynamicFacets> {
    const start = Date.now();
    const q = dto.q?.trim() || '';
    const hasQuery = q.length > 0;
    const verticalFilter = listingVerticalFilter(dto.vertical);

    const needsPipelineJoin = splitFilter(dto.enrichment).length > 0;
    const skuOnly = hasQuery && (await this.isWholeSku(q));
    // Build base WHERE — same text-match rules as SearchService.search (FTS + SKU + ILIKE when vector null)
    const buildBaseQb = () => {
      const base = this.repo.createQueryBuilder('r');
      if (needsPipelineJoin) {
        base.leftJoin('pipeline_jobs', 'pj', 'pj.id = r.pipeline_job_id');
      }
      base.where('r."deletedAt" IS NULL');
      // Intake filters (slice 3f) narrow the facets the same way as the list.
      this.applyIntakeFilters(base, dto);
      if (hasQuery && skuOnly) {
        const sku = skuOnlyMatchWhere(q);
        base.andWhere(sku.sql, sku.params);
      } else if (hasQuery) {
        const prefixTerms = q
          .replace(/[^\w\s-]/g, '')
          .split(/\s+/)
          .filter(Boolean)
          .map((t) => `${t}:*`)
          .join(' & ');

        // Match main search: FTS + SKU + ILIKE when searchVector is NULL (imported rows)
        const qContains = `%${escapeForLike(q)}%`;
        base.andWhere(
          `(
            ${FULL_TEXT_MATCH_SQL}
            OR LOWER(r."customLabelSku") = LOWER(:q)
            OR LOWER(r."customLabelSku") LIKE LOWER(:qPrefix)
            OR (
              r."searchVector" IS NULL AND (
                COALESCE(r.title, '') ILIKE :qContains ESCAPE '\\'
                OR COALESCE(r."cBrand", '') ILIKE :qContains ESCAPE '\\'
                OR COALESCE(r."customLabelSku", '') ILIKE :qContains ESCAPE '\\'
                OR COALESCE(r."cManufacturerPartNumber", '') ILIKE :qContains ESCAPE '\\'
              )
            )
          )`,
        );
        base.setParameters({
          q,
          prefixQ: prefixTerms || q,
          qPrefix: `${q}%`,
          qContains,
        });
      }
      if (dto.hasImage === '1') {
        base.andWhere(
          `r."itemPhotoUrl" IS NOT NULL AND r."itemPhotoUrl" != ''`,
        );
      }
      if (dto.hasPrice === '1') {
        base.andWhere(`r."startPrice" IS NOT NULL AND r."startPrice" != ''`);
      }
      if (dto.minPrice != null) {
        base.andWhere(`${SAFE_PRICE} >= :minPrice`, { minPrice: dto.minPrice });
      }
      if (dto.maxPrice != null) {
        base.andWhere(`${SAFE_PRICE} <= :maxPrice`, { maxPrice: dto.maxPrice });
      }
      if (storeFilter) base.andWhere(storeFilter.sql, storeFilter.params);
      if (verticalFilter)
        base.andWhere(verticalFilter.sql, verticalFilter.params);
      if (teamScopeIds !== null) {
        if (teamScopeIds.length === 0) {
          base.andWhere('1 = 0');
        } else {
          base.andWhere('r.team_id IN (:...teamScopeIds)', { teamScopeIds });
        }
      }
      return base;
    };

    // No facet lists dates, stock or status, so those narrow every figure.
    const base = buildBaseQb();
    if (dto.importedFrom?.trim()) {
      base.andWhere(`r."importedAt" >= :facetImportedFrom::timestamptz`, {
        facetImportedFrom: dto.importedFrom.trim(),
      });
    }
    if (dto.importedTo?.trim()) {
      base.andWhere(`r."importedAt" < :facetImportedTo::timestamptz`, {
        facetImportedTo: dto.importedTo.trim(),
      });
    }
    if (dto.publishedFrom) {
      base.andWhere(`r."publishedAt" >= :facetPublishedFrom::timestamptz`, {
        facetPublishedFrom: dto.publishedFrom,
      });
    }
    if (dto.publishedTo) {
      base.andWhere(`r."publishedAt" < :facetPublishedTo::timestamptz`, {
        facetPublishedTo: dto.publishedTo,
      });
    }
    const studio = studioDayFilter(dto.studioFrom, dto.studioTo);
    if (studio) base.andWhere(studio.sql, studio.params);
    const stock = stockLevelSql(splitFilter(dto.stockLevel));
    if (stock) base.andWhere(stock);
    const status = catalogStatusSql(splitFilter(dto.catalogStatus));
    if (status) base.andWhere(status);

    base
      .select('r."cBrand"', 'brand')
      .addSelect('r."categoryName"', 'category_name')
      .addSelect('r."categoryId"', 'category_id')
      .addSelect('r."conditionId"', 'condition')
      .addSelect('r."cType"', 'type')
      .addSelect('r."sourceFileName"', 'source_file')
      .addSelect('r.format', 'format')
      .addSelect('r.location', 'location')
      .addSelect('r."cManufacturerPartNumber"', 'mpn')
      .addSelect('r."extractedMake"', 'make')
      .addSelect('r."extractedModel"', 'model')
      .addSelect('r."pipeline_job_id"', 'pipeline_job')
      .addSelect('r.marketplace', 'marketplace')
      .addSelect('r.team_id', 'team')
      .addSelect('r."shippingProfileName"', 'shipping_profile')
      .addSelect('r."startPrice"', 'startPrice');

    // One boolean column per active facet filter.
    const active = this.facetFilters(dto);
    for (const filter of active) {
      base.addSelect(`(${filter.sql})`, `ok_${filter.key}`);
      base.setParameters(filter.params);
    }
    // A facet skips one filter, its own, so a row that fails two counts nowhere.
    const skippable = active.filter((filter) => filter.key !== 'categoryName');
    if (skippable.length > 1) {
      const failed = skippable
        .map((filter) => `((${filter.sql}) IS NOT TRUE)::int`)
        .join(' + ');
      base.andWhere(`(${failed}) <= 1`);
    }
    const [baseSql, params] = base.getQueryAndParameters() as [
      string,
      unknown[],
    ];

    /** WHERE for one facet: its own rule plus every filter but the named ones. */
    const where = (own: string, ...except: FacetFilterKey[]) =>
      [
        own,
        ...active
          .filter((filter) => !except.includes(filter.key))
          .map((filter) => `r."ok_${filter.key}"`),
      ].join(' AND ');
    const list = (sql: string) =>
      `(SELECT COALESCE(json_agg(f), '[]'::json) FROM (${sql}) f)`;
    const facet = (
      column: string,
      own: FacetFilterKey,
      limit?: number,
      rule = `r."${column}" <> ''`,
    ) =>
      list(
        `SELECT r."${column}" AS value, COUNT(*) AS count FROM base r ` +
          `WHERE ${where(rule, own, 'categoryName')} ` +
          `GROUP BY 1 ORDER BY 2 DESC, 1${limit ? ` LIMIT ${limit}` : ''}`,
      );

    const sql = `WITH base AS MATERIALIZED (${baseSql})
       SELECT
         ${facet('brand', 'brand', 100)} AS "brands",
         ${list(
           `SELECT r.category_name AS value, r.category_id AS id, COUNT(*) AS count FROM base r ` +
             `WHERE ${where(`r.category_name <> ''`, 'category', 'categoryName')} ` +
             `GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 100`,
         )} AS "categories",
         ${facet('condition', 'condition')} AS "conditions",
         ${facet('type', 'type', 100)} AS "types",
         ${facet('source_file', 'sourceFile', undefined, 'TRUE')} AS "sourceFiles",
         ${facet('format', 'format')} AS "formats",
         ${facet('location', 'location', 50)} AS "locations",
         ${facet('mpn', 'mpn', 50)} AS "mpns",
         ${facet('make', 'make', 100)} AS "makes",
         ${facet('model', 'model', 100)} AS "models",
         ${facet('pipeline_job', 'pipelineJob', 50, 'r.pipeline_job IS NOT NULL')} AS "pipelineJobs",
         ${facet('marketplace', 'marketplace')} AS "marketplaces",
         ${list(
           `SELECT r.team AS value, tm.name AS label, tm.color AS color, COUNT(*) AS count ` +
             `FROM base r JOIN teams tm ON tm.id = r.team ` +
             `WHERE ${where('r.team IS NOT NULL', 'team', 'categoryName')} ` +
             `GROUP BY 1, 2, 3 ORDER BY 4 DESC, 2, 1 LIMIT 50`,
         )} AS "teams",
         ${facet('shipping_profile', 'shippingProfile', 50)} AS "shippingProfiles",
         (SELECT row_to_json(t) FROM (
           SELECT MIN(${SAFE_PRICE}) AS min, MAX(${SAFE_PRICE}) AS max, COUNT(*) AS total
           FROM base r WHERE ${where('TRUE', 'team')}
         ) t) AS "totals"`;
    // Postgres would compile this statement first (JIT), which took 6 s of a 7 s
    // run with a status filter; the query itself needs about 0.6 s.
    const [row] = await this.repo.manager.transaction(async (manager) => {
      await manager.query('SET LOCAL jit = off');
      return manager.query<FacetRow[]>(sql, params);
    });

    return {
      brands: row.brands,
      categories: row.categories,
      conditions: row.conditions,
      types: row.types,
      sourceFiles: row.sourceFiles,
      formats: row.formats,
      locations: row.locations,
      mpns: row.mpns,
      makes: row.makes,
      models: row.models,
      pipelineJobs: row.pipelineJobs,
      marketplaces: row.marketplaces,
      teams: row.teams,
      shippingProfiles: row.shippingProfiles,
      priceRange: { min: row.totals.min, max: row.totals.max },
      totalFiltered: row.totals.total,
      queryTimeMs: Date.now() - start,
    };
  }

  /**
   * The active facet filters as SQL conditions on `r`. `categoryName` narrows
   * only the total and the price range; `team` narrows only the facet lists,
   * because the team scope is already part of the base rows.
   */
  private facetFilters(dto: SearchQueryDto): FacetFilter[] {
    const filters: FacetFilter[] = [];
    const oneOf = (
      key: FacetFilterKey,
      column: string,
      value: string | undefined,
    ) => {
      const values = splitFilter(value);
      if (!values.length) return;
      filters.push({
        key,
        sql: `${column} IN (:...facet_${key})`,
        params: { [`facet_${key}`]: values },
      });
    };
    oneOf('brand', 'r."cBrand"', dto.brands);
    oneOf('category', 'r."categoryId"', dto.categories);
    oneOf('categoryName', 'r."categoryName"', dto.categoryNames);
    oneOf('condition', 'r."conditionId"', dto.conditions);
    oneOf('type', 'r."cType"', dto.types);
    oneOf('sourceFile', 'r."sourceFileName"', dto.sourceFiles);
    oneOf('format', 'r.format', dto.formats);
    oneOf('location', 'r.location', dto.locations);
    oneOf('mpn', 'r."cManufacturerPartNumber"', dto.mpns);
    oneOf('make', 'r."extractedMake"', dto.makes);
    oneOf('model', 'r."extractedModel"', dto.models);
    oneOf('pipelineJob', 'r."pipeline_job_id"', dto.pipelineJobIds);
    oneOf('marketplace', 'r.marketplace', dto.marketplaces);
    oneOf('team', 'r.team_id', dto.teamIds);
    oneOf('shippingProfile', 'r."shippingProfileName"', dto.shippingProfiles);
    return filters;
  }

  /* ── Private: apply multi-select filters to any QueryBuilder ── */

  /** Build organization, vertical, and store filter SQL. */
  private async buildStoreFilterSql(user?: User): Promise<{
    sql: string;
    params: Record<string, string | string[]>;
  } | null> {
    const accessFilter = await this.automotiveScope.buildFilter(user, 'r');
    const storeIds = await this.storeAccess.resolveStoreFilter(user);
    if (storeIds === undefined) return accessFilter;
    if (storeIds.length === 0) {
      return {
        sql: accessFilter
          ? `(${accessFilter.sql}) AND (${StoreAccessService.UNSCOPED_LISTINGS_SQL})`
          : StoreAccessService.UNSCOPED_LISTINGS_SQL,
        params: accessFilter?.params ?? {},
      };
    }
    return {
      sql: accessFilter
        ? `(${accessFilter.sql}) AND (${StoreAccessService.SCOPED_LISTINGS_SQL})`
        : StoreAccessService.SCOPED_LISTINGS_SQL,
      params: { ...(accessFilter?.params ?? {}), storeIds },
    };
  }

  private applyMultiFilters(
    qb: SelectQueryBuilder<ListingRecord>,
    dto: SearchQueryDto,
  ) {
    const brandArr = splitFilter(dto.brands);
    const catArr = splitFilter(dto.categories);
    const condArr = splitFilter(dto.conditions);
    const typeArr = splitFilter(dto.types);
    const srcArr = splitFilter(dto.sourceFiles);
    const catNameArr = splitFilter(dto.categoryNames);
    const fmtArr = splitFilter(dto.formats);
    const locArr = splitFilter(dto.locations);
    const mpnArr = splitFilter(dto.mpns);

    if (brandArr.length) {
      qb.andWhere(`r."cBrand" IN (:...brands)`, { brands: brandArr });
    }
    if (catArr.length) {
      qb.andWhere(`r."categoryId" IN (:...cats)`, { cats: catArr });
    }
    if (catNameArr.length) {
      qb.andWhere(`r."categoryName" IN (:...catNames)`, {
        catNames: catNameArr,
      });
    }
    if (condArr.length) {
      qb.andWhere(`r."conditionId" IN (:...conds)`, { conds: condArr });
    }
    if (typeArr.length) {
      qb.andWhere(`r."cType" IN (:...types)`, { types: typeArr });
    }
    if (srcArr.length) {
      qb.andWhere(`r."sourceFileName" IN (:...srcs)`, { srcs: srcArr });
    }
    if (fmtArr.length) {
      qb.andWhere(`r.format IN (:...fmts)`, { fmts: fmtArr });
    }
    if (locArr.length) {
      qb.andWhere(`r.location IN (:...locs)`, { locs: locArr });
    }
    if (mpnArr.length) {
      qb.andWhere(`r."cManufacturerPartNumber" IN (:...mpns)`, {
        mpns: mpnArr,
      });
    }

    // Pipeline job / marketplace filters
    const pjArr = splitFilter(dto.pipelineJobIds);
    const mktArr = splitFilter(dto.marketplaces);
    if (pjArr.length) {
      qb.andWhere(`r."pipeline_job_id" IN (:...pipelineJobIds)`, {
        pipelineJobIds: pjArr,
      });
    }
    if (mktArr.length) {
      qb.andWhere(`r.marketplace IN (:...marketplaces)`, {
        marketplaces: mktArr,
      });
    }

    // Make/Model filters (direct columns on listing_records)
    const makeArr = splitFilter(dto.makes);
    const modelArr = splitFilter(dto.models);
    if (makeArr.length) {
      qb.andWhere(`r."extractedMake" IN (:...makes)`, { makes: makeArr });
    }
    if (modelArr.length) {
      qb.andWhere(`r."extractedModel" IN (:...models)`, { models: modelArr });
    }
  }

  private applyExtendedFilters(
    qb: SelectQueryBuilder<ListingRecord>,
    dto: SearchQueryDto,
  ) {
    const shipArr = splitFilter(dto.shippingProfiles);
    if (shipArr.length) {
      qb.andWhere(`r."shippingProfileName" IN (:...shippingProfiles)`, {
        shippingProfiles: shipArr,
      });
    }

    if (dto.importedFrom?.trim()) {
      qb.andWhere(`r."importedAt" >= :importedFrom::timestamptz`, {
        importedFrom: dto.importedFrom.trim(),
      });
    }
    if (dto.importedTo?.trim()) {
      qb.andWhere(`r."importedAt" < :importedTo::timestamptz`, {
        importedTo: dto.importedTo.trim(),
      });
    }

    if (dto.publishedFrom) {
      qb.andWhere(`r."publishedAt" >= :publishedFrom::timestamptz`, {
        publishedFrom: dto.publishedFrom,
      });
    }
    if (dto.publishedTo) {
      qb.andWhere(`r."publishedAt" < :publishedTo::timestamptz`, {
        publishedTo: dto.publishedTo,
      });
    }

    const studio = studioDayFilter(dto.studioFrom, dto.studioTo);
    if (studio) qb.andWhere(studio.sql, studio.params);
    const stock = stockLevelSql(splitFilter(dto.stockLevel));
    if (stock) qb.andWhere(stock);
    const status = catalogStatusSql(splitFilter(dto.catalogStatus));
    if (status) qb.andWhere(status);
  }

  /**
   * Build the outer ORDER BY (over the deduped subquery `sub`) for the
   * SKU-grouped search path. References the raw column aliases TypeORM emits
   * (`r_importedAt`, `r_startPrice`, …) plus the computed score aliases.
   */
  private buildDedupOrderSql(sort: string, hasQuery: boolean): string {
    const price = `NULLIF(REPLACE(sub."r_startPrice", ',', '.'), '')::numeric`;
    const tie = `sub."r_id" ASC`;
    const hasImage = `(COALESCE(btrim(sub."r_itemPhotoUrl"), '') <> '')`;
    const hasEbay = `(COALESCE(btrim(sub."r_ebayListingId"), '') <> '')`;
    const isPublished = `(
      sub."r_status" = 'published'
      OR sub."r_publishedAt" IS NOT NULL
      OR ${hasEbay}
      OR COALESCE(btrim(sub."r_shopifyProductId"), '') <> ''
      OR sub."hasChannelInstance"
      OR sub."hasEbayPublishedListing"
    )`;
    const statusRank = `(CASE WHEN sub."publishBlocked" IS TRUE THEN 3 WHEN ${isPublished} THEN 2 WHEN ${hasImage} THEN 1 ELSE 0 END)`;
    switch (sort) {
      case 'relevance':
        return hasQuery
          ? `sub."skuBoost" DESC, sub."relevanceScore" DESC, sub."titleSim" DESC, ${tie}`
          : `sub."r_importedAt" DESC, ${tie}`;
      case 'price_asc':
        return `${price} ASC NULLS LAST, ${tie}`;
      case 'price_desc':
        return `${price} DESC NULLS LAST, ${tie}`;
      case 'title_asc':
        return `sub."r_title" ASC NULLS LAST, ${tie}`;
      case 'title_desc':
        return `sub."r_title" DESC NULLS LAST, ${tie}`;
      case 'sku_asc':
        return `sub."r_customLabelSku" ASC NULLS LAST, ${tie}`;
      case 'sku_desc':
        return `sub."r_customLabelSku" DESC NULLS LAST, ${tie}`;
      case 'oldest':
        return `sub."r_importedAt" ASC, ${tie}`;
      case 'team_asc':
        return `sub."teamName" ASC NULLS LAST, ${tie}`;
      case 'team_desc':
        return `sub."teamName" DESC NULLS LAST, ${tie}`;
      case 'condition_asc':
        return `NULLIF(btrim(sub."r_conditionId"), '') ASC NULLS LAST, ${tie}`;
      case 'condition_desc':
        return `NULLIF(btrim(sub."r_conditionId"), '') DESC NULLS LAST, ${tie}`;
      case 'stock_asc':
        return `sub."sortQty" ASC, ${tie}`;
      case 'stock_desc':
        return `sub."sortQty" DESC, ${tie}`;
      // needs_review (3) > published (2) > ready_to_publish (1) > need_images (0), mirroring
      // deriveCatalogStatus() on the outer-query columns.
      case 'status_asc':
        return `${statusRank} ASC, ${tie}`;
      case 'status_desc':
        return `${statusRank} DESC, ${tie}`;
      case 'ebay_asc':
        return `${hasEbay} ASC, ${tie}`;
      case 'ebay_desc':
        return `${hasEbay} DESC, ${tie}`;
      case 'image_asc':
        return `${hasImage} ASC, ${tie}`;
      case 'image_desc':
        return `${hasImage} DESC, ${tie}`;
      // Intake columns (slice 3f); keys come from addSortKeySelects().
      case 'location_asc':
        return `sub."sortLocation" ASC NULLS LAST, sub."r_importedAt" DESC, ${tie}`;
      case 'location_desc':
        return `sub."sortLocation" DESC NULLS LAST, sub."r_importedAt" DESC, ${tie}`;
      case 'validation_asc':
        return `sub."sortValidation" ASC, sub."r_importedAt" DESC, ${tie}`;
      case 'validation_desc':
        return `sub."sortValidation" DESC, sub."r_importedAt" DESC, ${tie}`;
      case 'enrichment_asc':
        return `sub."sortEnrichment" ASC, sub."r_importedAt" DESC, ${tie}`;
      case 'enrichment_desc':
        return `sub."sortEnrichment" DESC, sub."r_importedAt" DESC, ${tie}`;
      case 'fitments_asc':
        return `sub."sortFitments" ASC, sub."r_importedAt" DESC, ${tie}`;
      case 'fitments_desc':
        return `sub."sortFitments" DESC, sub."r_importedAt" DESC, ${tie}`;
      case 'newest':
      default:
        return `sub."r_importedAt" DESC, ${tie}`;
    }
  }

  private async resolveTeamScopeIds(
    dto: SearchQueryDto,
    user?: User,
  ): Promise<string[] | null> {
    if (!user) return null;
    const manageAll = await this.rbac.userHasPermission(
      user.id,
      'teams.manage',
    );
    const requested = splitFilter(dto.teamIds);
    if (manageAll) {
      return requested.length ? requested : null;
    }
    const userTeams = await this.teamsService.getUserTeamIds(user.id);
    if (requested.length) {
      return requested.filter((id) => userTeams.includes(id));
    }
    return userTeams;
  }

  private async applyTeamScope(
    qb: SelectQueryBuilder<ListingRecord>,
    dto: SearchQueryDto,
    user?: User,
  ): Promise<void> {
    const scope = await this.resolveTeamScopeIds(dto, user);
    if (scope === null) return;
    if (scope.length === 0) {
      qb.andWhere('1 = 0');
      return;
    }
    qb.andWhere('r.team_id IN (:...teamScopeIds)', { teamScopeIds: scope });
  }
}
