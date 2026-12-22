import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Optional } from '@nestjs/common';
import { FashionListingsService } from '../../../verticals/fashion-listings.service.js';
import { Job } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CatalogProduct } from '../../../catalog-import/entities/catalog-product.entity.js';
import { EbayListingJobTarget } from '../entities/ebay-listing-job-target.entity.js';
import { EbayListingJob } from '../entities/ebay-listing-job.entity.js';
import { ConnectedEbayAccount } from '../entities/connected-ebay-account.entity.js';
import { EbayListingChannel } from '../entities/ebay-listing-channel.entity.js';
import { EbayListingValidationService } from '../services/ebay-listing-validation.service.js';
import { ListingBuilderService } from '../services/listing-builder.service.js';
import { CatalogPublishResolverService } from '../services/catalog-publish-resolver.service.js';
import { EbayPublishService } from '../../../channels/ebay/ebay-publish.service.js';
import { capEbayPublishQuantity } from '../../../channels/ebay/ebay-publish-quantity.util.js';
import { Store } from '../../../channels/entities/store.entity.js';
import type { PublishErrorPayload } from '../../sellerpundit/sellerpundit.types.js';

class RetriablePublishError extends Error {}

export function isTransientPublishFailure(message: string): boolean {
  const normalized = message.toLowerCase();
  const permanentMarkers = [
    '21919474',
    '21919233',
    'inventory-based listing management is not currently supported',
    'already have on ebay',
    'identical items from the same seller',
    'selling limit',
    'only approved sellers',
    'do not relist',
    'policy violation',
    'policy restriction',
    'airbag',
    'mis-categor',
    'select a different category',
    'invalid category',
    'invalid item condition',
    'missing business policy',
    'sku collision',
    'srm_his_wh_location_mismatch_inventory_block',
    '1276646',
    'forward-deployed item',
    'forward deployed item',
    'overseas warehouse block policy',
    'overseas-warehouse-block-policy-authorization',
    'different from your registered address',
    'shipping from overseas warehouses',
    'ship from overseas warehouses',
    'verify ebay before retrying',
  ];
  if (permanentMarkers.some((marker) => normalized.includes(marker))) {
    return false;
  }

  return [
    'product not found',
    'availability not found',
    'this offer is not available',
    '25713',
    'cannot revise listing',
    'try again later',
    'core inventory service internal error',
    'status code 500',
    'status code 502',
    'status code 503',
    'status code 504',
    'temporarily unavailable',
    'service unavailable',
    'connection reset',
    'socket hang up',
    'upstream connect error',
    'timed out',
    'timeout',
    'rate limit',
    'too many requests',
  ].some((marker) => normalized.includes(marker));
}

/**
 * eBay's per-account monthly selling limit (Trading 21919188: "reached the
 * amount you can list ... USD 4,000,000.00 in total sales this month", or the
 * item-count variant). It holds for every listing on that account until the
 * seller gets higher limits or the month rolls over, so the rest of a bulk
 * job for that account is not sent to eBay.
 */
export function isEbaySellingLimitError(message: string): boolean {
  return (
    /\(21919188\)/.test(message) ||
    /reached the (amount|number of items) you can list/i.test(message)
  );
}

export const SELLING_LIMIT_SKIP_MESSAGE =
  'Not sent to eBay: this eBay account reached its monthly selling limit earlier in this publish run. Ask eBay for higher selling limits (Seller Hub, or https://www.ebay.com/help/selling/listings/selling-limits?id=4107), then publish again.';

/**
 * Extract the existing eBay item ID from a duplicate-listing response.
 * Only parse messages that explicitly identify an existing eBay listing so
 * unrelated numeric values in API errors cannot be treated as item IDs.
 */
export function extractExistingEbayListingId(message: string): string | null {
  if (!/already have on eBay/i.test(message)) return null;
  return message.match(/\((\d{9,})\)/)?.[1] ?? null;
}

@Processor('ebay-listing-publish', { concurrency: 5 })
export class EbayListingPublishProcessor extends WorkerHost {
  private readonly logger = new Logger(EbayListingPublishProcessor.name);

  constructor(
    @InjectRepository(EbayListingJobTarget)
    private readonly targetRepo: Repository<EbayListingJobTarget>,
    @InjectRepository(EbayListingJob)
    private readonly jobRepo: Repository<EbayListingJob>,
    @InjectRepository(ConnectedEbayAccount)
    private readonly accountRepo: Repository<ConnectedEbayAccount>,
    @InjectRepository(EbayListingChannel)
    private readonly channelRepo: Repository<EbayListingChannel>,
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
    private readonly validation: EbayListingValidationService,
    private readonly builder: ListingBuilderService,
    private readonly publishResolver: CatalogPublishResolverService,
    private readonly ebayPublish: EbayPublishService,
    @Optional() private readonly fashion?: FashionListingsService,
  ) {
    super();
  }

  async process(job: Job<{ targetId: string }>): Promise<void> {
    const target = await this.targetRepo.findOne({
      where: { id: job.data.targetId },
      relations: ['listingJob', 'ebayAccount'],
    });
    if (!target) {
      this.logger.warn(`Missing publish target ${job.data.targetId}`);
      return;
    }

    const listingJob = target.listingJob;
    const account = target.ebayAccount;

    if (!target.catalogProductId || !account) {
      await this.targetRepo.update(target.id, {
        status: 'failed',
        errorPayload: {
          source: 'internal',
          stage: 'precondition',
          message: !target.catalogProductId
            ? 'Catalog product was deleted before publish could run'
            : 'eBay account was disconnected before publish could run',
          errors: [
            !target.catalogProductId
              ? `catalogProductId is null for target ${target.id}`
              : `ebayAccountId ${target.ebayAccountId ?? 'null'} no longer exists`,
          ],
        } satisfies PublishErrorPayload,
      });
      await this.refreshJobStatus(listingJob.id);
      return;
    }

    const catalogProductId = target.catalogProductId;
    const ebayAccountId = target.ebayAccountId!;
    const policyOverrides =
      target.resultPayload?.policyOverrides &&
      typeof target.resultPayload.policyOverrides === 'object'
        ? (target.resultPayload.policyOverrides as Record<string, unknown>)
        : undefined;

    if (await this.skipIfSellingLimitReached(target.id, listingJob.id, ebayAccountId)) {
      return;
    }

    await this.jobRepo.update(listingJob.id, { status: 'processing' });

    await this.targetRepo.update(target.id, { status: 'processing' });

    try {
      const v = await this.validation.validatePublish({
        organizationId: listingJob.organizationId,
        catalogProductId,
        ebayAccountId,
        marketplaceId: target.marketplaceId,
        policyOverrides,
      });

      if (v.status === 'blocked') {
        await this.targetRepo.update(target.id, {
          status: 'failed',
          errorPayload: {
            source: 'internal',
            stage: 'validation',
            message: 'Publish validation blocked',
            errors: v.errors,
            warnings: v.warnings,
          } satisfies PublishErrorPayload,
        });
        await this.refreshJobStatus(listingJob.id);
        return;
      }

      const store = await this.storeRepo.findOneBy({
        id: account.primaryStoreId,
      });
      if (!store) {
        await this.targetRepo.update(target.id, {
          status: 'failed',
          errorPayload: { message: 'Primary store missing' },
        });
        await this.refreshJobStatus(listingJob.id);
        return;
      }

      if (store.ebayMarketplaceId !== target.marketplaceId) {
        store.config = {
          ...(store.config ?? {}),
          marketplace: target.marketplaceId,
        };
        store.ebayMarketplaceId = target.marketplaceId;
        await this.storeRepo.save(store);
      }

      const resolved = await this.publishResolver.resolve(catalogProductId);
      const sourceListingId =
        typeof target.resultPayload?.sourceListingId === 'string'
          ? target.resultPayload.sourceListingId
          : undefined;
      const built = await this.builder.build({
        catalogProductId,
        sourceListingId,
        ebayAccountId,
        marketplaceId: target.marketplaceId,
        listingRecordId:
          sourceListingId ??
          resolved?.snapshot.listingRecordId ??
          catalogProductId,
        storeId: account.primaryStoreId,
        vertical: target.vertical ?? undefined,
        policyOverrides,
      });

      if (built.blockingErrors.length) {
        await this.targetRepo.update(target.id, {
          status: 'failed',
          errorPayload: {
            source: 'internal',
            stage: 'build',
            message: 'Listing build failed',
            errors: built.blockingErrors,
          } satisfies PublishErrorPayload,
        });
        await this.refreshJobStatus(listingJob.id);
        return;
      }

      const isFashion =
        target.vertical === 'fashion' ||
        resolved?.snapshot.vertical === 'fashion';
      if (isFashion) {
        if (!this.fashion)
          throw new Error('Fashion publishing safeguards unavailable');
        await this.fashion.assertApproved(
          catalogProductId,
          listingJob.organizationId,
        );
      }
      // Re-check right before the eBay call: up to `concurrency` targets of
      // the same job build in parallel, and one may have hit the limit since.
      if (await this.skipIfSellingLimitReached(target.id, listingJob.id, ebayAccountId)) {
        return;
      }
      const results = await this.ebayPublish.publish({
        ...built.publishRequest,
        ...(target.resultPayload?.allowWithoutFitment === true
          ? { allowWithoutFitment: true }
          : {}),
      });
      const r = results[0];
      if (r?.success) {
        await this.targetRepo.update(target.id, {
          status: 'success',
          resultPayload: {
            ...(target.resultPayload ?? {}),
            offerId: r.offerId,
            listingId: r.listingId,
            warnings: [
              ...v.warnings,
              ...built.warnings,
              ...(r.warnings ?? []),
            ],
          },
        });

        let ch = await this.channelRepo.findOne({
          where: {
            organizationId: listingJob.organizationId,
            catalogProductId,
            ebayAccountId,
            marketplaceId: target.marketplaceId,
          },
        });
        if (!ch) {
          ch = this.channelRepo.create({
            organizationId: listingJob.organizationId,
            catalogProductId,
            ebayAccountId,
            marketplaceId: target.marketplaceId,
          });
        }
        ch.vertical = built.publishRequest.vertical ?? target.vertical ?? null;
        ch.internalSku = built.publishRequest.sku;
        // Trading API listings are intentionally not represented as Inventory
        // API SKUs. Keeping this null is how sync/revise paths distinguish the
        // Seller Hub-editable legacy listing model from Inventory listings.
        ch.ebayInventorySku = r.offerId
          ? r.effectiveSku ?? built.publishRequest.sku
          : null;
        ch.offerId = r.offerId ?? null;
        ch.listingId = r.listingId ?? null;
        ch.listingUrl =
          r.listingId != null
            ? `https://www.ebay.com/itm/${r.listingId}`
            : null;
        ch.channelPrice = String(built.publishRequest.price);
        ch.channelQuantity = capEbayPublishQuantity(
          built.publishRequest.quantity,
        );
        ch.listingStatus = 'published';
        ch.publishedAt = new Date();
        ch.lastErrorCode = null;
        ch.lastErrorMessage = null;
        await this.channelRepo.save(ch);
        if (r.listingId) {
          await this.linkCatalogEbayItemId(catalogProductId, r.listingId);
        }
        // A quarantine/edit may commit while the remote publish request is in flight.
        if (isFashion) {
          const containment = await this.fashion!.containIfBlocked(
            ch,
            listingJob.requestedByUserId,
          );
          if (containment)
            await this.targetRepo.update(target.id, {
              status: 'failed',
              errorPayload: {
                message: 'Fashion approval changed during publication',
                containment,
              },
            });
        }
      } else {
        const message = r?.error ?? 'Publish failed';
        const existingListingId = extractExistingEbayListingId(message);
        if (existingListingId) {
          const existingChannel = await this.channelRepo.findOne({
            where: {
              ebayAccountId,
              marketplaceId: target.marketplaceId,
              listingId: existingListingId,
              listingStatus: 'published',
            },
          });
          if (existingChannel) {
            const existingWarnings = Array.isArray(
              target.resultPayload?.warnings,
            )
              ? (target.resultPayload.warnings as unknown[]).filter(
                  (warning): warning is string => typeof warning === 'string',
                )
              : [];
            await this.targetRepo.update(target.id, {
              status: 'skipped',
              resultPayload: {
                ...(target.resultPayload ?? {}),
                listingId: existingListingId,
                duplicateExistingListingId: existingListingId,
                duplicateExistingChannelId: existingChannel.id,
                warnings: [
                  ...existingWarnings,
                  'Skipped duplicate publish because the matching eBay listing is already published on this account.',
                ],
              },
              errorPayload: null,
            });
            await this.linkCatalogEbayItemId(
              catalogProductId,
              existingListingId,
            );
            this.logger.warn(
              `Skipped duplicate publish target ${target.id}: eBay listing ${existingListingId} is already published in channel ${existingChannel.id}`,
            );
            await this.refreshJobStatus(listingJob.id);
            return;
          }
        }
        const maxAttempts = job.opts.attempts ?? 1;
        if (
          isTransientPublishFailure(message) &&
          job.attemptsMade + 1 < maxAttempts
        ) {
          await this.targetRepo.update(target.id, {
            status: 'pending',
            errorPayload: {
              source: 'ebay',
              stage: 'bulk_create',
              message,
              errors: [message],
            } satisfies PublishErrorPayload,
          });
          await this.refreshJobStatus(listingJob.id);
          throw new RetriablePublishError(message);
        }
        const sellingLimit = isEbaySellingLimitError(message);
        if (sellingLimit) {
          this.logger.warn(
            `eBay account ${ebayAccountId} reached its selling limit in job ${listingJob.id}; its remaining targets will not be sent`,
          );
        }
        await this.targetRepo.update(target.id, {
          status: 'failed',
          errorPayload: {
            source: 'ebay',
            stage: 'bulk_create',
            message,
            ...(sellingLimit ? { reason: 'ebay_selling_limit' as const } : {}),
            errors: [message],
          } satisfies PublishErrorPayload,
        });
      }

      await this.refreshJobStatus(listingJob.id);
    } catch (err: unknown) {
      if (err instanceof RetriablePublishError) {
        this.logger.warn(
          `Publish target ${target.id} will retry after transient failure: ${err.message}`,
        );
        throw err;
      }
      this.logger.error(`Publish target ${target.id} crashed`, err);
      const crashMessage = err instanceof Error ? err.message : String(err);
      await this.targetRepo.update(target.id, {
        status: 'failed',
        errorPayload: {
          message: crashMessage,
          ...(isEbaySellingLimitError(crashMessage)
            ? { reason: 'ebay_selling_limit' }
            : {}),
        },
      });
      await this.refreshJobStatus(listingJob.id);
      throw err;
    }
  }

  /**
   * Fail-fast for a bulk job: once one target of this job got eBay's selling
   * limit error for an account, fail the account's other targets without
   * calling eBay. Scoped to the job, so publishing again after eBay raises
   * the limit costs at most a few calls before it stops again.
   */
  private async skipIfSellingLimitReached(
    targetId: string,
    listingJobId: string,
    ebayAccountId: string,
  ): Promise<boolean> {
    const hit = await this.targetRepo
      .createQueryBuilder('t')
      .select('t.id')
      .where('t.listing_job_id = :listingJobId', { listingJobId })
      .andWhere('t.ebay_account_id = :ebayAccountId', { ebayAccountId })
      .andWhere('t.id <> :targetId', { targetId })
      .andWhere("t.status = 'failed'")
      .andWhere("t.error_payload->>'reason' = 'ebay_selling_limit'")
      .getOne();
    if (!hit) return false;
    await this.targetRepo.update(targetId, {
      status: 'failed',
      errorPayload: {
        source: 'ebay',
        stage: 'bulk_create',
        message: SELLING_LIMIT_SKIP_MESSAGE,
        reason: 'ebay_selling_limit',
        errors: [SELLING_LIMIT_SKIP_MESSAGE],
      } satisfies PublishErrorPayload,
    });
    await this.refreshJobStatus(listingJobId);
    return true;
  }

  /**
   * Best-effort: remember the eBay item id on the catalog product.
   * `catalog_products.ebay_item_id` is unique, and one eBay listing can
   * already be linked to another catalog row (duplicate SKU rows), so the
   * write may collide. The listing is live either way — a collision here
   * must not turn a published (or already-live) target into a failure.
   */
  private async linkCatalogEbayItemId(
    catalogProductId: string,
    ebayItemId: string,
  ): Promise<void> {
    try {
      await this.productRepo.update(catalogProductId, { ebayItemId });
    } catch (err: unknown) {
      // TypeORM's QueryFailedError carries the Postgres code on itself and on driverError.
      const e = err as { code?: unknown; driverError?: { code?: unknown } } | null;
      if ((e?.code ?? e?.driverError?.code) !== '23505') throw err;
      this.logger.warn(
        `Catalog product ${catalogProductId} not linked to eBay item ${ebayItemId}: another catalog product already holds that item id`,
      );
    }
  }

  private async refreshJobStatus(jobId: string): Promise<void> {
    const targets = await this.targetRepo.find({
      where: { listingJobId: jobId },
    });
    const failed = targets.filter((t) => t.status === 'failed').length;
    const success = targets.filter((t) => t.status === 'success').length;
    const pending = targets.filter(
      (t) => t.status === 'pending' || t.status === 'processing',
    ).length;
    let status: EbayListingJob['status'] = 'processing';
    if (pending === 0) {
      if (failed && success) status = 'completed_with_errors';
      else if (failed) status = 'failed';
      else status = 'completed';
    }
    await this.jobRepo.update(jobId, { status });
  }
}
