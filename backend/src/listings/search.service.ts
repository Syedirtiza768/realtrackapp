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
      r."searchVector" @@ websearch_to_tsquery('english', :q)
      OR r."searchVector" @@ to_tsquery('english', :prefixQ)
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
    const q = dto.q?.trim() || '';
    const hasQuery = q.length > 0;
    const sort = dto.sort ?? (hasQuery ? 'relevance' : 'newest');
    const groupBySku = dto.groupBySku === '1';
    const includeIntake = dto.include === 'intake';
    const text = hasQuery ? textMatchWhere(q, await this.isWholeSku(q)) : null;
    const needsPipelineJoin =
      splitFilter(dto.enrichment).length > 0 || sort.startsWith('enrichment_');

    // Access scope is resolved before the (optional) transaction opens.
    const accessFilter = await this.buildStoreFilterSql(user);
    const verticalFilter = listingVerticalFilter(dto.vertical);
    const teamScope = await this.resolveTeamScopeIds(dto, user);

    /** Every WHERE of this search, on a fresh query builder. */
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
      const pageRows: Array<{
        id: string;
        skuMarketplaces: unknown;
        totalCount: string;
      }> = await repo.query(
        `SELECT sub."r_id" AS "id", sub."skuMarketplaces", COUNT(*) OVER() AS "totalCount" ` +
          `FROM (${innerSql}) sub ` +
          `WHERE sub."rn" = 1 ` +
          `ORDER BY ${orderSql} ` +
          `OFFSET $${offIdx} LIMIT $${limIdx}`,
        [...innerParams, offset, limit],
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
    // Check facet cache first (30s TTL)
    const cacheKey = `facets:${user?.id ?? 'system'}:${JSON.stringify(dto)}`;
    const cached = this.facetCache.get<DynamicFacets>(cacheKey);
    if (cached) return { ...cached, queryTimeMs: 0 };

    const start = Date.now();
    const q = dto.q?.trim() || '';
    const hasQuery = q.length > 0;

    // Pre-compute store filter for dynamic facets
    const storeFilter = await this.buildStoreFilterSql(user);
    const verticalFilter = listingVerticalFilter(dto.vertical);
    const teamScopeIds = await this.resolveTeamScopeIds(dto, user);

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
            r."searchVector" @@ websearch_to_tsquery('english', :q)
            OR r."searchVector" @@ to_tsquery('english', :prefixQ)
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

    // Each facet query applies ALL OTHER filters except its own dimension
    const buildFacetQb = (excludeDimension: string) => {
      const fb = buildBaseQb();
      const brandArr = splitFilter(dto.brands);
      const catArr = splitFilter(dto.categories);
      const condArr = splitFilter(dto.conditions);
      const typeArr = splitFilter(dto.types);
      const srcArr = splitFilter(dto.sourceFiles);

      if (excludeDimension !== 'brand' && brandArr.length) {
        fb.andWhere(`r."cBrand" IN (:...facetBrands)`, {
          facetBrands: brandArr,
        });
      }
      if (excludeDimension !== 'category' && catArr.length) {
        fb.andWhere(`r."categoryId" IN (:...facetCats)`, { facetCats: catArr });
      }
      if (excludeDimension !== 'condition' && condArr.length) {
        fb.andWhere(`r."conditionId" IN (:...facetConds)`, {
          facetConds: condArr,
        });
      }
      if (excludeDimension !== 'type' && typeArr.length) {
        fb.andWhere(`r."cType" IN (:...facetTypes)`, { facetTypes: typeArr });
      }
      if (excludeDimension !== 'sourceFile' && srcArr.length) {
        fb.andWhere(`r."sourceFileName" IN (:...facetSrc)`, {
          facetSrc: srcArr,
        });
      }
      const fmtArr = splitFilter(dto.formats);
      if (excludeDimension !== 'format' && fmtArr.length) {
        fb.andWhere(`r.format IN (:...facetFmts)`, { facetFmts: fmtArr });
      }
      const locArr = splitFilter(dto.locations);
      if (excludeDimension !== 'location' && locArr.length) {
        fb.andWhere(`r.location IN (:...facetLocs)`, { facetLocs: locArr });
      }
      const mpnArr = splitFilter(dto.mpns);
      if (excludeDimension !== 'mpn' && mpnArr.length) {
        fb.andWhere(`r."cManufacturerPartNumber" IN (:...facetMpns)`, {
          facetMpns: mpnArr,
        });
      }
      // Make/Model cross-filters (direct columns on listing_records)
      const makeArr = splitFilter(dto.makes);
      const modelArr = splitFilter(dto.models);
      if (excludeDimension !== 'make' && makeArr.length) {
        fb.andWhere(`r."extractedMake" IN (:...facetMakes)`, {
          facetMakes: makeArr,
        });
      }
      if (excludeDimension !== 'model' && modelArr.length) {
        fb.andWhere(`r."extractedModel" IN (:...facetModels)`, {
          facetModels: modelArr,
        });
      }
      // Pipeline / marketplace cross-filters
      const pjArr = splitFilter(dto.pipelineJobIds);
      const mktArr = splitFilter(dto.marketplaces);
      if (excludeDimension !== 'pipelineJob' && pjArr.length) {
        fb.andWhere(`r."pipeline_job_id" IN (:...facetPj)`, { facetPj: pjArr });
      }
      if (excludeDimension !== 'marketplace' && mktArr.length) {
        fb.andWhere(`r.marketplace IN (:...facetMkt)`, { facetMkt: mktArr });
      }
      const teamArr = splitFilter(dto.teamIds);
      if (excludeDimension !== 'team' && teamArr.length) {
        fb.andWhere(`r.team_id IN (:...facetTeamIds)`, {
          facetTeamIds: teamArr,
        });
      }
      const shipArr = splitFilter(dto.shippingProfiles);
      if (excludeDimension !== 'shippingProfile' && shipArr.length) {
        fb.andWhere(`r."shippingProfileName" IN (:...facetShip)`, {
          facetShip: shipArr,
        });
      }
      if (excludeDimension !== 'dateAdded') {
        if (dto.importedFrom?.trim()) {
          fb.andWhere(`r."importedAt" >= :facetImportedFrom::timestamptz`, {
            facetImportedFrom: dto.importedFrom.trim(),
          });
        }
        if (dto.importedTo?.trim()) {
          fb.andWhere(`r."importedAt" < :facetImportedTo::timestamptz`, {
            facetImportedTo: dto.importedTo.trim(),
          });
        }
      }
      if (dto.publishedFrom) {
        fb.andWhere(`r."publishedAt" >= :facetPublishedFrom::timestamptz`, {
          facetPublishedFrom: dto.publishedFrom,
        });
      }
      if (dto.publishedTo) {
        fb.andWhere(`r."publishedAt" < :facetPublishedTo::timestamptz`, {
          facetPublishedTo: dto.publishedTo,
        });
      }
      const stockArr = splitFilter(dto.stockLevel);
      if (excludeDimension !== 'stockLevel' && stockArr.length) {
        const clauses: string[] = [];
        if (stockArr.includes('in_stock')) clauses.push(`${SAFE_QTY} > 0`);
        if (stockArr.includes('out_of_stock')) clauses.push(`${SAFE_QTY} <= 0`);
        if (stockArr.includes('low_stock')) {
          clauses.push(`(${SAFE_QTY} > 0 AND ${SAFE_QTY} <= 2)`);
        }
        if (clauses.length) fb.andWhere(`(${clauses.join(' OR ')})`);
      }
      const statusArr = splitFilter(dto.catalogStatus);
      if (excludeDimension !== 'catalogStatus' && statusArr.length) {
        const clauses: string[] = [];
        if (statusArr.includes('needs_review'))
          clauses.push(PUBLISH_BLOCKED_SQL);
        if (statusArr.includes('published')) {
          clauses.push(`(${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL})`);
        }
        if (statusArr.includes('need_images')) {
          clauses.push(
            `(NOT ${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL} AND NOT ${HAS_IMAGE_SQL})`,
          );
        }
        if (statusArr.includes('ready_to_publish')) {
          clauses.push(
            `(NOT ${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL} AND ${HAS_IMAGE_SQL})`,
          );
        }
        if (clauses.length) fb.andWhere(`(${clauses.join(' OR ')})`);
      }
      return fb;
    };

    // Run all facet queries in parallel
    const [
      brandsRaw,
      catsRaw,
      condsRaw,
      typesRaw,
      srcRaw,
      formatsRaw,
      locationsRaw,
      mpnsRaw,
      makesRaw,
      modelsRaw,
      pipelineJobsRaw,
      marketplacesRaw,
      teamsRaw,
      shippingProfilesRaw,
      priceRaw,
      totalFiltered,
    ] = await Promise.all([
      // Brands facet
      buildFacetQb('brand')
        .select('r."cBrand"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."cBrand" IS NOT NULL AND r."cBrand" != ''`)
        .groupBy('r."cBrand"')
        .orderBy('count', 'DESC')
        .limit(100)
        .getRawMany<{ value: string; count: string }>(),

      // Categories facet
      buildFacetQb('category')
        .select('r."categoryName"', 'value')
        .addSelect('r."categoryId"', 'id')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."categoryName" IS NOT NULL AND r."categoryName" != ''`)
        .groupBy('r."categoryName"')
        .addGroupBy('r."categoryId"')
        .orderBy('count', 'DESC')
        .limit(100)
        .getRawMany<{ value: string; id: string; count: string }>(),

      // Conditions facet
      buildFacetQb('condition')
        .select('r."conditionId"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."conditionId" IS NOT NULL AND r."conditionId" != ''`)
        .groupBy('r."conditionId"')
        .orderBy('count', 'DESC')
        .getRawMany<{ value: string; count: string }>(),

      // Types facet
      buildFacetQb('type')
        .select('r."cType"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."cType" IS NOT NULL AND r."cType" != ''`)
        .groupBy('r."cType"')
        .orderBy('count', 'DESC')
        .limit(100)
        .getRawMany<{ value: string; count: string }>(),

      // Source files facet
      buildFacetQb('sourceFile')
        .select('r."sourceFileName"', 'value')
        .addSelect('COUNT(*)', 'count')
        .groupBy('r."sourceFileName"')
        .orderBy('count', 'DESC')
        .getRawMany<{ value: string; count: string }>(),

      // Formats facet
      buildFacetQb('format')
        .select('r.format', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r.format IS NOT NULL AND r.format != ''`)
        .groupBy('r.format')
        .orderBy('count', 'DESC')
        .getRawMany<{ value: string; count: string }>(),

      // Locations facet
      buildFacetQb('location')
        .select('r.location', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r.location IS NOT NULL AND r.location != ''`)
        .groupBy('r.location')
        .orderBy('count', 'DESC')
        .limit(50)
        .getRawMany<{ value: string; count: string }>(),

      // MPN facet (top values only, typically searched)
      buildFacetQb('mpn')
        .select('r."cManufacturerPartNumber"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(
          `r."cManufacturerPartNumber" IS NOT NULL AND r."cManufacturerPartNumber" != ''`,
        )
        .groupBy('r."cManufacturerPartNumber"')
        .orderBy('count', 'DESC')
        .limit(50)
        .getRawMany<{ value: string; count: string }>(),

      // Makes facet (extracted directly from listing titles)
      buildFacetQb('make')
        .select('r."extractedMake"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."extractedMake" IS NOT NULL AND r."extractedMake" != ''`)
        .groupBy('r."extractedMake"')
        .orderBy('count', 'DESC')
        .limit(100)
        .getRawMany<{ value: string; count: string }>(),

      // Models facet (extracted from titles, filtered by selected makes)
      buildFacetQb('model')
        .select('r."extractedModel"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."extractedModel" IS NOT NULL AND r."extractedModel" != ''`)
        .groupBy('r."extractedModel"')
        .orderBy('count', 'DESC')
        .limit(100)
        .getRawMany<{ value: string; count: string }>(),

      // Pipeline Jobs facet
      buildFacetQb('pipelineJob')
        .select('r."pipeline_job_id"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r."pipeline_job_id" IS NOT NULL`)
        .groupBy('r."pipeline_job_id"')
        .orderBy('count', 'DESC')
        .limit(50)
        .getRawMany<{ value: string; count: string }>(),

      // Marketplaces facet
      buildFacetQb('marketplace')
        .select('r.marketplace', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r.marketplace IS NOT NULL AND r.marketplace != ''`)
        .groupBy('r.marketplace')
        .orderBy('count', 'DESC')
        .getRawMany<{ value: string; count: string }>(),

      // Teams facet
      buildFacetQb('team')
        .innerJoin('teams', 'tm', 'tm.id = r.team_id')
        .select('r.team_id', 'value')
        .addSelect('tm.name', 'label')
        .addSelect('tm.color', 'color')
        .addSelect('COUNT(*)', 'count')
        .andWhere(`r.team_id IS NOT NULL`)
        .groupBy('r.team_id')
        .addGroupBy('tm.name')
        .addGroupBy('tm.color')
        .orderBy('count', 'DESC')
        .limit(50)
        .getRawMany<{
          value: string;
          label: string;
          color: string;
          count: string;
        }>(),

      // Shipping profiles facet
      buildFacetQb('shippingProfile')
        .select('r."shippingProfileName"', 'value')
        .addSelect('COUNT(*)', 'count')
        .andWhere(
          `r."shippingProfileName" IS NOT NULL AND r."shippingProfileName" != ''`,
        )
        .groupBy('r."shippingProfileName"')
        .orderBy('count', 'DESC')
        .limit(50)
        .getRawMany<{ value: string; count: string }>(),

      // Price range (within filtered set)
      (() => {
        const pqb = buildBaseQb();
        this.applyMultiFilters(pqb, dto);
        this.applyExtendedFilters(pqb, dto);
        return pqb
          .select(`MIN(${SAFE_PRICE})`, 'min')
          .addSelect(`MAX(${SAFE_PRICE})`, 'max')
          .getRawOne<{ min: string | null; max: string | null }>();
      })(),

      // Total count for filtered set
      (() => {
        const cqb = buildBaseQb();
        this.applyMultiFilters(cqb, dto);
        this.applyExtendedFilters(cqb, dto);
        return cqb.getCount();
      })(),
    ]);

    const result: DynamicFacets = {
      brands: brandsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      categories: catsRaw.map((r) => ({
        value: r.value,
        id: r.id,
        count: Number(r.count),
      })),
      conditions: condsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      types: typesRaw.map((r) => ({ value: r.value, count: Number(r.count) })),
      sourceFiles: srcRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      formats: formatsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      locations: locationsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      mpns: mpnsRaw.map((r) => ({ value: r.value, count: Number(r.count) })),
      makes: makesRaw.map((r) => ({ value: r.value, count: Number(r.count) })),
      models: modelsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      pipelineJobs: pipelineJobsRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      marketplaces: marketplacesRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      teams: teamsRaw.map((r) => ({
        value: r.value,
        label: r.label,
        color: r.color,
        count: Number(r.count),
      })),
      shippingProfiles: shippingProfilesRaw.map((r) => ({
        value: r.value,
        count: Number(r.count),
      })),
      priceRange: {
        min: priceRaw?.min != null ? parseFloat(priceRaw.min) : null,
        max: priceRaw?.max != null ? parseFloat(priceRaw.max) : null,
      },
      totalFiltered,
      queryTimeMs: Date.now() - start,
    };

    // Cache the result for 30s
    this.facetCache.set(cacheKey, result, 30_000);
    return result;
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

    const stockArr = splitFilter(dto.stockLevel);
    if (stockArr.length) {
      const clauses: string[] = [];
      if (stockArr.includes('in_stock')) {
        clauses.push(`${SAFE_QTY} > 0`);
      }
      if (stockArr.includes('out_of_stock')) {
        clauses.push(`${SAFE_QTY} <= 0`);
      }
      if (stockArr.includes('low_stock')) {
        clauses.push(`(${SAFE_QTY} > 0 AND ${SAFE_QTY} <= 2)`);
      }
      if (clauses.length) {
        qb.andWhere(`(${clauses.join(' OR ')})`);
      }
    }

    const statusArr = splitFilter(dto.catalogStatus);
    if (statusArr.length) {
      const clauses: string[] = [];
      if (statusArr.includes('needs_review')) {
        clauses.push(PUBLISH_BLOCKED_SQL);
      }
      if (statusArr.includes('published')) {
        clauses.push(`(${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL})`);
      }
      if (statusArr.includes('need_images')) {
        clauses.push(
          `(NOT ${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL} AND NOT ${HAS_IMAGE_SQL})`,
        );
      }
      if (statusArr.includes('ready_to_publish')) {
        clauses.push(
          `(NOT ${PUBLISHED_SQL} AND NOT ${PUBLISH_BLOCKED_SQL} AND ${HAS_IMAGE_SQL})`,
        );
      }
      if (clauses.length) {
        qb.andWhere(`(${clauses.join(' OR ')})`);
      }
    }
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
