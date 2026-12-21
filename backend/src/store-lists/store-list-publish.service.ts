import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { EbayMultiStoreListingService } from '../integrations/ebay/services/ebay-multi-store-listing.service.js';
import { VirtualStorePublishGuard } from '../virtual-stores/virtual-store-publish.guard.js';
import { updateReturning } from '../virtual-stores/virtual-store-sql.js';
import {
  StoreListPricesService,
  type ItemPrice,
} from './store-list-prices.service.js';
import { STAGE_SQL } from './store-list.sql.js';
import type { StoreListStage } from './store-lists.dto.js';
import { StoreListsService, type StoreRow } from './store-lists.service.js';

const CHECKS_AT_ONCE = 4;

type Held = { catalogProductId: string; sku: string | null; reasons: string[] };

/**
 * Ready checks and publishing from a store list. Publishing goes through the
 * same durable job as the Catalog's Publish dialog; the check is that dialog's
 * "Check before publishing".
 */
@Injectable()
export class StoreListPublishService {
  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly prices: StoreListPricesService,
    private readonly listings: EbayMultiStoreListingService,
    private readonly guard: VirtualStorePublishGuard,
  ) {}

  private async open(user: User, org: string, storeId: string) {
    const store = await this.lists.resolveStore(user, org, storeId, 'operate');
    if (!store.connected)
      throw new BadRequestException(
        "This store's eBay login has expired. Reconnect it first.",
      );
    return store;
  }

  /** The chosen parts that can be published, and how many cannot and why. */
  private async sort(storeId: string, ids: string[]) {
    await this.lists.refreshLive(storeId, ids);
    await this.lists.refreshPublishing(storeId);
    const rows = await this.db.query<
      Array<{ id: string; stage: StoreListStage }>
    >(
      `SELECT i.catalog_product_id AS id, ${STAGE_SQL} AS stage
         FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE i.store_id = $1 AND i.catalog_product_id = ANY($2::uuid[])`,
      [storeId, ids],
    );
    const count = (stage: StoreListStage) =>
      rows.filter((r) => r.stage === stage).length;
    return {
      open: rows
        .filter((r) => !['live', 'publishing', 'sold_out'].includes(r.stage))
        .map((r) => r.id),
      alreadyLive: count('live'),
      publishing: count('publishing'),
      soldOut: count('sold_out'),
    };
  }

  private async runChecks(
    org: string,
    store: StoreRow,
    ids: string[],
  ): Promise<{
    ready: string[];
    held: Held[];
    prices: Map<string, ItemPrice>;
  }> {
    const prices = await this.prices.pricesFor(store, ids);
    const errors = new Map<string, string[]>();
    const todo = [...prices.keys()];
    const next = async (): Promise<void> => {
      for (let id = todo.pop(); id; id = todo.pop()) {
        try {
          const { results } = await this.listings.checkListingForStores({
            organizationId: org,
            listingId: prices.get(id)!.sourceId ?? id,
            storeIds: [store.storeId],
          });
          errors.set(id, results[0]?.errors ?? ['The check gave no result']);
        } catch (err) {
          errors.set(id, [(err as Error).message]);
        }
      }
    };
    await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, next));
    const checked = [...errors.entries()];
    if (checked.length)
      await this.db.query(
        `UPDATE store_list_items i
            SET check_status = CASE WHEN jsonb_array_length(x.errors) > 0 THEN 'blocked' ELSE 'ready' END,
                check_errors = x.errors, checked_at = now(),
                publish_status = CASE WHEN i.publish_status = 'failed' THEN 'none' ELSE i.publish_status END
           FROM unnest($2::uuid[], $3::text[]) AS y(id, raw), LATERAL (SELECT y.raw::jsonb AS errors) x
          WHERE i.store_id = $1 AND i.catalog_product_id = y.id`,
        [
          store.storeId,
          checked.map(([id]) => id),
          checked.map(([, e]) => JSON.stringify(e)),
        ],
      );
    return {
      prices,
      ready: checked.filter(([, e]) => !e.length).map(([id]) => id),
      held: checked
        .filter(([, e]) => e.length)
        .map(([id, reasons]) => ({
          catalogProductId: id,
          sku: prices.get(id)?.sku ?? null,
          reasons,
        })),
    };
  }

  /** Runs the publish checks without publishing. Nothing is written to eBay. */
  async check(user: User, org: string, storeId: string, productIds: string[]) {
    const store = await this.open(user, org, storeId);
    const { open, ...rest } = await this.sort(storeId, [
      ...new Set(productIds),
    ]);
    const { ready, held } = await this.runChecks(org, store, open);
    return { ready: ready.length, held, ...rest };
  }

  /** Checks the chosen parts and publishes the ready ones to this store. */
  async publish(
    user: User,
    org: string,
    storeId: string,
    productIds: string[],
  ) {
    const store = await this.open(user, org, storeId);
    const { open, ...rest } = await this.sort(storeId, [
      ...new Set(productIds),
    ]);
    await this.guard.assertOutsideVirtualStore(user, open);
    const { ready, held, prices } = await this.runChecks(org, store, open);

    // Claim first, so two people cannot publish the same part twice.
    const claimed = ready.length
      ? (
          await updateReturning<{ id: string }>(
            this.db,
            `UPDATE store_list_items SET publish_status = 'queued', publish_error = NULL, publish_job_id = NULL, publish_at = now()
              WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[]) AND publish_status <> 'queued' AND live_status <> 'live'
              RETURNING catalog_product_id AS id`,
            [storeId, ready],
          )
        ).map((r) => r.id)
      : [];
    if (!claimed.length) return { queued: 0, jobId: null, held, ...rest };

    const bySource = new Map(
      claimed.map((id) => [prices.get(id)?.sourceId ?? id, id]),
    );
    try {
      const { job, skipped } = await this.listings.createBulkPublishJob({
        organizationId: org,
        requestedByUserId: user.id,
        listingIds: [...bySource.keys()],
        storeIds: [storeId],
      });
      await this.db.query(
        `UPDATE store_list_items SET publish_job_id = $3 WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[])`,
        [storeId, claimed, job.id],
      );
      await this.lists.event(org, storeId, user.id, 'publish', claimed, {
        jobId: job.id,
      });
      return {
        queued: claimed.length - skipped.length,
        jobId: job.id,
        held,
        ...rest,
      };
    } catch (err) {
      await this.db.query(
        `UPDATE store_list_items SET publish_status = 'none', publish_at = NULL
          WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[]) AND publish_status = 'queued' AND publish_job_id IS NULL`,
        [storeId, claimed],
      );
      throw err;
    }
  }
}
