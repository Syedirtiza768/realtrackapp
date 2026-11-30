import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, In, Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity.js';
import { UserOrganizationService } from '../auth/user-organization.service.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { ListingActionLog } from '../integrations/ebay/entities/listing-action-log.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import {
  FashionListingPipeline,
  FashionPublishBatch,
  FashionPublishBatchItem,
} from './entities/fashion-publish.entities.js';
import {
  AI_AUTO_PUBLISH_PERMISSION,
  FashionBatchPublishService,
  MAX_BATCH_SIZE,
} from './fashion-batch-publish.service.js';
import { EBAY_TITLE_MAX } from './fashion-compliance.rules.js';
import {
  ENRICHMENT_PROMPT_VERSION,
  attributeKeyForAspect,
  FashionEnrichmentService,
  type StudioIssue,
} from './fashion-enrichment.service.js';
import {
  DATA_CHECKED_CODES,
  MAX_STUDIO_TARGETS,
  measurementSummary,
  measurementUnit,
  baseSku,
  groupIssues,
  isOpenIssue,
  trackStatus,
  type TrackStatus,
  policiesOf,
  studioTargets,
  type StudioTarget,
} from './fashion-studio.rules.js';

export const MAX_RESOLVE_SKUS = 2000;

/** Rough Haiku 5.5 cost per AI check: tokens (~$0.004) + 2 web searches ($0.01 each). */
const APPROX_USD_PER_CHECK = 0.024;

/**
 * apply = write the fix(es); accept = a person checked it, nothing to change;
 * hold / release = put the listing on, or take it off, manual hold; remove.
 */
export type StudioFixAction = 'apply' | 'accept' | 'hold' | 'release' | 'remove';

/** Fields whose change needs a new AI check (the photos or what the item is). */
const RECHECK_FIELDS = /^(title|brand|categoryId|leadPhoto|dropPhoto)$/;

const fieldLabel = (field: string) =>
  field.startsWith('aspect:')
    ? field.slice('aspect:'.length)
    : field === 'categoryId'
      ? 'category'
      : field === 'leadPhoto' || field === 'dropPhoto'
        ? 'photos'
        : field === 'measurementsUnit'
          ? 'measurement unit'
          : field;

export interface StudioFixItem {
  productId: string;
  /** Override the recommended fix (inline edit): field + value. */
  field?: string;
  value?: string;
}

@Injectable()
export class FashionPublishStudioService {
  constructor(
    private readonly db: DataSource,
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
    @InjectRepository(FashionListingPipeline)
    private readonly pipelineRepo: Repository<FashionListingPipeline>,
    @InjectRepository(FashionPublishBatch)
    private readonly batchRepo: Repository<FashionPublishBatch>,
    @InjectRepository(FashionPublishBatchItem)
    private readonly itemRepo: Repository<FashionPublishBatchItem>,
    @InjectRepository(ListingActionLog)
    private readonly auditRepo: Repository<ListingActionLog>,
    private readonly organizations: UserOrganizationService,
    private readonly rbac: RbacService,
    private readonly batches: FashionBatchPublishService,
    private readonly enrichment: FashionEnrichmentService,
  ) {}

  private async org(user: User, organizationId?: string) {
    return (
      await this.organizations.resolveOrganizationId(user.id, organizationId)
    ).organizationId;
  }

  async capabilities(user: User) {
    return {
      aiConfigured: this.enrichment.isConfigured(),
      canAutoPublish: await this.rbac.userHasPermission(
        user.id,
        AI_AUTO_PUBLISH_PERMISSION,
      ),
      maxSkus: MAX_RESOLVE_SKUS,
      maxPerRun: MAX_BATCH_SIZE,
      maxTargets: MAX_STUDIO_TARGETS,
      model: 'claude-haiku-5-5',
      promptVersion: ENRICHMENT_PROMPT_VERSION,
      approxUsdPerCheck: APPROX_USD_PER_CHECK,
    };
  }

  /** Where items can be: every enabled eBay location of the Fashion stores (live). */
  locations(user: User, organizationId?: string) {
    return this.batches.studioLocations(user, organizationId);
  }

  /** Catalogue search for the multi-select tray. */
  async search(
    user: User,
    q: string,
    organizationId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    const org = await this.org(user, organizationId);
    const term = q.trim();
    if (term.length < 2) return [];
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db.query<Array<Record<string, unknown>>>(
      `SELECT p.id, p.sku, p.title, p.brand, p.price, p.quantity,
              p.vertical_validation_status AS "status", p.image_urls[1] AS "imageUrl",
              f.images->0->'urls'->>'thumb' AS "thumbUrl"
         FROM catalog_products p
         LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = p.id
        WHERE p.organization_id = $1 AND p.vertical = 'fashion'
          AND COALESCE(p.vertical_validation_status, '') <> 'deleted'
          AND (p.sku ILIKE $2 OR p.title ILIKE $2 OR p.brand ILIKE $2)
        ORDER BY (lower(p.sku) = lower($3)) DESC, p."updatedAt" DESC
        LIMIT 50`,
      [org, like, term],
    );
  }

  /** SKUs → catalogue rows with everything the operator needs before a run. */
  async resolve(
    user: User,
    dto: {
      skus: string[];
      ebayAccountId?: string;
      marketplaceId?: string;
      targets?: StudioTarget[];
      organizationId?: string;
    },
  ) {
    const org = await this.org(user, dto.organizationId);
    const targets = studioTargets(dto);
    const inputs = dto.skus.map((s) => s.trim()).filter(Boolean);
    if (!inputs.length) throw new BadRequestException('Enter at least one SKU');
    if (inputs.length > MAX_RESOLVE_SKUS)
      throw new BadRequestException(
        `At most ${MAX_RESOLVE_SKUS} SKUs at a time`,
      );

    const seen = new Map<string, number>();
    const keys = inputs.map((s) => baseSku(s).toLowerCase());
    const products: Array<Record<string, unknown>> = await this.db.query(
      `SELECT p.id, p.sku, p.title, p.brand, p.price, p.quantity, p.manual_review AS "manualReview",
              p.vertical_validation_status AS "status", COALESCE(array_length(p.image_urls, 1), 0) AS "photoCount",
              p.image_urls[1] AS "imageUrl", f.images->0->'urls'->>'thumb' AS "thumbUrl",
              f.state AS "pipelineState", f.active_batch_id AS "activeBatchId"
         FROM catalog_products p
         LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = p.id
        WHERE p.organization_id = $1 AND p.vertical = 'fashion'
          AND lower(p.sku) = ANY($2::text[])`,
      [org, [...new Set(keys)]],
    );
    const bySku = new Map<string, Array<Record<string, unknown>>>();
    for (const p of products) {
      const k = (typeof p.sku === 'string' ? p.sku : '').toLowerCase();
      bySku.set(k, [...(bySku.get(k) ?? []), p]);
    }
    const ids = products.map((p) => String(p.id));
    const live: Array<{
      productId: string;
      ebayAccountId: string;
      marketplaceId: string;
      listingId: string | null;
      offerId: string | null;
    }> = ids.length
      ? await this.db.query(
          `SELECT DISTINCT ON (catalog_product_id, ebay_account_id, marketplace_id)
                  catalog_product_id AS "productId", ebay_account_id AS "ebayAccountId",
                  marketplace_id AS "marketplaceId", listing_id AS "listingId", offer_id AS "offerId"
             FROM ebay_listing_channels
            WHERE catalog_product_id = ANY($1::uuid[]) AND ebay_account_id = ANY($2::uuid[])
              AND listing_status IN ('published', 'active')
            ORDER BY catalog_product_id, ebay_account_id, marketplace_id, updated_at DESC`,
          [ids, [...new Set(targets.map((t) => t.ebayAccountId))]],
        )
      : [];
    const liveBy = new Map<string, typeof live>();
    for (const l of live) {
      const onTarget = targets.some(
        (t) =>
          t.ebayAccountId === l.ebayAccountId &&
          (!t.marketplaceId || t.marketplaceId === l.marketplaceId),
      );
      if (onTarget)
        liveBy.set(l.productId, [...(liveBy.get(l.productId) ?? []), l]);
    }
    const enriched = await this.enrichment.latestForProducts(ids);

    let needCall = 0;
    const rows = inputs.map((input, i) => {
      const key = keys[i];
      const dup = seen.has(key);
      seen.set(key, (seen.get(key) ?? 0) + 1);
      const matches = bySku.get(key) ?? [];
      const p = matches[0];
      const flags: string[] = [];
      if (dup) flags.push('duplicate_input');
      if (!p) flags.push('not_found');
      if (matches.length > 1) flags.push('several_rows');
      if (p) {
        if (['quarantined', 'deleted', 'rejected'].includes(String(p.status)))
          flags.push(String(p.status));
        if (p.manualReview) flags.push('manual_hold');
        if (!Number(p.photoCount)) flags.push('no_photos');
        if (p.activeBatchId) flags.push('in_active_run');
        if (liveBy.has(String(p.id))) flags.push('live_on_store');
      }
      const e = p ? enriched.get(String(p.id)) : undefined;
      const runnable =
        !!p &&
        !dup &&
        !flags.some((f) =>
          [
            'quarantined',
            'deleted',
            'rejected',
            'manual_hold',
            'in_active_run',
            'several_rows',
          ].includes(f),
        );
      if (runnable && !(e && e.promptVersion === ENRICHMENT_PROMPT_VERSION))
        needCall += 1;
      return {
        input,
        productId: p ? String(p.id) : null,
        sku: p?.sku ?? null,
        title: p?.title ?? null,
        brand: p?.brand ?? null,
        price: p?.price ?? null,
        quantity: p?.quantity ?? null,
        status: p?.status ?? null,
        photoCount: p ? Number(p.photoCount) : 0,
        thumbnail:
          (p?.thumbUrl as string | null) ??
          (p?.imageUrl as string | null) ??
          null,
        live: p ? (liveBy.get(String(p.id))?.[0] ?? null) : null,
        /** Every chosen store/marketplace the listing is already live on. */
        liveOn: p ? (liveBy.get(String(p.id)) ?? []) : [],
        enrichedAt: e?.createdAt ?? null,
        enrichedModel: e?.model ?? null,
        runnable,
        flags,
      };
    });
    const counts: Record<string, number> = {};
    for (const r of rows)
      for (const f of r.flags) counts[f] = (counts[f] ?? 0) + 1;
    return {
      rows,
      counts: {
        total: rows.length,
        runnable: rows.filter((r) => r.runnable).length,
        ...counts,
      },
      estimate: {
        newChecks: needCall,
        approxUsd: Math.round(needCall * APPROX_USD_PER_CHECK * 100) / 100,
        note: 'Stored enrichments are reused only when photos and data have not changed since; the estimate counts rows with no stored result as new checks.',
      },
    };
  }

  /**
   * Start a run. Every chosen store/marketplace target gets its own batch;
   * the first starts now and each later one waits for the previous to
   * complete (a listing is in one active batch at a time). Selections over
   * 500 rows are split into chunks, each with its own chain of targets.
   */
  async start(
    user: User,
    dto: {
      catalogProductIds: string[];
      ebayAccountId?: string;
      marketplaceId?: string;
      targets?: StudioTarget[];
      dryRun: boolean;
      updateLiveProductIds?: string[];
      organizationId?: string;
      parentBatchId?: string | null;
    },
  ) {
    const ids = [...new Set(dto.catalogProductIds)];
    if (!ids.length)
      throw new BadRequestException('Select at least one listing');
    if (ids.length > MAX_RESOLVE_SKUS)
      throw new BadRequestException(
        `At most ${MAX_RESOLVE_SKUS} listings at a time`,
      );
    const targets = studioTargets(dto);
    const runGroupId = randomUUID();
    const runs: Array<{
      batchId: string;
      picked: number;
      notPicked: string[];
      waiting: boolean;
      ebayAccountId: string;
      marketplaceId: string | null;
    }> = [];
    const created: string[] = [];
    try {
      for (let i = 0; i < ids.length; i += MAX_BATCH_SIZE) {
        const chunk = ids.slice(i, i + MAX_BATCH_SIZE);
        const chain: typeof runs = [];
        let next: string | null = null;
        // Last target first, so each batch knows the one after it; the
        // first target is created last and starts at once.
        for (let t = targets.length - 1; t >= 0; t -= 1) {
          const target = targets[t];
          const r = await this.batches.createBatch(user, {
            size: chunk.length,
            dryRun: dto.dryRun,
            ebayAccountId: target.ebayAccountId,
            marketplaceId: target.marketplaceId,
            organizationId: dto.organizationId,
            mode: 'studio',
            catalogProductIds: chunk,
            updateLiveProductIds: (dto.updateLiveProductIds ?? []).filter(
              (id) => chunk.includes(id),
            ),
            parentBatchId: dto.parentBatchId ?? null,
            policyOverrides: policiesOf(target),
            runGroupId,
            nextBatchId: next,
            waiting: t > 0,
          });
          created.push(r.batchId);
          next = r.batchId;
          chain.unshift({
            batchId: r.batchId,
            picked: r.picked,
            notPicked: r.notPicked,
            waiting: r.waiting,
            ebayAccountId: target.ebayAccountId,
            marketplaceId: target.marketplaceId ?? null,
          });
        }
        runs.push(...chain);
      }
    } catch (error) {
      // A later target failed validation: drop the waiting batches already
      // made so no orphan target starts on its own.
      if (created.length)
        await this.batchRepo.delete({ id: In(created), status: 'waiting' });
      throw error;
    }
    const started = runs.filter((r) => !r.waiting);
    return {
      runGroupId,
      runs,
      picked: started.reduce((n, r) => n + r.picked, 0),
      notPicked: started.flatMap((r) => r.notPicked),
    };
  }

  /** Store names for account IDs, for run lists and reports. */
  private async storeNames(accountIds: Array<string | null>) {
    const ids = [...new Set(accountIds.filter((x): x is string => !!x))];
    if (!ids.length) return new Map<string, string>();
    const rows: Array<{ id: string; name: string }> = await this.db.query(
      `SELECT a.id, COALESCE(s.store_name, a.account_display_name) AS name
         FROM connected_ebay_accounts a LEFT JOIN stores s ON s.id = a.primary_store_id
        WHERE a.id = ANY($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async listRuns(user: User, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const runs = await this.batchRepo.find({
      where: { organizationId: org, mode: 'studio' },
      order: { createdAt: 'DESC' },
      take: 50,
    });
    const counts: Array<{ batchId: string; state: string; n: number }> =
      runs.length
        ? await this.db.query(
            `SELECT batch_id AS "batchId", state, count(*)::int AS n FROM fashion_publish_batch_items
            WHERE batch_id = ANY($1::uuid[]) GROUP BY 1, 2`,
            [runs.map((r) => r.id)],
          )
        : [];
    const names = await this.storeNames(runs.map((r) => r.ebayAccountId));
    return runs.map((r) => ({
      ...r,
      storeName: r.ebayAccountId ? (names.get(r.ebayAccountId) ?? null) : null,
      counts: Object.fromEntries(
        counts.filter((c) => c.batchId === r.id).map((c) => [c.state, c.n]),
      ),
    }));
  }

  /** Run report: totals, rows and issues grouped by code with their fixes. */
  async report(user: User, id: string, organizationId?: string) {
    const org = await this.org(user, organizationId);
    const batch = await this.batchRepo.findOneBy({
      id,
      organizationId: org,
      mode: 'studio',
    });
    if (!batch) throw new NotFoundException('Publish Studio run not found');
    const base = await this.batches.getBatch(user, id, org);
    const rows: Array<Record<string, unknown>> = await this.db.query(
      `SELECT i.catalog_product_id AS "productId", i.state, i.ebay_item_id AS "ebayItemId", i.error,
              p.sku, p.title, p.brand, p.price, p.quantity, p.description, p.manual_review AS "held",
              p.vertical_attributes->>'_sourceMeasurements' AS "sourceMeasurements",
              p.vertical_attributes->>'measurementsUnit' AS "measurementsUnit",
              f.issues, f.images, f.enrichment_id AS "enrichmentId", f.live_snapshot IS NOT NULL AS "hasLiveSnapshot",
              e.output->>'title' AS "aiTitle", e.confidence AS "aiConfidence", e.verdict AS "aiVerdict",
              e.output->'resolvedCodes' AS "resolvedCodes",
              e.citations AS "aiCitations", e.applied_fields AS "appliedFields", e.created_at AS "enrichedAt",
              later.batch_id AS "laterBatchId", later.state AS "laterState", later.dry_run AS "laterDryRun"
         FROM fashion_publish_batch_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
         LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = i.catalog_product_id
         LEFT JOIN fashion_enrichments e ON e.id = f.enrichment_id
         -- The newest later Studio run that took this listing (not another
         -- store of this same run): its check replaced the issues shown here.
         LEFT JOIN LATERAL (
           SELECT li.batch_id, li.state, lb.dry_run
             FROM fashion_publish_batch_items li
             JOIN fashion_publish_batches lb ON lb.id = li.batch_id
            WHERE li.catalog_product_id = i.catalog_product_id
              AND lb.mode = 'studio'
              AND lb.created_at > $2
              AND lb.run_group_id IS DISTINCT FROM $3::uuid
            ORDER BY lb.created_at DESC
            LIMIT 1
         ) later ON true
        WHERE i.batch_id = $1
        ORDER BY i.position`,
      [id, batch.createdAt, batch.runGroupId],
    );
    const shaped = rows.map((r) => {
      const images =
        (r.images as Array<{
          urls?: Record<string, string>;
          excluded?: unknown;
          hash?: string;
          index: number;
        }>) ?? [];
      return {
        productId: String(r.productId),
        sku: (r.sku as string | null) ?? null,
        title: typeof r.title === 'string' ? r.title : '',
        brand: r.brand ?? null,
        price: r.price ?? null,
        quantity: r.quantity ?? null,
        state: String(r.state),
        ebayItemId: r.ebayItemId ?? null,
        error: r.error ?? null,
        thumbnail: images[0]?.urls?.thumb ?? null,
        photos: images.map((im) => ({
          index: im.index,
          hash: im.hash ?? null,
          thumb: im.urls?.small ?? im.urls?.thumb ?? null,
          excluded: im.excluded ?? null,
        })),
        issues: (r.issues as StudioIssue[]) ?? [],
        enrichment: r.enrichmentId
          ? {
              id: r.enrichmentId,
              title: r.aiTitle,
              confidence: r.aiConfidence,
              verdict: r.aiVerdict,
              citations: r.aiCitations ?? [],
              appliedFields: r.appliedFields ?? [],
              createdAt: r.enrichedAt,
            }
          : null,
        hasLiveSnapshot: !!r.hasLiveSnapshot,
        held: !!r.held,
        measurements: measurementSummary(r.sourceMeasurements),
        measurementsUnit: (r.measurementsUnit as string | null) ?? null,
        resolvedCodes: Array.isArray(r.resolvedCodes)
          ? (r.resolvedCodes as string[])
          : [],
        laterRun: r.laterBatchId
          ? {
              batchId: String(r.laterBatchId),
              state: String(r.laterState),
              dryRun: !!r.laterDryRun,
            }
          : null,
        checkedLater: !!r.laterBatchId,
      };
    });
    const totals: Record<string, number> = {};
    for (const r of shaped) totals[r.state] = (totals[r.state] ?? 0) + 1;
    const group = await this.runGroup(batch);
    const names = await this.storeNames([batch.ebayAccountId, ...group.map((g) => g.ebayAccountId)]);
    return {
      group: group.map((g) => ({
        ...g,
        storeName: g.ebayAccountId ? (names.get(g.ebayAccountId) ?? null) : null,
      })),
      batch: {
        id: batch.id,
        dryRun: batch.dryRun,
        status: base.status,
        ebayAccountId: batch.ebayAccountId,
        storeName: batch.ebayAccountId ? (names.get(batch.ebayAccountId) ?? null) : null,
        marketplaceId: batch.marketplaceId,
        policyOverrides: batch.policyOverrides ?? {},
        runGroupId: batch.runGroupId,
        nextBatchId: batch.nextBatchId,
        requestedCount: batch.requestedProductIds?.length ?? 0,
        createdAt: batch.createdAt,
        completedAt: batch.completedAt,
        parentBatchId: batch.parentBatchId,
        updateLiveProductIds: batch.updateLiveProductIds,
      },
      totals,
      rows: shaped,
      groups: groupIssues(shaped),
    };
  }

  /**
   * Follow a batch to the end: the original run (walking `parent_batch_id`
   * up), its store targets, and for every listing in it where it stands on
   * each target across every later Studio run (re-checks, retries, live
   * updates, however they were started), plus the other stores it is live on.
   */
  async tracking(user: User, id: string, organizationId?: string) {
    const org = await this.org(user, organizationId);
    let root = await this.batchRepo.findOneBy({ id, organizationId: org, mode: 'studio' });
    if (!root) throw new NotFoundException('Publish Studio run not found');
    for (let hops = 0; root.parentBatchId && hops < 100; hops += 1) {
      const parent: FashionPublishBatch | null = await this.batchRepo.findOneBy({
        id: root.parentBatchId,
        organizationId: org,
        mode: 'studio',
      });
      if (!parent) break;
      root = parent;
    }
    const top = root;
    const group = top.runGroupId
      ? await this.runGroup(top)
      : [{ id: top.id, ebayAccountId: top.ebayAccountId, marketplaceId: top.marketplaceId }];
    const targets: Array<{ ebayAccountId: string; marketplaceId: string | null }> = [];
    for (const g of group)
      if (
        g.ebayAccountId &&
        !targets.some((t) => t.ebayAccountId === g.ebayAccountId && t.marketplaceId === g.marketplaceId)
      )
        targets.push({ ebayAccountId: g.ebayAccountId, marketplaceId: g.marketplaceId });

    const productRows: Array<{ pid: string }> = await this.db.query(
      `SELECT DISTINCT catalog_product_id AS pid FROM fashion_publish_batch_items
        WHERE batch_id = ANY($1::uuid[])
       UNION
       SELECT DISTINCT unnest(requested_product_ids)::uuid FROM fashion_publish_batches
        WHERE id = ANY($1::uuid[]) AND requested_product_ids IS NOT NULL`,
      [group.map((g) => g.id)],
    );
    const pids = productRows.map((r) => r.pid);
    if (!pids.length)
      return { root: { id: top.id, createdAt: top.createdAt, dryRun: top.dryRun, requestedCount: 0 }, live: false, totals: [], rows: [], runs: [] };

    // Newest Studio item per listing and target since the batch started.
    const latest: Array<{
      pid: string; acc: string; mp: string | null; state: string; batchId: string;
      error: string | null; at: Date; dryRun: boolean; batchStatus: string;
    }> = await this.db.query(
      `SELECT DISTINCT ON (i.catalog_product_id, b.ebay_account_id, b.marketplace_id)
              i.catalog_product_id AS pid, b.ebay_account_id AS acc, b.marketplace_id AS mp,
              i.state, i.batch_id AS "batchId", i.error,
              COALESCE(i.finished_at, i.updated_at) AS at, b.dry_run AS "dryRun", b.status AS "batchStatus"
         FROM fashion_publish_batch_items i
         JOIN fashion_publish_batches b ON b.id = i.batch_id
        WHERE b.organization_id = $1
          AND i.catalog_product_id = ANY($2::uuid[]) AND b.created_at >= $3
        ORDER BY i.catalog_product_id, b.ebay_account_id, b.marketplace_id, i.created_at DESC`,
      [org, pids, top.createdAt],
    );
    // Newest eBay listing per listing and target, any time, any Fashion batch
    // (Studio or the older Publish batches screen).
    const published: Array<{ pid: string; acc: string; mp: string | null; itemId: string; batchId: string; at: Date }> =
      await this.db.query(
        `SELECT DISTINCT ON (i.catalog_product_id, b.ebay_account_id, b.marketplace_id)
                i.catalog_product_id AS pid, b.ebay_account_id AS acc, b.marketplace_id AS mp,
                i.ebay_item_id AS "itemId", i.batch_id AS "batchId", COALESCE(i.finished_at, i.updated_at) AS at
           FROM fashion_publish_batch_items i
           JOIN fashion_publish_batches b ON b.id = i.batch_id
          WHERE b.organization_id = $1 AND NOT b.dry_run
            AND i.catalog_product_id = ANY($2::uuid[])
            AND i.state = 'PUBLISHED' AND i.ebay_item_id IS NOT NULL
          ORDER BY i.catalog_product_id, b.ebay_account_id, b.marketplace_id, i.finished_at DESC NULLS LAST`,
        [org, pids],
      );
    const products: Array<{
      pid: string; sku: string | null; title: string | null; brand: string | null; price: string | null;
      quantity: number | null; held: boolean; issues: StudioIssue[] | null;
      images: Array<{ urls?: Record<string, string> }> | null; resolvedCodes: string[] | null;
      sourceMeasurements: string | null; measurementsUnit: string | null;
    }> = await this.db.query(
      `SELECT p.id AS pid, p.sku, p.title, p.brand, p.price, p.quantity, p.manual_review AS held,
              p.vertical_attributes->>'_sourceMeasurements' AS "sourceMeasurements",
              p.vertical_attributes->>'measurementsUnit' AS "measurementsUnit",
              f.issues, f.images, e.output->'resolvedCodes' AS "resolvedCodes"
         FROM catalog_products p
         LEFT JOIN fashion_listing_pipeline f ON f.catalog_product_id = p.id
         LEFT JOIN fashion_enrichments e ON e.id = f.enrichment_id
        WHERE p.id = ANY($1::uuid[])
        ORDER BY p.sku`,
      [pids],
    );
    const runs: Array<{
      id: string; mode: string; createdAt: Date; dryRun: boolean; status: string; acc: string | null;
      mp: string | null; parentBatchId: string | null; counts: Record<string, number>;
    }> = await this.db.query(
      `SELECT b.id, b.mode, b.created_at AS "createdAt", b.dry_run AS "dryRun", b.status,
              b.ebay_account_id AS acc, b.marketplace_id AS mp, b.parent_batch_id AS "parentBatchId",
              (SELECT json_object_agg(c.state, c.n) FROM (
                 SELECT i.state, count(*)::int AS n FROM fashion_publish_batch_items i
                  WHERE i.batch_id = b.id AND i.catalog_product_id = ANY($2::uuid[])
                  GROUP BY i.state) c) AS counts
         FROM fashion_publish_batches b
        WHERE b.organization_id = $1 AND b.created_at >= $3
          AND EXISTS (SELECT 1 FROM fashion_publish_batch_items i
                       WHERE i.batch_id = b.id AND i.catalog_product_id = ANY($2::uuid[]))
        ORDER BY b.created_at`,
      [org, pids, top.createdAt],
    );

    const names = await this.storeNames([
      ...targets.map((t) => t.ebayAccountId),
      ...published.map((p) => p.acc),
      ...runs.map((r) => r.acc),
    ]);
    const keyOf = (acc: string | null, mp: string | null) => `${acc}:${mp ?? ''}`;
    const latestBy = new Map(latest.map((l) => [`${l.pid}|${keyOf(l.acc, l.mp)}`, l]));
    const publishedBy = new Map<string, typeof published>();
    for (const p of published) publishedBy.set(p.pid, [...(publishedBy.get(p.pid) ?? []), p]);
    const targetKeys = new Set(targets.map((t) => keyOf(t.ebayAccountId, t.marketplaceId)));

    const rows = products.map((p) => {
      const resolved = new Set(p.resolvedCodes ?? []);
      const openCodes = [
        ...new Set(
          (p.issues ?? [])
            .filter((i) => isOpenIssue(i) && (i.severity === 'block' || !resolved.has(i.code)))
            .map((i) => i.code),
        ),
      ];
      const pubs = publishedBy.get(p.pid) ?? [];
      const thumbnail = p.images?.[0]?.urls?.thumb ?? null;
      const targetRows = targets.map((t) => {
          const k = keyOf(t.ebayAccountId, t.marketplaceId);
          const l = latestBy.get(`${p.pid}|${k}`) ?? null;
          const pub = pubs.find((x) => keyOf(x.acc, x.mp) === k) ?? null;
          const s = trackStatus(
            l ? { state: l.state, dryRun: l.dryRun, batchDone: l.batchStatus === 'completed' } : null,
            pub?.itemId ?? null,
          );
          return {
            ebayAccountId: t.ebayAccountId,
            marketplaceId: t.marketplaceId,
            status: s.status,
            updatePending: s.updatePending,
            state: l?.state ?? null,
            ebayItemId: pub?.itemId ?? null,
            lastRunId: l?.batchId ?? null,
            publishedRunId: pub?.batchId ?? null,
            at: l?.at ?? pub?.at ?? null,
            error: l?.error ?? null,
          };
        });
      // The same issue groups as the run report, so the tracking page can fix
      // a listing in place (only while it is not published everywhere).
      const unfinished = targetRows.some((t) => t.status !== 'published');
      return {
        productId: p.pid,
        sku: p.sku,
        title: p.title ?? '',
        brand: p.brand,
        price: p.price,
        quantity: p.quantity,
        held: !!p.held,
        thumbnail,
        openCodes,
        resolvedCodes: p.resolvedCodes ?? [],
        measurements: measurementSummary(p.sourceMeasurements),
        measurementsUnit: p.measurementsUnit,
        groups: unfinished
          ? groupIssues([
              {
                productId: p.pid,
                sku: p.sku,
                title: p.title ?? '',
                thumbnail,
                state: 'NEEDS_REVIEW',
                issues: p.issues ?? [],
                resolvedCodes: p.resolvedCodes ?? [],
                held: !!p.held,
              },
            ])
          : [],
        targets: targetRows,
        otherStores: pubs
          .filter((x) => !targetKeys.has(keyOf(x.acc, x.mp)))
          .map((x) => ({
            ebayAccountId: x.acc,
            storeName: names.get(x.acc) ?? null,
            marketplaceId: x.mp,
            ebayItemId: x.itemId,
          })),
      };
    });

    const totals = targets.map((t, idx) => {
      const counts: Partial<Record<TrackStatus, number>> = {};
      for (const r of rows) counts[r.targets[idx].status] = (counts[r.targets[idx].status] ?? 0) + 1;
      return { ebayAccountId: t.ebayAccountId, storeName: names.get(t.ebayAccountId) ?? null, marketplaceId: t.marketplaceId, counts };
    });
    const live =
      rows.some((r) => r.targets.some((t) => t.status === 'in_progress')) ||
      runs.some((r) => r.status !== 'completed' && r.status !== 'cancelled');
    return {
      root: { id: top.id, createdAt: top.createdAt, dryRun: top.dryRun, requestedCount: pids.length },
      live,
      totals,
      rows,
      runs: runs.map((r) => ({
        id: r.id,
        mode: r.mode,
        createdAt: r.createdAt,
        dryRun: r.dryRun,
        status: r.status,
        ebayAccountId: r.acc,
        marketplaceId: r.mp,
        storeName: r.acc ? (names.get(r.acc) ?? null) : null,
        parentBatchId: r.parentBatchId,
        counts: r.counts ?? {},
      })),
    };
  }

  /**
   * The other store/marketplace targets started with this run, in run order
   * (each chain of targets followed from its first batch).
   */
  private async runGroup(batch: FashionPublishBatch) {
    if (!batch.runGroupId) return [];
    const members = await this.batchRepo.find({
      where: { runGroupId: batch.runGroupId, organizationId: batch.organizationId },
    });
    const counts: Array<{ batchId: string; state: string; n: number }> =
      await this.db.query(
        `SELECT batch_id AS "batchId", state, count(*)::int AS n FROM fashion_publish_batch_items
          WHERE batch_id = ANY($1::uuid[]) GROUP BY 1, 2`,
        [members.map((m) => m.id)],
      );
    const byId = new Map(members.map((m) => [m.id, m]));
    const pointed = new Set(members.map((m) => m.nextBatchId).filter(Boolean));
    const ordered: FashionPublishBatch[] = [];
    for (const head of members
      .filter((m) => !pointed.has(m.id))
      .sort((a, b) => +a.createdAt - +b.createdAt)) {
      for (let m: FashionPublishBatch | undefined = head; m && !ordered.includes(m); m = m.nextBatchId ? byId.get(m.nextBatchId) : undefined)
        ordered.push(m);
    }
    for (const m of members) if (!ordered.includes(m)) ordered.push(m);
    return ordered.map((m) => ({
      id: m.id,
      status: m.status,
      dryRun: m.dryRun,
      ebayAccountId: m.ebayAccountId,
      marketplaceId: m.marketplaceId,
      policyOverrides: m.policyOverrides ?? {},
      requestedCount: m.requestedProductIds?.length ?? 0,
      counts: Object.fromEntries(
        counts.filter((c) => c.batchId === m.id).map((c) => [c.state, c.n]),
      ),
    }));
  }

  /**
   * Apply fixes on the spot: the recommended fix of `code` (or the inline
   * override) to each listed row, or hold / remove them. Fixed rows are then
   * re-checked by `recheck`.
   */
  async applyFixes(
    user: User,
    runId: string,
    dto: {
      code: string;
      action: StudioFixAction;
      items: StudioFixItem[];
      organizationId?: string;
    },
  ) {
    const org = await this.org(user, dto.organizationId);
    const batch = await this.batchRepo.findOneBy({
      id: runId,
      organizationId: org,
      mode: 'studio',
    });
    if (!batch) throw new NotFoundException('Publish Studio run not found');
    const ids = [...new Set(dto.items.map((i) => i.productId))];
    const members = await this.itemRepo.find({
      where: { batchId: runId, catalogProductId: In(ids) },
    });
    if (members.length !== ids.length)
      throw new BadRequestException('Some rows are not part of this run');
    const results: Array<{ productId: string; ok: boolean; message: string }> =
      [];
    for (const it of dto.items) {
      try {
        results.push({
          productId: it.productId,
          ok: true,
          message: await this.fixOne(user, org, dto.code, dto.action, it),
        });
      } catch (error) {
        results.push({
          productId: it.productId,
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      applied: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  private async fixOne(
    user: User,
    org: string,
    code: string,
    action: StudioFixAction,
    it: StudioFixItem,
  ): Promise<string> {
    const product = await this.productRepo.findOneBy({
      id: it.productId,
      organizationId: org,
      vertical: 'fashion',
    });
    if (!product) throw new NotFoundException('Listing not found');
    if (product.verticalValidationStatus === 'quarantined')
      throw new ConflictException('Listing is quarantined');
    const pipeline = await this.pipelineRepo.findOneBy({
      catalogProductId: product.id,
    });
    if (pipeline?.activeBatchId)
      throw new ConflictException('Listing is being checked in another run');

    if (action === 'remove') return 'Left out of the re-check';
    if (action === 'accept') {
      const issue = (pipeline?.issues as StudioIssue[] | undefined)?.find(
        (i) => i.code === code,
      );
      if (issue?.severity === 'block')
        throw new ConflictException(
          `${code} blocks the listing and cannot be accepted`,
        );
      if (DATA_CHECKED_CODES.has(code))
        throw new ConflictException(
          `${code} is checked from the listing data; fix the value instead`,
        );
      if (!pipeline?.enrichmentId)
        throw new BadRequestException('This row has no AI result to update');
      await this.enrichment.markResolved(pipeline.enrichmentId, code, null);
      await this.audit(
        product,
        user.id,
        'fashion.studio.accept',
        { code },
        { code, accepted: true },
      );
      return 'Marked as checked';
    }
    if (action === 'hold' || action === 'release') {
      const hold = action === 'hold';
      product.manualReview = hold;
      await this.productRepo.save(product);
      await this.audit(
        product,
        user.id,
        hold ? 'fashion.studio.hold' : 'fashion.studio.release',
        { manualReview: !hold },
        { manualReview: hold, code },
      );
      return hold ? 'Held for manual review' : 'Hold released';
    }

    // The inline edit sets one field; "apply" writes every suggested fix of
    // this code on the row (a code can carry several, e.g. Material and title).
    const writes: Array<{ field: string; value: string }> = [];
    if (it.field && it.value !== undefined) {
      writes.push({ field: it.field, value: it.value });
    } else {
      for (const issue of (pipeline?.issues as StudioIssue[] | undefined) ?? []) {
        if (issue.code !== code || !issue.fix) continue;
        if (!writes.some((w) => w.field === issue.fix!.field))
          writes.push({ field: issue.fix.field, value: issue.fix.to });
      }
      if (!writes.length)
        throw new BadRequestException(
          `No recommended fix for ${code} on this row; edit it instead`,
        );
    }
    const before: Record<string, unknown> = {};
    for (const w of writes)
      before[w.field] = this.writeField(product, pipeline, w.field, w.value);
    const fixedAttrs = {
      ...((product.verticalAttributes ?? {}) as Record<string, unknown>),
    };
    fixedAttrs._studioFixedFields = [
      ...new Set([
        ...((fixedAttrs._studioFixedFields as string[]) ?? []),
        ...writes.map((w) => (w.field === 'dropPhoto' ? 'leadPhoto' : w.field)),
      ]),
    ];
    product.verticalAttributes =
      fixedAttrs as CatalogProduct['verticalAttributes'];
    await this.productRepo.save(product);
    // Data-only fixes keep the stored AI result (no new call); fixes to the
    // photos or to what the item is get a fresh check on re-check.
    if (pipeline?.enrichmentId)
      await this.enrichment.markResolved(
        pipeline.enrichmentId,
        code,
        writes.some((w) => RECHECK_FIELDS.test(w.field))
          ? null
          : this.enrichment.fingerprint(
              product,
              pipeline.images.filter(
                (i) =>
                  !i.error &&
                  (!i.excluded || i.excluded.code.startsWith('AI_')),
              ),
            ),
      );
    await this.audit(
      product,
      user.id,
      'fashion.studio.fix',
      { code, fields: writes.map((w) => w.field), before },
      { code, after: Object.fromEntries(writes.map((w) => [w.field, w.value])) },
    );
    return `${writes.map((w) => fieldLabel(w.field)).join(', ')} updated`;
  }

  /** Write one field; returns the previous value. */
  private writeField(
    product: CatalogProduct,
    pipeline: FashionListingPipeline | null,
    field: string,
    value: string,
  ): unknown {
    const v = value.trim();
    const attrs = {
      ...((product.verticalAttributes ?? {}) as Record<string, unknown>),
    };
    const photoUrl = () => {
      const img = pipeline?.images.find(
        (i) => i.hash === v || String(i.index) === v,
      );
      if (!img || !(product.imageUrls ?? []).includes(img.sourceUrl))
        throw new BadRequestException('Photo not found on this listing');
      return img.sourceUrl;
    };
    switch (true) {
      case field === 'title': {
        if (!v || v.length > EBAY_TITLE_MAX)
          throw new BadRequestException(
            `Title must be 1–${EBAY_TITLE_MAX} characters`,
          );
        const b = product.title;
        product.title = v;
        return b;
      }
      case field === 'description': {
        const b = product.description;
        product.description = v || null;
        return b;
      }
      case field === 'brand': {
        const b = product.brand;
        product.brand = v || null;
        attrs.brand = v;
        product.verticalAttributes =
          attrs as CatalogProduct['verticalAttributes'];
        return b;
      }
      case field === 'categoryId': {
        if (!/^\d{1,20}$/.test(v))
          throw new BadRequestException('Category must be an eBay category ID');
        const b = product.categoryId;
        product.categoryId = v;
        product.categoryName = null;
        return b;
      }
      case field === 'price': {
        const n = Number(v);
        if (!/^\d{1,7}(\.\d{1,2})?$/.test(v) || !(n > 0))
          throw new BadRequestException(
            'Price must be a positive amount, e.g. 24.99',
          );
        const b = product.price;
        product.price = Math.round(n * 100) / 100;
        return b;
      }
      case field === 'measurementsUnit': {
        // Confirms the unit of the imported measurements (the listing editor's
        // "Confirm inches / centimetres"); clears the build's unit check.
        const unit = measurementUnit(v);
        if (!unit)
          throw new BadRequestException('Measurement unit must be in or cm');
        const b = {
          measurementsUnit: attrs.measurementsUnit ?? null,
          _measurementUnitReviewRequired: attrs._measurementUnitReviewRequired ?? null,
        };
        attrs.measurementsUnit = unit;
        attrs._measurementUnitReviewRequired = false;
        attrs._confirmedKeys = [
          ...new Set([...((attrs._confirmedKeys as string[]) ?? []), 'measurementsUnit']),
        ];
        product.verticalAttributes =
          attrs as CatalogProduct['verticalAttributes'];
        return b;
      }
      case field === 'quantity': {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 9999)
          throw new BadRequestException('Quantity must be a whole number');
        const b = product.quantity;
        product.quantity = n;
        return b;
      }
      case field === 'leadPhoto': {
        const url = photoUrl();
        const b = [...(product.imageUrls ?? [])];
        product.imageUrls = [url, ...b.filter((u) => u !== url)];
        return b;
      }
      case field === 'dropPhoto': {
        const url = photoUrl();
        const b = [...(product.imageUrls ?? [])];
        if (b.length <= 1)
          throw new BadRequestException('Cannot remove the only photo');
        product.imageUrls = b.filter((u) => u !== url);
        attrs._studioRemovedImageUrls = [
          ...new Set([
            ...((attrs._studioRemovedImageUrls as string[]) ?? []),
            url,
          ]),
        ];
        product.verticalAttributes =
          attrs as CatalogProduct['verticalAttributes'];
        return b;
      }
      case field.startsWith('aspect:'): {
        const name = field.slice('aspect:'.length).trim();
        if (!name) throw new BadRequestException('Aspect name is missing');
        const key = attributeKeyForAspect(product, name);
        if (key) {
          const b = attrs[key] ?? null;
          attrs[key] = v;
          product.verticalAttributes =
            attrs as CatalogProduct['verticalAttributes'];
          return b;
        }
        const names = [...((attrs.customAspectNames as string[]) ?? [])];
        const values = [...((attrs.customAspectValues as string[]) ?? [])];
        const at = names.findIndex(
          (n) => n.toLowerCase() === name.toLowerCase(),
        );
        const b = at >= 0 ? values[at] : null;
        if (at >= 0) values[at] = v;
        else {
          names.push(name);
          values.push(v);
        }
        attrs.customAspectNames = names;
        attrs.customAspectValues = values;
        product.verticalAttributes =
          attrs as CatalogProduct['verticalAttributes'];
        return b;
      }
      default:
        throw new BadRequestException(
          `Field ${field} cannot be fixed from the report`,
        );
    }
  }

  /** Re-check (and, for live runs, publish) fixed rows as a follow-up run. */
  async recheck(
    user: User,
    runId: string,
    dto: { productIds: string[]; dryRun?: boolean; organizationId?: string },
  ) {
    const org = await this.org(user, dto.organizationId);
    const batch = await this.batchRepo.findOneBy({
      id: runId,
      organizationId: org,
      mode: 'studio',
    });
    if (!batch) throw new NotFoundException('Publish Studio run not found');
    const members = await this.itemRepo.find({
      where: { batchId: runId, catalogProductId: In(dto.productIds) },
    });
    const ids = members.map((m) => m.catalogProductId);
    if (!ids.length)
      throw new BadRequestException('Select rows of this run to re-check');
    return this.start(user, {
      catalogProductIds: ids,
      targets: [
        {
          ebayAccountId: batch.ebayAccountId!,
          marketplaceId: batch.marketplaceId ?? undefined,
          ...(batch.policyOverrides ?? {}),
        },
      ],
      dryRun: dto.dryRun ?? batch.dryRun,
      updateLiveProductIds: (batch.updateLiveProductIds ?? []).filter((id) =>
        ids.includes(id),
      ),
      organizationId: org,
      parentBatchId: batch.id,
    });
  }

  private async audit(
    product: CatalogProduct,
    userId: string,
    action: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ) {
    await this.auditRepo
      .save(
        this.auditRepo.create({
          organizationId: product.organizationId!,
          catalogProductId: product.id,
          userId,
          action,
          result: 'success',
          beforeSnapshot: before,
          afterSnapshot: after,
        }),
      )
      .catch(() => undefined);
  }
}
