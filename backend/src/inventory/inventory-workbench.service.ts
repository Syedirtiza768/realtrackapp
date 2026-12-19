import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { In, IsNull, Not, Repository } from 'typeorm';
import { VinDecodeService } from '../fitment/vin-decode.service.js';
import { ImageAsset } from '../storage/entities/image-asset.entity.js';
import { StorageService } from '../storage/storage.service.js';
import {
  ListingRecord,
  ListingOrigin,
} from '../listings/listing-record.entity.js';
import { PartFitment } from '../fitment/entities/part-fitment.entity.js';
import { PipelineJob } from '../ingestion/entities/pipeline-job.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { marketplacePriceFields } from '../listings/utils/marketplace-price.js';
import { Store } from '../channels/entities/store.entity.js';
import { EbayListingChannel } from '../integrations/ebay/entities/ebay-listing-channel.entity.js';
import { SingleListingFormService } from '../ingestion/services/single-listing-form.service.js';
import type { PartLookupResult } from '../ingestion/services/single-listing-form.service.js';
import { PipelineService } from '../ingestion/pipeline.service.js';
import type { EnrichmentStatus } from './inventory-auto-trigger.service.js';
import {
  INLINE_ENRICH_STAGES,
  InventoryAutoTriggerService,
} from './inventory-auto-trigger.service.js';
import { classifyFailureForUi } from './enrichment-retry.service.js';
import { FitmentDiscoveryService } from '../listing-optimization/fitment-discovery.service.js';
import type { InventoryListingsQueryDto } from './dto/inventory-workbench.dto.js';
import { ListingGenerationPipeline } from '../common/openai/pipelines/listing-generation.pipeline.js';
import { EnrichmentPipeline } from '../common/openai/pipelines/enrichment.pipeline.js';
import { ModelRouter } from '../common/openai/model-router.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import { PartIdentificationService } from './part-identification.service.js';
import { buildStructuredEbayTitle } from '../channels/ebay/ebay-listing-text.util.js';
import {
  alignGenerationAndYearRange,
  parseYearRange,
} from '../fitment/platform-generation.util.js';
import { resolveCategoryTreeId } from '../channels/ebay/ebay-marketplace-tree.util.js';
import {
  translatePartNameToGerman,
  formatGermanPlacement,
} from '../channels/ebay/ebay-german-listing.util.js';
import { TeamsService } from '../teams/teams.service.js';
import { InventoryAccessService } from './inventory-access.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import type { User } from '../auth/entities/user.entity.js';

export interface InventoryMarketplaceVariant {
  listingId: string;
  marketplace: string | null;
  status: string;
  ebayListingId?: string;
  pipelineJobId?: string;
}

export interface InventoryStoreListing {
  storeId: string;
  storeName: string;
  marketplaceId: string;
  offerId: string | null;
  ebayListingId: string | null;
  listingUrl: string | null;
  price: number | null;
  quantity: number | null;
  status: string;
  publishedAt: string | null;
  lastSyncedAt: string | null;
}

export interface InventoryListingItem {
  id: string;
  sku: string;
  title: string;
  brand: string;
  price: number;
  quantity: number;
  condition: string;
  imageUrl: string;
  imageUrls: string[];
  categoryName: string;
  status: 'draft' | 'ready' | 'publishing' | 'published' | 'error';
  ebayListingId?: string;
  fitmentCount: number;
  missingFields: string[];
  errorMessage?: string;
  pipelineJobId?: string;
  pipelineJobStatus?: string;
  hasCompletedPipelineJob: boolean;
  enrichmentStatus: EnrichmentStatus;
  intakeSource?: boolean;
  marketplaceVariants: InventoryMarketplaceVariant[];
  storeListings: InventoryStoreListing[];
  importedAt?: string;
}

export interface InventoryRequeueWarning {
  listingId: string;
  sku: string;
  jobId: string;
  completedAt: string | null;
}

function parseImageUrls(raw: string | null | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split('|')
    .map((u) => u.trim())
    .filter(Boolean);
}

function computeMissingFields(listing: ListingRecord): string[] {
  const missing: string[] = [];
  if (!listing.title?.trim()) missing.push('Title');
  if (!listing.cBrand?.trim()) missing.push('Brand');
  if (
    !listing.cOeOemPartNumber?.trim() &&
    !listing.cManufacturerPartNumber?.trim()
  ) {
    missing.push('OEM/MPN');
  }
  if (parseImageUrls(listing.itemPhotoUrl).length < 2) {
    missing.push('Images (min 2)');
  }
  if (!listing.startPrice?.trim() && listing.startPriceNum == null) {
    missing.push('Price');
  }
  if (!listing.quantity?.trim() && listing.quantityNum == null) {
    missing.push('Quantity');
  }
  if (!listing.categoryId?.trim() && !listing.categoryName?.trim()) {
    missing.push('Category');
  }
  if (!listing.description?.trim()) {
    missing.push('Description');
  }
  return missing;
}

function mapListingStatus(
  listing: ListingRecord,
): InventoryListingItem['status'] {
  if (listing.status === 'published') return 'published';
  if (listing.status === 'ready') return 'ready';
  return 'draft';
}

/**
 * "Has price" = the same test computeMissingFields() uses for its `Price`
 * flag: a non-blank startPrice text or a numeric startPriceNum.
 */
const inventoryHasPriceSql = (a: string) =>
  `NOT (COALESCE(btrim(${a}."startPrice"), '') = '' AND ${a}."startPriceNum" IS NULL)`;

/**
 * SQL sort key per inventory table column, over the `ranked` CTE rows
 * (alias `f`, joined to `pj` = the row's pipeline job). Derived columns mirror
 * their JS counterparts: Validation ↔ computeMissingFields() (issue count),
 * Enrichment ↔ InventoryAutoTriggerService.deriveStatus(), Status ↔
 * mapListingStatus(), Fitments ↔ max(part_fitments, catalog fitment_data).
 */
function inventorySortKeySql(column: string): string {
  const blank = (col: string) => `COALESCE(btrim(f."${col}"), '') = ''`;
  const flag = (cond: string) => `(CASE WHEN ${cond} THEN 1 ELSE 0 END)`;
  const imageCount = `(SELECT COUNT(*) FROM unnest(string_to_array(COALESCE(f."itemPhotoUrl", ''), '|')) u WHERE btrim(u) <> '')`;
  const enrichmentRank = `(CASE
    WHEN f."enrichmentStage" IN ('vision_lookup','enrichment','generating_us','generating_au','generating_de') THEN 2
    WHEN f."enrichmentStage" = 'completed' THEN 4
    WHEN f."enrichmentStage" = 'needs_review' THEN 3
    WHEN f."enrichmentStage" = 'failed' THEN 5
    WHEN pj.id IS NOT NULL THEN (CASE
      WHEN pj.optimization_status IN ('pending','running') THEN 2
      WHEN pj.optimization_status = 'completed' THEN 4
      WHEN pj.optimization_status = 'needs_review' THEN 3
      WHEN pj.optimization_status = 'failed' THEN 5
      WHEN pj.status = 'completed' THEN 4
      WHEN pj.status = 'failed' THEN 5
      ELSE 2 END)
    WHEN ${imageCount} >= 2 THEN 1
    ELSE 0 END)`;

  switch (column) {
    case 'image':
      return imageCount;
    case 'sku':
      return `LOWER(f."customLabelSku")`;
    case 'brand':
      return `LOWER(COALESCE(NULLIF(btrim(f."cBrand"), ''), 'Generic'))`;
    case 'location':
      return `(CASE WHEN f."origin" = 'add_part' THEN LOWER(NULLIF(btrim(f."location"), '')) END)`;
    case 'team':
      return `(SELECT LOWER(t.name) FROM teams t WHERE t.id = f."team_id")`;
    case 'fitments':
      return `GREATEST(
        (SELECT COUNT(*) FROM part_fitments pf WHERE pf.listing_id = f.id)::int,
        COALESCE((SELECT CASE WHEN jsonb_typeof(cp.fitment_data) = 'array' THEN jsonb_array_length(cp.fitment_data) END
                  FROM catalog_products cp WHERE cp.sku = f."customLabelSku" LIMIT 1), 0))`;
    case 'validation':
      return `(${[
        flag(blank('title')),
        flag(blank('cBrand')),
        flag(`${blank('cOeOemPartNumber')} AND ${blank('cManufacturerPartNumber')}`),
        flag(`${imageCount} < 2`),
        flag(`${blank('startPrice')} AND f."startPriceNum" IS NULL`),
        flag(`${blank('quantity')} AND f."quantityNum" IS NULL`),
        flag(`${blank('categoryId')} AND ${blank('categoryName')}`),
        flag(blank('description')),
      ].join(' + ')})`;
    case 'price':
      // Text fallback is regex-guarded so a dirty startPrice can't fail the query.
      return `COALESCE(f."startPriceNum", CASE WHEN btrim(f."startPrice") ~ '^[0-9]+([.,][0-9]+)?$' THEN REPLACE(btrim(f."startPrice"), ',', '.')::numeric END)`;
    case 'status':
      return `(CASE f.status WHEN 'published' THEN 2 WHEN 'ready' THEN 1 ELSE 0 END)`;
    case 'enrichment':
      return enrichmentRank;
    case 'catalog':
      return flag(`${enrichmentRank} = 4`);
    default:
      return 'NULL';
  }
}

@Injectable()
export class InventoryWorkbenchService {
  private readonly logger = new Logger(InventoryWorkbenchService.name);

  /** In-memory cache for eBay category suggestions (reduces 429s). */
  private readonly categorySuggestionCache = new Map<
    string,
    {
      at: number;
      suggestions: Awaited<
        ReturnType<EbayTaxonomyApiService['getCategorySuggestions']>
      >;
    }
  >();
  private static readonly CATEGORY_CACHE_TTL_MS = 60 * 60 * 1000;
  private static readonly CATEGORY_API_DELAY_MS = 2500;

  constructor(
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(PartFitment)
    private readonly fitmentRepo: Repository<PartFitment>,
    @InjectRepository(PipelineJob)
    private readonly pipelineJobRepo: Repository<PipelineJob>,
    @InjectRepository(ImageAsset)
    private readonly imageAssetRepo: Repository<ImageAsset>,
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
    @InjectRepository(EbayListingChannel)
    private readonly channelRepo: Repository<EbayListingChannel>,
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    private readonly singleListingForm: SingleListingFormService,
    private readonly pipelineService: PipelineService,
    private readonly autoTrigger: InventoryAutoTriggerService,
    private readonly listingGenPipeline: ListingGenerationPipeline,
    private readonly enrichmentPipeline: EnrichmentPipeline,
    private readonly modelRouter: ModelRouter,
    private readonly taxonomy: EbayTaxonomyApiService,
    private readonly partIdentification: PartIdentificationService,
    private readonly fitmentDiscovery: FitmentDiscoveryService,
    private readonly storageService: StorageService,
    private readonly vinDecode: VinDecodeService,
    @InjectQueue('listing-optimization')
    private readonly listingOptimizationQueue: Queue,
    private readonly teamsService: TeamsService,
    private readonly rbac: RbacService,
    private readonly access: InventoryAccessService,
  ) {}

  /**
   * Mirrors search.service.ts's resolveTeamScopeIds: null = unrestricted
   * (manageAll, no explicit filter), [] = deny-all, otherwise restrict to
   * these team ids. Requested ids narrow the scope but never widen it.
   */
  private async resolveTeamScopeIds(
    user: User | undefined,
    requestedTeamIds: string | undefined,
  ): Promise<string[] | null> {
    if (!user) return null;
    const manageAll = await this.rbac.userHasPermission(
      user.id,
      'teams.manage',
    );
    const requested =
      requestedTeamIds
        ?.split(',')
        .map((s) => s.trim())
        .filter(Boolean) ?? [];
    if (manageAll) {
      return requested.length ? requested : null;
    }
    const userTeams = await this.teamsService.getUserTeamIds(user.id);
    if (requested.length) {
      return requested.filter((id) => userTeams.includes(id));
    }
    return userTeams;
  }

  async listListings(
    query: InventoryListingsQueryDto,
    user?: User,
  ): Promise<{ items: InventoryListingItem[]; total: number }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const offset = (page - 1) * limit;

    const params: unknown[] = [];
    let paramIdx = 1;
    const whereClauses = ['l."deletedAt" IS NULL'];

    // Organization / vertical / store boundary, the same as the Catalog list.
    const accessScope = await this.access.rawScope(user, 'l', paramIdx);
    whereClauses.push(...accessScope.clauses);
    params.push(...accessScope.params);
    paramIdx += accessScope.params.length;

    const teamScopeIds = await this.resolveTeamScopeIds(user, query.teamIds);
    if (teamScopeIds !== null) {
      if (teamScopeIds.length === 0) {
        whereClauses.push('1 = 0');
      } else {
        whereClauses.push(
          `l."team_id" IN (${teamScopeIds.map(() => `$${paramIdx++}`).join(',')})`,
        );
        params.push(...teamScopeIds);
      }
    }

    if (query.status) {
      whereClauses.push(`l.status = $${paramIdx++}`);
      params.push(query.status);
    }

    if (query.search?.trim()) {
      const term = `%${query.search.trim()}%`;
      whereClauses.push(
        `(l."customLabelSku" ILIKE $${paramIdx} OR l.title ILIKE $${paramIdx} OR l."cBrand" ILIKE $${paramIdx} OR l."cOeOemPartNumber" ILIKE $${paramIdx} OR l."cManufacturerPartNumber" ILIKE $${paramIdx})`,
      );
      params.push(term);
      paramIdx++;
    }

    if (query.missingImages) {
      whereClauses.push(
        `(l."itemPhotoUrl" IS NULL OR TRIM(l."itemPhotoUrl") = '' OR l."itemPhotoUrl" NOT LIKE '%|%')`,
      );
    }

    if (query.dateAddedFrom) {
      whereClauses.push(`l."importedAt" >= $${paramIdx++}::timestamptz`);
      params.push(query.dateAddedFrom);
    }

    if (query.dateAddedTo) {
      whereClauses.push(`l."importedAt" <= $${paramIdx++}::timestamptz`);
      params.push(query.dateAddedTo);
    }

    if (query.brand?.trim()) {
      whereClauses.push(`l."cBrand" ILIKE $${paramIdx++}`);
      params.push(`%${query.brand.trim()}%`);
    }

    if (query.make?.trim()) {
      whereClauses.push(`l."extractedMake" ILIKE $${paramIdx++}`);
      params.push(`%${query.make.trim()}%`);
    }

    if (query.model?.trim()) {
      whereClauses.push(`l."extractedModel" ILIKE $${paramIdx++}`);
      params.push(`%${query.model.trim()}%`);
    }

    if (query.category?.trim()) {
      whereClauses.push(`l."categoryName" ILIKE $${paramIdx++}`);
      params.push(`%${query.category.trim()}%`);
    }

    /* ── Multi-select filters ─────────────────────────────── */

    if (query.brands?.trim()) {
      const vals = query.brands
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (vals.length > 0) {
        whereClauses.push(
          `l."cBrand" IN (${vals.map(() => `$${paramIdx++}`).join(',')})`,
        );
        params.push(...vals);
      }
    }

    if (query.conditions?.trim()) {
      const vals = query.conditions
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (vals.length > 0) {
        whereClauses.push(
          `l."conditionId" IN (${vals.map(() => `$${paramIdx++}`).join(',')})`,
        );
        params.push(...vals);
      }
    }

    if (query.teamIds?.trim()) {
      const vals = query.teamIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (vals.length > 0) {
        whereClauses.push(
          `l."team_id" IN (${vals.map(() => `$${paramIdx++}`).join(',')})`,
        );
        params.push(...vals);
      }
    }

    if (query.locations?.trim()) {
      const vals = query.locations
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (vals.length > 0) {
        whereClauses.push(
          `l."location" IN (${vals.map(() => `$${paramIdx++}`).join(',')})`,
        );
        params.push(...vals);
      }
    }

    if (query.marketplaces?.trim()) {
      const vals = query.marketplaces
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (vals.length > 0) {
        whereClauses.push(
          `l."marketplace" IN (${vals.map(() => `$${paramIdx++}`).join(',')})`,
        );
        params.push(...vals);
      }
    }

    if (query.stockLevel?.trim()) {
      const vals = query.stockLevel
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const stockClauses: string[] = [];
      if (vals.includes('in_stock')) {
        stockClauses.push(`(l."quantityNum" > 2)`);
      }
      if (vals.includes('low_stock')) {
        stockClauses.push(`(l."quantityNum" >= 1 AND l."quantityNum" <= 2)`);
      }
      if (vals.includes('out_of_stock')) {
        stockClauses.push(`(l."quantityNum" IS NULL OR l."quantityNum" <= 0)`);
      }
      if (stockClauses.length > 0) {
        whereClauses.push(`(${stockClauses.join(' OR ')})`);
      }
    }

    if (query.minPrice != null) {
      whereClauses.push(`l."startPriceNum" >= $${paramIdx++}`);
      params.push(query.minPrice);
    }

    if (query.maxPrice != null) {
      whereClauses.push(`l."startPriceNum" <= $${paramIdx++}`);
      params.push(query.maxPrice);
    }

    if (query.minWeight != null) {
      whereClauses.push(`l."weight" >= $${paramIdx++}`);
      params.push(query.minWeight);
    }

    if (query.maxWeight != null) {
      whereClauses.push(`l."weight" <= $${paramIdx++}`);
      params.push(query.maxWeight);
    }

    if (query.hasPrice === '1') {
      whereClauses.push(inventoryHasPriceSql('l'));
    }

    const whereSql = whereClauses.join(' AND ');

    // `<column>_<asc|desc>`; validated against INVENTORY_SORT_MODES by the DTO,
    // so the parsed column/direction are safe to interpolate.
    const sortMatch = /^([a-z]+)_(asc|desc)$/.exec(query.sort ?? '');
    const sortKeySql = sortMatch ? inventorySortKeySql(sortMatch[1]) : null;
    const sortDir = sortMatch?.[2] === 'desc' ? 'DESC' : 'ASC';
    const orderSql = sortKeySql
      ? `sort_key ${sortDir} NULLS LAST, "importedAt" DESC, id ASC`
      : `"importedAt" DESC`;

    const countSql = `
      WITH filtered AS (
        SELECT l.*
        FROM listing_records l
        WHERE ${whereSql}
      ),
      ranked AS (
        SELECT f.id,
          ROW_NUMBER() OVER (
            PARTITION BY COALESCE(f."customLabelSku", f.id::text)
            ORDER BY
              CASE WHEN f."origin" = 'add_part' THEN 0 ELSE 1 END,
              CASE WHEN f.marketplace IS NULL THEN 0 ELSE 1 END,
              f."importedAt" DESC
          ) AS rn
        FROM filtered f
      )
      SELECT COUNT(*)::int AS count FROM ranked WHERE rn = 1
    `;

    const countRow = await this.listingRepo.query(countSql, params);
    const total = Number(countRow[0]?.count ?? 0);

    if (total === 0) {
      return { items: [], total: 0 };
    }

    const listSql = `
      WITH filtered AS (
        SELECT l.*
        FROM listing_records l
        WHERE ${whereSql}
      ),
      ranked AS (
        SELECT f.id, f."importedAt",
          ${sortKeySql ?? 'NULL'} AS sort_key,
          ROW_NUMBER() OVER (
            PARTITION BY COALESCE(f."customLabelSku", f.id::text)
            ORDER BY
              CASE WHEN f."origin" = 'add_part' THEN 0 ELSE 1 END,
              CASE WHEN f.marketplace IS NULL THEN 0 ELSE 1 END,
              f."importedAt" DESC
          ) AS rn
        FROM filtered f
        LEFT JOIN pipeline_jobs pj ON pj.id = f."pipeline_job_id"
      )
      SELECT id FROM ranked
      WHERE rn = 1
      ORDER BY ${orderSql}
      LIMIT $${paramIdx++} OFFSET $${paramIdx++}
    `;

    const idRows: Array<{ id: string }> = await this.listingRepo.query(
      listSql,
      [...params, limit, offset],
    );

    if (idRows.length === 0) {
      return { items: [], total };
    }

    const ids = idRows.map((r) => r.id);
    const found = await this.listingRepo.find({ where: { id: In(ids) } });
    const byId = new Map(found.map((l) => [l.id, l]));
    const listings = ids
      .map((id) => byId.get(id))
      .filter((l): l is ListingRecord => Boolean(l));
    const skus = [
      ...new Set(listings.map((l) => l.customLabelSku).filter(Boolean)),
    ] as string[];
    const teamIds = [
      ...new Set(listings.map((l) => l.teamId).filter(Boolean)),
    ] as string[];

    const [fitmentRows, siblings, catalogProducts, teamRows] =
      await Promise.all([
        this.fitmentRepo
          .createQueryBuilder('f')
          .select('f.listingId', 'listingId')
          .addSelect('COUNT(*)', 'count')
          .where('f.listingId IN (:...ids)', { ids })
          .groupBy('f.listingId')
          .getRawMany<{ listingId: string; count: string }>(),
        skus.length
          ? this.listingRepo.find({
              where: { customLabelSku: In(skus), deletedAt: IsNull() },
              select: [
                'id',
                'customLabelSku',
                'marketplace',
                'status',
                'ebayListingId',
                'pipelineJobId',
              ],
            })
          : Promise.resolve([] as ListingRecord[]),
        skus.length
          ? this.productRepo.find({
              where: { sku: In(skus) },
              select: ['sku', 'fitmentData'],
            })
          : Promise.resolve([] as CatalogProduct[]),
        teamIds.length
          ? this.listingRepo.query(
              `SELECT id, name, color FROM teams WHERE id = ANY($1)`,
              [teamIds],
            )
          : Promise.resolve(
              [] as Array<{ id: string; name: string; color: string }>,
            ),
      ]);

    const pipelineJobs = await this.loadPipelineJobsForListings(
      listings,
      siblings,
    );
    const storeListingsBySku = await this.loadStoreListingsBySkus(skus);

    const fitmentByListing = new Map(
      fitmentRows.map((r) => [r.listingId, Number(r.count)]),
    );
    const catalogFitmentBySku = new Map(
      catalogProducts.map((p) => {
        const count = Array.isArray(p.fitmentData) ? p.fitmentData.length : 0;
        return [p.sku, count] as const;
      }),
    );
    const teamById = new Map<string, { name: string; color: string }>(
      teamRows.map((t) => [t.id, { name: t.name, color: t.color }]),
    );

    const siblingsBySku = new Map<string, ListingRecord[]>();
    for (const s of siblings) {
      const key = s.customLabelSku ?? s.id;
      const group = siblingsBySku.get(key) ?? [];
      group.push(s);
      siblingsBySku.set(key, group);
    }

    const items: InventoryListingItem[] = listings.map((listing) => {
      const imageUrls = parseImageUrls(listing.itemPhotoUrl);
      const price =
        listing.startPriceNum ??
        (listing.startPrice ? parseFloat(listing.startPrice) : 0);
      const quantity =
        listing.quantityNum ??
        (listing.quantity ? parseInt(listing.quantity, 10) : 0);

      const skuKey = listing.customLabelSku ?? listing.id;
      const variantRows = siblingsBySku.get(skuKey) ?? [listing];
      const marketplaceVariants: InventoryMarketplaceVariant[] =
        variantRows.map((v) => ({
          listingId: v.id,
          marketplace: v.marketplace,
          status: v.status,
          ebayListingId: v.ebayListingId ?? undefined,
          pipelineJobId: v.pipelineJobId ?? undefined,
        }));

      const jobIds = new Set(
        variantRows
          .map((v) => v.pipelineJobId)
          .filter((id): id is string => Boolean(id)),
      );
      const hasCompletedPipelineJob = [...jobIds].some(
        (jid) => pipelineJobs.get(jid)?.status === 'completed',
      );
      const primaryJob = listing.pipelineJobId
        ? pipelineJobs.get(listing.pipelineJobId)
        : undefined;

      // Compute enrichment status from current state (no extra DB queries)
      const enrichmentStatus = this.autoTrigger.deriveStatus(
        listing,
        primaryJob,
      );

      return {
        id: listing.id,
        sku: listing.customLabelSku ?? '',
        title: listing.title ?? listing.cOeOemPartNumber ?? '',
        brand: listing.cBrand ?? 'Generic',
        price: Number.isFinite(price) ? price : 0,
        quantity: Number.isFinite(quantity) ? quantity : 0,
        condition: listing.conditionId ?? 'Used',
        imageUrl: imageUrls[0] ?? '',
        imageUrls,
        categoryName: listing.categoryName ?? '',
        status: mapListingStatus(listing),
        ebayListingId: listing.ebayListingId ?? undefined,
        fitmentCount: Math.max(
          fitmentByListing.get(listing.id) ?? 0,
          listing.customLabelSku
            ? (catalogFitmentBySku.get(listing.customLabelSku) ?? 0)
            : 0,
        ),
        missingFields: computeMissingFields(listing),
        pipelineJobId: listing.pipelineJobId ?? undefined,
        pipelineJobStatus: primaryJob?.status,
        hasCompletedPipelineJob,
        enrichmentStatus,
        ...(enrichmentStatus === 'failed' || enrichmentStatus === 'needs_review'
          ? {
              failureReason: listing.enrichmentLastFailureReason ?? undefined,
              failureClass:
                classifyFailureForUi(listing.enrichmentLastFailureReason, imageUrls.length) ??
                undefined,
            }
          : {}),
        intakeSource: listing.origin === ListingOrigin.ADD_PART,
        marketplaceVariants,
        storeListings: listing.customLabelSku
          ? (storeListingsBySku.get(listing.customLabelSku) ?? [])
          : [],
        location:
          listing.origin === ListingOrigin.ADD_PART
            ? (listing.location ?? undefined)
            : undefined,
        version: listing.version,
        teamName: listing.teamId
          ? (teamById.get(listing.teamId)?.name ?? null)
          : null,
        teamColor: listing.teamId
          ? (teamById.get(listing.teamId)?.color ?? null)
          : null,
        importedAt: listing.importedAt
          ? new Date(listing.importedAt).toISOString()
          : undefined,
      };
    });

    return { items, total };
  }

  private async loadPipelineJobsForListings(
    listings: ListingRecord[],
    siblings: ListingRecord[],
  ): Promise<Map<string, PipelineJob>> {
    const jobIds = new Set<string>();
    for (const l of [...listings, ...siblings]) {
      if (l.pipelineJobId) jobIds.add(l.pipelineJobId);
    }
    if (jobIds.size === 0) return new Map();

    const jobs = await this.pipelineJobRepo.find({
      where: { id: In([...jobIds]) },
    });
    return new Map(jobs.map((j) => [j.id, j]));
  }

  async getListingDetail(listingId: string) {
    const listing = await this.getListingOrThrow(listingId);
    const sku = listing.customLabelSku;

    const [fitments, siblings, pipelineJob, catalogProduct] = await Promise.all(
      [
        this.fitmentRepo.find({
          where: { listingId },
          relations: ['make', 'model', 'submodel', 'engine'],
          order: { yearStart: 'ASC' },
        }),
        sku
          ? this.listingRepo.find({
              where: { customLabelSku: sku, deletedAt: IsNull() },
            })
          : Promise.resolve([listing]),
        listing.pipelineJobId
          ? this.pipelineJobRepo.findOne({
              where: { id: listing.pipelineJobId },
            })
          : Promise.resolve(null),
        sku
          ? this.productRepo.findOne({ where: { sku } })
          : Promise.resolve(null),
      ],
    );

    const priorJobs = await this.getCompletedJobsForSku(sku, listing.id);
    const storeListings = sku
      ? ((await this.loadStoreListingsBySkus([sku])).get(sku) ?? [])
      : [];

    return {
      listing: this.serializeListing(listing),
      donorVehicle: {
        vin: catalogProduct?.donorVin ?? null,
        year: catalogProduct?.donorYear ?? null,
        make: catalogProduct?.donorMake ?? null,
        model: catalogProduct?.donorModel ?? null,
      },
      fitments: fitments.map((f) => ({
        id: f.id,
        make: f.make?.name ?? null,
        model: f.model?.name ?? null,
        submodel: f.submodel?.name ?? null,
        engine: f.engine?.code ?? null,
        yearStart: f.yearStart,
        yearEnd: f.yearEnd,
        source: f.source,
        confidence: f.confidence,
        verified: f.verified,
        notes: f.notes,
      })),
      marketplaceVariants: siblings.map((s) => ({
        listingId: s.id,
        marketplace: s.marketplace,
        status: s.status,
        ebayListingId: s.ebayListingId,
        pipelineJobId: s.pipelineJobId,
        title: s.title,
        importedAt: s.importedAt,
      })),
      pipelineJob: pipelineJob
        ? {
            id: pipelineJob.id,
            status: pipelineJob.status,
            originalFilename: pipelineJob.originalFilename,
            completedAt: pipelineJob.completedAt,
            createdAt: pipelineJob.createdAt,
            totalParts: pipelineJob.totalParts,
            enrichedCount: pipelineJob.enrichedCount,
          }
        : null,
      enrichmentStatus: this.autoTrigger.deriveStatus(listing, pipelineJob),
      priorCompletedJobs: priorJobs,
      missingFields: computeMissingFields(listing),
      imageUrls: parseImageUrls(listing.itemPhotoUrl),
      storeListings,
    };
  }

  private async loadStoreListingsBySkus(
    skus: string[],
  ): Promise<Map<string, InventoryStoreListing[]>> {
    const result = new Map<string, InventoryStoreListing[]>();
    if (skus.length === 0) return result;

    const products = await this.productRepo.find({
      where: { sku: In(skus) },
      select: ['id', 'sku'],
    });
    if (products.length === 0) return result;

    const skuByProductId = new Map(
      products.filter((p) => p.sku).map((p) => [p.id, p.sku!]),
    );
    const productIds = products.map((p) => p.id);

    const channels = await this.channelRepo.find({
      where: { catalogProductId: In(productIds) },
      relations: ['ebayAccount'],
    });

    const storeIds = new Set<string>();
    for (const ch of channels) {
      if (ch.ebayAccount?.primaryStoreId) {
        storeIds.add(ch.ebayAccount.primaryStoreId);
      }
    }

    const stores =
      storeIds.size > 0
        ? await this.storeRepo.find({ where: { id: In([...storeIds]) } })
        : [];
    const storeMap = new Map(stores.map((s) => [s.id, s]));

    for (const ch of channels) {
      const sku = skuByProductId.get(ch.catalogProductId);
      if (!sku) continue;

      const account = ch.ebayAccount;
      const storeId = account?.primaryStoreId ?? '';
      const store = storeMap.get(storeId);

      const entry: InventoryStoreListing = {
        storeId,
        storeName: store?.storeName ?? account?.ebayUserId ?? 'Unknown store',
        marketplaceId: ch.marketplaceId,
        offerId: ch.offerId,
        ebayListingId: ch.listingId,
        listingUrl: ch.listingUrl,
        price: ch.channelPrice != null ? Number(ch.channelPrice) : null,
        quantity: ch.channelQuantity,
        status: ch.listingStatus,
        publishedAt: ch.publishedAt ? ch.publishedAt.toISOString() : null,
        lastSyncedAt: ch.lastSyncedAt ? ch.lastSyncedAt.toISOString() : null,
      };

      const list = result.get(sku) ?? [];
      list.push(entry);
      result.set(sku, list);
    }

    return result;
  }

  private async getCompletedJobsForSku(
    sku: string | null,
    excludeListingId: string,
  ): Promise<
    Array<{ jobId: string; completedAt: string | null; listingId: string }>
  > {
    if (!sku) return [];

    const related = await this.listingRepo.find({
      where: { customLabelSku: sku, deletedAt: IsNull() },
      select: ['id', 'pipelineJobId'],
    });

    const jobIds = [
      ...new Set(
        related
          .filter((r) => r.id !== excludeListingId && r.pipelineJobId)
          .map((r) => r.pipelineJobId as string),
      ),
    ];
    if (jobIds.length === 0) return [];

    const jobs = await this.pipelineJobRepo.find({
      where: { id: In(jobIds), status: 'completed' },
    });

    return jobs.map((j) => {
      const linked = related.find((r) => r.pipelineJobId === j.id);
      return {
        jobId: j.id,
        completedAt: j.completedAt ? j.completedAt.toISOString() : null,
        listingId: linked?.id ?? excludeListingId,
      };
    });
  }

  private serializeListing(listing: ListingRecord) {
    return {
      id: listing.id,
      customLabelSku: listing.customLabelSku,
      title: listing.title,
      description: listing.description,
      cBrand: listing.cBrand,
      cType: listing.cType,
      cManufacturerPartNumber: listing.cManufacturerPartNumber,
      cOeOemPartNumber: listing.cOeOemPartNumber,
      cFeatures: listing.cFeatures,
      categoryId: listing.categoryId,
      categoryName: listing.categoryName,
      conditionId: listing.conditionId,
      startPrice: listing.startPrice,
      startPriceNum: listing.startPriceNum,
      quantity: listing.quantity,
      quantityNum: listing.quantityNum,
      itemPhotoUrl: listing.itemPhotoUrl,
      pUpc: listing.pUpc,
      pEpid: listing.pEpid,
      location:
        listing.origin === ListingOrigin.ADD_PART ? listing.location : null,
      format: listing.format,
      sourceFileName: listing.sourceFileName,
      marketplace: listing.marketplace,
      status: listing.status,
      ebayListingId: listing.ebayListingId,
      pipelineJobId: listing.pipelineJobId,
      extractedMake: listing.extractedMake,
      extractedModel: listing.extractedModel,
      enrichmentStage: listing.enrichmentStage,
      enrichmentPermanentFail: listing.enrichmentPermanentFail,
      failureReason: listing.enrichmentLastFailureReason ?? undefined,
      failureClass:
        classifyFailureForUi(listing.enrichmentLastFailureReason, parseImageUrls(listing.itemPhotoUrl).length) ?? undefined,
      importedAt: listing.importedAt,
      updatedAt: listing.updatedAt,
      publishedAt: listing.publishedAt,
      version: listing.version,
    };
  }

  async lookupPartForListing(
    listingId: string,
  ): Promise<{ listing: ListingRecord; lookup: PartLookupResult }> {
    return this.singleListingForm.lookupAndApplyToListing(listingId);
  }

  /**
   * Inline enrichment: full pipeline-grade enrichment with stage tracking.
   * Stages: vision_lookup → enrichment → generating_us → completed|needs_review
   * (AU/DE generation is disabled — MARKETPLACES below is US-only until those
   * marketplaces are re-enabled.)
   */
  async inlineEnrichListing(listingId: string): Promise<{
    baseListing: ListingRecord;
    marketplaceListings: Array<{
      marketplace: string;
      listingId: string;
      title: string;
    }>;
  }> {
    const setStage = async (stage: string) => {
      try {
        await this.listingRepo.update(listingId, {
          enrichmentStage: stage,
        } as Partial<ListingRecord>);
      } catch {
        /* non-critical */
      }
    };

    try {
      return await this.runInlineEnrichListing(listingId, setStage);
    } catch (err) {
      await setStage(INLINE_ENRICH_STAGES.FAILED);
      throw err;
    }
  }

  private async runInlineEnrichListing(
    listingId: string,
    setStage: (stage: string) => Promise<void>,
  ): Promise<{
    baseListing: ListingRecord;
    marketplaceListings: Array<{
      marketplace: string;
      listingId: string;
      title: string;
    }>;
  }> {
    // Stage 1: photo-first part identification; MPN search is used only when
    // photos are unavailable on non-Add-Part lookup paths.
    this.logger.log(`Inline enrich [vision_lookup]: listing ${listingId}`);
    await setStage('vision_lookup');
    const { lookup: partLookup } =
      await this.singleListingForm.lookupAndApplyToListing(listingId);

    // Read the updated base listing
    const baseListing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!baseListing || baseListing.deletedAt) {
      throw new NotFoundException(
        `Listing ${listingId} not found after lookup`,
      );
    }

    const sku = baseListing.customLabelSku;
    if (!sku) {
      await setStage('failed');
      throw new BadRequestException('Listing has no SKU — cannot enrich');
    }

    const imageUrls = parseImageUrls(baseListing.itemPhotoUrl);

    // Stage 1.5: corroborate the vision/OEM-text identified brand+MPN against
    // live eBay catalog listings via the Browse API. Evidence, not a gate —
    // a legitimately rare part can have zero matching listings.
    this.logger.log(`Inline enrich [browse_identify]: listing ${listingId}`);
    const browseCorroboration =
      await this.partIdentification.identifyAndCorroborate({
        brand: baseListing.cBrand,
        mpn: baseListing.cManufacturerPartNumber,
        oemNumber: baseListing.cOeOemPartNumber,
      });
    if (browseCorroboration.checked) {
      this.logger.log(
        `Inline enrich [browse_identify]: listing ${listingId} — ` +
          `found=${browseCorroboration.found}` +
          (browseCorroboration.found
            ? ` category="${browseCorroboration.categoryName}" (${browseCorroboration.categoryId})`
            : ''),
      );
    }

    // Stage 2: Full AI enrichment (EnrichmentPipeline)
    this.logger.log(`Inline enrich [enrichment]: listing ${listingId}`);
    await setStage('enrichment');
    let enrichmentGateFailReason: string | null = null;
    let enrichedPlacement: string | null = null;
    try {
      const enrichInput: Record<string, unknown> = {
        sku: baseListing.customLabelSku,
        partNumber:
          baseListing.cManufacturerPartNumber || baseListing.cOeOemPartNumber,
        partName: baseListing.title,
        partType: baseListing.cType,
        brand: baseListing.cBrand,
        price: baseListing.startPriceNum,
        description: baseListing.description,
        features: baseListing.cFeatures,
        categoryName: baseListing.categoryName,
        categoryId: baseListing.categoryId,
        condition: baseListing.conditionId,
        donorMake: baseListing.extractedMake,
        donorModel: baseListing.extractedModel,
        imageUrls,
        image_count: imageUrls.length,
        browseCatalogChecked: browseCorroboration.checked,
        browseCatalogFound: browseCorroboration.found,
      };
      const enrichmentResult =
        await this.enrichmentPipeline.enrich(enrichInput);

      // AI-driven validity check: EnrichmentPipeline already computes a real
      // score + hard/soft fails via ListingQualityValidator. Persist no
      // generated fields unless the result explicitly passes that gate.
      const autoApproveMinScore =
        this.modelRouter.getThresholds().autoApproveMinScore;
      const passedGate = enrichmentResult.passedGate === true;
      const preservePhotoIdentity = partLookup.source === 'vision';
      enrichedPlacement =
        passedGate && !preservePhotoIdentity
          ? enrichmentResult.placement
          : null;
      const score = enrichmentResult.validationScore ?? 100;
      if (!passedGate) {
        // Hard fails (MPN mismatch, cross-make fitment, hallucinated part
        // number, missing Brand/MPN/Type) block completion — these are real
        // correctness problems.
        const reasons = enrichmentResult.hardFails ?? [];
        enrichmentGateFailReason = `ai_validation_gate: ${reasons.join(', ') || 'unspecified'}`;
        this.logger.warn(
          `Inline enrich [enrichment]: listing ${listingId} failed validation gate ` +
            `(score=${score}) — ${enrichmentGateFailReason}`,
        );
      } else if (score < autoApproveMinScore) {
        // A score shortfall alone is advisory: the composite score measures
        // the LLM's free-text output, but the deterministic steps below
        // (category resolution, MVL fitment discovery, structured title
        // composition) replace exactly those weak parts. Completion is still
        // gated on category + fitment succeeding.
        this.logger.warn(
          `Inline enrich [enrichment]: listing ${listingId} scored ${score}<${autoApproveMinScore} ` +
            `(no hard fails) — continuing; deterministic post-steps decide final stage`,
        );
      }

      // The photo lookup owns identity fields. A later free-form model must
      // not replace that evidence, and failed validation cannot write fields.
      if (passedGate && !preservePhotoIdentity) {
        if (enrichmentResult.title)
          baseListing.title = enrichmentResult.title.slice(0, 80);
        if (enrichmentResult.brand) baseListing.cBrand = enrichmentResult.brand;
        if (enrichmentResult.description)
          baseListing.description = enrichmentResult.description;
        if (enrichmentResult.partType)
          baseListing.cType = enrichmentResult.partType;
        if (enrichmentResult.mpn)
          baseListing.cManufacturerPartNumber = enrichmentResult.mpn;
        if (enrichmentResult.oemNumber)
          baseListing.cOeOemPartNumber = enrichmentResult.oemNumber;
      }
      if (passedGate && enrichmentResult.features?.length)
        baseListing.cFeatures = enrichmentResult.features.join(' | ');
      if (
        passedGate &&
        !preservePhotoIdentity &&
        browseCorroboration.found &&
        browseCorroboration.categoryId
      ) {
        // Real matching listings already told us the category — more
        // authoritative than a Taxonomy suggestion guess, and skips that
        // API call entirely.
        baseListing.categoryId = browseCorroboration.categoryId;
        baseListing.categoryName =
          browseCorroboration.categoryName ?? browseCorroboration.categoryId;
        this.logger.log(
          `Category from Browse API corroboration for listing ${listingId}: ` +
            `"${baseListing.categoryName}" (${baseListing.categoryId})`,
        );
      } else if (
        passedGate &&
        !preservePhotoIdentity &&
        enrichmentResult.suggestedCategory
      ) {
        baseListing.categoryName = enrichmentResult.suggestedCategory;
        for (const query of this.buildCategoryQueryCandidates(baseListing)) {
          const resolved = await this.resolveCategoryFromQuery(query, 'US');
          if (resolved) {
            baseListing.categoryId = resolved.categoryId;
            baseListing.categoryName = resolved.categoryName;
            this.logger.log(
              `Resolved category for listing ${listingId}: "${resolved.categoryName}" (${resolved.categoryId})`,
            );
            break;
          }
        }
      }

      if (baseListing.categoryId) {
        // Fire-and-forget: grows the durable ebay_categories truth table.
        // The service catches its own errors — never let this block enrichment.
        void this.partIdentification.ensureCategoryCached(
          baseListing.categoryId,
        );
      }

      this.logger.log(
        `Inline enrich [enrichment]: done for listing ${listingId} title="${enrichmentResult.title}" ` +
          `model=${enrichmentResult.model} score=${enrichmentResult.validationScore}`,
      );
    } catch (err) {
      // Do not swallow this: AI enrichment is what produces the suggested
      // category, MPN/OEM numbers, and title fields. Continuing silently
      // let listings reach "completed" with only raw vision data and no
      // category/fitment, masking real failures from the retry tracker.
      this.logger.error(
        `Inline enrich [enrichment]: AI enrichment failed for listing ${listingId}: ` +
          `${err instanceof Error ? err.message : err}`,
      );
      throw err;
    }

    // Save enrichment results to base listing
    await this.listingRepo.save(baseListing);

    // Sync category data to the catalog product so catalog detail pages
    // automatically show the enriched category without requiring user input.
    if (baseListing.customLabelSku) {
      try {
        const catalogProduct = await this.productRepo.findOne({
          where: { sku: baseListing.customLabelSku },
        });
        if (catalogProduct) {
          let changed = false;
          if (
            baseListing.categoryId &&
            baseListing.categoryId !== catalogProduct.categoryId
          ) {
            catalogProduct.categoryId = baseListing.categoryId;
            changed = true;
          }
          if (
            baseListing.categoryName &&
            baseListing.categoryName !== catalogProduct.categoryName
          ) {
            catalogProduct.categoryName = baseListing.categoryName;
            changed = true;
          }
          if (changed) {
            await this.productRepo.save(catalogProduct);
            this.logger.log(
              `Synced category to catalog product ${catalogProduct.id}: "${baseListing.categoryName}" (${baseListing.categoryId})`,
            );
          }
        }
      } catch (syncErr) {
        this.logger.warn(
          `Failed to sync category to catalog product for SKU ${baseListing.customLabelSku}: ` +
            `${syncErr instanceof Error ? syncErr.message : syncErr}`,
        );
      }
    }

    // Stage 3: Generate marketplace content for US, AU, DE
    const marketplaceListings: Array<{
      marketplace: string;
      listingId: string;
      title: string;
    }> = [];
    const generatedMarketplaceListingIds: string[] = [];
    const MARKETPLACES: Array<'US' | 'AU' | 'DE'> = ['US'];
    let anyCategoryResolved = Boolean(baseListing.categoryId);

    for (const mkt of MARKETPLACES) {
      const stageName = `generating_${mkt.toLowerCase()}`;
      this.logger.log(`Inline enrich [${stageName}]: listing ${listingId}`);
      await setStage(stageName);

      if (mkt !== 'US') {
        await this.sleep(InventoryWorkbenchService.CATEGORY_API_DELAY_MS);
      }

      const mktCategory = await this.resolveCategoryForMarketplace(
        mkt,
        baseListing,
      );
      if (mktCategory) anyCategoryResolved = true;

      // Check if marketplace listing already exists
      const existing = await this.listingRepo.findOne({
        where: { customLabelSku: sku, marketplace: mkt, deletedAt: IsNull() },
      });
      if (existing) {
        // Backfill categoryId on the existing listing if it was left empty.
        if (!existing.categoryId && mktCategory) {
          await this.listingRepo.update(existing.id, {
            categoryId: mktCategory.categoryId,
            categoryName: mktCategory.categoryName,
          });
        }
        marketplaceListings.push({
          marketplace: mkt,
          listingId: existing.id,
          title: existing.title ?? '',
        });
        continue;
      }

      // Price is shared per SKU as a US-dollar base (listings/utils/marketplace-price.ts,
      // Phase 3 slice 3): an AU/DE version stores it converted, never the raw US number.
      const mktPrice = marketplacePriceFields(
        baseListing.startPrice,
        baseListing.startPriceNum,
        mkt,
      );

      const productData: Record<string, unknown> = {
        sku: baseListing.customLabelSku,
        brand: baseListing.cBrand,
        mpn: baseListing.cManufacturerPartNumber,
        oem_number: baseListing.cOeOemPartNumber,
        title: baseListing.title,
        part_type: baseListing.cType,
        placement: null,
        material: null,
        features: baseListing.cFeatures,
        image_count: imageUrls.length,
        extracted_make: baseListing.extractedMake,
        extracted_model: baseListing.extractedModel,
        price: baseListing.startPriceNum,
        description: baseListing.description,
      };

      // DE-specific: provide German context for natural German output
      if (mkt === 'DE') {
        const partTypeRaw =
          typeof productData.part_type === 'string'
            ? productData.part_type
            : '';
        const placementRaw =
          typeof productData.placement === 'string'
            ? productData.placement
            : '';
        productData.germanPartType =
          translatePartNameToGerman(partTypeRaw) || partTypeRaw;
        productData.germanPlacement =
          formatGermanPlacement(placementRaw) || placementRaw;
        productData.marketplaceLanguage = 'German';
      }

      try {
        const sellerCountry = mkt === 'DE' ? 'DE' : mkt === 'AU' ? 'AE' : 'AE';
        const aiResult = await this.listingGenPipeline.generate(
          productData,
          baseListing.categoryName ?? 'eBay Motors Parts & Accessories',
          baseListing.conditionId ?? 'Used',
          { marketplace: mkt, sellerCountry },
        );

        const newListing = this.listingRepo.create({
          sourceFileName: `inline-enrich-${mkt.toLowerCase()}`,
          sourceFilePath: `inline-enrich:${listingId}/${mkt}`,
          origin: baseListing.origin,
          sheetName: `Inline Enrich ${mkt}`,
          sourceRowNumber: baseListing.sourceRowNumber,
          action: 'Add',
          customLabelSku: sku,
          categoryId: mktCategory?.categoryId ?? baseListing.categoryId,
          categoryName: mktCategory?.categoryName ?? baseListing.categoryName,
          title:
            partLookup.source === 'vision'
              ? baseListing.title
              : aiResult.title.slice(0, 80),
          description:
            partLookup.source === 'vision'
              ? baseListing.description
              : aiResult.description,
          ...mktPrice,
          quantity: baseListing.quantity,
          quantityNum: baseListing.quantityNum,
          itemPhotoUrl: baseListing.itemPhotoUrl,
          conditionId: baseListing.conditionId,
          format: baseListing.format,
          duration: baseListing.duration,
          location: baseListing.location,
          shippingProfileName: baseListing.shippingProfileName,
          returnProfileName: baseListing.returnProfileName,
          paymentProfileName: baseListing.paymentProfileName,
          cBrand: baseListing.cBrand,
          cType: baseListing.cType,
          cFeatures: baseListing.cFeatures,
          cManufacturerPartNumber: baseListing.cManufacturerPartNumber,
          cOeOemPartNumber: baseListing.cOeOemPartNumber,
          extractedMake: baseListing.extractedMake,
          extractedModel: baseListing.extractedModel,
          teamId: baseListing.teamId,
          marketplace: mkt,
          version: 1,
        });

        const saved = await this.listingRepo.save(newListing);
        generatedMarketplaceListingIds.push(saved.id);
        marketplaceListings.push({
          marketplace: mkt,
          listingId: saved.id,
          title:
            partLookup.source === 'vision'
              ? (baseListing.title ?? '')
              : aiResult.title,
        });
        this.logger.log(
          `Inline enrich [${stageName}]: created ${mkt} listing for SKU ${sku}`,
        );
      } catch (err) {
        this.logger.error(
          `Inline enrich [${stageName}]: failed for ${mkt} (SKU ${sku}): ${err instanceof Error ? err.message : err}`,
        );
        const fallbackListing = this.listingRepo.create({
          sourceFileName: `inline-enrich-${mkt.toLowerCase()}`,
          sourceFilePath: `inline-enrich:${listingId}/${mkt}`,
          origin: baseListing.origin,
          sheetName: `Inline Enrich ${mkt}`,
          sourceRowNumber: baseListing.sourceRowNumber,
          action: 'Add',
          customLabelSku: sku,
          categoryId: mktCategory?.categoryId ?? baseListing.categoryId,
          categoryName: mktCategory?.categoryName ?? baseListing.categoryName,
          title: baseListing.title,
          description: baseListing.description,
          ...mktPrice,
          quantity: baseListing.quantity,
          quantityNum: baseListing.quantityNum,
          itemPhotoUrl: baseListing.itemPhotoUrl,
          conditionId: baseListing.conditionId,
          format: baseListing.format,
          duration: baseListing.duration,
          location: baseListing.location,
          cBrand: baseListing.cBrand,
          cType: baseListing.cType,
          cFeatures: baseListing.cFeatures,
          cManufacturerPartNumber: baseListing.cManufacturerPartNumber,
          cOeOemPartNumber: baseListing.cOeOemPartNumber,
          extractedMake: baseListing.extractedMake,
          extractedModel: baseListing.extractedModel,
          marketplace: mkt,
          version: 1,
        });
        const saved = await this.listingRepo.save(fallbackListing);
        generatedMarketplaceListingIds.push(saved.id);
        marketplaceListings.push({
          marketplace: mkt,
          listingId: saved.id,
          title: saved.title ?? '',
        });
      }
    }

    // Mark base listing as 'ready'
    if (baseListing.status === 'draft' && !enrichmentGateFailReason) {
      baseListing.status = 'ready';
      await this.listingRepo.save(baseListing);
    }

    // Upsert the catalog product master row so the catalog detail page has a
    // categoryId / fitmentData source even without a batch pipeline run.
    await this.upsertCatalogProductFromListing(baseListing);

    // Seed year/make/model from Browse identification BEFORE fitment
    // discovery — otherwise MVL expansion starts from an empty Year and
    // titles publish with no year range when discovery finds nothing.
    if (
      partLookup.year &&
      (partLookup.make || partLookup.brand) &&
      partLookup.model
    ) {
      await this.seedBrowseFitment(sku, {
        year: partLookup.year,
        make: (partLookup.make || partLookup.brand)!,
        model: partLookup.model,
      });
    }

    const { count: fitmentRowCount, rows: fitmentRows } =
      await this.discoverAndPersistFitment(baseListing, listingId);

    // Stage 5: deterministic title composition. Replaces the free-text LLM
    // title with a guaranteed [Year Range][Make][Model/Generation][Position]
    // [Part Name][OEM#] "OEM Used" structure, using the now-validated fitment
    // rows for year range instead of trusting the model to have followed the
    // prose instruction correctly.
    const composedTitle = this.composeDeterministicTitle(
      baseListing,
      fitmentRows,
      enrichedPlacement,
    );
    if (composedTitle) {
      baseListing.title = composedTitle;
      await this.listingRepo.update(listingId, { title: composedTitle });
      const generatedListingPatch: Partial<ListingRecord> = {
        title: composedTitle,
      };
      if (partLookup.source === 'vision') {
        generatedListingPatch.description = baseListing.description;
      }
      for (const generatedListingId of generatedMarketplaceListingIds) {
        await this.listingRepo.update(
          generatedListingId,
          generatedListingPatch,
        );
        const responseListing = marketplaceListings.find(
          (item) => item.listingId === generatedListingId,
        );
        if (responseListing) responseListing.title = composedTitle;
      }
      await this.upsertCatalogProductFromListing(baseListing);
      this.logger.log(
        `Inline enrich: deterministic title for listing ${listingId}: "${composedTitle}"`,
      );
    }

    const hasCategory = anyCategoryResolved || Boolean(baseListing.categoryId);
    const hasFitment = fitmentRowCount > 0;
    const finalStage =
      hasCategory && hasFitment && !enrichmentGateFailReason
        ? INLINE_ENRICH_STAGES.COMPLETED
        : INLINE_ENRICH_STAGES.NEEDS_REVIEW;
    await setStage(finalStage);
    if (
      finalStage === INLINE_ENRICH_STAGES.NEEDS_REVIEW &&
      enrichmentGateFailReason
    ) {
      await this.listingRepo.update(listingId, {
        enrichmentLastFailureReason: enrichmentGateFailReason,
      } as Partial<ListingRecord>);
    }

    this.logger.log(
      `Inline enrich [${finalStage}]: listing ${listingId} (SKU ${sku}) — ` +
        `${marketplaceListings.length} marketplace listing(s), ` +
        `category=${hasCategory ? 'yes' : 'no'}, fitmentRows=${fitmentRowCount}`,
    );

    return { baseListing, marketplaceListings };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async getCategorySuggestionsCached(
    query: string,
    treeId: string,
  ): Promise<
    Awaited<ReturnType<EbayTaxonomyApiService['getCategorySuggestions']>>
  > {
    const key = `${treeId}::${query.toLowerCase().trim()}`;
    const cached = this.categorySuggestionCache.get(key);
    if (
      cached &&
      Date.now() - cached.at < InventoryWorkbenchService.CATEGORY_CACHE_TTL_MS
    ) {
      return cached.suggestions;
    }
    const suggestions = await this.taxonomy.getCategorySuggestions(
      query,
      treeId,
    );
    this.categorySuggestionCache.set(key, { at: Date.now(), suggestions });
    return suggestions;
  }

  private async resolveCategoryFromQuery(
    query: string,
    mkt: 'US' | 'AU' | 'DE',
  ): Promise<{ categoryId: string; categoryName: string } | null> {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const treeId = resolveCategoryTreeId(mkt);
    try {
      const suggestions = await this.getCategorySuggestionsCached(
        trimmed,
        treeId,
      );
      const best = suggestions[0]?.category;
      if (best?.categoryId) {
        return {
          categoryId: best.categoryId,
          categoryName: best.categoryName ?? best.categoryId,
        };
      }
    } catch (err) {
      this.logger.warn(
        `Category resolution failed for ${mkt} (tree ${treeId}) query "${trimmed}": ` +
          `${err instanceof Error ? err.message : err}`,
      );
    }
    return null;
  }

  private async resolveCategoryForListing(
    listing: ListingRecord,
    mkt: 'US' | 'AU' | 'DE',
  ): Promise<{ categoryId: string; categoryName: string } | null> {
    if (mkt === 'US' && listing.categoryId) {
      return {
        categoryId: listing.categoryId,
        categoryName: listing.categoryName ?? listing.categoryId,
      };
    }
    for (const query of this.buildCategoryQueryCandidates(listing)) {
      const resolved = await this.resolveCategoryFromQuery(query, mkt);
      if (resolved) return resolved;
      await this.sleep(800);
    }
    return null;
  }

  /**
   * Deterministically assemble a title from structured fields per the eBay
   * Motors listing guideline: [Year Range] [Make] [Model/Generation]
   * [Position] [Part Name] [OEM Part Number] OEM Used. Returns '' when there
   * aren't enough segments to build anything meaningful, so the caller can
   * keep the existing (LLM-generated) title as a fallback.
   */
  private composeDeterministicTitle(
    listing: ListingRecord,
    fitmentRows: Array<Record<string, unknown>>,
    placement: string | null,
  ): string {
    const firstRowModel = fitmentRows
      .map((r) => String(r.Model ?? r.model ?? '').trim())
      .find(Boolean);
    let model = listing.extractedModel?.trim() || firstRowModel || '';

    // Prefer cBrand — it's guard-normalized (applyListingGuards) to a clean
    // brand name. extractedMake is sometimes "Make Model" concatenated (seen
    // in prod: extractedMake="AUDI A6" for model "A6"), which would otherwise
    // duplicate the model segment in the title. Only fall back to it when
    // cBrand is empty, and strip a trailing duplicate model if present.
    let make = listing.cBrand?.trim() || listing.extractedMake?.trim() || '';
    if (model && make.toLowerCase().endsWith(` ${model.toLowerCase()}`)) {
      make = make.slice(0, make.length - model.length).trim();
    }
    // The reverse concatenation also occurs: model="AUDI Q7" with make="Audi"
    // composed as "Audi AUDI Q7 ..." (observed live). Strip a leading
    // duplicate make token from the model segment.
    if (make && model.toLowerCase().startsWith(`${make.toLowerCase()} `)) {
      model = model.slice(make.length).trim();
    }
    // AI/Browse sometimes returns literal "Unknown" as the model
    // (observed live: "2014-2016 Cadillac Unknown ABS …").
    if (/^(unknown|n\/?a|none|other)$/i.test(model)) {
      model = '';
    }

    const fitmentYears: number[] = [];
    for (const row of fitmentRows) {
      const parsed = parseYearRange(String(row.Year ?? row.year ?? ''));
      if (parsed) fitmentYears.push(parsed.min, parsed.max);
    }

    const aligned = alignGenerationAndYearRange({
      make,
      model,
      anchorYear: fitmentYears[0] ?? null,
      fitmentYears,
    });

    // cType carries raw supplier/AI text that is sometimes a non-descriptive
    // filler ("OEM", "general", "Salvage") or an eBay category bucket ("Other
    // Exterior Parts & Accessories") — neither describes the part. Prefer a
    // real category name over nothing, but never publish filler as the part
    // name (observed live: "2009-2016 Ford MKS OEM 8A5Z-14B512-AA OEM Used").
    let partName =
      this.cleanTitlePartName(listing.cType) ??
      this.cleanTitlePartName(listing.categoryName) ??
      null;
    // Drop a leading position word that duplicates the position segment
    // (observed live: position="Rear" + partName="Rear View Mirror" →
    // "… Rear Rear View Mirror …").
    if (partName && placement?.trim()) {
      const pos = placement.trim().toLowerCase();
      if (partName.toLowerCase().startsWith(`${pos} `)) {
        partName = partName.slice(placement.trim().length).trim() || partName;
      }
    }

    // Guard against corrupt OEM fields: a bare year ("2012") or a token too
    // short to be a real part number (observed live: "... Belt Tensioner 2012
    // OEM Used" where cOeOemPartNumber was "2012").
    const oemCandidate = (
      listing.cOeOemPartNumber ||
      listing.cManufacturerPartNumber ||
      ''
    ).trim();
    const oemPartNumber =
      oemCandidate &&
      !/^(19|20)\d{2}$/.test(oemCandidate) &&
      oemCandidate.length >= 4
        ? oemCandidate
        : null;

    return buildStructuredEbayTitle({
      yearRange: aligned.yearRange || null,
      make: make || null,
      model: model || null,
      generation: aligned.generation || null,
      position: placement,
      partName,
      oemPartNumber,
    });
  }

  /** Non-descriptive filler values that must never be published as a part
   * name — condition/part-type qualifiers and catch-all category buckets. */
  private static readonly TITLE_PART_NAME_JUNK = new Set([
    'oem',
    'aftermarket',
    'salvage',
    'used',
    'new',
    'genuine',
    'general',
    'unknown',
    'other',
    'misc',
    'miscellaneous',
    'part',
    'parts',
    'n/a',
    'na',
    'none',
  ]);

  /** Return a title-worthy part name, or null when the raw value is filler.
   * Also strips leading/trailing OEM/Used/Genuine qualifiers that would
   * duplicate the structural "OEM Used" suffix (observed live: "Rear Center
   * Console OEM ... OEM Used"). */
  private cleanTitlePartName(raw: string | null | undefined): string | null {
    let s = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    for (let i = 0; i < 4; i++) {
      const before = s;
      s = s.replace(/^(?:OEM|Genuine|Used|New|Original)\b\s*/i, '');
      s = s.replace(/\s*\b(?:OEM|Genuine|Used|New|Original)$/i, '');
      s = s.trim();
      if (s === before) break;
    }
    if (!s) return null;
    if (InventoryWorkbenchService.TITLE_PART_NAME_JUNK.has(s.toLowerCase())) {
      return null;
    }
    // eBay catch-all / category-tree buckets aren't part names
    // ("Other Exterior Parts & Accessories", "Exterior, Grilles & Body Parts",
    // "Hood Latches & Parts", "Shocks, Struts & Assemblies").
    // Note: do NOT use \b around '&' — '&' is a non-word char so \b&\b never
    // matches "Latches & Parts" (observed live).
    if (
      /^other\b.*\b(parts|accessories)$/i.test(s) ||
      /\b(parts|assemblies|accessories)\b.*&/i.test(s) ||
      /&.*\b(parts|assemblies|accessories)\b/i.test(s) ||
      /,.*(parts|assemblies|accessories)$/i.test(s)
    ) {
      return null;
    }
    return s;
  }

  /** Persist a Browse-identified year/make/model onto the catalog product so
   * MVL expansion and the deterministic title have a real year to work with. */
  private async seedBrowseFitment(
    sku: string,
    vehicle: { year: string; make: string; model: string },
  ): Promise<void> {
    try {
      const product = await this.productRepo.findOne({ where: { sku } });
      if (!product) return;
      const existing = Array.isArray(product.fitmentData)
        ? product.fitmentData
        : [];
      const hasYear = existing.some((r) => {
        const y = String(r.Year ?? r.year ?? '');
        return /^(19|20)\d{2}/.test(y);
      });
      if (hasYear) return;
      await this.productRepo.update(product.id, {
        fitmentData: [
          {
            Year: vehicle.year,
            Make: vehicle.make,
            Model: vehicle.model,
            Source: 'ebay_browse',
          },
          ...existing,
        ],
      } as any);
      this.logger.log(
        `Seeded Browse fitment for SKU ${sku}: ${vehicle.year} ${vehicle.make} ${vehicle.model}`,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to seed Browse fitment for SKU ${sku}: ${
          err instanceof Error ? err.message : err
        }`,
      );
    }
  }

  private async discoverAndPersistFitment(
    listing: ListingRecord,
    listingId: string,
  ): Promise<{ count: number; rows: Array<Record<string, unknown>> }> {
    if (!listing.customLabelSku) return { count: 0, rows: [] };
    try {
      const product = await this.productRepo.findOne({
        where: { sku: listing.customLabelSku },
      });
      if (!product) return { count: 0, rows: [] };

      if (
        !product.fitmentData &&
        listing.extractedMake?.trim() &&
        listing.extractedModel?.trim()
      ) {
        const models = listing.extractedModel
          .split(/[,/]/)
          .map((m) => m.trim())
          .filter(Boolean);
        // Prefer a real year from the listing title ("2015-2025 Audi…") so
        // MVL expansion isn't started from an empty donor year.
        const titleYear =
          String(listing.title ?? '').match(/\b((?:19|20)\d{2})\b/)?.[1] ?? '';
        product.fitmentData = models.map((model) => ({
          Make: listing.extractedMake,
          Model: model,
          Year: titleYear,
          Source: 'extracted_vehicle',
        }));
      }

      const seededFitment = Array.isArray(product.fitmentData)
        ? product.fitmentData
        : [];

      const fitmentResult = await this.fitmentDiscovery.discover(product, {
        marketplace: 'US',
        categoryId: listing.categoryId ?? undefined,
      });
      const discoveredJson = this.fitmentDiscovery.toFitmentDataJson(
        fitmentResult.rows,
      );
      const fitmentJson =
        discoveredJson.length > 0 ? discoveredJson : seededFitment;

      await this.productRepo.update(product.id, {
        fitmentData: fitmentJson.length > 0 ? fitmentJson : product.fitmentData,
        fitmentStatus: fitmentResult.status,
        fitmentConfidence: fitmentResult.confidence,
        donorVin: fitmentResult.donorVin,
        donorVinDecoded: fitmentResult.donorVinDecoded,
      } as any);

      // If the product had no category but the eBay catalog lookup found one,
      // apply it to both the product and the listing.
      if (
        fitmentResult.ebayCatalogCategoryId &&
        !product.categoryId &&
        !listing.categoryId
      ) {
        const catId = fitmentResult.ebayCatalogCategoryId;
        const catName = fitmentResult.ebayCatalogCategoryName ?? catId;
        await this.productRepo.update(product.id, {
          categoryId: catId,
          categoryName: catName,
        } as any);
        await this.listingRepo.update(listingId, {
          categoryId: catId,
          categoryName: catName,
        } as Partial<ListingRecord>);
        this.logger.log(
          `Applied eBay catalog category to listing ${listingId}: "${catName}" (${catId})`,
        );
      }

      if (fitmentJson.length > 0) {
        this.logger.log(
          `Inline enrich: persisted ${fitmentJson.length} fitment row(s) for SKU ${listing.customLabelSku}`,
        );
      } else {
        this.logger.warn(
          `Inline enrich: no fitment rows discovered for SKU ${listing.customLabelSku} (listing ${listingId})`,
        );
      }

      return { count: fitmentJson.length, rows: fitmentJson };
    } catch (err) {
      this.logger.warn(
        `Fitment discovery failed for listing ${listingId}: ` +
          `${err instanceof Error ? err.message : err}`,
      );
      return { count: 0, rows: [] };
    }
  }

  /**
   * Resolve an eBay category ID for a specific marketplace using that
   * marketplace's own category tree. Each marketplace (US/AU/DE) has a
   * distinct tree, so a category resolved against the US tree is invalid for
   * AU/DE and vice-versa. Builds a focused query from brand + part type /
   * category name / title and picks the top suggestion.
   */
  private async resolveCategoryForMarketplace(
    mkt: 'US' | 'AU' | 'DE',
    listing: ListingRecord,
  ): Promise<{ categoryId: string; categoryName: string } | null> {
    const resolved = await this.resolveCategoryForListing(listing, mkt);
    if (resolved) {
      this.logger.log(
        `Resolved ${mkt} category for SKU ${listing.customLabelSku}: "${resolved.categoryName}" (${resolved.categoryId})`,
      );
    } else {
      this.logger.warn(
        `No category suggestions for ${mkt} — SKU ${listing.customLabelSku} (tried: ${this.buildCategoryQueryCandidates(listing).join(' | ')})`,
      );
    }
    return resolved;
  }

  private buildCategoryQueryCandidates(listing: ListingRecord): string[] {
    const brand = listing.cBrand?.trim();
    const partTypeRaw = listing.cType?.trim();
    const partType =
      partTypeRaw && partTypeRaw.toUpperCase() !== 'OEM' ? partTypeRaw : null;
    const categoryName = listing.categoryName?.trim();
    const title = listing.title?.trim();
    const make = listing.extractedMake?.trim();
    const model = listing.extractedModel?.trim()?.split(/[,/]/)[0]?.trim();
    const genericCategories = new Set([
      'gauges',
      'body parts',
      'interior parts & accessories',
      'engines & components',
      'lighting',
      'brakes',
    ]);

    const titleWords = title
      ? title
          .replace(
            /\b(New|OEM|Genuine|Original|Used|Left|Right|Front|Rear|Driver|Passenger|Upper|Lower|Assembly|Set|Pair)\b/gi,
            '',
          )
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 6)
      : [];

    const candidates: string[] = [];
    const push = (q: string) => {
      const t = q.trim();
      if (t && !candidates.includes(t)) candidates.push(t);
    };

    if (brand && partType) push(`${brand} ${partType}`);
    if (make && model && partType) push(`${make} ${model} ${partType}`);
    if (titleWords.length >= 3) push(titleWords.slice(0, 5).join(' '));
    if (make && model && titleWords.length >= 2) {
      push(`${make} ${model} ${titleWords.slice(2, 5).join(' ')}`);
    }
    if (
      brand &&
      categoryName &&
      !genericCategories.has(categoryName.toLowerCase())
    ) {
      push(`${brand} ${categoryName}`);
    }
    if (categoryName && !genericCategories.has(categoryName.toLowerCase())) {
      push(categoryName);
    }
    if (brand && categoryName) push(`${brand} ${categoryName}`);
    if (titleWords.length > 0) {
      const lead = brand ?? make;
      const rest =
        lead && titleWords[0]?.toLowerCase() === lead.toLowerCase()
          ? titleWords.slice(1)
          : titleWords;
      push([lead, ...rest].filter(Boolean).join(' '));
    }

    return candidates;
  }

  private buildCategoryQuery(listing: ListingRecord): string {
    return this.buildCategoryQueryCandidates(listing)[0] ?? '';
  }

  /**
   * Upsert (find-or-create) the catalog product master row for a SKU so that
   * the catalog detail page has a categoryId / fitmentData source even when the
   * product was not created by the batch pipeline.
   */
  private async upsertCatalogProductFromListing(
    listing: ListingRecord,
  ): Promise<void> {
    if (!listing.customLabelSku) return;
    try {
      const existing = await this.productRepo.findOne({
        where: { sku: listing.customLabelSku },
      });
      const patch: Partial<CatalogProduct> = {};
      if (listing.categoryId) patch.categoryId = listing.categoryId;
      if (listing.categoryName) patch.categoryName = listing.categoryName;
      if (listing.cBrand) patch.brand = listing.cBrand;
      if (listing.cType) patch.partType = listing.cType;
      if (listing.description) patch.description = listing.description;
      if (listing.cFeatures) patch.features = listing.cFeatures;
      if (listing.cManufacturerPartNumber)
        patch.mpn = listing.cManufacturerPartNumber;
      if (listing.cOeOemPartNumber)
        patch.oemPartNumber = listing.cOeOemPartNumber;
      if (listing.title) patch.title = listing.title;

      if (existing) {
        let changed = false;
        for (const [k, v] of Object.entries(patch)) {
          if (v && (existing as any)[k] !== v) {
            (existing as any)[k] = v;
            changed = true;
          }
        }
        if (changed) await this.productRepo.save(existing);
      } else {
        const created = this.productRepo.create({
          sku: listing.customLabelSku,
          title: listing.title,
          ...patch,
        } as any);
        await this.productRepo.save(created);
        this.logger.log(
          `Created catalog product for SKU ${listing.customLabelSku} from inline enrichment`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Failed to upsert catalog product for SKU ${listing.customLabelSku}: ` +
          `${err instanceof Error ? err.message : err}`,
      );
    }
  }

  async updateListingImages(
    listingId: string,
    imageUrls: string[],
    uploadedAssetIds?: string[],
    autoEnrich = true,
  ) {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing || listing.deletedAt) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }

    const rawIncoming = imageUrls.map((u) => u.trim()).filter(Boolean);
    if (rawIncoming.length === 0) {
      throw new BadRequestException('At least one image URL is required');
    }

    // Promote temp/ upload URLs to durable catalog-images/ keys (source-hash,
    // not array index — otherwise a corrected re-upload reuses the same CDN
    // URL and gets dropped by the dedupe below). Already-durable URLs are a
    // no-op.
    const incoming = await this.storageService.mirrorRemoteImageUrls(
      rawIncoming,
      `inventory/${listingId}`,
    );

    const existing = parseImageUrls(listing.itemPhotoUrl);
    const existingImageSet = new Set(existing);
    const hasNewImages = incoming.some((url) => !existingImageSet.has(url));
    const merged = [...existing];
    for (const url of incoming) {
      if (!merged.includes(url)) merged.push(url);
    }

    listing.itemPhotoUrl = merged.join('|');
    await this.listingRepo.save(listing);
    await this.syncImagesToProductAndSiblings(listing, merged);

    if (uploadedAssetIds?.length) {
      await this.imageAssetRepo.update(
        { id: In(uploadedAssetIds) },
        { listingId: listing.id },
      );
    }

    const detail = await this.getListingDetail(listingId);

    const mergedCount = parseImageUrls(listing.itemPhotoUrl).length;
    if (autoEnrich && mergedCount >= 2) {
      const stage = listing.enrichmentStage;
      const mayEnqueue =
        hasNewImages ||
        !stage ||
        stage === INLINE_ENRICH_STAGES.FAILED ||
        stage === INLINE_ENRICH_STAGES.NEEDS_REVIEW ||
        stage === INLINE_ENRICH_STAGES.VISION_LOOKUP;
      if (mayEnqueue) {
        // enqueueAutoEnrich silently no-ops on a permanently-failed listing
        // unless forced — without this, correcting the photos that caused
        // the failure (e.g. adding the missing label close-up) never
        // actually resumed enrichment; it just sat "failed" forever until
        // someone hit the manual reset-enrichment-retry endpoint.
        await this.autoTrigger.enqueueAutoEnrich(listingId, {
          force: hasNewImages || listing.enrichmentPermanentFail,
        });
      }
    }

    return detail;
  }

  /**
   * Update the donor vehicle (VIN / Year / Make / Model) for a listing's
   * catalog product, then re-run fitment discovery + SEO title
   * optimization in the background. A VIN decode only fills fields the
   * user left blank — it never overwrites a value already present
   * (typed by the user or from an earlier save).
   */
  async updateDonorVehicle(
    listingId: string,
    dto: {
      donorVin?: string;
      donorYear?: string;
      donorMake?: string;
      donorModel?: string;
    },
  ): Promise<{
    donorVin: string | null;
    donorYear: string | null;
    donorMake: string | null;
    donorModel: string | null;
  }> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing || listing.deletedAt) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }

    const sku = listing.customLabelSku?.trim();
    if (!sku) {
      throw new BadRequestException(
        'Listing has no SKU to link a catalog product',
      );
    }

    const product = await this.productRepo.findOne({ where: { sku } });
    if (!product) {
      throw new NotFoundException(`No catalog product found for SKU ${sku}`);
    }

    const nextVin = dto.donorVin?.trim().toUpperCase() || null;
    let decoded: { year?: string; make?: string; model?: string } | null = null;
    if (nextVin && nextVin !== (product.donorVin ?? '').toUpperCase()) {
      try {
        decoded = await this.vinDecode.decode(nextVin);
      } catch (err) {
        this.logger.warn(
          `VIN decode failed for ${nextVin} (listing ${listingId}): ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    const resolveField = (
      requestValue: string | undefined,
      existingValue: string | null,
      decodedValue: string | undefined,
    ): string | null => {
      const explicit = requestValue?.trim();
      if (explicit) return explicit;
      const existing = existingValue?.trim();
      if (existing) return existing;
      return decodedValue?.trim() || null;
    };

    if (dto.donorVin !== undefined) {
      product.donorVin = nextVin;
    }
    product.donorYear = resolveField(
      dto.donorYear,
      product.donorYear,
      decoded?.year,
    );
    product.donorMake = resolveField(
      dto.donorMake,
      product.donorMake,
      decoded?.make,
    );
    product.donorModel = resolveField(
      dto.donorModel,
      product.donorModel,
      decoded?.model,
    );

    await this.productRepo.save(product);

    try {
      await this.listingOptimizationQueue.add(
        'optimize-product',
        { productId: product.id, marketplace: 'US' },
        {
          jobId: `donor-vehicle-${product.id}-${Date.now()}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 30_000 },
        },
      );
    } catch (err) {
      this.logger.warn(
        `Failed to enqueue listing optimization after donor vehicle update for ${listingId}: ${err instanceof Error ? err.message : err}`,
      );
    }

    return {
      donorVin: product.donorVin,
      donorYear: product.donorYear,
      donorMake: product.donorMake,
      donorModel: product.donorModel,
    };
  }

  /**
   * Reorder or remove images for a listing.
   * Accepts the complete desired URL array — replaces the existing pipe-delimited string.
   * Also syncs sort_order and isPrimary on image_assets so eBay publish respects the new order.
   */
  /**
   * Photos belong to the product, not to one marketplace version (slice 3
   * design, 2026-12-19): the product master's `imageUrls` and every other
   * active version of the SKU get the same ordered list. Before, a photo edit
   * from the Catalog panel or the Workbench changed one row only. On prod
   * only 28 of 2,812 multi-version SKUs had differing photos.
   */
  private async syncImagesToProductAndSiblings(
    listing: ListingRecord,
    urls: string[],
  ): Promise<void> {
    const sku = listing.customLabelSku?.trim();
    if (!sku) return;
    const scope = {
      organizationId: listing.organizationId ?? IsNull(),
      vertical: listing.vertical ?? IsNull(),
    };
    await this.listingRepo.update(
      {
        customLabelSku: sku,
        ...scope,
        id: Not(listing.id),
        deletedAt: IsNull(),
      },
      { itemPhotoUrl: urls.length > 0 ? urls.join('|') : null },
    );
    await this.productRepo.update({ sku, ...scope }, { imageUrls: urls });
  }

  async reorderListingImages(listingId: string, imageUrls: string[]) {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing || listing.deletedAt) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }

    const existing = parseImageUrls(listing.itemPhotoUrl);
    const incoming = imageUrls.map((u) => u.trim()).filter(Boolean);

    // Validate: all incoming URLs must already exist (no new URLs via reorder)
    for (const url of incoming) {
      if (!existing.includes(url)) {
        throw new BadRequestException(
          `URL not found on listing: ${url.slice(0, 80)}...`,
        );
      }
    }

    // Update the pipe-delimited string
    listing.itemPhotoUrl = incoming.length > 0 ? incoming.join('|') : null;
    await this.listingRepo.save(listing);
    await this.syncImagesToProductAndSiblings(listing, incoming);

    // Sync sort_order and isPrimary on image_assets
    if (incoming.length > 0) {
      const assets = await this.imageAssetRepo.find({
        where: { listingId },
      });

      for (let i = 0; i < incoming.length; i++) {
        const url = incoming[i];
        const asset = assets.find((a) => a.cdnUrl === url);
        if (asset) {
          asset.sortOrder = i;
          asset.isPrimary = i === 0;
          await this.imageAssetRepo.save(asset);
        }
      }
    }

    return this.getListingDetail(listingId);
  }

  async bulkLookupParts(listingIds: string[]): Promise<{
    results: Array<{
      listingId: string;
      success: boolean;
      lookup?: PartLookupResult;
      error?: string;
    }>;
  }> {
    const results: Array<{
      listingId: string;
      success: boolean;
      lookup?: PartLookupResult;
      error?: string;
    }> = [];

    for (const listingId of listingIds) {
      try {
        const { lookup } =
          await this.singleListingForm.lookupAndApplyToListing(listingId);
        results.push({ listingId, success: true, lookup });
      } catch (err) {
        results.push({
          listingId,
          success: false,
          error: err instanceof Error ? err.message : 'Lookup failed',
        });
      }
    }

    return { results };
  }

  async buildRequeueWarnings(
    listingIds: string[],
  ): Promise<InventoryRequeueWarning[]> {
    const uniqueIds = [...new Set(listingIds)];
    const listings = await this.listingRepo.find({
      where: { id: In(uniqueIds) },
    });

    const warnings: InventoryRequeueWarning[] = [];
    const warnedSkus = new Set<string>();

    for (const listing of listings) {
      const skuKey = listing.customLabelSku ?? listing.id;
      if (warnedSkus.has(skuKey)) continue;

      const related = listing.customLabelSku
        ? await this.listingRepo.find({
            where: {
              customLabelSku: listing.customLabelSku,
              deletedAt: IsNull(),
            },
            select: ['id', 'pipelineJobId'],
          })
        : [{ id: listing.id, pipelineJobId: listing.pipelineJobId }];

      const jobIds = [
        ...new Set(
          related
            .map((r) => r.pipelineJobId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      if (jobIds.length === 0) continue;

      const completedJobs = await this.pipelineJobRepo.find({
        where: { id: In(jobIds), status: 'completed' },
        order: { completedAt: 'DESC' },
      });

      if (completedJobs.length > 0) {
        warnedSkus.add(skuKey);
        const job = completedJobs[0];
        warnings.push({
          listingId: listing.id,
          sku: listing.customLabelSku ?? '',
          jobId: job.id,
          completedAt: job.completedAt ? job.completedAt.toISOString() : null,
        });
      }
    }

    return warnings;
  }

  async sendToPipeline(
    listingIds: string[],
    userId?: string,
  ): Promise<{
    job: Awaited<ReturnType<PipelineService['createBatchJobFromListings']>>;
    warnings: InventoryRequeueWarning[];
  }> {
    const uniqueIds = [...new Set(listingIds)];
    const listings = await this.listingRepo.find({
      where: { id: In(uniqueIds) },
    });

    if (listings.length !== uniqueIds.length) {
      throw new BadRequestException('One or more listings were not found');
    }

    for (const listing of listings) {
      const images = parseImageUrls(listing.itemPhotoUrl);
      if (images.length < 2) {
        throw new BadRequestException(
          `Listing ${listing.customLabelSku ?? listing.id} needs at least 2 photos before sending to pipeline`,
        );
      }
      const partNumber =
        listing.cOeOemPartNumber?.trim() ||
        listing.cManufacturerPartNumber?.trim();
      if (!partNumber) {
        throw new BadRequestException(
          `Listing ${listing.customLabelSku ?? listing.id} is missing an OEM/part number`,
        );
      }
      if (!listing.cBrand?.trim()) {
        throw new BadRequestException(
          `Listing ${listing.customLabelSku ?? listing.id} is missing a brand`,
        );
      }
    }

    const warnings = await this.buildRequeueWarnings(uniqueIds);

    const job = await this.pipelineService.createBatchJobFromListings(
      uniqueIds,
      userId,
      {
        source: 'inventory',
        forceVision: true,
      },
    );

    return { job, warnings };
  }

  /** @deprecated Use sendToPipeline */
  async enrichListings(
    listingIds: string[],
    userId?: string,
  ): Promise<{
    job: Awaited<ReturnType<PipelineService['createBatchJobFromListings']>>;
    warnings: InventoryRequeueWarning[];
  }> {
    return this.sendToPipeline(listingIds, userId);
  }

  async getListingOrThrow(listingId: string): Promise<ListingRecord> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing || listing.deletedAt) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }
    return listing;
  }

  /* ── Filter metadata ─────────────────────────────────────── */

  async getFilterBrands(user?: User): Promise<string[]> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l."cBrand"', 'brand')
      .where('l."cBrand" IS NOT NULL AND TRIM(l."cBrand") != \'\'')
      .andWhere('l."deletedAt" IS NULL')
      .orderBy('l."cBrand"', 'ASC');
    await this.access.applyToQueryBuilder(qb, user, 'l');
    const rows = await qb.getRawMany<{ brand: string }>();
    return rows.map((r) => r.brand);
  }

  async getFilterMakes(user?: User): Promise<string[]> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l."extractedMake"', 'make')
      .where(
        'l."extractedMake" IS NOT NULL AND TRIM(l."extractedMake") != \'\'',
      )
      .andWhere('l."deletedAt" IS NULL')
      .orderBy('l."extractedMake"', 'ASC');
    await this.access.applyToQueryBuilder(qb, user, 'l');
    const rows = await qb.getRawMany<{ make: string }>();
    return rows.map((r) => r.make);
  }

  async getFilterModels(make?: string, user?: User): Promise<string[]> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l."extractedModel"', 'model')
      .where(
        'l."extractedModel" IS NOT NULL AND TRIM(l."extractedModel") != \'\'',
      )
      .andWhere('l."deletedAt" IS NULL');

    if (make?.trim()) {
      qb.andWhere('l."extractedMake" ILIKE :make', {
        make: `%${make.trim()}%`,
      });
    }

    qb.orderBy('l."extractedModel"', 'ASC');
    await this.access.applyToQueryBuilder(qb, user, 'l');
    const rows = await qb.getRawMany<{ model: string }>();
    return rows.map((r) => r.model);
  }

  async getFilterCategories(user?: User): Promise<string[]> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .select('DISTINCT l."categoryName"', 'category')
      .where('l."categoryName" IS NOT NULL AND TRIM(l."categoryName") != \'\'')
      .andWhere('l."deletedAt" IS NULL')
      .orderBy('l."categoryName"', 'ASC');
    await this.access.applyToQueryBuilder(qb, user, 'l');
    const rows = await qb.getRawMany<{ category: string }>();
    return rows.map((r) => r.category);
  }

  /* ── Dynamic Facets ─────────────────────────────────────── */

  async listFacets(
    query: InventoryListingsQueryDto,
    user?: User,
  ): Promise<{
    brands: Array<{ value: string; count: number }>;
    conditions: Array<{ value: string; count: number }>;
    locations: Array<{ value: string; count: number }>;
    marketplaces: Array<{ value: string; count: number }>;
    makes: Array<{ value: string; count: number }>;
    models: Array<{ value: string; count: number }>;
    categories: Array<{ value: string; count: number }>;
    statuses: Array<{ value: string; count: number }>;
    teams: Array<{
      value: string;
      count: number;
      label: string;
      color: string;
    }>;
    stockLevels: Array<{ value: string; count: number }>;
    totalFiltered: number;
    priceRange: { min: number; max: number };
    weightRange: { min: number; max: number };
  }> {
    // Security scope (not a facet dimension — always applied, never excluded)
    const teamScopeIds = await this.resolveTeamScopeIds(user, query.teamIds);
    // Organization / vertical / store boundary, numbered from $1 in every facet query.
    const accessScope = await this.access.rawScope(user, 'l', 1);

    // Build WHERE clauses excluding a given dimension
    const buildWhere = (
      exclude?: string,
    ): { sql: string; params: unknown[] } => {
      const clauses = ['l."deletedAt" IS NULL', ...accessScope.clauses];
      const params: unknown[] = [...accessScope.params];
      let idx = 1 + accessScope.params.length;

      const addParam = (sql: string, val: unknown) => {
        clauses.push(sql.replace('$?', `$${idx++}`));
        params.push(val);
      };

      if (teamScopeIds !== null) {
        if (teamScopeIds.length === 0) {
          clauses.push('1 = 0');
        } else {
          clauses.push(
            `l."team_id" IN (${teamScopeIds.map(() => `$${idx++}`).join(',')})`,
          );
          params.push(...teamScopeIds);
        }
      }

      if (exclude !== 'status' && query.status)
        addParam('l.status = $?', query.status);
      if (exclude !== 'search' && query.search?.trim()) {
        const term = `%${query.search.trim()}%`;
        clauses.push(
          `(l."customLabelSku" ILIKE $${idx} OR l.title ILIKE $${idx} OR l."cBrand" ILIKE $${idx} OR l."cOeOemPartNumber" ILIKE $${idx} OR l."cManufacturerPartNumber" ILIKE $${idx})`,
        );
        params.push(term);
        idx++;
      }
      if (exclude !== 'missingImages' && query.missingImages) {
        clauses.push(
          `(l."itemPhotoUrl" IS NULL OR TRIM(l."itemPhotoUrl") = '' OR l."itemPhotoUrl" NOT LIKE '%|%')`,
        );
      }
      if (exclude !== 'dateRange' && query.dateAddedFrom)
        addParam(`l."importedAt" >= $?::timestamptz`, query.dateAddedFrom);
      if (exclude !== 'dateRange' && query.dateAddedTo)
        addParam(`l."importedAt" <= $?::timestamptz`, query.dateAddedTo);
      if (exclude !== 'brand' && query.brand?.trim())
        addParam(`l."cBrand" ILIKE $?`, `%${query.brand.trim()}%`);
      if (exclude !== 'make' && query.make?.trim())
        addParam(`l."extractedMake" ILIKE $?`, `%${query.make.trim()}%`);
      if (exclude !== 'model' && query.model?.trim())
        addParam(`l."extractedModel" ILIKE $?`, `%${query.model.trim()}%`);
      if (exclude !== 'category' && query.category?.trim())
        addParam(`l."categoryName" ILIKE $?`, `%${query.category.trim()}%`);

      // Multi-select
      if (exclude !== 'brands' && query.brands?.trim()) {
        const vals = query.brands
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (vals.length) {
          clauses.push(
            `l."cBrand" IN (${vals.map(() => `$${idx++}`).join(',')})`,
          );
          params.push(...vals);
        }
      }
      if (exclude !== 'conditions' && query.conditions?.trim()) {
        const vals = query.conditions
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (vals.length) {
          clauses.push(
            `l."conditionId" IN (${vals.map(() => `$${idx++}`).join(',')})`,
          );
          params.push(...vals);
        }
      }
      if (exclude !== 'teamIds' && query.teamIds?.trim()) {
        const vals = query.teamIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (vals.length) {
          clauses.push(
            `l."team_id" IN (${vals.map(() => `$${idx++}`).join(',')})`,
          );
          params.push(...vals);
        }
      }
      if (exclude !== 'locations' && query.locations?.trim()) {
        const vals = query.locations
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (vals.length) {
          clauses.push(
            `l."location" IN (${vals.map(() => `$${idx++}`).join(',')})`,
          );
          params.push(...vals);
        }
      }
      if (exclude !== 'marketplaces' && query.marketplaces?.trim()) {
        const vals = query.marketplaces
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (vals.length) {
          clauses.push(
            `l."marketplace" IN (${vals.map(() => `$${idx++}`).join(',')})`,
          );
          params.push(...vals);
        }
      }
      if (exclude !== 'stockLevel' && query.stockLevel?.trim()) {
        const vals = query.stockLevel
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const sc: string[] = [];
        if (vals.includes('in_stock')) sc.push(`(l."quantityNum" > 2)`);
        if (vals.includes('low_stock'))
          sc.push(`(l."quantityNum" >= 1 AND l."quantityNum" <= 2)`);
        if (vals.includes('out_of_stock'))
          sc.push(`(l."quantityNum" IS NULL OR l."quantityNum" <= 0)`);
        if (sc.length) clauses.push(`(${sc.join(' OR ')})`);
      }
      if (exclude !== 'priceRange') {
        if (query.minPrice != null)
          addParam(`l."startPriceNum" >= $?`, query.minPrice);
        if (query.maxPrice != null)
          addParam(`l."startPriceNum" <= $?`, query.maxPrice);
      }
      if (exclude !== 'weightRange') {
        if (query.minWeight != null)
          addParam(`l."weight" >= $?`, query.minWeight);
        if (query.maxWeight != null)
          addParam(`l."weight" <= $?`, query.maxWeight);
      }
      if (exclude !== 'hasPrice' && query.hasPrice === '1') {
        clauses.push(inventoryHasPriceSql('l'));
      }

      return { sql: clauses.join(' AND '), params };
    };

    // Facet query template: dedup CTE + GROUP BY dimension
    const facetQuery = async (
      exclude: string,
      selectExpr: string,
      groupCol: string,
      extraWhere?: string,
    ): Promise<Array<{ value: string; count: number }>> => {
      const { sql, params } = buildWhere(exclude);
      const ew = extraWhere ? ` AND ${extraWhere}` : '';
      const fq = `
        WITH filtered AS (SELECT l.* FROM listing_records l WHERE ${sql}),
        ranked AS (
          SELECT f.*, ROW_NUMBER() OVER (
            PARTITION BY COALESCE(f."customLabelSku", f.id::text)
            ORDER BY CASE WHEN f."origin" = 'add_part' THEN 0 ELSE 1 END,
                     CASE WHEN f.marketplace IS NULL THEN 0 ELSE 1 END, f."importedAt" DESC
          ) AS rn FROM filtered f
        )
        SELECT ${selectExpr} AS value, COUNT(*)::int AS count
        FROM ranked f WHERE rn = 1 AND ${groupCol} IS NOT NULL AND TRIM(${groupCol}::text) != '' ${ew}
        GROUP BY ${groupCol} ORDER BY count DESC LIMIT 100
      `;
      return this.listingRepo.query(fq, params);
    };

    // Team facet with join
    const teamFacetQuery = async (): Promise<
      Array<{ value: string; count: number; label: string; color: string }>
    > => {
      const { sql, params } = buildWhere('teamIds');
      const fq = `
        WITH filtered AS (SELECT l.* FROM listing_records l WHERE ${sql}),
        ranked AS (
          SELECT f.*, ROW_NUMBER() OVER (
            PARTITION BY COALESCE(f."customLabelSku", f.id::text)
            ORDER BY CASE WHEN f."origin" = 'add_part' THEN 0 ELSE 1 END,
                     CASE WHEN f.marketplace IS NULL THEN 0 ELSE 1 END, f."importedAt" DESC
          ) AS rn FROM filtered f
        )
        SELECT f."team_id" AS value, COUNT(*)::int AS count, t.name AS label, t.color
        FROM ranked f LEFT JOIN teams t ON t.id = f."team_id"
        WHERE f.rn = 1 AND f."team_id" IS NOT NULL
        GROUP BY f."team_id", t.name, t.color ORDER BY count DESC LIMIT 100
      `;
      return this.listingRepo.query(fq, params);
    };

    // Marketplace facet: unlike team/brand/category, marketplace is NOT invariant
    // across a SKU's sibling rows (a SKU can have US/AU/DE variant rows). Counting
    // via the one-representative-per-SKU dedup (like facetQuery) undercounts every
    // bucket, since most SKUs' representative row is the marketplace=NULL add_part
    // row. Count distinct SKUs per marketplace directly instead.
    const marketplaceFacetQuery = async (): Promise<
      Array<{ value: string; count: number }>
    > => {
      const { sql, params } = buildWhere('marketplaces');
      const fq = `
        SELECT l."marketplace" AS value, COUNT(DISTINCT COALESCE(l."customLabelSku", l.id::text))::int AS count
        FROM listing_records l
        WHERE ${sql} AND l."marketplace" IS NOT NULL AND TRIM(l."marketplace") != ''
        GROUP BY l."marketplace" ORDER BY count DESC LIMIT 100
      `;
      return this.listingRepo.query(fq, params);
    };

    // Stock level facet (derived from quantityNum)
    const stockFacetQuery = async (): Promise<
      Array<{ value: string; count: number }>
    > => {
      const { sql, params } = buildWhere('stockLevel');
      const fq = `
        WITH filtered AS (SELECT l.* FROM listing_records l WHERE ${sql}),
        ranked AS (
          SELECT f.*, ROW_NUMBER() OVER (
            PARTITION BY COALESCE(f."customLabelSku", f.id::text)
            ORDER BY CASE WHEN f."origin" = 'add_part' THEN 0 ELSE 1 END,
                     CASE WHEN f.marketplace IS NULL THEN 0 ELSE 1 END, f."importedAt" DESC
          ) AS rn FROM filtered f
        )
        SELECT value, COUNT(*)::int AS count FROM (
          SELECT CASE
            WHEN "quantityNum" > 2 THEN 'in_stock'
            WHEN "quantityNum" >= 1 AND "quantityNum" <= 2 THEN 'low_stock'
            ELSE 'out_of_stock'
          END AS value FROM ranked WHERE rn = 1
        ) sub GROUP BY value
      `;
      return this.listingRepo.query(fq, params);
    };

    // Total count + price/weight ranges
    const summaryQuery = async (): Promise<{
      total: number;
      minPrice: number;
      maxPrice: number;
      minWeight: number;
      maxWeight: number;
    }> => {
      const { sql, params } = buildWhere();
      const sq = `
        WITH filtered AS (SELECT l.* FROM listing_records l WHERE ${sql}),
        ranked AS (
          SELECT f.*, ROW_NUMBER() OVER (
            PARTITION BY COALESCE(f."customLabelSku", f.id::text)
            ORDER BY CASE WHEN f."origin" = 'add_part' THEN 0 ELSE 1 END,
                     CASE WHEN f.marketplace IS NULL THEN 0 ELSE 1 END, f."importedAt" DESC
          ) AS rn FROM filtered f
        )
        SELECT COUNT(*)::int AS total,
               COALESCE(MIN("startPriceNum"), 0)::float AS "minPrice",
               COALESCE(MAX("startPriceNum"), 0)::float AS "maxPrice",
               COALESCE(MIN(weight), 0)::float AS "minWeight",
               COALESCE(MAX(weight), 0)::float AS "maxWeight"
        FROM ranked WHERE rn = 1
      `;
      const rows = await this.listingRepo.query(sq, params);
      return (
        rows[0] ?? {
          total: 0,
          minPrice: 0,
          maxPrice: 0,
          minWeight: 0,
          maxWeight: 0,
        }
      );
    };

    // Run all facet queries in parallel
    const [
      brands,
      conditions,
      locations,
      marketplaces,
      makes,
      models,
      categories,
      statuses,
      teams,
      stockLevels,
      summary,
    ] = await Promise.all([
      facetQuery('brands', 'f."cBrand"', 'f."cBrand"'),
      facetQuery('conditions', 'f."conditionId"', 'f."conditionId"'),
      facetQuery('locations', 'f."location"', 'f."location"'),
      marketplaceFacetQuery(),
      facetQuery('make', 'f."extractedMake"', 'f."extractedMake"'),
      facetQuery('model', 'f."extractedModel"', 'f."extractedModel"'),
      facetQuery('category', 'f."categoryName"', 'f."categoryName"'),
      facetQuery('status', 'f."status"', 'f."status"'),
      teamFacetQuery(),
      stockFacetQuery(),
      summaryQuery(),
    ]);

    return {
      brands,
      conditions,
      locations,
      marketplaces,
      makes,
      models,
      categories,
      statuses,
      teams,
      stockLevels,
      totalFiltered: summary.total,
      priceRange: { min: summary.minPrice, max: summary.maxPrice },
      weightRange: { min: summary.minWeight, max: summary.maxWeight },
    };
  }

  /* ── Send to Catalog ─────────────────────────────────────── */

  async sendToCatalog(listingIds: string[]): Promise<{
    results: Array<{
      listingId: string;
      sku: string;
      catalogProductId: string | null;
      success: boolean;
      error?: string;
    }>;
  }> {
    const uniqueIds = [...new Set(listingIds)];
    const listings = await this.listingRepo.find({
      where: { id: In(uniqueIds) },
    });

    const results: Array<{
      listingId: string;
      sku: string;
      catalogProductId: string | null;
      success: boolean;
      error?: string;
    }> = [];

    for (const listing of listings) {
      const sku = listing.customLabelSku;
      if (!sku) {
        results.push({
          listingId: listing.id,
          sku: '',
          catalogProductId: null,
          success: false,
          error: 'No SKU',
        });
        continue;
      }

      try {
        const imageUrls = parseImageUrls(listing.itemPhotoUrl);

        // Check if catalog product already exists for this SKU
        let product = await this.productRepo.findOne({ where: { sku } });

        if (product) {
          // Update existing
          product.title = listing.title ?? product.title;
          product.brand = listing.cBrand ?? product.brand;
          product.description = listing.description ?? product.description;
          product.categoryName = listing.categoryName ?? product.categoryName;
          product.categoryId = listing.categoryId ?? product.categoryId;
          product.price = listing.startPriceNum ?? product.price;
          product.quantity = listing.quantityNum ?? product.quantity;
          product.conditionId = listing.conditionId ?? product.conditionId;
          product.mpn = listing.cManufacturerPartNumber ?? product.mpn;
          product.oemPartNumber =
            listing.cOeOemPartNumber ?? product.oemPartNumber;
          product.partType = listing.cType ?? product.partType;
          product.features = listing.cFeatures ?? product.features;
          if (imageUrls.length > 0) product.imageUrls = imageUrls;
          if (listing.extractedMake)
            (product as any).donorMake = listing.extractedMake;
          product.optimizationStatus = 'completed';
          await this.productRepo.save(product);
        } else {
          // Create new catalog product
          const newProduct = this.productRepo.create({
            sku,
            title: listing.title ?? `SKU ${sku}`,
            brand: listing.cBrand,
            mpn: listing.cManufacturerPartNumber,
            oemPartNumber: listing.cOeOemPartNumber,
            description: listing.description,
            categoryName: listing.categoryName,
            categoryId: listing.categoryId,
            price: listing.startPriceNum ?? 0,
            quantity: listing.quantityNum ?? 1,
            conditionId: listing.conditionId ?? 'Used',
            partType: listing.cType,
            features: listing.cFeatures,
            importId: `inline:${listing.id}`,
            sourceFile: listing.sourceFileName,
            sourceRow: listing.sourceRowNumber,
            optimizationStatus: 'completed',
            imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
          } as any);
          product = await this.productRepo.save(newProduct as any);
        }

        results.push({
          listingId: listing.id,
          sku,
          catalogProductId: product!.id,
          success: true,
        });

        this.logger.log(
          `Send to catalog: ${product ? 'updated' : 'created'} product for SKU ${sku}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Send to catalog failed for listing ${listing.id} (SKU ${sku}): ${msg}`,
        );
        results.push({
          listingId: listing.id,
          sku: sku ?? '',
          catalogProductId: null,
          success: false,
          error: msg,
        });
      }
    }

    return { results };
  }

  /** Soft-delete a listing from the inventory workbench (recoverable). */
  async softDeleteListing(listingId: string): Promise<{ success: true }> {
    // Hides this listing instance only. Re-importing the same donor SKU
    // creates a new listing; this soft-deleted row is not recovered by pipeline.
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }
    await this.listingRepo.softRemove(listing);
    return { success: true };
  }

  /** Soft-delete multiple inventory listings. */
  async bulkSoftDeleteListings(ids: string[]): Promise<{ deleted: number }> {
    if (!ids.length) {
      throw new BadRequestException('No listing ids provided');
    }
    const listings = await this.listingRepo.findBy({ id: In(ids) });
    if (!listings.length) {
      throw new NotFoundException('No listings found for given IDs');
    }
    await this.listingRepo.softRemove(listings);
    return { deleted: listings.length };
  }
}
