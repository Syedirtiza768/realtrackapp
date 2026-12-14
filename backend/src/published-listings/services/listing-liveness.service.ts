import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SchedulerLeaderService } from '../../common/scheduler/scheduler-leader.service.js';
import { EbayInventoryApiService } from '../../channels/ebay/ebay-inventory-api.service.js';
import { offerLiveness } from '../../fashion-batch-publish/fashion-live-update.rules.js';
import type { EbayOffer } from '../../channels/ebay/ebay-api.types.js';

/** `off` disables the schedule; @Cron still needs a valid expression to register. */
const NEVER = '0 0 1 1 *';
const LIVENESS_CRON = process.env.LISTING_LIVENESS_CRON ?? '30 5 * * *';
const isOff = (expr: string) => expr.trim().toLowerCase() === 'off';

/** Channel rows that the catalogue counts as a live listing. */
const LIVE_CHANNEL_STATUSES = ['published', 'active', 'out_of_stock'];

export type LivenessRunResult = {
  mirrorEnded: number;
  offersChecked: number;
  offersEnded: number;
  offersFailed: number;
  storesSkipped: string[];
  productsUnpublished: number;
};

/**
 * Keeps Omni's "published" state honest when an eBay listing ends outside
 * Omni (Seller Hub, another tool, eBay itself). Before this, nothing cleared
 * the markers the catalogue reads, so ended listings showed as published
 * (2026-12-14: 783 of 865 "live" Karachi SKUs were ended on eBay).
 *
 * 1. Mirror pass (database only): a channel row whose eBay item is `ended` in
 *    the weekly listing mirror, with no live mirror row for that item, is
 *    marked `ended`.
 * 2. Offer pass (Inventory API, read-only): every remaining live channel row
 *    with an offer id is read with getOffer; rows eBay reports as
 *    UNPUBLISHED/ENDED are marked `ended`, and so is the same item's row in
 *    the listing mirror (the weekly mirror sync does not notice listings
 *    ended outside Omni: on 2026-12-14 it still said `active` for items ended
 *    on 9 Dec). Trading-only rows are left to the mirror pass, so the shared
 *    Trading allowance is not used.
 * 3. A catalogue product whose channels have all ended, and which has no live
 *    mirror row, stops counting as published: its `ebay_item_id` moves to
 *    `vertical_attributes._endedEbayItemId`, a `published` review status
 *    becomes `approved`, and a Fashion pipeline row in PUBLISHED becomes
 *    UNPUBLISHED. Nothing on eBay is changed.
 */
@Injectable()
export class ListingLivenessService {
  private readonly logger = new Logger(ListingLivenessService.name);
  private running = false;
  private last: { startedAt: string; finishedAt?: string; result?: LivenessRunResult; error?: string } | null = null;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly inventory: EbayInventoryApiService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  @Cron(isOff(LIVENESS_CRON) ? NEVER : LIVENESS_CRON, { name: 'listing-liveness-daily' })
  async scheduleDaily(): Promise<void> {
    if (isOff(LIVENESS_CRON)) return;
    await this.leader.runIfLeader('listing-liveness-daily', 6 * 60 * 60, async () => {
      if (this.running) return;
      const entry: NonNullable<typeof this.last> = { startedAt: new Date().toISOString() };
      this.last = entry;
      try {
        entry.result = await this.run();
        this.logger.log(`Listing liveness: ${JSON.stringify(entry.result)}`);
      } catch (error) {
        entry.error = (error as Error).message;
        this.logger.error(`Listing liveness failed: ${entry.error}`);
      } finally {
        entry.finishedAt = new Date().toISOString();
      }
    });
  }

  /** Starts a run without waiting for it (an HTTP request would time out). */
  startInBackground(options: { organizationId?: string; skipOffers?: boolean } = {}): { started: boolean; reason?: string } {
    if (this.running) return { started: false, reason: 'A run is already in progress' };
    const entry: NonNullable<typeof this.last> = { startedAt: new Date().toISOString() };
    this.last = entry;
    void this.run(options).then(
      (result) => { entry.result = result; entry.finishedAt = new Date().toISOString(); this.logger.log(`Listing liveness: ${JSON.stringify(result)}`); },
      (error: Error) => { entry.error = error.message; entry.finishedAt = new Date().toISOString(); this.logger.error(`Listing liveness failed: ${error.message}`); },
    );
    return { started: true };
  }

  /** The last run started in this process, if any. */
  lastRun() {
    return { running: this.running, last: this.last };
  }

  /** Runs all three passes. `organizationId` limits the run to one organisation. */
  async run(options: { organizationId?: string; skipOffers?: boolean } = {}): Promise<LivenessRunResult> {
    if (this.running) throw new Error('A listing liveness run is already in progress');
    this.running = true;
    try {
      const touched = new Set<string>();
      const mirrorEnded = await this.endFromMirror(options.organizationId, touched);
      const offers = options.skipOffers
        ? { checked: 0, ended: 0, failed: 0, storesSkipped: [] as string[] }
        : await this.endFromOffers(options.organizationId, touched);
      const productsUnpublished = await this.unpublishProducts([...touched]);
      return {
        mirrorEnded,
        offersChecked: offers.checked,
        offersEnded: offers.ended,
        offersFailed: offers.failed,
        storesSkipped: offers.storesSkipped,
        productsUnpublished,
      };
    } finally {
      this.running = false;
    }
  }

  /** Pass 1: channel rows whose item the listing mirror reports as ended. */
  async endFromMirror(organizationId: string | undefined, touched: Set<string>): Promise<number> {
    const rows: Array<{ catalog_product_id: string | null }> = await this.db.query(
      `UPDATE ebay_listing_channels ch
          SET listing_status = 'ended', last_synced_at = now(), updated_at = now()
        WHERE lower(ch.listing_status) = ANY($1::text[])
          AND ch.listing_id IS NOT NULL
          AND ($2::uuid IS NULL OR ch.organization_id = $2::uuid)
          AND EXISTS (SELECT 1 FROM ebay_published_listings m
                       WHERE m.ebay_item_id = ch.listing_id AND m.ebay_account_id = ch.ebay_account_id
                         AND lower(m.listing_status) = 'ended')
          AND NOT EXISTS (SELECT 1 FROM ebay_published_listings a
                           WHERE a.ebay_item_id = ch.listing_id
                             AND lower(a.listing_status) IN ('active', 'out_of_stock', 'published'))
        RETURNING ch.catalog_product_id`,
      [LIVE_CHANNEL_STATUSES, organizationId ?? null],
    );
    const list = Array.isArray(rows[0]) ? (rows[0] as typeof rows) : rows;
    for (const row of list) if (row.catalog_product_id) touched.add(row.catalog_product_id);
    return list.length;
  }

  /** Pass 2: ask eBay about every live channel row that has an Inventory offer. */
  async endFromOffers(
    organizationId: string | undefined,
    touched: Set<string>,
  ): Promise<{ checked: number; ended: number; failed: number; storesSkipped: string[] }> {
    const rows: Array<{
      id: string; offer_id: string; store_id: string | null; catalog_product_id: string | null;
      listing_id: string | null; ebay_account_id: string;
    }> =
      await this.db.query(
        `SELECT ch.id, ch.offer_id, a.primary_store_id AS store_id, ch.catalog_product_id, ch.listing_id, ch.ebay_account_id
           FROM ebay_listing_channels ch
           JOIN connected_ebay_accounts a ON a.id = ch.ebay_account_id
          WHERE lower(ch.listing_status) = ANY($1::text[])
            AND ch.offer_id IS NOT NULL
            AND a.connection_status = 'active'
            AND ($2::uuid IS NULL OR ch.organization_id = $2::uuid)
          ORDER BY a.primary_store_id, ch.id`,
        [LIVE_CHANNEL_STATUSES, organizationId ?? null],
      );
    const byStore = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.store_id) continue;
      const list = byStore.get(row.store_id) ?? [];
      list.push(row);
      byStore.set(row.store_id, list);
    }
    let checked = 0;
    let ended = 0;
    let failed = 0;
    const storesSkipped: string[] = [];
    const stores = [...byStore.entries()];
    // A few stores at a time; each store is read one offer at a time.
    const worker = async () => {
      for (;;) {
        const next = stores.shift();
        if (!next) return;
        const [storeId, list] = next;
        let consecutiveErrors = 0;
        for (const row of list) {
          let offer: EbayOffer | null = null;
          try {
            offer = await this.inventory.getOffer(storeId, row.offer_id);
            consecutiveErrors = 0;
          } catch (error) {
            failed += 1;
            consecutiveErrors += 1;
            // Expired login or a broken store: stop reading it after a run of errors.
            if (consecutiveErrors >= 5) {
              storesSkipped.push(storeId);
              this.logger.warn(`Liveness: skipped store ${storeId} after repeated errors: ${(error as Error).message}`);
              break;
            }
            continue;
          }
          checked += 1;
          if (offerLiveness(offer) !== 'ended') continue;
          await this.db.query(
            `UPDATE ebay_listing_channels SET listing_status = 'ended', last_synced_at = now(), updated_at = now()
              WHERE id = $1 AND lower(listing_status) = ANY($2::text[])`,
            [row.id, LIVE_CHANNEL_STATUSES],
          );
          // The weekly listing mirror can still say `active` for this item
          // (it is not refreshed for listings ended outside Omni), and the
          // catalogue reads it too, so end the same item there.
          const itemIds = [...new Set([row.listing_id, offer?.listing?.listingId].filter((v): v is string => Boolean(v)))];
          if (itemIds.length)
            await this.db.query(
              `UPDATE ebay_published_listings SET listing_status = 'ended', updated_at = now()
                WHERE ebay_item_id = ANY($1::text[]) AND ebay_account_id = $2
                  AND lower(listing_status) IN ('active', 'out_of_stock', 'published')`,
              [itemIds, row.ebay_account_id],
            );
          ended += 1;
          if (row.catalog_product_id) touched.add(row.catalog_product_id);
        }
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    return { checked, ended, failed, storesSkipped };
  }

  /**
   * Pass 3: products with no live channel and no live mirror row stop counting
   * as published in the catalogue. Returns how many products changed.
   */
  async unpublishProducts(productIds: string[]): Promise<number> {
    if (!productIds.length) return 0;
    const changed: Array<{ id: string }> = await this.db.transaction(async (tx) => {
      const ids: Array<{ id: string }> = await tx.query(
        `SELECT p.id FROM catalog_products p
          WHERE p.id = ANY($1::uuid[])
            AND NOT EXISTS (SELECT 1 FROM ebay_listing_channels c
                             WHERE c.catalog_product_id = p.id AND lower(c.listing_status) = ANY($2::text[]))
            AND NOT EXISTS (SELECT 1 FROM ebay_published_listings m
                             WHERE m.catalog_product_id = p.id AND lower(m.listing_status) IN ('active', 'out_of_stock', 'published'))`,
        [productIds, LIVE_CHANNEL_STATUSES],
      );
      const keep = ids.map((row) => row.id);
      if (!keep.length) return [];
      await tx.query(
        `UPDATE catalog_products
            SET vertical_attributes = COALESCE(vertical_attributes, '{}'::jsonb)
                  || jsonb_build_object('_endedDetectedAt', now()::text)
                  || CASE WHEN ebay_item_id IS NOT NULL THEN jsonb_build_object('_endedEbayItemId', ebay_item_id) ELSE '{}'::jsonb END,
                ebay_item_id = NULL,
                vertical_validation_status = CASE WHEN vertical_validation_status = 'published' THEN 'approved' ELSE vertical_validation_status END,
                "updatedAt" = now()
          WHERE id = ANY($1::uuid[])`,
        [keep],
      );
      await tx.query(
        `UPDATE fashion_listing_pipeline SET state = 'UNPUBLISHED', updated_at = now()
          WHERE catalog_product_id = ANY($1::uuid[]) AND state = 'PUBLISHED'`,
        [keep],
      );
      return ids;
    });
    return changed.length;
  }
}
