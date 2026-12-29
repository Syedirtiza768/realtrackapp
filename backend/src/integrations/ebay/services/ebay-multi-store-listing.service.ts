import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { In, Repository } from 'typeorm';
import type { Queue } from 'bullmq';
import { EbayListingJob } from '../entities/ebay-listing-job.entity.js';
import { EbayListingJobTarget } from '../entities/ebay-listing-job-target.entity.js';
import { EbayListingValidationService } from './ebay-listing-validation.service.js';
import { CatalogPublishResolverService } from './catalog-publish-resolver.service.js';
import { ConnectedEbayAccount } from '../entities/connected-ebay-account.entity.js';
import { EbayTradingQuotaService } from './ebay-trading-quota.service.js';
import { EbayListingChannel } from '../entities/ebay-listing-channel.entity.js';
import { ListingBuilderService } from './listing-builder.service.js';

const MAX_BULK_LISTINGS = 500;
// Omni's own cap on listing/store publish targets per organization per UTC
// day. Raised from 5,000 to 20,000 on 2026-12-16 (user decision) once new
// Trading listings moved to AddItem's 100,000/day eBay pool.
const MAX_DAILY_PUBLISH_TARGETS = 20_000;
// Leave room in the shared Trading pool (reads, revisions, the cross-store
// sale sync) when a publish job will revise existing Trading listings. New
// listings are created with AddItem, which eBay meters in its own pool.
const TRADING_CALL_RESERVE = 100;

/** Trading calls a publish job will make, split by the eBay pool they use. */
type TradingTargetCounts = { creates: number; revises: number };

/** One planned publish target, as far as the Trading allowance cares. */
type PlannedTradingTarget = {
  ebayAccountId: string;
  marketplaceId: string;
  catalogProductId: string;
  sku?: string | null;
  vertical?: string | null;
};

type PublishTargetInput = {
  ebayAccountId: string;
  marketplaceId: string;
  fulfillmentPolicyId?: string;
  paymentPolicyId?: string;
  returnPolicyId?: string;
  merchantLocationKey?: string;
  requestedFulfillmentPolicyName?: string;
  requestedPaymentPolicyName?: string;
  requestedReturnPolicyName?: string;
};

function targetPolicyOverrides(target: Partial<PublishTargetInput>): Record<string, string> {
  const values: Record<string, string | undefined> = {
    fulfillmentPolicyId: target.fulfillmentPolicyId,
    paymentPolicyId: target.paymentPolicyId,
    returnPolicyId: target.returnPolicyId,
    merchantLocationKey: target.merchantLocationKey,
    requestedFulfillmentPolicyName: target.requestedFulfillmentPolicyName,
    requestedPaymentPolicyName: target.requestedPaymentPolicyName,
    requestedReturnPolicyName: target.requestedReturnPolicyName,
  };
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => typeof value === 'string' && value.trim()),
  ) as Record<string, string>;
}

const liveKey = (accountId: string, marketplaceId: string, productId: string) =>
  `${accountId}|${marketplaceId}|${productId}`;

/** Currency of an eBay site, for mirror rows that do not record their site. */
function siteCurrency(site: string): string {
  return site === 'GB'
    ? 'GBP'
    : site === 'AU'
      ? 'AUD'
      : site === 'CA'
        ? 'CAD'
        : site === 'US'
          ? 'USD'
          : 'EUR';
}

/** One store's result from `checkListingForStores`. */
export type ListingStoreCheck = {
  storeId: string;
  marketplaceId: string | null;
  status: 'ready' | 'warnings' | 'blocked';
  errors: string[];
  warnings: string[];
  /** What the worker would send: the row it publishes, title and price. */
  listing: {
    listingRecordId: string | null;
    title: string | null;
    price: number | null;
    currency: string | null;
    quantity: number | null;
    categoryId: string | null;
  } | null;
  /** Policies the listing would carry on this store (names; null = unknown). */
  policies: {
    shipping: string | null;
    return: string | null;
    payment: string | null;
  } | null;
};

@Injectable()
export class EbayMultiStoreListingService {
  constructor(
    @InjectRepository(EbayListingJob)
    private readonly jobRepo: Repository<EbayListingJob>,
    @InjectRepository(EbayListingJobTarget)
    private readonly targetRepo: Repository<EbayListingJobTarget>,
    @InjectRepository(ConnectedEbayAccount)
    private readonly accountRepo: Repository<ConnectedEbayAccount>,
    private readonly config: ConfigService,
    private readonly validation: EbayListingValidationService,
    private readonly publishResolver: CatalogPublishResolverService,
    @InjectQueue('ebay-listing-publish') private readonly publishQueue: Queue,
    private readonly tradingQuota: EbayTradingQuotaService,
    @InjectRepository(EbayListingChannel)
    private readonly channelRepo: Repository<EbayListingChannel>,
    @Optional() private readonly builder?: ListingBuilderService,
  ) {}

  /**
   * Pre-publish check for one listing and the chosen stores (Phase 3 slice 4,
   * owner decision D8, 2026-12-20). Runs what the publish worker runs for
   * each target — validation against the catalogue product, then a read-only
   * listing build from the selected row — and returns what each store would
   * get. Nothing is written to eBay and no job is created.
   */
  async checkListingForStores(input: {
    organizationId: string;
    listingId: string;
    storeIds: string[];
    policyOverrides?: Pick<
      PublishTargetInput,
      | 'requestedFulfillmentPolicyName'
      | 'requestedPaymentPolicyName'
      | 'requestedReturnPolicyName'
    >;
  }): Promise<{ results: ListingStoreCheck[] }> {
    if (!this.builder) throw new Error('Listing builder is not available');
    const resolved = await this.publishResolver.resolve(input.listingId);
    if (!resolved) {
      throw new NotFoundException(
        'Catalog product or listing record not found',
      );
    }
    const catalogProductId = resolved.snapshot.catalogProductId;
    const storeIds = [...new Set(input.storeIds)];
    const accounts = await this.accountRepo.find({
      where: {
        organizationId: input.organizationId,
        primaryStoreId: In(storeIds),
        connectionStatus: 'active',
      },
      relations: ['primaryStore', 'marketplaces'],
    });
    const policyOverrides = targetPolicyOverrides(input.policyOverrides ?? {});

    const results: ListingStoreCheck[] = [];
    for (const storeId of storeIds) {
      const account = accounts.find((a) => a.primaryStoreId === storeId);
      if (!account) {
        results.push({
          storeId,
          marketplaceId: null,
          status: 'blocked',
          errors: ['This store is not an active eBay store in this workspace'],
          warnings: [],
          listing: null,
          policies: null,
        });
        continue;
      }
      const marketplaceId = this.accountMarketplace(account);
      const v = await this.validation.validatePublish({
        organizationId: input.organizationId,
        catalogProductId,
        ebayAccountId: account.id,
        marketplaceId,
        policyOverrides,
      });
      const built = await this.builder.build({
        catalogProductId,
        sourceListingId: input.listingId,
        ebayAccountId: account.id,
        marketplaceId,
        listingRecordId: input.listingId,
        storeId,
        policyOverrides,
        readOnly: true,
      });
      const errors = [...new Set([...v.errors, ...built.blockingErrors])];
      const warnings = [...new Set([...v.warnings, ...built.warnings])];
      const req = built.publishRequest;
      results.push({
        storeId,
        marketplaceId,
        status: errors.length
          ? 'blocked'
          : warnings.length
            ? 'warnings'
            : 'ready',
        errors,
        warnings,
        listing: req
          ? {
              listingRecordId: req.listingId ?? null,
              title: req.title ?? null,
              price: req.price ?? null,
              currency: req.currency ?? null,
              quantity: req.quantity ?? null,
              categoryId: req.categoryId ?? null,
            }
          : null,
        policies: req ? (built.policyNames ?? null) : null,
      });
    }
    return { results };
  }

  private dailyTargetLimit(): number {
    const configured = Number(
      this.config.get<string>('EBAY_DAILY_PUBLISH_TARGET_LIMIT', '20000'),
    );
    if (!Number.isFinite(configured)) return MAX_DAILY_PUBLISH_TARGETS;
    return Math.min(
      MAX_DAILY_PUBLISH_TARGETS,
      Math.max(1, Math.floor(configured)),
    );
  }

  private accountMarketplace(
    account: ConnectedEbayAccount,
    marketplaceByStore?: Record<string, string>,
  ): string {
    return (
      marketplaceByStore?.[account.primaryStoreId] ??
      account.primaryStore?.ebayMarketplaceId ??
      (typeof account.primaryStore?.config?.marketplace === 'string'
        ? account.primaryStore.config.marketplace
        : 'EBAY_US')
    );
  }

  private async countTodayTargets(organizationId: string): Promise<number> {
    const dayStart = new Date();
    dayStart.setUTCHours(0, 0, 0, 0);
    return this.targetRepo
      .createQueryBuilder('target')
      .innerJoin(EbayListingJob, 'job', 'job.id = target.listingJobId')
      .where('job.organizationId = :organizationId', { organizationId })
      .andWhere('job.jobType = :jobType', { jobType: 'publish' })
      .andWhere('target.createdAt >= :dayStart', { dayStart })
      .getCount();
  }

  /**
   * How many of these native-store targets will call the Trading API, and
   * which pool each call draws on.
   *
   * A target whose listing already exists on that store as a Trading-only
   * listing (a listing ID with no Inventory offer) is revised with
   * ReviseFixedPriceItem, in the shared pool. Otherwise a non-fashion target
   * creates a new listing with AddItem (its own pool). Fashion publishes
   * through the Inventory API (see `shouldUseTradingApi` in
   * channels/ebay/ebay-publish.service.ts), so a fashion target only calls
   * Trading when it revises a Trading-only listing.
   */
  private async countTradingTargets(
    targets: PlannedTradingTarget[],
  ): Promise<TradingTargetCounts> {
    if (!targets.length) return { creates: 0, revises: 0 };

    const accountIds = [...new Set(targets.map((t) => t.ebayAccountId))];
    const productIds = [...new Set(targets.map((t) => t.catalogProductId))];
    const skus = [
      ...new Set(
        targets
          .map((t) => t.sku?.trim())
          .filter((sku): sku is string => Boolean(sku)),
      ),
    ];
    const query = this.channelRepo
      .createQueryBuilder('channel')
      .select([
        'channel.ebayAccountId',
        'channel.marketplaceId',
        'channel.catalogProductId',
        'channel.internalSku',
      ])
      .where('channel.ebayAccountId IN (:...accountIds)', { accountIds })
      .andWhere('channel.listingId IS NOT NULL')
      .andWhere('channel.offerId IS NULL');
    if (skus.length) {
      query.andWhere(
        '(channel.catalogProductId IN (:...productIds) OR channel.internalSku IN (:...skus))',
        { productIds, skus },
      );
    } else {
      query.andWhere('channel.catalogProductId IN (:...productIds)', {
        productIds,
      });
    }
    const tradingOnly = await query.getMany();
    const revisesTradingListing = (t: PlannedTradingTarget) =>
      tradingOnly.some(
        (c) =>
          c.ebayAccountId === t.ebayAccountId &&
          c.marketplaceId === t.marketplaceId &&
          (c.catalogProductId === t.catalogProductId ||
            (Boolean(t.sku?.trim()) && c.internalSku === t.sku?.trim())),
      );

    let creates = 0;
    let revises = 0;
    for (const target of targets) {
      if (revisesTradingListing(target)) revises += 1;
      else if (target.vertical !== 'fashion') creates += 1;
    }
    return { creates, revises };
  }

  private async assertTradingCapacity(
    counts: TradingTargetCounts,
  ): Promise<void> {
    if (counts.revises > 0) {
      const shared = await this.tradingQuota.getPublishCapacity();
      if (counts.revises + TRADING_CALL_RESERVE > shared.remaining) {
        throw new BadRequestException(
          `eBay Trading API allowance is low (${shared.remaining} call(s) remaining ` +
            `in the shared pool; ${counts.revises} existing listing(s) to revise). ` +
            `Publishing is paused until the allowance resets at ${shared.reset.toISOString()}.`,
        );
      }
    }
    if (counts.creates > 0) {
      const create = await this.tradingQuota.getCreateCapacity();
      // Queued non-fashion targets will mostly create listings too. Fashion
      // targets publish through the Inventory API and hold back no AddItem
      // calls.
      const inFlight = await this.targetRepo
        .createQueryBuilder('target')
        .where('target.status IN (:...statuses)', {
          statuses: ['pending', 'processing'],
        })
        .andWhere("(target.vertical IS NULL OR target.vertical <> 'fashion')")
        .getCount();
      if (counts.creates + inFlight > create.remaining) {
        throw new BadRequestException(
          `eBay Trading API allowance is low (${create.remaining} AddItem call(s) remaining, ` +
            `${inFlight} publish target(s) already queued). Publishing is paused ` +
            `until the allowance resets at ${create.reset.toISOString()}.`,
        );
      }
    }
  }

  async createBulkPublishJob(input: {
    organizationId: string;
    requestedByUserId: string;
    listingIds: string[];
    storeIds: string[];
    policyOverrides?: Pick<PublishTargetInput, 'requestedFulfillmentPolicyName' | 'requestedPaymentPolicyName' | 'requestedReturnPolicyName'>;
    policyOverridesByStore?: Record<string, Pick<PublishTargetInput, 'requestedFulfillmentPolicyName' | 'requestedPaymentPolicyName' | 'requestedReturnPolicyName'>>;
    marketplaceByStore?: Record<string, string>;
    idempotencyKey?: string;
    skipLive?: boolean;
  }): Promise<{
    job: EbayListingJob;
    targetCount: number;
    dailyLimit: number;
    dailyUsed: number;
    skipped: Array<{ listingId: string; reason: string }>;
  }> {
    const listingIds = [...new Set(input.listingIds)];
    const storeIds = [...new Set(input.storeIds)];
    if (!listingIds.length || !storeIds.length) {
      throw new BadRequestException(
        'At least one listing and one target store are required',
      );
    }
    if (listingIds.length > MAX_BULK_LISTINGS) {
      throw new BadRequestException(
        `A single bulk publish job supports at most ${MAX_BULK_LISTINGS} listings`,
      );
    }

    if (input.idempotencyKey) {
      const existing = await this.jobRepo.findOne({
        where: {
          organizationId: input.organizationId,
          idempotencyKey: input.idempotencyKey,
        },
      });
      if (existing) {
        const targetCount = await this.targetRepo.count({
          where: { listingJobId: existing.id },
        });
        const dailyUsed = await this.countTodayTargets(input.organizationId);
        return {
          job: existing,
          targetCount,
          dailyLimit: this.dailyTargetLimit(),
          dailyUsed,
          skipped: [],
        };
      }
    }

    const accounts = await this.accountRepo.find({
      where: {
        organizationId: input.organizationId,
        primaryStoreId: In(storeIds),
        connectionStatus: 'active',
      },
      relations: ['primaryStore', 'marketplaces'],
    });
    const accountByStore = new Map(
      accounts.map((account) => [account.primaryStoreId, account]),
    );
    const missingStores = storeIds.filter((id) => !accountByStore.has(id));
    if (missingStores.length) {
      throw new BadRequestException(
        `${missingStores.length} selected store(s) are not active eBay stores in this organization`,
      );
    }
    for (const [storeId, marketplaceId] of Object.entries(
      input.marketplaceByStore ?? {},
    )) {
      const account = accountByStore.get(storeId);
      if (
        !account?.marketplaces?.some(
          (marketplace) =>
            marketplace.enabled && marketplace.marketplaceId === marketplaceId,
        )
      ) {
        throw new BadRequestException(
          'The requested marketplace is not enabled for the selected eBay store',
        );
      }
    }

    const resolvedProducts: Array<{
      sourceListingId: string;
      catalogProductId: string;
      sku: string | null;
      vertical: import('../../../verticals/vertical.types.js').ProductVertical;
    }> = [];
    const skipped: Array<{ listingId: string; reason: string }> = [];
    for (const listingId of listingIds) {
      const resolved = await this.publishResolver.resolve(listingId);
      if (!resolved) {
        skipped.push({
          listingId,
          reason: `Catalog product or listing record ${listingId} was not found`,
        });
        continue;
      }
      resolvedProducts.push({
        sourceListingId: listingId,
        catalogProductId: resolved.snapshot.catalogProductId,
        sku: resolved.snapshot.sku ?? null,
        vertical: resolved.snapshot.vertical ?? 'automotive',
      });
    }

    if (!resolvedProducts.length) {
      throw new BadRequestException(
        `None of the ${listingIds.length} selected listing(s) could be resolved to a catalog product`,
      );
    }

    const planned = resolvedProducts.flatMap((product) =>
      accounts.map((account) => ({
        product,
        account,
        marketplaceId: this.accountMarketplace(
          account,
          input.marketplaceByStore,
        ),
      })),
    );
    const live = await this.findLiveListings(planned);
    // Without skipLive a live listing is updated in place. The publish path
    // can only do that through Omni's own channel record: a listing known only
    // from the eBay mirror would be created a second time, so it is left alone.
    // Fashion publishes through the Inventory API, which finds its offer by SKU.
    const liveSkip = (row: (typeof planned)[number]) => {
      const found = live.get(
        liveKey(
          row.account.id,
          row.marketplaceId,
          row.product.catalogProductId,
        ),
      );
      if (!found) return undefined;
      if (input.skipLive) {
        return {
          itemId: found.itemId,
          warning: 'Skipped: this part is already live on this store.',
        };
      }
      if (found.updatable || row.product.vertical === 'fashion') {
        return undefined;
      }
      return {
        itemId: found.itemId,
        warning:
          'Not updated: this live listing was not published from Omni Core. Change it in Published Listings.',
      };
    };
    const liveItemId = (row: (typeof planned)[number]) => liveSkip(row)?.itemId;
    const toSend = planned.filter((row) => !liveItemId(row));

    const requestedTargets = toSend.length;
    const dailyLimit = this.dailyTargetLimit();
    const dailyUsed = await this.countTodayTargets(input.organizationId);
    if (dailyUsed + requestedTargets > dailyLimit) {
      throw new BadRequestException(
        `Daily eBay publish limit exceeded: ${dailyUsed} target(s) already submitted, ${requestedTargets} requested, ${dailyLimit} maximum.`,
      );
    }

    await this.assertTradingCapacity(
      await this.countTradingTargets(
        toSend
          .filter((row) => row.account.connectionSource === 'native_oauth')
          .map(({ product, account, marketplaceId }) => ({
            ebayAccountId: account.id,
            marketplaceId,
            catalogProductId: product.catalogProductId,
            sku: product.sku,
            vertical: product.vertical,
          })),
      ),
    );

    const savedJob = await this.jobRepo.save(
      this.jobRepo.create({
        organizationId: input.organizationId,
        requestedByUserId: input.requestedByUserId,
        jobType: 'publish',
        status: 'pending',
        idempotencyKey: input.idempotencyKey ?? null,
      }),
    );
    const targets = planned.map((row) => {
      const { product, account, marketplaceId } = row;
      const storePolicyOverrides = targetPolicyOverrides(
        input.policyOverridesByStore?.[account.primaryStoreId] ??
          input.policyOverrides ??
          {},
      );
      const existingListingId = liveItemId(row);
      return this.targetRepo.create({
        listingJobId: savedJob.id,
        catalogProductId: product.catalogProductId,
        ebayAccountId: account.id,
        vertical: product.vertical,
        marketplaceId,
        status: existingListingId ? 'skipped' : 'pending',
        resultPayload: {
          sourceListingId: product.sourceListingId,
          ...(Object.keys(storePolicyOverrides).length
            ? { policyOverrides: storePolicyOverrides }
            : {}),
          // The same fields the worker writes for a listing eBay reports as
          // already published, so progress counts the store as live.
          ...(existingListingId
            ? {
                listingId: existingListingId,
                duplicateExistingListingId: existingListingId,
                warnings: [liveSkip(row)!.warning],
              }
            : {}),
        },
      });
    });
    const savedTargets = await this.targetRepo.save(targets, { chunk: 500 });
    const queued = savedTargets.filter((target) => target.status !== 'skipped');
    // No worker will run for an all-skipped job, so close it here.
    if (!queued.length) {
      savedJob.status = 'completed';
      await this.jobRepo.update(savedJob.id, { status: 'completed' });
    }
    await this.publishQueue.addBulk(
      queued.map((target) => ({
        name: 'publish-target',
        data: { targetId: target.id },
        opts: {
          attempts: 4,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      })),
    );

    return {
      job: savedJob,
      targetCount: savedTargets.length,
      dailyLimit,
      dailyUsed: dailyUsed + queued.length,
      skipped,
    };
  }

  /**
   * Which planned targets already have a live listing, keyed by `liveKey`,
   * with its eBay item id and whether Omni holds the channel record needed to
   * update it. Reads Omni's own publish records and the listing
   * mirror, so a listing made elsewhere since the last mirror sync is missed.
   * A listing on another eBay site does not count.
   */
  private async findLiveListings(
    planned: Array<{
      account: ConnectedEbayAccount;
      marketplaceId: string;
      product: { catalogProductId: string; sku: string | null };
    }>,
  ): Promise<Map<string, { itemId: string; updatable: boolean }>> {
    const accountIds = [...new Set(planned.map((row) => row.account.id))];
    const productIds = [
      ...new Set(planned.map((row) => row.product.catalogProductId)),
    ];
    const skus = [
      ...new Set(
        planned.flatMap((row) => (row.product.sku ? [row.product.sku] : [])),
      ),
    ];

    const channels = await this.channelRepo.find({
      where: {
        ebayAccountId: In(accountIds),
        catalogProductId: In(productIds),
        listingStatus: 'published',
      },
    });
    const mirrored: Array<{
      ebayAccountId: string;
      sku: string;
      itemId: string;
      site: string | null;
      currency: string | null;
    }> = skus.length
      ? await this.targetRepo.manager.query(
          `SELECT ebay_account_id AS "ebayAccountId", sku, ebay_item_id AS "itemId",
                  listing_site AS site, currency
             FROM ebay_published_listings
            WHERE ebay_account_id = ANY($1::uuid[])
              AND sku = ANY($2::text[])
              AND listing_status = 'active'`,
          [accountIds, skus],
        )
      : [];

    const live = new Map<string, { itemId: string; updatable: boolean }>();
    for (const { account, marketplaceId, product } of planned) {
      const key = liveKey(account.id, marketplaceId, product.catalogProductId);
      const channel = channels.find(
        (row) =>
          row.ebayAccountId === account.id &&
          row.marketplaceId === marketplaceId &&
          row.catalogProductId === product.catalogProductId &&
          row.listingId,
      );
      const site = marketplaceId.replace(/^EBAY_(MOTORS_)?/, '');
      const listing = channel
        ? null
        : mirrored.find(
            (row) =>
              row.ebayAccountId === account.id &&
              row.sku === product.sku &&
              (row.site
                ? row.site === site ||
                  (site === 'US' && row.site === 'eBayMotors')
                : row.currency === siteCurrency(site)),
          );
      const itemId = channel?.listingId ?? listing?.itemId;
      if (itemId) live.set(key, { itemId, updatable: Boolean(channel) });
    }
    return live;
  }

  /** Resolve catalog browse id (listing or catalog) to a catalog_products FK id. */
  private async resolveCanonicalProductId(
    productRefId: string,
  ): Promise<string> {
    const resolved = await this.publishResolver.resolve(productRefId);
    if (!resolved) {
      throw new BadRequestException(
        'Catalog product or listing record not found',
      );
    }
    return resolved.snapshot.catalogProductId;
  }

  async validateTargets(input: {
    organizationId: string;
    catalogProductId: string;
    targets: PublishTargetInput[];
  }) {
    const results: Record<string, unknown>[] = [];
    for (const t of input.targets) {
      const key = `${t.ebayAccountId}:${t.marketplaceId}`;
      const v = await this.validation.validatePublish({
        organizationId: input.organizationId,
        catalogProductId: input.catalogProductId,
        ebayAccountId: t.ebayAccountId,
        marketplaceId: t.marketplaceId,
        policyOverrides: targetPolicyOverrides(t),
      });
      results.push({ key, ...v });
    }
    return { results };
  }

  async createPublishJob(input: {
    organizationId: string;
    requestedByUserId: string;
    catalogProductId: string;
    sourceListingId?: string;
    targets: PublishTargetInput[];
    idempotencyKey?: string;
  }): Promise<{
    job: EbayListingJob;
    skipped: {
      ebayAccountId: string;
      marketplaceId: string;
      errors: string[];
    }[];
  }> {
    if (!input.targets.length) {
      throw new BadRequestException('At least one target store is required');
    }

    const canonicalProductId = await this.resolveCanonicalProductId(
      input.catalogProductId,
    );
    const source = await this.publishResolver.resolve(
      input.sourceListingId ?? input.catalogProductId,
    );
    const vertical = source?.snapshot.vertical ?? 'automotive';

    const eligible: { ebayAccountId: string; marketplaceId: string }[] = [];
    const skipped: {
      ebayAccountId: string;
      marketplaceId: string;
      errors: string[];
    }[] = [];
    for (const t of input.targets) {
      const v = await this.validation.validatePublish({
        organizationId: input.organizationId,
        catalogProductId: input.catalogProductId,
        ebayAccountId: t.ebayAccountId,
        marketplaceId: t.marketplaceId,
        policyOverrides: targetPolicyOverrides(t),
      });
      if (v.status === 'blocked') {
        skipped.push({
          ebayAccountId: t.ebayAccountId,
          marketplaceId: t.marketplaceId,
          errors: v.errors,
        });
      } else {
        eligible.push(t);
      }
    }
    if (!eligible.length) {
      const detail = skipped
        .flatMap((row) => row.errors)
        .filter((message) => typeof message === 'string' && message.trim())
        .slice(0, 8)
        .join('; ');
      throw new BadRequestException({
        message: detail
          ? `No targets passed validation — ${detail}`
          : 'No targets passed validation — fix errors or deselect blocked stores.',
        failures: skipped,
      });
    }

    if (input.idempotencyKey) {
      const existing = await this.jobRepo.findOne({
        where: {
          organizationId: input.organizationId,
          idempotencyKey: input.idempotencyKey,
        },
      });
      if (existing) return { job: existing, skipped: [] };
    }

    const nativeAccounts = await this.accountRepo.find({
      where: {
        organizationId: input.organizationId,
        id: In(eligible.map((target) => target.ebayAccountId)),
        connectionSource: 'native_oauth',
      },
    });
    await this.assertTradingCapacity(
      await this.countTradingTargets(
        eligible
          .filter((target) =>
            nativeAccounts.some((account) => account.id === target.ebayAccountId),
          )
          .map((target) => ({
            ebayAccountId: target.ebayAccountId,
            marketplaceId: target.marketplaceId,
            catalogProductId: canonicalProductId,
            sku: source?.snapshot.sku ?? null,
            vertical,
          })),
      ),
    );

    const job = this.jobRepo.create({
      organizationId: input.organizationId,
      requestedByUserId: input.requestedByUserId,
      jobType: 'publish',
      status: 'pending',
      idempotencyKey: input.idempotencyKey ?? null,
    });
    const savedJob = await this.jobRepo.save(job);

    const targets: EbayListingJobTarget[] = [];
    for (const t of eligible) {
      const row = this.targetRepo.create({
        listingJobId: savedJob.id,
        catalogProductId: canonicalProductId,
        vertical,
        ebayAccountId: t.ebayAccountId,
        marketplaceId: t.marketplaceId,
        status: 'pending',
        resultPayload: {
          sourceListingId: input.sourceListingId ?? input.catalogProductId,
          ...(Object.keys(targetPolicyOverrides(t)).length
            ? { policyOverrides: targetPolicyOverrides(t) }
            : {}),
        },
      });
      targets.push(await this.targetRepo.save(row));
    }

    for (const t of targets) {
      await this.publishQueue.add(
        'publish-target',
        { targetId: t.id },
        { removeOnComplete: 100, removeOnFail: 50 },
      );
    }

    return { job: savedJob, skipped };
  }

  async getJob(jobId: string, organizationId: string): Promise<EbayListingJob> {
    const job = await this.jobRepo.findOne({
      where: { id: jobId, organizationId },
    });
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  async getJobTargets(jobId: string, organizationId: string) {
    const job = await this.getJob(jobId, organizationId);
    const rows = await this.targetRepo.find({
      where: { listingJobId: job.id },
      relations: ['ebayAccount', 'ebayAccount.primaryStore'],
      order: { createdAt: 'ASC' },
    });
   return rows.map((t) => {
     const payload = t.errorPayload as { message?: unknown; errors?: unknown } | null;
      const directMessage = typeof payload?.message === 'string' && payload.message.trim() ? payload.message.trim() : null;
      const errorMessage = directMessage || (Array.isArray(payload?.errors)
        ? payload.errors.map((error) => typeof error === 'string' ? error : (error as { message?: unknown })?.message).filter((message): message is string => typeof message === 'string' && message.trim().length > 0).join('; ') || null
        : null);
     return {
      id: t.id,
      catalogProductId: t.catalogProductId,
      ebayAccountId: t.ebayAccountId,
      marketplaceId: t.marketplaceId,
      vertical: t.vertical,
      storeId: t.ebayAccount?.primaryStoreId ?? null,
      storeName: t.ebayAccount?.primaryStore?.storeName ?? null,
      status: t.status,
      resultPayload: t.resultPayload,
      errorPayload: t.errorPayload,
        errorMessage,
        lastErrorMessage: errorMessage,
      };
    });
  }
}
