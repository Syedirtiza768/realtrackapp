import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { StoreAccessService } from '../channels/store-access.service.js';
import { EbayHostedImage } from '../integrations/ebay/entities/ebay-hosted-image.entity.js';
import { EbayListingJobTarget } from '../integrations/ebay/entities/ebay-listing-job-target.entity.js';
import { ListingActionLog } from '../integrations/ebay/entities/listing-action-log.entity.js';
import { EbayMultiStoreListingService } from '../integrations/ebay/services/ebay-multi-store-listing.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import { ListingBuilderService } from '../integrations/ebay/services/listing-builder.service.js';
import { FashionListingsService } from '../verticals/fashion-listings.service.js';
import { VerticalsService } from '../verticals/verticals.service.js';
import { FashionReview } from '../verticals/entities/fashion-review.entity.js';
import { EbayInventoryApiService } from '../channels/ebay/ebay-inventory-api.service.js';
import { formatEbayApiError } from '../channels/ebay/ebay-api-error.util.js';
import type { EbayLocation } from '../channels/ebay/ebay-api.types.js';
import { ConnectedEbayAccount } from '../integrations/ebay/entities/connected-ebay-account.entity.js';
import { AnthropicBillingError } from '../common/anthropic/anthropic.service.js';
import {
  applyPatchToProduct,
  buildEnrichmentPatch,
  FashionEnrichmentService,
  type StudioIssue,
} from './fashion-enrichment.service.js';
import { FashionLiveUpdateService, LiveUpdateHold, type LiveListing, type LiveLookup } from './fashion-live-update.service.js';
import { dropUnsentIssues, liveUpdateFields, updateFieldsFor, type LiveUpdateField, type OnExisting } from './fashion-live-update.rules.js';
import { FashionAiFixService } from './fashion-ai-fix.service.js';
import {
  issuesForFixer,
  MAX_AI_FIX_ROUNDS,
  PERSON_ONLY_CODES,
  toRecommendedFix,
} from './fashion-ai-fix.rules.js';
import {
  markStudioFixedFields,
  RECHECK_FIELDS,
  writeStudioField,
} from './fashion-studio-fix.util.js';
import {
  storedAiBlocks,
  studioGateIssues,
  studioPolicies,
  studioImageDecisions,
  studioModelIssues,
  withoutResolved,
} from './fashion-studio.rules.js';
import {
  FashionComplianceConfigRow,
  FashionListingPipeline,
  FashionPublishBatch,
  FashionPublishBatchItem,
  type AiSuggestion,
  type FashionPipelineState,
  type PipelineImage,
  type StudioPolicyOverrides,
} from './entities/fashion-publish.entities.js';
import {
  checkListingText,
  decide,
  mergeComplianceConfig,
  riskScore,
  type ComplianceDecision,
  type ComplianceFix,
  type ComplianceIssue,
  type ComplianceListing,
  type FashionComplianceConfig,
} from './fashion-compliance.rules.js';
import {
  ebayMasterAttributes,
} from './fashion-ebay-images.util.js';
import { preflightIssuesFromErrors } from './fashion-build-preflight.util.js';
import {
  ebayMasterUrls,
  FashionImagePipelineService,
} from './fashion-image-pipeline.service.js';
import {
  FashionVisionCheckService,
  visionIssues,
  type VisionVerdict,
} from './fashion-vision-check.service.js';

export const FASHION_BATCH_QUEUE = 'fashion-batch-publish';
export const MAX_BATCH_SIZE = 500;

export type FashionBatchJob =
  | { kind: 'process'; itemId: string }
  | { kind: 'sync'; itemId: string; attempt: number };

/** States a batch item can finish in. */
const DRY_RUN_FINAL: FashionPipelineState[] = ['READY', 'NEEDS_REVIEW', 'BLOCKED', 'FAILED', 'SKIPPED', 'PAUSED'];
const LIVE_FINAL: FashionPipelineState[] = ['PUBLISHED', 'NEEDS_REVIEW', 'BLOCKED', 'FAILED', 'SKIPPED', 'PAUSED'];
/** Publish Studio live runs need this permission (fashion_admin). */
export const AI_AUTO_PUBLISH_PERMISSION = 'fashion.publish.ai_auto';
/**
 * Bulk 'process' jobs are queued with a priority. BullMQ takes jobs without a
 * priority (the plain wait list) first, so a 'sync' job that records an eBay
 * result, and a single-item retry, run as soon as a slot is free instead of
 * waiting behind every queued listing. Without it, a 2,913-row run on
 * 2026-12-14 left 718 listings that were live on eBay showing "Publishing"
 * for hours: their sync jobs sat behind 2,000+ process jobs.
 */
export const BULK_PROCESS_PRIORITY = 10;
const SYNC_DELAY_MS = 15_000;
const SYNC_MAX_ATTEMPTS = 120; // ~30 minutes

interface Evaluation {
  decision: ComplianceDecision;
  risk: number;
  issues: ComplianceIssue[];
  fixes: ComplianceFix[];
  fixed: ComplianceListing;
  images: PipelineImage[];
  masterUrls: string[];
  suggestion: AiSuggestion | null;
  vision: VisionVerdict | null;
  fingerprint: string | null;
}

/** An eBay merchant location as the Studio lists it. */
export interface StudioLocation {
  key: string;
  name: string;
  city: string | null;
  country: string | null;
  enabled: boolean;
  /** Seller accounts that already have this location on eBay. */
  accountIds: string[];
}

const attr = (p: CatalogProduct): Record<string, unknown> =>
  (p.verticalAttributes ?? {}) as Record<string, unknown>;

function firstString(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() || null;
  if (Array.isArray(v)) return firstString(v[0]);
  return null;
}

export function listingSnapshot(p: CatalogProduct): ComplianceListing {
  const a = attr(p);
  const specifics = (a._sourceItemSpecifics ?? {}) as Record<string, unknown>;
  return {
    title: p.title ?? '',
    description: p.description ?? null,
    brand: p.brand ?? null,
    brandSpecific: firstString(a.brand) ?? firstString(specifics.Brand) ?? null,
    price: p.price != null ? Number(p.price) : null,
    categoryId: p.categoryId ?? null,
    categoryName: p.categoryName ?? null,
  };
}

function csvCell(value: unknown): string {
  const s = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

@Injectable()
export class FashionBatchPublishService {
  private readonly logger = new Logger(FashionBatchPublishService.name);

  constructor(
    private readonly db: DataSource,
    @InjectQueue(FASHION_BATCH_QUEUE) private readonly queue: Queue<FashionBatchJob>,
    @InjectRepository(FashionListingPipeline)
    private readonly pipelineRepo: Repository<FashionListingPipeline>,
    @InjectRepository(FashionPublishBatch)
    private readonly batchRepo: Repository<FashionPublishBatch>,
    @InjectRepository(FashionPublishBatchItem)
    private readonly itemRepo: Repository<FashionPublishBatchItem>,
    @InjectRepository(FashionComplianceConfigRow)
    private readonly configRepo: Repository<FashionComplianceConfigRow>,
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
    @InjectRepository(ListingActionLog)
    private readonly auditRepo: Repository<ListingActionLog>,
    @InjectRepository(EbayListingJobTarget)
    private readonly targetRepo: Repository<EbayListingJobTarget>,
    @InjectRepository(EbayHostedImage)
    private readonly hostedImageRepo: Repository<EbayHostedImage>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    private readonly organizations: UserOrganizationService,
    private readonly stores: StoreAccessService,
    private readonly rbac: RbacService,
    private readonly verticals: VerticalsService,
    private readonly fashion: FashionListingsService,
    private readonly listings: EbayMultiStoreListingService,
    private readonly builder: ListingBuilderService,
    private readonly imagePipeline: FashionImagePipelineService,
    private readonly vision: FashionVisionCheckService,
    private readonly enrichment: FashionEnrichmentService,
    private readonly inventoryApi: EbayInventoryApiService,
    private readonly aiFixer: FashionAiFixService,
    private readonly liveUpdate: FashionLiveUpdateService,
  ) {}

  // -------------------------------------------------------------------------
  // Batch creation
  // -------------------------------------------------------------------------

  async createBatch(
    user: User,
    dto: {
      size: number;
      dryRun: boolean;
      ebayAccountId?: string;
      marketplaceId?: string;
      confirmAuthenticity?: boolean;
      organizationId?: string;
      /** Publish Studio: explicit rows instead of the oldest-N picker. */
      catalogProductIds?: string[];
      mode?: 'next_n' | 'studio';
      updateLiveProductIds?: string[];
      parentBatchId?: string | null;
      /** Studio: shipping/payment/return policy IDs for this target. */
      policyOverrides?: StudioPolicyOverrides;
      /** Studio multi-store: shared by every target started together. */
      runGroupId?: string | null;
      /** Studio multi-store: the waiting target to start after this one. */
      nextBatchId?: string | null;
      /** Studio multi-store: save as `waiting`; it starts after the previous target. */
      waiting?: boolean;
      /** Studio: let the AI fixer answer the issues (since 2026-12-01). */
      aiFix?: boolean;
      /** Studio: no Claude call; a live run needs `confirmAuthenticity` (2026-12-03). */
      skipAi?: boolean;
      /** Studio: update listings already live on the store, or leave them. */
      onExisting?: OnExisting;
      /** Studio: the parts an update sends. */
      updateFields?: string[];
    },
  ) {
    const studio = dto.mode === 'studio';
    const { organizationId } = await this.organizations.resolveOrganizationId(
      user.id,
      dto.organizationId,
    );
    await this.verticals.assertFeatureEnabled();
    const size = Math.floor(Number(dto.size));
    if (!(size >= 1 && size <= MAX_BATCH_SIZE))
      throw new BadRequestException(`Batch size must be 1–${MAX_BATCH_SIZE}`);

    let marketplaceId: string | null = null;
    let ebayAccountId: string | null = null;
    let storeId: string | null = null;
    let confirmedByUserId: string | null = null;
    if (dto.ebayAccountId) {
      const account = await this.fashion.account(dto.ebayAccountId, organizationId);
      storeId = account.primaryStoreId;
      await this.stores.assertStoreAccess(user, account.primaryStoreId, 'operate');
      marketplaceId = dto.marketplaceId || account.primaryStore.ebayMarketplaceId || null;
      if (
        !marketplaceId ||
        !account.marketplaces.some((m) => m.enabled && m.marketplaceId === marketplaceId)
      )
        throw new BadRequestException('Marketplace is not enabled for this Fashion seller account');
      if (!dto.dryRun && account.connectionStatus !== 'active')
        throw new BadRequestException(
          `The eBay account for ${account.primaryStore.storeName} needs to be reconnected before publishing`,
        );
      ebayAccountId = account.id;
    }
    if (!ebayAccountId)
      throw new BadRequestException(
        'Choose the eBay store for every batch: publish readiness is checked against its policies and condition rules',
      );
    const ids = [...new Set(dto.catalogProductIds ?? [])];
    const policyOverrides = studio
      ? await this.validatePolicyOverrides(ebayAccountId, marketplaceId!, dto.policyOverrides, storeId, {
          organizationId,
          dryRun: dto.dryRun,
        })
      : {};
    if (studio) {
      if (!ids.length || ids.length > MAX_BATCH_SIZE)
        throw new BadRequestException(`A Publish Studio run takes 1–${MAX_BATCH_SIZE} listings`);
      if (!dto.skipAi && !this.enrichment.isConfigured())
        throw new BadRequestException(
          'The Anthropic key is not configured for the backend (ANTHROPIC_API_KEY), so the AI check cannot run',
        );
      if (!dto.dryRun) {
        if (!(await this.rbac.userHasPermission(user.id, AI_AUTO_PUBLISH_PERMISSION)))
          throw new ForbiddenException(
            'Only a Fashion admin can start a live Publish Studio run (fashion.publish.ai_auto)',
          );
        // Without the AI check nothing looks at the photos, so a reviewer
        // confirms authenticity, as for a live "Publish next N" batch.
        if (dto.skipAi) {
          if (dto.confirmAuthenticity !== true)
            throw new BadRequestException(
              'A live run without the AI check needs you to confirm that the listings are authentic',
            );
          for (const key of ['fashion.review', 'fashion.authenticity.review'])
            if (!(await this.rbac.userHasPermission(user.id, key)))
              throw new ForbiddenException(
                'Only a Fashion reviewer can start a live run without the AI check',
              );
        }
        confirmedByUserId = user.id;
      }
    } else if (!dto.dryRun) {
      if (dto.confirmAuthenticity !== true)
        throw new BadRequestException(
          'A live batch needs a reviewer to confirm authenticity for listings that pass the compliance check',
        );
      for (const key of ['fashion.review', 'fashion.authenticity.review'])
        if (!(await this.rbac.userHasPermission(user.id, key)))
          throw new ForbiddenException(
            'Only a Fashion reviewer can confirm authenticity for a live batch',
          );
      confirmedByUserId = user.id;
    }

    if (studio && dto.waiting) {
      const waiting = await this.batchRepo.save(
        this.batchRepo.create({
          organizationId,
          requestedByUserId: user.id,
          requestedSize: size,
          dryRun: dto.dryRun,
          ebayAccountId,
          marketplaceId,
          confirmedByUserId,
          status: 'waiting',
          mode: 'studio',
          updateLiveProductIds: [...new Set(dto.updateLiveProductIds ?? [])].filter((id) => ids.includes(id)),
          parentBatchId: dto.parentBatchId ?? null,
          runGroupId: dto.runGroupId ?? null,
          nextBatchId: dto.nextBatchId ?? null,
          policyOverrides,
          requestedProductIds: ids,
          aiFix: !!dto.aiFix && !dto.skipAi,
          skipAi: !!dto.skipAi,
          onExisting: dto.onExisting ?? 'skip',
          updateFields: dto.onExisting === 'update' ? liveUpdateFields(dto.updateFields) : [],
        }),
      );
      return {
        batchId: waiting.id,
        picked: 0,
        notPicked: [] as string[],
        dryRun: dto.dryRun,
        waiting: true,
        message: `${ids.length} listing(s) wait for the previous store in this run`,
      };
    }

    const result = await this.db.transaction(async (manager) => {
      // One picker at a time per organisation: no double-picking.
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `fashion-batch-publish:${organizationId}`,
      ]);
      const batch = await manager.getRepository(FashionPublishBatch).save(
        manager.getRepository(FashionPublishBatch).create({
          organizationId,
          requestedByUserId: user.id,
          requestedSize: size,
          dryRun: dto.dryRun,
          ebayAccountId,
          marketplaceId,
          confirmedByUserId,
          status: 'queued',
          mode: studio ? 'studio' : 'next_n',
          updateLiveProductIds: studio
            ? [...new Set(dto.updateLiveProductIds ?? [])].filter((id) => ids.includes(id))
            : [],
          parentBatchId: studio ? dto.parentBatchId ?? null : null,
          runGroupId: studio ? dto.runGroupId ?? null : null,
          nextBatchId: studio ? dto.nextBatchId ?? null : null,
          policyOverrides,
          requestedProductIds: studio ? ids : [],
          aiFix: studio && !!dto.aiFix && !dto.skipAi,
          skipAi: studio && !!dto.skipAi,
          onExisting: studio ? (dto.onExisting ?? 'skip') : 'skip',
          updateFields: studio && dto.onExisting === 'update' ? liveUpdateFields(dto.updateFields) : [],
        }),
      );
      // Live batches also take listings a dry run already marked READY.
      const states = dto.dryRun ? ['UNPUBLISHED'] : ['UNPUBLISHED', 'READY'];
      const rows: Array<{ id: string }> = studio
        ? await manager.query(
            // Explicit rows: any finished state may run again; rows already
            // live on the store are kept so the worker can skip or revise them.
            `SELECT p.id
               FROM catalog_products p
               LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = p.id
              WHERE p.organization_id = $1
                AND p.vertical = 'fashion'
                AND p.id = ANY($2::uuid[])
                AND p.manual_review = false
                AND COALESCE(p.vertical_validation_status, '') NOT IN ('deleted', 'quarantined', 'rejected')
                AND (f.catalog_product_id IS NULL OR f.active_batch_id IS NULL)
              ORDER BY array_position($2::uuid[], p.id)
              FOR UPDATE OF p SKIP LOCKED`,
            [organizationId, ids],
          )
        : await manager.query(
        `SELECT p.id
           FROM catalog_products p
           LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = p.id
          WHERE p.organization_id = $1
            AND p.vertical = 'fashion'
            AND p.ebay_item_id IS NULL
            AND p.manual_review = false
            AND COALESCE(p.vertical_validation_status, '') NOT IN ('deleted', 'quarantined', 'rejected')
            AND NOT EXISTS (
              SELECT 1 FROM ebay_listing_channels c
               WHERE c.catalog_product_id = p.id
                 AND c.listing_status IN ('published', 'active'))
            AND (f.catalog_product_id IS NULL
                 OR (f.active_batch_id IS NULL AND f.state = ANY($2)))
          ORDER BY p."createdAt" ASC, p.id ASC
          LIMIT $3
          FOR UPDATE OF p SKIP LOCKED`,
        [organizationId, states, size],
      );
      if (!rows.length) {
        batch.status = 'completed';
        batch.completedAt = new Date();
        await manager.getRepository(FashionPublishBatch).save(batch);
        return { batch, itemIds: [] as string[], pickedIds: [] as string[] };
      }
      const pickedIds = rows.map((r) => r.id);
      await manager.query(
        `INSERT INTO fashion_listing_pipeline (catalog_product_id, organization_id, state, active_batch_id, last_batch_id)
         SELECT unnest($1::uuid[]), $2, 'UNPUBLISHED', $3, $3
         ON CONFLICT (catalog_product_id) DO UPDATE
           SET active_batch_id = EXCLUDED.active_batch_id,
               last_batch_id = EXCLUDED.last_batch_id,
               updated_at = now()`,
        [pickedIds, organizationId, batch.id],
      );
      const items = await manager.getRepository(FashionPublishBatchItem).save(
        pickedIds.map((catalogProductId, position) =>
          manager.getRepository(FashionPublishBatchItem).create({
            batchId: batch.id,
            organizationId,
            catalogProductId,
            position,
            state: 'UNPUBLISHED',
          }),
        ),
      );
      return { batch, itemIds: items.map((i) => i.id), pickedIds };
    });

    if (result.itemIds.length) {
      await this.queue.addBulk(
        result.itemIds.map((itemId) => ({
          name: 'process',
          data: { kind: 'process' as const, itemId },
          opts: { jobId: `fbp-process-${itemId}`, priority: BULK_PROCESS_PRIORITY },
        })),
      );
      await this.batchRepo.update(result.batch.id, { status: 'running' });
    } else if (result.batch.nextBatchId) {
      // Nothing to pick for this target: go straight to the next one.
      await this.activateWaitingBatch(result.batch.nextBatchId);
    }
    const picked = new Set(result.pickedIds);
    return {
      batchId: result.batch.id,
      picked: result.itemIds.length,
      notPicked: studio ? ids.filter((id) => !picked.has(id)) : [],
      dryRun: dto.dryRun,
      waiting: false,
      message: result.itemIds.length
        ? `${result.itemIds.length} listing(s) queued`
        : 'No unpublished Fashion listings left to pick',
    };
  }

  // -------------------------------------------------------------------------
  // Worker: one listing through the pipeline
  // -------------------------------------------------------------------------

  async processItem(itemId: string): Promise<void> {
    const item = await this.itemRepo.findOneBy({ id: itemId });
    if (!item) return;
    const batch = await this.batchRepo.findOneByOrFail({ id: item.batchId });
    const finals = batch.dryRun ? DRY_RUN_FINAL : LIVE_FINAL;
    if (finals.includes(item.state) || item.state === 'PUBLISHING') return;

    try {
      const product = await this.productRepo.findOneBy({ id: item.catalogProductId });
      if (!product || product.vertical !== 'fashion')
        throw new Error('Fashion catalog product no longer exists');
      const pipeline = await this.pipelineRepo.findOneByOrFail({
        catalogProductId: product.id,
      });

      if (batch.mode === 'studio') {
        await this.processStudio(item, batch, product, pipeline);
        return;
      }

      // Always re-run: images are reused by content hash and the vision verdict
      // by fingerprint, so a listing a dry run already checked costs almost
      // nothing, and any edit since then is caught.
      let evaluation: Evaluation;
      {
        await this.setState(item, pipeline, 'IMAGES_PROCESSING');
        const images = await this.imagePipeline.process(
          product.id,
          product.imageUrls ?? [],
          pipeline.images,
        );
        pipeline.images = images.images;
        pipeline.ebayMasterUrls = images.masterUrls;
        await this.setState(item, pipeline, 'IMAGES_READY');
        await this.audit(product, null, 'fashion.batch.images', images.masterUrls.length ? 'success' : 'failed', undefined, {
          batchId: batch.id,
          processed: images.images.length,
          usable: images.masterUrls.length,
          reused: images.images.filter((i) => i.reused).length,
          lowQuality: images.images.filter((i) => i.flags.includes('low_quality')).length,
          failed: images.images.filter((i) => i.error).map((i) => ({ index: i.index, error: i.error })),
        });

        await this.setState(item, pipeline, 'COMPLIANCE_CHECK');
        const config = await this.config(product.organizationId!);
        evaluation = await this.evaluate(product, pipeline, config);
        this.storeEvaluation(pipeline, evaluation);

        // Dry runs report fixes without touching the catalog.
        if (!batch.dryRun && evaluation.decision !== 'BLOCKED')
          await this.applyFixesToProduct(product, evaluation, batch.id, null);

        // Publish-readiness: the same listing-builder checks the live publish
        // runs (condition, measurement units, store policies). Without them READY
        // only meant "photos and text passed" and overstated what could publish.
        if (evaluation.decision === 'PASS' || evaluation.decision === 'AUTO_FIXED') {
          const buildIssues = await this.buildPreflight(product, batch);
          if (buildIssues.length) {
            evaluation.issues = [...evaluation.issues, ...buildIssues];
            evaluation.decision = decide(evaluation.issues);
            evaluation.risk = riskScore(evaluation.issues);
            this.storeEvaluation(pipeline, evaluation);
          }
        }
        await this.audit(product, null, 'fashion.batch.compliance', evaluation.decision.toLowerCase(), undefined, {
          batchId: batch.id,
          dryRun: batch.dryRun,
          riskScore: evaluation.risk,
          issues: evaluation.issues,
          fixes: evaluation.fixes,
          visionModel: evaluation.vision?.model ?? null,
        });
      }

      const decision = evaluation.decision;
      const next: FashionPipelineState =
        decision === 'BLOCKED' ? 'BLOCKED' : decision === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'READY';

      if (batch.dryRun || next !== 'READY') {
        await this.finish(item, pipeline, next, null);
        return;
      }
      await this.setState(item, pipeline, 'READY');
      await this.publish(item, pipeline, batch, product);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Batch item ${itemId} failed: ${message}`);
      const pipeline = await this.pipelineRepo.findOneBy({ catalogProductId: item.catalogProductId });
      if (pipeline) {
        await this.finish(item, pipeline, 'FAILED', message.slice(0, 2000));
        const product = await this.productRepo.findOneBy({ id: item.catalogProductId });
        if (product) await this.audit(product, null, 'fashion.batch.failed', 'failed', undefined, { batchId: item.batchId, message });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Publish Studio worker: images → Claude check + enrichment → gate → publish
  // -------------------------------------------------------------------------

  private async processStudio(
    item: FashionPublishBatchItem,
    batch: FashionPublishBatch,
    product: CatalogProduct,
    pipeline: FashionListingPipeline,
  ) {
    // 1. Already live on this store? Asked of eBay, not of Omni's records:
    // not there → create, there → update (unless the run leaves live ones alone).
    const account = await this.fashion.account(batch.ebayAccountId!, batch.organizationId);
    const storeId = account.primaryStoreId;
    const live = await this.liveUpdate.find(product, batch, storeId);
    const wantsUpdate =
      batch.onExisting === 'update' || (batch.updateLiveProductIds ?? []).includes(product.id);
    const updating = !!live.listing && wantsUpdate;
    const picked = studioPolicies(batch);
    const fields = updateFieldsFor(batch.updateFields, picked);
    item.action = null;
    item.changes = null;
    if (live.listing && !wantsUpdate) {
      pipeline.issues = [{ code: 'ALREADY_LIVE', severity: 'info', message: `Already live on this store${live.listing.listingId ? ` (listing ${live.listing.listingId})` : ''}; this run leaves live listings alone` }];
      await this.finish(item, pipeline, 'SKIPPED', null);
      return;
    }
    if (live.conflict || live.checkError) {
      pipeline.issues = [
        live.conflict
          ? { code: 'LIVE_NOT_LINKED', severity: 'review', message: live.conflict }
          : { code: 'LIVE_CHECK_FAILED', severity: 'review', message: `Could not check eBay for an existing listing: ${live.checkError}` },
      ];
      pipeline.complianceResult = 'NEEDS_REVIEW';
      await this.finish(item, pipeline, 'NEEDS_REVIEW', null);
      return;
    }
    item.action = updating ? 'update' : 'create';

    // 2. Photos into S3 (reused by content hash).
    await this.setState(item, pipeline, 'IMAGES_PROCESSING');
    let images = await this.imagePipeline.process(product.id, product.imageUrls ?? [], pipeline.images);
    pipeline.images = images.images;
    pipeline.ebayMasterUrls = images.masterUrls;
    await this.setState(item, pipeline, 'IMAGES_READY');

    const usable = pipeline.images.filter((i) => !i.excluded && !i.error);
    if (batch.skipAi) {
      await this.checkWithoutAi(item, batch, product, pipeline, live, { storeId, updating, fields, picked, usable });
      return;
    }

    // 3. Claude check + enrichment (stored once per canonical state).
    await this.setState(item, pipeline, 'ENRICHING');
    let result: Awaited<ReturnType<FashionEnrichmentService['enrich']>>;
    try {
      result = await this.enrichment.enrich({
        product,
        images: usable,
        marketplaceId: batch.marketplaceId!,
        batchId: batch.id,
        userId: batch.requestedByUserId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof AnthropicBillingError) {
        pipeline.issues = [{ code: 'AI_BILLING', severity: 'review', message }];
        await this.finish(item, pipeline, 'PAUSED', message);
        return;
      }
      pipeline.issues = [{ code: usable.length ? 'AI_CHECK_FAILED' : 'NO_USABLE_IMAGES', severity: 'review', message: usable.length ? `AI check failed: ${message}` : 'No photo is usable for eBay (at least one is required)' }];
      pipeline.complianceResult = 'NEEDS_REVIEW';
      await this.finish(item, pipeline, 'NEEDS_REVIEW', null);
      return;
    }
    pipeline.enrichmentId = result.enrichment.id;
    const { output, aspects } = result;

    // 4. Candidate listing = canonical + enrichment. Dry runs work on a copy.
    const patch = buildEnrichmentPatch(product, output, aspects, pipeline.images);
    const candidate: CatalogProduct = batch.dryRun
      ? this.productRepo.create({
          ...product,
          verticalAttributes: { ...(product.verticalAttributes ?? {}) },
          imageUrls: [...(product.imageUrls ?? [])],
        })
      : product;
    applyPatchToProduct(candidate, patch);
    if (patch.leadPhotoUrl) {
      images = await this.imagePipeline.process(product.id, candidate.imageUrls ?? [], pipeline.images);
      pipeline.images = images.images;
      pipeline.ebayMasterUrls = images.masterUrls;
    }

    // Fingerprint of the written state: photos before the AI drops (those are
    // recomputed from the stored result every run).
    const fingerprintImages = pipeline.images.filter((i) => !i.excluded && !i.error);

    // 5. AI photo decisions, then the rule checks on the candidate. The
    // exclusion code is prefixed so evaluate() does not reset it.
    const photo = studioImageDecisions(output, pipeline.images);
    pipeline.images = pipeline.images.map((i) => {
      const drop = photo.drops.get(i.index);
      return drop && !i.excluded ? { ...i, excluded: { code: `AI_${drop.code}`, reason: drop.reason } } : i;
    });
    await this.setState(item, pipeline, 'COMPLIANCE_CHECK');
    const config = await this.config(product.organizationId!);
    pipeline.visionResult = null;
    pipeline.visionFingerprint = null;
    const evaluation = await this.evaluate(candidate, pipeline, config, { skipVision: true });
    // Claude's own notes (photo and model issues) drop out once a person fixed
    // or accepted their code; the checks worked out from the listing data
    // (patch issues) stay until the data is right.
    const studioIssues = [
      ...withoutResolved(
        [...photo.issues, ...studioModelIssues(output, candidate, pipeline.images)],
        output.resolvedCodes,
        { keepDataChecked: false },
      ),
      ...withoutResolved(patch.issues, output.resolvedCodes),
    ];
    // The rule checks (brand/title text rules and the like) honour a person's
    // fix or "Mark as checked" too; before 2026-11-30 they ignored it, so e.g.
    // BRAND_COLLAB_CHECK came back on every re-check. Block issues and
    // data-checked codes stay (withoutResolved).
    evaluation.issues = [
      ...withoutResolved(evaluation.issues, output.resolvedCodes),
      ...studioIssues,
    ];
    evaluation.issues = [
      ...evaluation.issues,
      ...withoutResolved(studioGateIssues(output, candidate, evaluation.issues), output.resolvedCodes),
    ];
    // An update keeps the live value of every part it does not send, so e.g. a
    // missing catalogue price does not stop a text update.
    if (updating) evaluation.issues = dropUnsentIssues(evaluation.issues, fields, picked);
    if (live.note)
      evaluation.issues = [...evaluation.issues, { code: 'LIVE_CHECK_PARTIAL', severity: 'info', message: live.note }];
    evaluation.decision = decide(evaluation.issues);
    evaluation.risk = riskScore(evaluation.issues);
    this.storeEvaluation(pipeline, evaluation);

    // 6. Live runs write the enrichment to the canonical (unless blocked).
    if (!batch.dryRun && evaluation.decision !== 'BLOCKED') {
      await this.applyFixesToProduct(candidate, evaluation, batch.id, batch.requestedByUserId);
      if (patch.appliedFields.length) {
        await this.audit(product, batch.requestedByUserId, 'fashion.studio.enrichment.applied', 'success', patch.before, {
          enrichmentId: result.enrichment.id,
          appliedFields: patch.appliedFields,
          title: candidate.title,
          brand: candidate.brand,
        });
      }
      await this.enrichment.markApplied(result.enrichment, patch, this.enrichment.fingerprint(candidate, fingerprintImages));
    }

    // 7. Store readiness (same builder the live publish runs). With the AI
    // fixer on it also runs for rows that need a fix, so the fixer sees every
    // issue at once (e.g. the measurement unit) instead of one per round.
    if (
      evaluation.decision === 'PASS' ||
      evaluation.decision === 'AUTO_FIXED' ||
      (batch.aiFix && evaluation.decision === 'NEEDS_REVIEW')
    ) {
      const preflight = await this.buildPreflight(candidate, batch);
      const buildIssues = updating ? dropUnsentIssues(preflight, fields, picked) : preflight;
      if (buildIssues.length) {
        evaluation.issues = [...evaluation.issues, ...buildIssues];
        evaluation.decision = decide(evaluation.issues);
        evaluation.risk = riskScore(evaluation.issues);
        this.storeEvaluation(pipeline, evaluation);
      }
    }

    // 7b. AI fixer (since 2026-12-01): Claude answers the open issues. A live
    // run writes the high-confidence answers and re-checks the row in an
    // automatic follow-up run; the rest become one-click fixes in the report.
    if (batch.aiFix && evaluation.decision === 'NEEDS_REVIEW')
      await this.runAiFixer(item, batch, candidate, pipeline, result, evaluation, usable, fingerprintImages);
    await this.audit(product, null, 'fashion.studio.check', evaluation.decision.toLowerCase(), undefined, {
      batchId: batch.id,
      dryRun: batch.dryRun,
      enrichmentId: result.enrichment.id,
      enrichmentReused: result.reused,
      riskScore: evaluation.risk,
      issues: evaluation.issues.map((i) => ({ code: i.code, severity: i.severity })),
    });

    const next: FashionPipelineState =
      evaluation.decision === 'BLOCKED' ? 'BLOCKED' : evaluation.decision === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'READY';
    if (next !== 'READY') {
      await this.finish(item, pipeline, next, null);
      return;
    }

    await this.sendToStore(item, batch, product, candidate, pipeline, live, { storeId, fields, aiFields: patch.appliedFields });
  }

  /**
   * Studio run that skips the AI check: the same photo, text-rule, readiness
   * and eBay checks, but no Claude call and no AI changes to the listing. An
   * earlier "do not list" verdict on the same photos and data still blocks.
   */
  private async checkWithoutAi(
    item: FashionPublishBatchItem,
    batch: FashionPublishBatch,
    product: CatalogProduct,
    pipeline: FashionListingPipeline,
    live: LiveLookup,
    ctx: { storeId: string; updating: boolean; fields: LiveUpdateField[]; picked: StudioPolicyOverrides; usable: PipelineImage[] },
  ) {
    const { updating, fields, picked } = ctx;
    await this.setState(item, pipeline, 'COMPLIANCE_CHECK');
    const candidate: CatalogProduct = batch.dryRun
      ? this.productRepo.create({
          ...product,
          verticalAttributes: { ...(product.verticalAttributes ?? {}) },
          imageUrls: [...(product.imageUrls ?? [])],
        })
      : product;
    pipeline.visionResult = null;
    pipeline.visionFingerprint = null;
    const stored = await this.enrichment.storedFor(product, ctx.usable, pipeline.enrichmentId);
    const evaluation = await this.evaluate(candidate, pipeline, await this.config(product.organizationId!), { skipVision: true });
    evaluation.issues = [
      ...withoutResolved(evaluation.issues, stored.resolvedCodes),
      ...(stored.current ? storedAiBlocks(stored.current, candidate, pipeline.images) : []),
      { code: 'AI_SKIPPED', severity: 'info', message: 'The AI check was skipped for this run. Nothing looked at the photos, and the listing text was not improved.' } as StudioIssue,
    ];
    if (updating) evaluation.issues = dropUnsentIssues(evaluation.issues, fields, picked);
    if (live.note)
      evaluation.issues = [...evaluation.issues, { code: 'LIVE_CHECK_PARTIAL', severity: 'info', message: live.note }];
    const settle = () => {
      evaluation.decision = decide(evaluation.issues);
      evaluation.risk = riskScore(evaluation.issues);
      this.storeEvaluation(pipeline, evaluation);
    };
    settle();
    if (!batch.dryRun && evaluation.decision !== 'BLOCKED')
      await this.applyFixesToProduct(candidate, evaluation, batch.id, batch.requestedByUserId);
    if (evaluation.decision === 'PASS' || evaluation.decision === 'AUTO_FIXED') {
      const preflight = await this.buildPreflight(candidate, batch);
      const buildIssues = updating ? dropUnsentIssues(preflight, fields, picked) : preflight;
      if (buildIssues.length) {
        evaluation.issues = [...evaluation.issues, ...buildIssues];
        settle();
      }
    }
    await this.audit(product, batch.requestedByUserId, 'fashion.studio.check', evaluation.decision.toLowerCase(), undefined, {
      batchId: batch.id,
      dryRun: batch.dryRun,
      aiSkipped: true,
      riskScore: evaluation.risk,
      issues: evaluation.issues.map((i) => ({ code: i.code, severity: i.severity })),
    });
    if (evaluation.decision === 'BLOCKED' || evaluation.decision === 'NEEDS_REVIEW') {
      await this.finish(item, pipeline, evaluation.decision, null);
      return;
    }
    await this.sendToStore(item, batch, product, candidate, pipeline, live, { storeId: ctx.storeId, fields, aiFields: [] });
  }

  /** Step 8: update the live listing, or publish a new one, with no further approval. */
  private async sendToStore(
    item: FashionPublishBatchItem,
    batch: FashionPublishBatch,
    product: CatalogProduct,
    candidate: CatalogProduct,
    pipeline: FashionListingPipeline,
    live: LiveLookup,
    opts: { storeId: string; fields: LiveUpdateField[]; aiFields: string[] },
  ) {
    // Store overrides win over the canonical on this store: say so when the
    // enriched title or description will not reach the listing.
    const [override]: Array<{ title: string | null; description: string | null }> =
      await this.db.query(
        `SELECT title_override AS "title", description_override AS "description"
           FROM listing_store_overrides
          WHERE catalog_product_id = $1 AND ebay_account_id = $2 AND marketplace_id = $3
          LIMIT 1`,
        [product.id, batch.ebayAccountId, batch.marketplaceId],
      );
    if (override?.title || override?.description) {
      pipeline.issues = [
        ...pipeline.issues,
        { code: 'STORE_OVERRIDE_TEXT', severity: 'info', message: `This store has its own ${[override.title ? 'title' : null, override.description ? 'description' : null].filter(Boolean).join(' and ')} for this listing; the ${batch.skipAi ? 'catalogue' : 'enriched'} text stays on the catalogue only` } as StudioIssue,
      ];
    }
    if (live.listing) {
      await this.updateLiveListing(item, batch, product, candidate, pipeline, live.listing, opts);
      return;
    }
    if (batch.dryRun) {
      await this.finish(item, pipeline, 'READY', null);
      return;
    }
    if (live.endedTradingChannelId) {
      await this.liveUpdate.releaseEndedTradingChannel(live.endedTradingChannelId);
      await this.audit(product, batch.requestedByUserId, 'fashion.studio.ended_listing_released', 'success', undefined, {
        batchId: batch.id,
        channelId: live.endedTradingChannelId,
      });
    }
    // A new attempt key, so a row published before gets a new job (revise).
    if (pipeline.listingJobId) {
      pipeline.publishAttempt += 1;
      pipeline.listingJobId = null;
    }
    await this.setState(item, pipeline, 'READY');
    await this.publish(item, pipeline, batch, candidate);
  }

  /**
   * Studio: lay the chosen parts over the live listing. The row stays READY
   * while it is sent, so a restart simply sends the same update again.
   */
  private async updateLiveListing(
    item: FashionPublishBatchItem,
    batch: FashionPublishBatch,
    product: CatalogProduct,
    candidate: CatalogProduct,
    pipeline: FashionListingPipeline,
    listing: LiveListing,
    opts: { storeId: string; fields: LiveUpdateField[]; aiFields: string[] },
  ) {
    const note = (code: string, message: string) =>
      ({ code, severity: 'info', message }) as StudioIssue;
    try {
      if (!batch.dryRun) {
        const reviewer = await this.ensureApproval(pipeline, batch, product);
        pipeline.approvedByUserId = reviewer.id;
        pipeline.ebayAccountId = batch.ebayAccountId;
        pipeline.marketplaceId = batch.marketplaceId;
      }
      const done = await this.liveUpdate.update({
        product,
        candidate,
        batch,
        storeId: opts.storeId,
        listing,
        fields: opts.fields,
        dryRun: batch.dryRun,
        // No rollback copy, no update.
        onSnapshot: async (snapshot) => {
          pipeline.liveSnapshot = snapshot;
          await this.pipelineRepo.save(pipeline);
        },
      });
      const labels = [...new Set(done.changes.map((c) => c.label))].join(', ');
      item.changes = done.changes;
      item.ebayItemId = done.listingId;
      pipeline.issues = [
        ...pipeline.issues,
        done.changes.length
          ? note(batch.dryRun ? 'WILL_UPDATE' : 'UPDATED', `${batch.dryRun ? 'Would update' : 'Updated'} listing ${done.listingId ?? ''}: ${labels}.`)
          : note('NO_CHANGES', `Listing ${done.listingId ?? ''} already matches the catalogue, so nothing ${batch.dryRun ? 'would be' : 'was'} sent.`),
        ...done.notes.map((message) => note('LIVE_UPDATE_NOTE', message)),
      ];
      if (batch.dryRun) {
        if (opts.aiFields.length)
          pipeline.issues = [...pipeline.issues, note('LIVE_UPDATE_NOTE', `A live run would also apply the AI's changes to: ${opts.aiFields.join(', ')}.`)];
        await this.finish(item, pipeline, 'READY', null);
        return;
      }
      pipeline.ebayItemId = done.listingId;
      pipeline.ebayOfferId = listing.api === 'inventory' ? (listing.offer.offerId ?? null) : null;
      pipeline.publishedAt = new Date();
      await this.finish(item, pipeline, 'PUBLISHED', null);
      await this.audit(product, batch.requestedByUserId, 'fashion.studio.update', 'success', done.snapshot, {
        batchId: batch.id,
        api: done.api,
        listingId: done.listingId,
        fields: opts.fields,
        changes: done.changes,
        notes: done.notes,
      });
    } catch (error) {
      const message =
        error instanceof LiveUpdateHold
          ? error.message
          : formatEbayApiError(error, error instanceof Error ? error.message : String(error));
      if (error instanceof LiveUpdateHold) {
        pipeline.issues = [...pipeline.issues, { code: error.code, severity: 'review', message } as StudioIssue];
        pipeline.complianceResult = 'NEEDS_REVIEW';
        await this.finish(item, pipeline, 'NEEDS_REVIEW', null);
      } else {
        await this.finish(item, pipeline, 'FAILED', `Update of listing ${listing.listingId ?? ''} failed: ${message}`.slice(0, 2000));
      }
      await this.audit(product, batch.requestedByUserId, 'fashion.studio.update', 'failed', undefined, {
        batchId: batch.id,
        listingId: listing.listingId,
        dryRun: batch.dryRun,
        message,
      });
    }
  }

  /** The approval that publishing and updating both need (human or AI). */
  private async ensureApproval(
    pipeline: FashionListingPipeline,
    batch: FashionPublishBatch,
    product: CatalogProduct,
  ): Promise<User> {
    const reviewer = await this.userRepo.findOneByOrFail({ id: batch.confirmedByUserId! });
    // Record the reviewer's batch confirmation as this listing's approval.
    // Publish Studio records an AI approval instead (operator decision
    // 2026-11-29): the Claude check passed the gate, no human inspected it.
    const review = await this.fashion.getReview(reviewer, product.id, batch.organizationId);
    if (review.status !== 'approved' || !review.authenticityConfirmed) {
      await this.fashion.review(
        reviewer,
        product.id,
        {
          decision: 'approved',
          authenticityConfirmed: true,
          notes:
            batch.mode === 'studio' && batch.skipAi
              ? `Publish Studio run ${batch.id} without the AI check: the person who started it confirmed authenticity (rule checks ${pipeline.complianceResult}, risk ${pipeline.riskScore}). No AI photo check in this run.`
              : batch.mode === 'studio'
              ? `[ai_auto_approved] Publish Studio run ${batch.id}: Claude check and enrichment ${pipeline.enrichmentId ?? 'n/a'} passed the auto-publish gate (compliance ${pipeline.complianceResult}, risk ${pipeline.riskScore}). Remote AI photo check only, no physical inspection. Run started by this user.`
              : `Approved via Fashion batch ${batch.id}: compliance ${pipeline.complianceResult} (risk ${pipeline.riskScore}); reviewer confirmed authenticity for passing listings.`,
        },
        batch.organizationId,
      );
      if (batch.mode === 'studio' && !batch.skipAi)
        await this.db
          .getRepository(FashionReview)
          .update({ catalogProductId: product.id, organizationId: batch.organizationId }, { approvalSource: 'ai_auto' });
    }
    return reviewer;
  }

  private async publish(
    item: FashionPublishBatchItem,
    pipeline: FashionListingPipeline,
    batch: FashionPublishBatch,
    product: CatalogProduct,
  ) {
    const reviewer = await this.ensureApproval(pipeline, batch, product);
    pipeline.approvedByUserId = reviewer.id;
    pipeline.ebayAccountId = batch.ebayAccountId;
    pipeline.marketplaceId = batch.marketplaceId;
    await this.setState(item, pipeline, 'PUBLISHING');

    const { job } = await this.listings.createPublishJob({
      organizationId: batch.organizationId,
      requestedByUserId: reviewer.id,
      catalogProductId: product.id,
      targets: [{ ebayAccountId: batch.ebayAccountId!, marketplaceId: batch.marketplaceId!, ...studioPolicies(batch) }],
      // Same listing + store + attempt → same job: re-running never double-lists.
      idempotencyKey: `fbp:${product.id}:${batch.ebayAccountId}:${batch.marketplaceId}:${pipeline.publishAttempt}`,
    });
    pipeline.listingJobId = job.id;
    await this.pipelineRepo.save(pipeline);
    await this.audit(product, reviewer.id, 'fashion.batch.publish.queued', 'processing', undefined, {
      batchId: batch.id,
      listingJobId: job.id,
      ebayAccountId: batch.ebayAccountId,
      marketplaceId: batch.marketplaceId,
      masterImages: pipeline.ebayMasterUrls.length,
    });
    await this.queue.add(
      'sync',
      { kind: 'sync', itemId: item.id, attempt: 1 },
      { delay: SYNC_DELAY_MS, jobId: `fbp-sync-${item.id}-${pipeline.publishAttempt}-1` },
    );
  }

  /** Follow the eBay publish job until it lands, then record the outcome. */
  async syncItem(itemId: string, attempt: number): Promise<void> {
    const item = await this.itemRepo.findOneBy({ id: itemId });
    if (!item || item.state !== 'PUBLISHING') return;
    const done = await this.syncPublishing(item);
    if (done) return;
    if (attempt >= SYNC_MAX_ATTEMPTS) {
      const pipeline = await this.pipelineRepo.findOneByOrFail({ catalogProductId: item.catalogProductId });
      await this.finish(item, pipeline, 'FAILED', 'Timed out waiting for the eBay publish job; check the job and retry');
      return;
    }
    const pipeline = await this.pipelineRepo.findOneByOrFail({ catalogProductId: item.catalogProductId });
    await this.queue.add(
      'sync',
      { kind: 'sync', itemId, attempt: attempt + 1 },
      { delay: SYNC_DELAY_MS, jobId: `fbp-sync-${itemId}-${pipeline.publishAttempt}-${attempt + 1}` },
    );
  }

  /** Returns true when the item reached a final state. */
  private async syncPublishing(item: FashionPublishBatchItem): Promise<boolean> {
    const pipeline = await this.pipelineRepo.findOneByOrFail({ catalogProductId: item.catalogProductId });
    if (!pipeline.listingJobId) return false;
    const target = await this.targetRepo.findOne({
      where: { listingJobId: pipeline.listingJobId, catalogProductId: item.catalogProductId },
      relations: ['ebayAccount'],
    });
    if (!target || target.status === 'pending' || target.status === 'processing') return false;
    const product = await this.productRepo.findOneByOrFail({ id: item.catalogProductId });
    const payload = (target.resultPayload ?? {}) as Record<string, unknown>;
    if (target.status === 'success' || target.status === 'skipped') {
      const listingId =
        (typeof payload.listingId === 'string' && payload.listingId) ||
        (typeof payload.duplicateExistingListingId === 'string' && payload.duplicateExistingListingId) ||
        product.ebayItemId;
      pipeline.ebayItemId = listingId || null;
      pipeline.ebayOfferId = typeof payload.offerId === 'string' ? payload.offerId : null;
      pipeline.publishedAt = new Date();
      const storeId = target.ebayAccount?.primaryStoreId;
      if (storeId && pipeline.ebayMasterUrls.length) {
        const hosted = await this.hostedImageRepo.find({
          where: { storeId, sourceUrl: In(pipeline.ebayMasterUrls) },
        });
        const bySource = new Map(hosted.map((h) => [h.sourceUrl, h.hostedUrl]));
        pipeline.ebayImageUrls = pipeline.ebayMasterUrls
          .map((u) => bySource.get(u))
          .filter((u): u is string => !!u);
      }
      item.ebayItemId = pipeline.ebayItemId;
      await this.finish(item, pipeline, 'PUBLISHED', null);
      await this.audit(product, pipeline.approvedByUserId, 'fashion.batch.publish.success', 'success', undefined, {
        batchId: item.batchId,
        ebayItemId: pipeline.ebayItemId,
        offerId: pipeline.ebayOfferId,
        ebayImageUrls: pipeline.ebayImageUrls,
        duplicate: target.status === 'skipped',
      });
      return true;
    }
    const err = (target.errorPayload ?? {}) as Record<string, unknown>;
    const errors = Array.isArray(err.errors) ? err.errors.filter((e) => typeof e === 'string') : [];
    const message =
      [typeof err.message === 'string' ? err.message : null, ...errors].filter(Boolean).join(' — ') ||
      `eBay publish ${target.status}`;
    await this.finish(item, pipeline, 'FAILED', message.slice(0, 2000));
    await this.audit(product, pipeline.approvedByUserId, 'fashion.batch.publish.failed', 'failed', undefined, {
      batchId: item.batchId,
      listingJobId: pipeline.listingJobId,
      message,
    });
    return true;
  }

  // -------------------------------------------------------------------------
  // Compliance evaluation
  // -------------------------------------------------------------------------

  private async evaluate(
    product: CatalogProduct,
    pipeline: FashionListingPipeline,
    config: FashionComplianceConfig,
    opts: { skipVision?: boolean } = {},
  ): Promise<Evaluation> {
    const text = checkListingText(listingSnapshot(product), config);
    const issues: ComplianceIssue[] = [...text.issues];
    const fixes: ComplianceFix[] = [...text.fixes];
    // Fresh copy so dropped-image decisions are recomputed every run.
    const images: PipelineImage[] = pipeline.images.map((i) => ({
      ...i,
      excluded:
        i.excluded && !['IMAGE_WATERMARK', 'IMAGE_OFF_PRODUCT', 'IMAGE_COLLAGE', 'IMAGE_TEXT_OVERLAY'].includes(i.excluded.code)
          ? i.excluded
          : null,
    }));

    for (const img of images) {
      if (img.error)
        issues.push({ code: 'IMAGE_FETCH_FAILED', severity: 'warn', field: 'images', source: 'image', imageIndex: img.index, message: `Photo ${img.index + 1} could not be processed: ${img.error}` });
      else if (img.excluded?.code === 'IMAGE_TOO_SMALL')
        issues.push({ code: 'IMAGE_TOO_SMALL', severity: 'warn', field: 'images', source: 'image', imageIndex: img.index, autoFixed: true, message: `${img.excluded.reason}; removed from the eBay photo set` });
      else if (img.flags.includes('low_quality'))
        issues.push({ code: 'IMAGE_LOW_RESOLUTION', severity: 'info', field: 'images', source: 'image', imageIndex: img.index, message: `Photo ${img.index + 1} is ${Math.max(img.width ?? 0, img.height ?? 0)}px on its longest side (under 1600px)` });
    }

    let vision: VisionVerdict | null = null;
    let fingerprint: string | null = null;
    const usable = images.filter((i) => !i.excluded && !i.error);
    if (usable.length && !opts.skipVision) {
      const input = {
        title: text.fixed.title,
        description: product.description,
        brand: text.declaredBrand,
        categoryName: product.categoryName,
        color: firstString(attr(product).color),
        textIssues: text.issues,
        images: usable,
      };
      fingerprint = this.vision.fingerprint(input);
      if (pipeline.visionFingerprint === fingerprint && pipeline.visionResult) {
        vision = pipeline.visionResult as unknown as VisionVerdict;
      } else {
        try {
          vision = await this.vision.check(input);
        } catch (error) {
          issues.push({
            code: 'VISION_CHECK_UNAVAILABLE',
            severity: 'review',
            field: 'images',
            source: 'vision',
            message: `Image check could not run (${error instanceof Error ? error.message : error}); review the photos manually`,
          });
          fingerprint = null;
        }
      }
    } else if (opts.skipVision && pipeline.visionResult) {
      vision = pipeline.visionResult as unknown as VisionVerdict;
      fingerprint = pipeline.visionFingerprint;
    }

    if (vision) {
      const v = visionIssues(vision, images);
      issues.push(...v.issues);
      for (const [index, reason] of v.dropIndexes) {
        const img = images.find((i) => i.index === index);
        if (img) img.excluded = reason;
      }
      if (v.dropIndexes.size)
        fixes.push({
          field: 'images',
          before: usable.map((i) => i.index),
          after: images.filter((i) => !i.excluded && !i.error).map((i) => i.index),
          reason: [...v.dropIndexes.values()].map((d) => d.reason).join('; '),
        });
    }

    const masterUrls = ebayMasterUrls(images);
    if (!masterUrls.length)
      issues.push({ code: 'NO_USABLE_IMAGES', severity: 'review', field: 'images', source: 'image', message: 'No photo is usable for eBay (at least one is required)' });

    const decision = decide(issues);
    let suggestion: AiSuggestion | null = null;
    if (decision === 'NEEDS_REVIEW' && vision?.suggestedFix) {
      const s = vision.suggestedFix;
      const after = {
        title: s.title ?? text.fixed.title,
        description: s.description ?? product.description,
        brand: s.brand ?? text.fixed.brandSpecific ?? product.brand,
      };
      const before = { title: text.fixed.title, description: product.description, brand: text.fixed.brandSpecific ?? product.brand };
      if (JSON.stringify(after) !== JSON.stringify(before))
        suggestion = { before, after, rationale: s.rationale, model: vision.model ?? null, status: 'pending', createdAt: new Date().toISOString() };
    }

    return {
      decision,
      risk: riskScore(issues),
      issues,
      fixes,
      fixed: text.fixed,
      images,
      masterUrls,
      suggestion,
      vision,
      fingerprint,
    };
  }

  private storeEvaluation(pipeline: FashionListingPipeline, e: Evaluation) {
    pipeline.complianceResult = e.decision;
    pipeline.riskScore = e.risk;
    pipeline.issues = e.issues;
    pipeline.fixes = e.fixes;
    pipeline.images = e.images;
    pipeline.ebayMasterUrls = e.masterUrls;
    // Keep an applied/edited suggestion on record; replace pending ones.
    if (!pipeline.suggestion || pipeline.suggestion.status === 'pending' || e.suggestion)
      pipeline.suggestion = e.suggestion ?? (pipeline.suggestion?.status === 'pending' ? null : pipeline.suggestion);
    pipeline.visionResult = (e.vision as unknown as Record<string, unknown>) ?? null;
    pipeline.visionFingerprint = e.fingerprint;
    pipeline.checkedAt = new Date();
  }

  /**
   * Run the listing builder read-only for one listing and return its blocking
   * errors as review issues. Never writes to eBay (readOnly skips merchant
   * location creation).
   */
  private async buildPreflight(product: CatalogProduct, batch: FashionPublishBatch): Promise<ComplianceIssue[]> {
    if (!batch.ebayAccountId || !batch.marketplaceId)
      return [{ code: 'BUILD_NOT_CHECKED', severity: 'review', message: 'No eBay store selected, so publish readiness was not checked' }];
    try {
      const account = await this.fashion.account(batch.ebayAccountId, batch.organizationId);
      const built = await this.builder.build({
        catalogProductId: product.id,
        ebayAccountId: batch.ebayAccountId,
        marketplaceId: batch.marketplaceId,
        listingRecordId: product.id,
        storeId: account.primaryStoreId,
        vertical: 'fashion',
        readOnly: true,
        policyOverrides: { ...studioPolicies(batch) },
      });
      return preflightIssuesFromErrors(built.blockingErrors);
    } catch (error) {
      return [{
        code: 'BUILD_CHECK_FAILED',
        severity: 'review',
        message: `Publish readiness could not be checked: ${error instanceof Error ? error.message : String(error)}`,
      }];
    }
  }

  /** Persist safe auto-fixes + the eBay master set onto the catalog product. */
  private async applyFixesToProduct(
    product: CatalogProduct,
    e: Evaluation,
    batchId: string | null,
    userId: string | null,
  ) {
    const before = { title: product.title, brand: product.brand, brandSpecific: listingSnapshot(product).brandSpecific };
    const attrs = { ...attr(product) };
    let changed = false;
    if (e.fixed.title && e.fixed.title !== product.title) {
      product.title = e.fixed.title;
      changed = true;
    }
    if (e.fixes.some((f) => f.field === 'brand') && e.fixed.brandSpecific) {
      attrs.brand = e.fixed.brandSpecific;
      if (!product.brand) product.brand = e.fixed.brandSpecific;
      changed = true;
    }
    // Flat string arrays only: the Fashion attribute validator rejects object-typed values.
    Object.assign(attrs, ebayMasterAttributes(e.masterUrls, product.imageUrls ?? []));
    product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
    await this.productRepo.save(product);
    if (changed)
      await this.audit(product, userId, 'fashion.batch.autofix', 'success', before, {
        title: product.title,
        brand: product.brand,
        brandSpecific: attrs.brand ?? null,
        fixes: e.fixes,
      });
  }

  // -------------------------------------------------------------------------
  // State helpers
  // -------------------------------------------------------------------------

  private async setState(item: FashionPublishBatchItem, pipeline: FashionListingPipeline, state: FashionPipelineState) {
    item.state = state;
    pipeline.state = state;
    item.complianceResult = pipeline.complianceResult;
    item.riskScore = pipeline.riskScore;
    item.issueCodes = [...new Set((pipeline.issues ?? []).filter((i) => i.severity !== 'info').map((i) => i.code))];
    await this.pipelineRepo.save(pipeline);
    await this.itemRepo.save(item);
  }

  private async finish(item: FashionPublishBatchItem, pipeline: FashionListingPipeline, state: FashionPipelineState, error: string | null) {
    pipeline.activeBatchId = null;
    pipeline.lastError = error;
    item.error = error;
    item.finishedAt = new Date();
    await this.setState(item, pipeline, state);
    await this.refreshBatchStatus(item.batchId);
  }

  private async refreshBatchStatus(batchId: string) {
    const open = await this.itemRepo
      .createQueryBuilder('i')
      .where('i.batch_id = :batchId', { batchId })
      .andWhere('i.finished_at IS NULL')
      .getCount();
    if (open) return;
    const done = await this.batchRepo.update(
      { id: batchId, status: In(['queued', 'running']) },
      { status: 'completed', completedAt: new Date() },
    );
    if (!done.affected) return;
    const batch = await this.batchRepo.findOneBy({ id: batchId });
    // Rows the AI fixer changed are re-checked (and, on a live run, published)
    // by a follow-up run slotted in before the next store of the run.
    const followUp = batch ? await this.createAiFixFollowUp(batch).catch((error) => {
      this.logger.error(`Publish Studio: AI-fix follow-up for run ${batch.id} failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }) : null;
    const next = followUp ?? batch?.nextBatchId;
    if (batch && next)
      await this.activateWaitingBatch(next).catch((error) =>
        this.logger.error(
          `Publish Studio: could not start the next store of run ${batch.runGroupId ?? batch.id}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  /**
   * AI fixer for one row (step 7b of processStudio). Claude answers each open
   * issue; the code checks every answer (fashion-ai-fix.rules). On a live run
   * the high-confidence answers are written exactly like a person's fix in the
   * report (same writer, `_studioFixedFields`, `resolvedCodes`, audit) and the
   * row is marked `ai_fixed` for the follow-up re-check. Check-only runs and
   * lower-confidence answers only become one-click fixes. Person-only codes
   * (authenticity and the like) are never written or accepted.
   */
  private async runAiFixer(
    item: FashionPublishBatchItem,
    batch: FashionPublishBatch,
    candidate: CatalogProduct,
    pipeline: FashionListingPipeline,
    result: Awaited<ReturnType<FashionEnrichmentService['enrich']>>,
    evaluation: Evaluation,
    photos: PipelineImage[],
    fingerprintImages: PipelineImage[],
  ) {
    const asked = issuesForFixer(evaluation.issues as StudioIssue[]);
    if (!asked.length) return;
    let proposal: Awaited<ReturnType<FashionAiFixService['propose']>>;
    try {
      proposal = await this.aiFixer.propose({
        product: candidate,
        photos,
        aspects: result.aspects,
        output: result.output,
        issues: asked,
        marketplaceId: batch.marketplaceId!,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`AI fixer failed for ${candidate.sku ?? candidate.id}: ${message}`);
      evaluation.issues = [...evaluation.issues, { code: 'AI_FIX_FAILED', severity: 'info', message: `The AI fixer could not answer this row: ${message}` }];
      this.storeEvaluation(pipeline, evaluation);
      return;
    }
    const live = !batch.dryRun;
    const writes: Array<{ code: string; field: string; value: string; before: unknown }> = [];
    const handled = new Map<string, boolean>(); // code -> every issue of it settled
    for (const d of proposal.decisions) {
      const issue = asked[d.issue];
      const personOnly = PERSON_ONLY_CODES.has(issue.code);
      const fixes = d.changes.map((c) => toRecommendedFix(c, candidate, pipeline.images));
      let applied = false;
      if (live && !personOnly && d.confidence === 'high' && d.action !== 'none') {
        applied = true;
        if (d.action === 'set') {
          const todo = d.changes.filter((c) => !writes.some((w) => w.field === c.field));
          // Try the whole answer on a copy first: all of its fields or none.
          const probe = this.productRepo.create({
            ...candidate,
            verticalAttributes: { ...(candidate.verticalAttributes ?? {}) },
            imageUrls: [...(candidate.imageUrls ?? [])],
          });
          try {
            for (const c of todo) writeStudioField(probe, pipeline.images, c.field, c.value);
          } catch (error) {
            applied = false;
            d.refused.push({ field: 'write', value: null, why: error instanceof Error ? error.message : String(error) });
          }
          if (applied)
            for (const c of todo)
              writes.push({ code: issue.code, field: c.field, value: c.value, before: writeStudioField(candidate, pipeline.images, c.field, c.value) });
        }
      }
      if (fixes.length) {
        issue.fixes = fixes;
        issue.fix = fixes[0];
      }
      issue.aiFix = { action: d.action, confidence: d.confidence, reason: d.reason, applied };
      if (applied) issue.autoFixed = true;
      handled.set(issue.code, (handled.get(issue.code) ?? true) && applied);
    }
    for (const issue of asked) if (!issue.aiFix) handled.set(issue.code, false);

    const settled = [...handled].filter(([, ok]) => ok).map(([code]) => code);
    if (live && settled.length) {
      if (writes.length) {
        markStudioFixedFields(candidate, writes.map((w) => w.field));
        await this.productRepo.save(candidate);
      }
      // Data-only fixes keep the stored AI result (no new call); fixes to the
      // photos or to what the item is get a fresh check in the follow-up.
      const applied = writes.some((w) => RECHECK_FIELDS.test(w.field))
        ? null
        : this.enrichment.fingerprint(candidate, fingerprintImages);
      for (const code of settled) await this.enrichment.markResolved(result.enrichment.id, code, applied);
      item.aiFixed = true;
      evaluation.issues = [
        ...evaluation.issues,
        {
          code: 'AI_FIXED',
          severity: 'info',
          message: `The AI fixed ${settled.length} issue(s) (${settled.join(', ')}); the listing is re-checked automatically${batch.aiFixRound >= MAX_AI_FIX_ROUNDS ? ' when you re-check it' : ' in a follow-up run'}`,
        },
      ];
    }
    // The row never publishes in this pass: changed data goes through the whole
    // check again (category aspects, store readiness) in the follow-up run.
    evaluation.risk = riskScore(evaluation.issues);
    this.storeEvaluation(pipeline, evaluation);
    await this.audit(candidate, batch.requestedByUserId, 'fashion.studio.ai_fix', item.aiFixed ? 'success' : 'skipped',
      Object.fromEntries(writes.map((w) => [w.field, w.before])), {
        batchId: batch.id,
        dryRun: batch.dryRun,
        settledCodes: settled,
        writes: writes.map((w) => ({ code: w.code, field: w.field, value: w.value })),
        decisions: proposal.decisions.map((d) => ({
          code: d.code, action: d.action, confidence: d.confidence, reason: d.reason,
          changes: d.changes, refused: d.refused,
        })),
        category: proposal.category ? { id: proposal.category.id, name: proposal.category.name } : null,
        citations: proposal.citations,
        usage: proposal.usage,
      });
  }

  /**
   * When a live AI-fix run completes, re-check the rows the fixer changed in a
   * follow-up run (same store, marketplace and policies), slotted in before
   * the next store of the run. At most MAX_AI_FIX_ROUNDS follow-ups per run.
   * Returns the follow-up's id, or null when none is needed.
   */
  private async createAiFixFollowUp(batch: FashionPublishBatch): Promise<string | null> {
    if (batch.mode !== 'studio' || !batch.aiFix || batch.dryRun || batch.aiFixRound >= MAX_AI_FIX_ROUNDS) return null;
    const rows = await this.itemRepo.find({ where: { batchId: batch.id, aiFixed: true }, order: { position: 'ASC' } });
    const ids = rows.map((r) => r.catalogProductId);
    if (!ids.length) return null;
    const followUp = await this.batchRepo.save(
      this.batchRepo.create({
        organizationId: batch.organizationId,
        requestedByUserId: batch.requestedByUserId,
        requestedSize: ids.length,
        dryRun: false,
        ebayAccountId: batch.ebayAccountId,
        marketplaceId: batch.marketplaceId,
        confirmedByUserId: batch.confirmedByUserId,
        status: 'waiting',
        mode: 'studio',
        updateLiveProductIds: (batch.updateLiveProductIds ?? []).filter((id) => ids.includes(id)),
        parentBatchId: batch.id,
        runGroupId: null,
        nextBatchId: batch.nextBatchId,
        policyOverrides: batch.policyOverrides ?? {},
        requestedProductIds: ids,
        aiFix: true,
        aiFixRound: batch.aiFixRound + 1,
        onExisting: batch.onExisting,
        updateFields: batch.updateFields ?? [],
      }),
    );
    this.logger.log(`Publish Studio: AI-fix follow-up ${followUp.id} re-checks ${ids.length} row(s) of run ${batch.id}`);
    return followUp.id;
  }

  /**
   * Studio multi-store: start a waiting target once the previous target has
   * completed. It takes the same listings, minus any that another run holds
   * by now. The stored Claude result is reused (same fingerprint), so a
   * second store costs no new AI call unless the listing changed.
   */
  async activateWaitingBatch(batchId: string): Promise<void> {
    const result = await this.db.transaction(async (manager) => {
      const repo = manager.getRepository(FashionPublishBatch);
      const batch = await repo.findOne({ where: { id: batchId }, lock: { mode: 'pessimistic_write' } });
      if (!batch || batch.status !== 'waiting') return null;
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `fashion-batch-publish:${batch.organizationId}`,
      ]);
      const ids = batch.requestedProductIds ?? [];
      const rows: Array<{ id: string }> = ids.length
        ? await manager.query(
            `SELECT p.id
               FROM catalog_products p
               LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = p.id
              WHERE p.organization_id = $1
                AND p.vertical = 'fashion'
                AND p.id = ANY($2::uuid[])
                AND p.manual_review = false
                AND COALESCE(p.vertical_validation_status, '') NOT IN ('deleted', 'quarantined', 'rejected')
                AND (f.catalog_product_id IS NULL OR f.active_batch_id IS NULL)
              ORDER BY array_position($2::uuid[], p.id)
              FOR UPDATE OF p SKIP LOCKED`,
            [batch.organizationId, ids],
          )
        : [];
      const pickedIds = rows.map((r) => r.id);
      if (!pickedIds.length) {
        batch.status = 'completed';
        batch.completedAt = new Date();
        await repo.save(batch);
        return { batch, itemIds: [] as string[] };
      }
      await manager.query(
        `INSERT INTO fashion_listing_pipeline (catalog_product_id, organization_id, state, active_batch_id, last_batch_id)
         SELECT unnest($1::uuid[]), $2, 'UNPUBLISHED', $3, $3
         ON CONFLICT (catalog_product_id) DO UPDATE
           SET active_batch_id = EXCLUDED.active_batch_id,
               last_batch_id = EXCLUDED.last_batch_id,
               updated_at = now()`,
        [pickedIds, batch.organizationId, batch.id],
      );
      const items = await manager.getRepository(FashionPublishBatchItem).save(
        pickedIds.map((catalogProductId, position) =>
          manager.getRepository(FashionPublishBatchItem).create({
            batchId: batch.id,
            organizationId: batch.organizationId,
            catalogProductId,
            position,
            state: 'UNPUBLISHED',
          }),
        ),
      );
      batch.status = 'queued';
      await repo.save(batch);
      return { batch, itemIds: items.map((i) => i.id) };
    });
    if (!result) return;
    if (result.itemIds.length) {
      await this.queue.addBulk(
        result.itemIds.map((itemId) => ({
          name: 'process',
          data: { kind: 'process' as const, itemId },
          opts: { jobId: `fbp-process-${itemId}`, priority: BULK_PROCESS_PRIORITY },
        })),
      );
      await this.batchRepo.update(result.batch.id, { status: 'running' });
    } else if (result.batch.nextBatchId) {
      await this.activateWaitingBatch(result.batch.nextBatchId);
    }
  }

  private readonly locationCache = new Map<string, { at: number; rows: EbayLocation[] }>();

  /** All merchant locations on one store's eBay account (Inventory API), cached 5 minutes. */
  private async storeLocations(storeId: string, fresh = false): Promise<EbayLocation[]> {
    const cached = this.locationCache.get(storeId);
    if (!fresh && cached && Date.now() - cached.at < 5 * 60_000) return cached.rows;
    const rows: EbayLocation[] = [];
    for (let offset = 0; offset < 200; offset += 50) {
      const { locations, total } = await this.inventoryApi.getLocations(storeId, 50, offset);
      rows.push(...locations);
      if (offset + locations.length >= total || locations.length < 50) break;
    }
    this.locationCache.set(storeId, { at: Date.now(), rows });
    return rows;
  }

  /** Active, dedicated Fashion seller accounts of the organisation. */
  private async fashionAccounts(organizationId: string) {
    const accounts = await this.db.getRepository(ConnectedEbayAccount).find({
      where: { organizationId, connectionStatus: 'active' },
      relations: ['primaryStore'],
    });
    return accounts.filter((a) => {
      if (!a.primaryStore) return false;
      const v = this.verticals.getStoreConfig(a.primaryStore).enabledVerticals;
      return v.length === 1 && v[0] === 'fashion';
    });
  }

  /**
   * Studio: where the items are. A location is a physical place, not a
   * property of the store, so the list is every enabled eBay merchant
   * location of every active Fashion store the user can see, one entry per
   * key. `accountIds` says which stores already have it on eBay; any other
   * store gets it copied there when a live run starts.
   */
  async studioLocations(user: User, organizationId?: string) {
    const { organizationId: org } = await this.organizations.resolveOrganizationId(user.id, organizationId);
    const accessible = await this.stores.getAccessibleStoreIds(user);
    const accounts = (await this.fashionAccounts(org)).filter((a) => accessible.has(a.primaryStoreId));
    const byKey = new Map<string, StudioLocation>();
    const errors: Array<{ storeName: string; message: string }> = [];
    await Promise.all(
      accounts.map(async (a) => {
        try {
          for (const l of await this.storeLocations(a.primaryStoreId)) {
            if (l.merchantLocationStatus !== 'ENABLED') continue;
            const row = byKey.get(l.merchantLocationKey) ?? {
              key: l.merchantLocationKey,
              // Many eBay locations have no name (e.g. US_75234): show the key.
              name: l.name?.trim() || l.merchantLocationKey,
              city: l.location?.address?.city ?? null,
              country: l.location?.address?.country ?? null,
              enabled: true,
              accountIds: [] as string[],
            };
            if (row.name === row.key && l.name?.trim()) row.name = l.name.trim();
            row.accountIds.push(a.id);
            byKey.set(l.merchantLocationKey, row);
          }
        } catch (error) {
          errors.push({
            storeName: a.primaryStore.storeName,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
    if (!byKey.size && errors.length)
      throw new BadGatewayException(`eBay locations could not be read: ${errors.map((e) => `${e.storeName}: ${e.message}`).join('; ')}`);
    return {
      locations: [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name)),
      errors,
    };
  }

  /**
   * Make sure `key` exists and is enabled on the store's eBay account. When
   * it is missing there, copy it (address, name, type) from another active
   * Fashion store that has it. Live runs only: a check-only run never
   * writes to eBay.
   */
  private async ensureStudioLocation(
    storeId: string,
    key: string,
    organizationId: string,
    write: boolean,
  ): Promise<void> {
    const read = async (id: string, fresh = false) => {
      try {
        return await this.storeLocations(id, fresh);
      } catch (error) {
        throw new BadRequestException(
          `Could not read eBay locations: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    const own = (await read(storeId)).find((l) => l.merchantLocationKey === key);
    if (own?.merchantLocationStatus === 'ENABLED') return;
    if (own)
      throw new BadRequestException(
        `Location "${key}" is disabled on this store's eBay account. Enable it on eBay, or choose another location.`,
      );
    let source: EbayLocation | undefined;
    for (const a of await this.fashionAccounts(organizationId)) {
      if (a.primaryStoreId === storeId) continue;
      const hit = (await read(a.primaryStoreId).catch(() => [] as EbayLocation[])).find(
        (l) => l.merchantLocationKey === key && l.merchantLocationStatus === 'ENABLED',
      );
      if (hit) { source = hit; break; }
    }
    if (!source)
      throw new BadRequestException(`Location "${key}" is not an enabled eBay location of any active Fashion store.`);
    if (!write) return; // check-only: it is copied when a live run starts
    try {
      await this.inventoryApi.createLocation(storeId, key, {
        location: { address: source.location.address },
        locationTypes: source.locationTypes?.length ? source.locationTypes : ['WAREHOUSE'],
        name: source.name?.trim() || key,
        merchantLocationStatus: 'ENABLED',
      });
    } catch (error) {
      throw new BadRequestException(
        `Could not add location "${key}" to this store's eBay account: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.logger.log(`Publish Studio: copied eBay location ${key} to store ${storeId}`);
    const check = (await read(storeId, true)).find((l) => l.merchantLocationKey === key);
    if (check?.merchantLocationStatus !== 'ENABLED')
      throw new BadRequestException(`Location "${key}" was added to eBay but is not enabled yet; try again in a minute.`);
  }

  /**
   * Studio: the chosen shipping/payment/return policy IDs must be eBay
   * business policies of this store on this marketplace (as synced into
   * ebay_business_policies). Empty values mean "store default".
   */
  private async validatePolicyOverrides(
    ebayAccountId: string,
    marketplaceId: string,
    overrides?: StudioPolicyOverrides,
    storeId?: string | null,
    ctx?: { organizationId: string; dryRun: boolean },
  ): Promise<StudioPolicyOverrides> {
    const wanted: Array<[Exclude<keyof StudioPolicyOverrides, 'merchantLocationKey'>, string]> = [
      ['fulfillmentPolicyId', 'fulfillment'],
      ['paymentPolicyId', 'payment'],
      ['returnPolicyId', 'return'],
    ];
    const clean: StudioPolicyOverrides = {};
    for (const [key] of wanted) {
      const v = overrides?.[key];
      if (typeof v === 'string' && v.trim()) clean[key] = v.trim();
    }
    const locationKey = overrides?.merchantLocationKey?.trim();
    if (locationKey) {
      // Where the items are: any enabled location of any Fashion store,
      // copied to this store's eBay account when it does not have it yet.
      if (!storeId || !ctx) throw new BadRequestException('Choose the store before its location');
      await this.ensureStudioLocation(storeId, locationKey, ctx.organizationId, !ctx.dryRun);
      clean.merchantLocationKey = locationKey;
    }
    const values = wanted.map(([key]) => clean[key]).filter((v): v is string => !!v);
    if (!values.length) return clean;
    const rows: Array<{ type: string; id: string }> = await this.db.query(
      `SELECT policy_type AS type, ebay_policy_id AS id FROM ebay_business_policies
        WHERE ebay_account_id = $1 AND marketplace_id = $2 AND ebay_policy_id = ANY($3::text[])`,
      [ebayAccountId, marketplaceId, values],
    );
    for (const [key, type] of wanted) {
      const id = clean[key];
      if (id && !rows.some((r) => r.type === type && r.id === id))
        throw new BadRequestException(
          `The chosen ${type === 'fulfillment' ? 'shipping' : type} policy is not one of this store's ${marketplaceId} policies. Sync the store's policies and choose again.`,
        );
    }
    return clean;
  }

  private async audit(
    product: CatalogProduct,
    userId: string | null,
    action: string,
    result: string,
    before?: Record<string, unknown>,
    after?: Record<string, unknown>,
  ) {
    try {
      await this.auditRepo.save(
        this.auditRepo.create({
          organizationId: product.organizationId!,
          catalogProductId: product.id,
          userId,
          action,
          result,
          beforeSnapshot: before ?? null,
          afterSnapshot: after ?? null,
        }),
      );
    } catch (error) {
      this.logger.warn(`Audit write failed for ${product.id}: ${error instanceof Error ? error.message : error}`);
    }
  }

  async config(organizationId: string): Promise<FashionComplianceConfig> {
    const row = await this.configRepo.findOneBy({ organizationId });
    return mergeComplianceConfig(row?.config as Partial<FashionComplianceConfig> | undefined);
  }

  // -------------------------------------------------------------------------
  // Read APIs
  // -------------------------------------------------------------------------

  private async org(user: User, organizationId?: string) {
    return (await this.organizations.resolveOrganizationId(user.id, organizationId)).organizationId;
  }

  async listBatches(user: User, organizationId?: string) {
    const org = await this.org(user, organizationId);
    // Publish Studio runs have their own page (/fashion/publish-studio).
    const batches = await this.batchRepo.find({
      where: { organizationId: org, mode: 'next_n' },
      order: { createdAt: 'DESC' },
      take: 50,
    });
    const counts = await this.stateCounts(batches.map((b) => b.id));
    return batches.map((b) => ({ ...b, counts: counts.get(b.id) ?? {} }));
  }

  private async stateCounts(batchIds: string[]) {
    const out = new Map<string, Record<string, number>>();
    if (!batchIds.length) return out;
    const rows: Array<{ batch_id: string; state: string; n: string }> = await this.db.query(
      `SELECT batch_id, state, count(*) n FROM fashion_publish_batch_items WHERE batch_id = ANY($1) GROUP BY 1, 2`,
      [batchIds],
    );
    for (const r of rows) {
      const m = out.get(r.batch_id) ?? {};
      m[r.state] = Number(r.n);
      out.set(r.batch_id, m);
    }
    return out;
  }

  async getBatch(user: User, id: string, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const batch = await this.batchRepo.findOneBy({ id, organizationId: org });
    if (!batch) throw new NotFoundException('Batch not found');
    // Catch up on publish results without waiting for the next sync job.
    const publishing = await this.itemRepo.find({ where: { batchId: id, state: 'PUBLISHING' } });
    for (const item of publishing) await this.syncPublishing(item).catch(() => false);
    const items: Array<Record<string, unknown>> = await this.db.query(
      `SELECT i.id, i.position, i.catalog_product_id AS "catalogProductId", i.state, i.compliance_result AS "complianceResult",
              i.risk_score AS "riskScore", i.issue_codes AS "issueCodes", i.ebay_item_id AS "ebayItemId", i.error,
              i.finished_at AS "finishedAt", p.sku, p.title, p.brand, p.price,
              f.ebay_master_urls AS "ebayMasterUrls", f.images->0->'urls'->>'thumb' AS "thumbUrl"
         FROM fashion_publish_batch_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
         LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = i.catalog_product_id
        WHERE i.batch_id = $1
        ORDER BY i.position`,
      [id],
    );
    const counts = (await this.stateCounts([id])).get(id) ?? {};
    const issueTotals = new Map<string, number>();
    for (const it of items)
      for (const code of (it.issueCodes as string[]) ?? []) issueTotals.set(code, (issueTotals.get(code) ?? 0) + 1);
    return {
      ...batch,
      status: (await this.batchRepo.findOneBy({ id }))!.status,
      counts,
      topIssues: [...issueTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([code, count]) => ({ code, count })),
      items,
    };
  }

  async reportCsv(user: User, id: string, organizationId?: string): Promise<string> {
    const org = await this.org(user, organizationId);
    const batch = await this.batchRepo.findOneBy({ id, organizationId: org });
    if (!batch) throw new NotFoundException('Batch not found');
    const rows: Array<Record<string, unknown>> = await this.db.query(
      `SELECT i.catalog_product_id, p.sku, p.title, i.state, i.compliance_result, i.risk_score,
              f.issues, i.ebay_item_id, f.published_at, i.error
         FROM fashion_publish_batch_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
         LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = i.catalog_product_id
        WHERE i.batch_id = $1 ORDER BY i.position`,
      [id],
    );
    const header = ['listing_id', 'sku', 'title', 'status', 'compliance_result', 'risk_score', 'issues', 'ebay_item_id', 'published_at', 'error'];
    const lines = rows.map((r) => {
      const issues = ((r.issues as ComplianceIssue[]) ?? [])
        .filter((i) => i.severity !== 'info')
        .map((i) => `${i.code}${i.autoFixed ? ' (fixed)' : ''}: ${i.message}`)
        .join(' | ');
      return [r.catalog_product_id, r.sku, r.title, r.state, r.compliance_result, r.risk_score, issues, r.ebay_item_id, r.published_at ? new Date(r.published_at as string).toISOString() : '', r.error]
        .map(csvCell)
        .join(',');
    });
    return [header.join(','), ...lines].join('\r\n') + '\r\n';
  }

  async reviewQueue(user: User, state: 'NEEDS_REVIEW' | 'BLOCKED', organizationId?: string, limit = 100) {
    const org = await this.org(user, organizationId);
    const rows = await this.pipelineRepo.find({
      where: { organizationId: org, state, activeBatchId: IsNull() },
      order: { riskScore: 'DESC', updatedAt: 'ASC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
    const products = await this.productRepo.find({ where: { id: In(rows.map((r) => r.catalogProductId)) } });
    const byId = new Map(products.map((p) => [p.id, p]));
    return rows
      .filter((r) => byId.has(r.catalogProductId))
      .map((r) => this.reviewView(r, byId.get(r.catalogProductId)!));
  }

  async reviewItem(user: User, productId: string, organizationId?: string) {
    const { pipeline, product } = await this.loadForReview(user, productId, organizationId);
    return this.reviewView(pipeline, product);
  }

  private reviewView(r: FashionListingPipeline, p: CatalogProduct) {
    const snap = listingSnapshot(p);
    return {
      catalogProductId: r.catalogProductId,
      state: r.state,
      complianceResult: r.complianceResult,
      riskScore: r.riskScore,
      issues: r.issues,
      fixes: r.fixes,
      suggestion: r.suggestion,
      images: r.images.map((i) => ({
        index: i.index,
        thumb: i.urls.small ?? i.urls.thumb ?? null,
        width: i.width,
        height: i.height,
        flags: i.flags,
        excluded: i.excluded,
        error: i.error,
      })),
      ebayMasterUrls: r.ebayMasterUrls,
      checkedAt: r.checkedAt,
      lastError: r.lastError,
      listing: {
        id: p.id,
        sku: p.sku,
        title: p.title,
        description: p.description,
        brand: p.brand,
        brandSpecific: snap.brandSpecific,
        price: p.price,
        categoryName: p.categoryName,
        verticalValidationStatus: p.verticalValidationStatus,
      },
    };
  }

  async auditLog(user: User, productId: string, organizationId?: string) {
    const org = await this.org(user, organizationId);
    return this.auditRepo.find({
      where: { organizationId: org, catalogProductId: productId },
      order: { createdAt: 'DESC' },
      take: 200,
    });
  }

  // -------------------------------------------------------------------------
  // Review actions
  // -------------------------------------------------------------------------

  private async loadForReview(user: User, productId: string, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const pipeline = await this.pipelineRepo.findOneBy({ catalogProductId: productId, organizationId: org });
    const product = await this.productRepo.findOneBy({ id: productId, organizationId: org, vertical: 'fashion' });
    if (!pipeline || !product) throw new NotFoundException('Listing is not in the publish pipeline');
    if (pipeline.activeBatchId) throw new ConflictException('A batch is processing this listing right now');
    return { org, pipeline, product };
  }

  /**
   * Apply the AI suggestion (optionally edited by the reviewer), then re-run
   * the check. Text changes go through the same product row the publisher reads.
   */
  async applySuggestion(
    user: User,
    productId: string,
    edits: { title?: string; description?: string | null; brand?: string | null },
    organizationId?: string,
  ) {
    const { org, pipeline, product } = await this.loadForReview(user, productId, organizationId);
    if (!['NEEDS_REVIEW', 'BLOCKED'].includes(pipeline.state))
      throw new ConflictException('Only listings that need review can be fixed here');
    const s = pipeline.suggestion;
    const title = (edits.title ?? s?.after.title ?? product.title).trim();
    if (!title) throw new BadRequestException('Title cannot be blank');
    if (title.length > 80) throw new BadRequestException('eBay titles are limited to 80 characters');
    const description = edits.description !== undefined ? edits.description : (s?.after.description ?? product.description);
    const brand = (edits.brand !== undefined ? edits.brand : (s?.after.brand ?? product.brand))?.trim() || null;

    const before = { title: product.title, description: product.description, brand: product.brand, brandSpecific: listingSnapshot(product).brandSpecific };
    product.title = title;
    product.description = description?.trim() || null;
    product.brand = brand;
    const nextAttrs: Record<string, unknown> = { ...attr(product) };
    if (brand) nextAttrs.brand = brand;
    else delete nextAttrs.brand;
    product.verticalAttributes = nextAttrs as CatalogProduct['verticalAttributes'];
    await this.productRepo.save(product);
    const edited = !!s && (title !== s.after.title || brand !== s.after.brand || (description ?? null) !== (s.after.description ?? null));
    if (s) pipeline.suggestion = { ...s, status: edited ? 'edited' : 'applied' };
    await this.audit(product, user.id, s ? `fashion.review.suggestion.${edited ? 'edited' : 'applied'}` : 'fashion.review.edited', 'success', before, { title, description: product.description, brand });
    await this.pipelineRepo.save(pipeline);
    void org;
    return this.recheck(user, productId, organizationId);
  }

  /** Re-run images (idempotent) + compliance for one listing outside a batch. */
  async recheck(user: User, productId: string, organizationId?: string) {
    const { org, pipeline, product } = await this.loadForReview(user, productId, organizationId);
    const images = await this.imagePipeline.process(product.id, product.imageUrls ?? [], pipeline.images);
    pipeline.images = images.images;
    const evaluation = await this.evaluate(product, pipeline, await this.config(org));
    this.storeEvaluation(pipeline, evaluation);
    pipeline.state = evaluation.decision === 'BLOCKED' ? 'BLOCKED' : evaluation.decision === 'NEEDS_REVIEW' ? 'NEEDS_REVIEW' : 'READY';
    pipeline.lastError = null;
    if (evaluation.decision !== 'BLOCKED') await this.applyFixesToProduct(product, evaluation, null, user.id);
    pipeline.checkedAt = new Date();
    await this.pipelineRepo.save(pipeline);
    await this.audit(product, user.id, 'fashion.batch.compliance.recheck', evaluation.decision.toLowerCase(), undefined, {
      riskScore: evaluation.risk,
      issues: evaluation.issues,
      fixes: evaluation.fixes,
    });
    // READY here means "passes; next live batch will confirm and publish it".
    return this.reviewView(pipeline, product);
  }

  /** Reviewer accepts a NEEDS_REVIEW listing as accurate and authentic. */
  async approve(user: User, productId: string, dto: { authenticityConfirmed: boolean; notes?: string }, organizationId?: string) {
    const { org, pipeline, product } = await this.loadForReview(user, productId, organizationId);
    if (pipeline.state === 'BLOCKED')
      throw new ConflictException('Blocked listings cannot be approved. Fix the listing and re-run the check first');
    if (pipeline.state !== 'NEEDS_REVIEW' && pipeline.state !== 'READY')
      throw new ConflictException(`Listing is ${pipeline.state}; nothing to approve`);
    if (dto.authenticityConfirmed !== true)
      throw new BadRequestException('Explicit authenticity confirmation is required');
    if (!pipeline.ebayMasterUrls.length)
      throw new ConflictException('The listing has no usable eBay photo');
    await this.fashion.review(user, productId, {
      decision: 'approved',
      authenticityConfirmed: true,
      notes: dto.notes?.trim() || `Approved in the compliance review queue (risk ${pipeline.riskScore}).`,
    }, org);
    pipeline.state = 'READY';
    pipeline.approvedByUserId = user.id;
    await this.pipelineRepo.save(pipeline);
    await this.audit(product, user.id, 'fashion.review.approved', 'success', { state: 'NEEDS_REVIEW' }, { state: 'READY', notes: dto.notes ?? null, openIssues: pipeline.issues.filter((i) => !i.autoFixed && i.severity === 'review').map((i) => i.code) });
    return this.reviewView(pipeline, product);
  }

  async reject(user: User, productId: string, dto: { notes: string }, organizationId?: string) {
    const { org, pipeline, product } = await this.loadForReview(user, productId, organizationId);
    if (!dto.notes?.trim()) throw new BadRequestException('Add a reason before rejecting');
    await this.fashion.review(user, productId, { decision: 'rejected', authenticityConfirmed: false, notes: dto.notes.trim() }, org);
    pipeline.state = 'BLOCKED';
    pipeline.lastError = `Rejected by reviewer: ${dto.notes.trim()}`;
    if (pipeline.suggestion?.status === 'pending') pipeline.suggestion = { ...pipeline.suggestion, status: 'rejected' };
    await this.pipelineRepo.save(pipeline);
    await this.audit(product, user.id, 'fashion.review.rejected', 'blocked', undefined, { notes: dto.notes.trim() });
    return this.reviewView(pipeline, product);
  }

  async rejectSuggestion(user: User, productId: string, organizationId?: string) {
    const { pipeline, product } = await this.loadForReview(user, productId, organizationId);
    if (pipeline.suggestion) pipeline.suggestion = { ...pipeline.suggestion, status: 'rejected' };
    await this.pipelineRepo.save(pipeline);
    await this.audit(product, user.id, 'fashion.review.suggestion.rejected', 'success');
    return this.reviewView(pipeline, product);
  }

  /** Re-queue one FAILED item from a batch. Publishing gets a fresh attempt key. */
  async retryItem(user: User, itemId: string, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const item = await this.itemRepo.findOneBy({ id: itemId, organizationId: org });
    if (!item) throw new NotFoundException('Batch item not found');
    if (item.state !== 'FAILED') throw new ConflictException('Only failed items can be retried');
    const pipeline = await this.pipelineRepo.findOneByOrFail({ catalogProductId: item.catalogProductId });
    if (pipeline.activeBatchId && pipeline.activeBatchId !== item.batchId)
      throw new ConflictException('Another batch is processing this listing');
    if (pipeline.state === 'PUBLISHED') throw new ConflictException('Listing is already published');
    // Only bump the attempt when the previous publish job definitely failed.
    if (pipeline.listingJobId) pipeline.publishAttempt += 1;
    pipeline.listingJobId = null;
    pipeline.activeBatchId = item.batchId;
    pipeline.state = 'UNPUBLISHED';
    pipeline.lastError = null;
    item.state = 'UNPUBLISHED';
    item.error = null;
    item.finishedAt = null;
    await this.pipelineRepo.save(pipeline);
    await this.itemRepo.save(item);
    await this.batchRepo.update(item.batchId, { status: 'running', completedAt: null });
    await this.queue.add('process', { kind: 'process', itemId }, { jobId: `fbp-process-${itemId}-retry-${Date.now()}` });
    return { itemId, state: item.state };
  }

  async getConfig(user: User, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const row = await this.configRepo.findOneBy({ organizationId: org });
    return { effective: await this.config(org), override: row?.config ?? {}, updatedAt: row?.updatedAt ?? null };
  }

  async putConfig(user: User, override: Partial<FashionComplianceConfig>, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const allowed: Array<keyof FashionComplianceConfig> = ['blockTerms', 'blockTermExceptions', 'reviewPhrases', 'fillerTerms', 'protectedBrands', 'knownBrands', 'ambiguousBrands', 'authenticityGuarantee'];
    const clean: Record<string, unknown> = {};
    for (const key of allowed) if (Array.isArray(override?.[key])) clean[key] = override[key];
    await this.configRepo.save({ organizationId: org, config: clean, updatedByUserId: user.id });
    return this.getConfig(user, organizationId);
  }
}
