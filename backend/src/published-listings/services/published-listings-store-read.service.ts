import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  EbayTradingApiService,
  type TradingSellerListItem,
} from '../../channels/ebay/ebay-trading-api.service.js';
import {
  isSingleImageBrand,
  preferRicherImageUrls,
  selectPrimaryImageForBrand,
} from '../../channels/ebay/ebay-listing-images.util.js';
import type { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import type { EbayListingChannel } from '../../integrations/ebay/entities/ebay-listing-channel.entity.js';
import { EbayTradingQuotaService } from '../../integrations/ebay/services/ebay-trading-quota.service.js';
import { listingSiteCode } from '../listing-site.util.js';
import { EbayPublishedListing } from '../entities/ebay-published-listing.entity.js';
import { PublishedListingsHealthService } from './published-listings-health.service.js';

const PAGE_SIZE = 200;
/** 400,000 listings; the largest store had about 121,000 on 2026-12-21. */
const MAX_PAGES = 2_000;
const TRY_AGAIN_MS = [5_000, 20_000];
const SHORT_PAUSE_MS = 15 * 60_000;
/** Half a day of 15-minute pauses without one good page, then give up. */
const MAX_PAUSES = 48;
const MOVE_BATCH = 2_000;

/**
 * Where a store's read stands. Kept in the queue job after every page, so a
 * restarted backend goes on from here instead of starting the store again.
 */
export type StoreReadProgress = {
  /** Rows saved since this moment were seen by this read. */
  startedAt: string;
  /** One EndTime window for the whole read; see getAllSellerListListings. */
  from: string;
  to: string;
  /** Next page to fetch. */
  page: number;
  pagesDone: boolean;
  /** eBay said there are no further pages (not our own page limit). */
  complete: boolean;
  processed: number;
  created: number;
  updated: number;
  failed: number;
  /** Pauses in a row since the last good page. */
  pauses: number;
};

/** The read must stop for now and go on at `until`; nothing is lost. */
export class StoreReadPausedError extends Error {
  constructor(
    readonly until: Date,
    reason: string,
  ) {
    super(reason);
  }
}

/**
 * Reads everything a store has on eBay into Omni's copy, one page at a time
 * (GetSellerList, 200 listings a call). Until 2026-12-21 a whole store was held
 * in memory and saved at the end: large stores ran out of memory, and every
 * backend restart threw hours of work away, so they were never finished.
 */
@Injectable()
export class PublishedListingsStoreReadService {
  private readonly logger = new Logger(PublishedListingsStoreReadService.name);
  /** Replaced in tests. */
  sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  constructor(
    @InjectRepository(EbayPublishedListing)
    private readonly listingRepo: Repository<EbayPublishedListing>,
    private readonly trading: EbayTradingApiService,
    private readonly quota: EbayTradingQuotaService,
    private readonly health: PublishedListingsHealthService,
  ) {}

  static begin(now = new Date()): StoreReadProgress {
    const window = EbayTradingApiService.liveEndTimeWindow(now);
    return {
      startedAt: now.toISOString(),
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      page: 1,
      pagesDone: false,
      complete: false,
      processed: 0,
      created: 0,
      updated: 0,
      failed: 0,
      pauses: 0,
    };
  }

  /** Trading calls left for order sync, sale sync and people's own changes. */
  private get reserve(): number {
    return Math.max(
      0,
      Number(process.env.PUBLISHED_LISTINGS_TRADING_RESERVE ?? '1500') || 0,
    );
  }

  /** Calls this read may still use today; pauses when there are none. */
  async spareCalls(): Promise<number> {
    let capacity: { remaining: number; reset: Date };
    try {
      capacity = await this.quota.getPublishCapacity();
    } catch (err) {
      throw new StoreReadPausedError(
        new Date(Date.now() + SHORT_PAUSE_MS),
        (err as Error).message,
      );
    }
    const spare = capacity.remaining - this.reserve;
    if (spare <= 0)
      throw new StoreReadPausedError(
        // A reset time in the past means the count is about to renew.
        new Date(
          Math.max(capacity.reset.getTime(), Date.now() + 10 * 60_000) +
            2 * 60_000,
        ),
        `Waiting for eBay's daily call allowance (${capacity.remaining} left)`,
      );
    return spare;
  }

  /** Fetches and saves the remaining pages, reporting after each one. */
  async readPages(
    account: ConnectedEbayAccount,
    marketplaceId: string,
    channelByListing: Map<string, EbayListingChannel>,
    progress: StoreReadProgress,
    save: (progress: StoreReadProgress) => Promise<void>,
  ): Promise<void> {
    while (!progress.pagesDone) {
      const page = await this.fetchPage(
        account.primaryStoreId,
        marketplaceId,
        progress,
        save,
      );
      const active = page.items.filter(
        (i) => i.listingStatus.toLowerCase() === 'active',
      );
      const saved = await this.savePage(
        account,
        marketplaceId,
        active,
        channelByListing,
      );
      progress.processed += active.length;
      progress.created += saved.created;
      progress.updated += saved.updated;
      progress.failed += saved.failed;
      progress.page += 1;
      progress.pauses = 0;
      progress.complete = !page.hasMore;
      progress.pagesDone = !page.hasMore || progress.page > MAX_PAGES;
      await save(progress);
    }
  }

  private async fetchPage(
    storeId: string,
    marketplaceId: string,
    progress: StoreReadProgress,
    save: (progress: StoreReadProgress) => Promise<void>,
  ) {
    const pause = async (err: StoreReadPausedError): Promise<never> => {
      progress.pauses += 1;
      await save(progress);
      if (progress.pauses > MAX_PAUSES)
        throw new Error(`Gave up at page ${progress.page}: ${err.message}`);
      throw err;
    };
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.spareCalls();
        return await this.trading.getSellerList(storeId, {
          page: progress.page,
          entriesPerPage: PAGE_SIZE,
          marketplaceId,
          window: { from: new Date(progress.from), to: new Date(progress.to) },
        });
      } catch (err) {
        if (err instanceof StoreReadPausedError) return pause(err);
        const message = (err as Error).message;
        const wait = TRY_AGAIN_MS[attempt];
        if (/usage limit/i.test(message) || wait == null)
          return pause(
            new StoreReadPausedError(
              new Date(Date.now() + SHORT_PAUSE_MS),
              `eBay did not return page ${progress.page}: ${message}`,
            ),
          );
        await this.sleep(wait);
      }
    }
  }

  /** Saves one page in one go; a page that fails is saved row by row. */
  private async savePage(
    account: ConnectedEbayAccount,
    marketplaceId: string,
    items: TradingSellerListItem[],
    channelByListing: Map<string, EbayListingChannel>,
  ): Promise<{ created: number; updated: number; failed: number }> {
    const out = { created: 0, updated: 0, failed: 0 };
    const unique = [...new Map(items.map((i) => [i.itemId, i])).values()];
    if (!unique.length) return out;
    const known = new Map(
      (
        await this.listingRepo.find({
          where: {
            ebayAccountId: account.id,
            marketplaceId,
            ebayItemId: In(unique.map((i) => i.itemId)),
          },
        })
      ).map((row) => [row.ebayItemId, row]),
    );
    const rows = unique.map((item) => {
      const row = known.get(item.itemId);
      const data = this.rowData(
        account,
        item,
        marketplaceId,
        row ?? null,
        channelByListing.get(item.itemId),
      );
      return row
        ? Object.assign(row, data)
        : this.listingRepo.create(data as EbayPublishedListing);
    });
    try {
      await this.listingRepo.save(rows);
      out.updated = known.size;
      out.created = rows.length - known.size;
      return out;
    } catch (err) {
      this.logger.warn(
        `Saving a page of ${rows.length} listings for ${account.accountDisplayName} failed, trying one by one: ${(err as Error).message}`,
      );
    }
    for (const row of rows)
      try {
        await this.listingRepo.save(row);
        if (known.has(row.ebayItemId)) out.updated += 1;
        else out.created += 1;
      } catch (err) {
        out.failed += 1;
        this.logger.warn(
          `eBay item ${row.ebayItemId} was not saved: ${(err as Error).message}`,
        );
      }
    return out;
  }

  /** Omni's row for one listing as GetSellerList returned it. */
  private rowData(
    account: ConnectedEbayAccount,
    item: TradingSellerListItem,
    marketplaceId: string,
    row: EbayPublishedListing | null,
    channel: EbayListingChannel | undefined,
  ): Partial<EbayPublishedListing> {
    const now = new Date();
    // The list often carries only the gallery thumbnail; a fuller gallery
    // stored earlier is never replaced by that single picture.
    const listed =
      item.imageUrls?.length > 0
        ? item.imageUrls
        : item.imageUrl
          ? [item.imageUrl]
          : [];
    const itemSpecifics = row?.itemSpecifics ?? {};
    const brandOrTitle = itemSpecifics.Brand?.[0] ?? item.title;
    let imageUrls = preferRicherImageUrls(row?.imageUrls, listed);
    if (isSingleImageBrand(brandOrTitle))
      imageUrls = selectPrimaryImageForBrand(imageUrls, brandOrTitle);
    const performanceMetrics: Record<string, unknown> = {};
    if (item.viewCount != null) performanceMetrics.viewCount = item.viewCount;
    if (item.watchCount != null)
      performanceMetrics.watchCount = item.watchCount;
    const price = item.price != null ? String(item.price) : null;
    const description = row?.description ?? null;
    const compatibility = row?.compatibility ?? null;
    return {
      organizationId: account.organizationId,
      ebayAccountId: account.id,
      storeId: account.primaryStoreId,
      marketplaceId,
      listingSite: listingSiteCode(item.site) ?? row?.listingSite ?? null,
      ebayItemId: item.itemId,
      // Not in the list response: a known offer or part link is kept.
      offerId: row?.offerId ?? channel?.offerId ?? null,
      catalogProductId:
        channel?.catalogProductId ?? row?.catalogProductId ?? null,
      ebayListingChannelId: channel?.id ?? row?.ebayListingChannelId ?? null,
      sku: item.sku,
      title: item.title,
      description,
      categoryId: item.categoryId,
      price,
      currency: item.currency,
      quantityAvailable: item.quantityAvailable,
      quantitySold: item.quantitySold,
      listingStatus: item.quantityAvailable <= 0 ? 'out_of_stock' : 'active',
      listingFormat:
        item.listingFormat === 'auction' ? 'auction' : 'fixed_price',
      condition: item.condition,
      listingUrl:
        item.listingUrl ??
        row?.listingUrl ??
        this.health.buildListingUrl(
          item.itemId,
          marketplaceId,
          account.environment,
        ),
      imageUrls,
      itemSpecifics,
      compatibility,
      performanceMetrics,
      healthFlags: this.health.computeHealthFlags({
        title: item.title,
        imageUrls,
        itemSpecifics,
        compatibility,
        quantityAvailable: item.quantityAvailable,
        quantitySold: item.quantitySold,
        performanceMetrics,
        categoryId: item.categoryId,
        price,
        description,
        lastSyncedAt: now,
      }),
      accountDisplayName: account.accountDisplayName,
      ebayStartTime: item.startTime ? new Date(item.startTime) : null,
      ebayEndTime: item.endTime ? new Date(item.endTime) : null,
      lastSyncedAt: now,
      rawEbayResponse: { syncSource: 'trading_api', item },
    };
  }

  /**
   * Rows left under another marketplace from before the store's marketplace
   * was corrected (2026-12-21: 226,921 rows in three stores, all still
   * "active", so those stores looked twice their size). A seller has one eBay
   * item number per listing, so:
   * - the same item also exists under the right marketplace: the old copy
   *   becomes `superseded` and hands over its offer and part link;
   * - otherwise the row moves to the right marketplace, where the check of
   *   unseen listings decides whether it is still live.
   * Run it only after a complete read.
   */
  async tidyOtherMarketplaces(
    account: ConnectedEbayAccount,
    marketplaceId: string,
  ): Promise<{ superseded: number; moved: number }> {
    const params = [
      account.primaryStoreId,
      account.id,
      marketplaceId,
      MOVE_BATCH,
    ];
    const old = `o.store_id = $1 AND o.listing_status IN ('active','out_of_stock')
        AND o.ebay_account_id = $2 AND o.marketplace_id <> $3 AND o.ebay_item_id IS NOT NULL AND o.is_test_listing = false`;
    const twin = `t.ebay_account_id = o.ebay_account_id AND t.marketplace_id = $3 AND t.ebay_item_id = o.ebay_item_id`;
    const repeat = async (sql: string) => {
      let total = 0;
      for (;;) {
        const [{ n }] = await this.listingRepo.query<Array<{ n: number }>>(
          sql,
          params,
        );
        total += n;
        if (n < MOVE_BATCH) return total;
      }
    };
    const superseded = await repeat(`
      WITH pair AS MATERIALIZED (
        SELECT o.id AS old_id, t.id AS keep_id, o.offer_id, o.catalog_product_id, o.ebay_listing_channel_id
          FROM ebay_published_listings o JOIN ebay_published_listings t ON ${twin}
         WHERE ${old} LIMIT $4
      ), handed AS (
        UPDATE ebay_published_listings k
           SET offer_id = COALESCE(k.offer_id, p.offer_id),
               catalog_product_id = COALESCE(k.catalog_product_id, p.catalog_product_id),
               ebay_listing_channel_id = COALESCE(k.ebay_listing_channel_id, p.ebay_listing_channel_id)
          FROM pair p
         WHERE k.id = p.keep_id
           AND ((k.offer_id IS NULL AND p.offer_id IS NOT NULL)
             OR (k.catalog_product_id IS NULL AND p.catalog_product_id IS NOT NULL)
             OR (k.ebay_listing_channel_id IS NULL AND p.ebay_listing_channel_id IS NOT NULL))
      ), done AS (
        UPDATE ebay_published_listings x SET listing_status = 'superseded', updated_at = now()
          FROM pair p WHERE x.id = p.old_id RETURNING 1
      )
      SELECT count(*)::int AS n FROM done`);
    // One old copy per item: two other marketplaces would collide on the move.
    const moved = await repeat(`
      WITH pick AS MATERIALIZED (
        SELECT DISTINCT ON (o.ebay_item_id) o.id
          FROM ebay_published_listings o
         WHERE ${old} AND NOT EXISTS (SELECT 1 FROM ebay_published_listings t WHERE ${twin})
         ORDER BY o.ebay_item_id, o.last_synced_at DESC NULLS LAST LIMIT $4
      ), done AS (
        UPDATE ebay_published_listings x SET marketplace_id = $3, updated_at = now()
          FROM pick WHERE x.id = pick.id RETURNING 1
      )
      SELECT count(*)::int AS n FROM done`);
    return { superseded, moved };
  }
}
