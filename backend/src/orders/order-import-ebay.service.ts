import {
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { Store } from '../channels/entities/store.entity.js';
import { ConnectedEbayAccount } from '../integrations/ebay/entities/connected-ebay-account.entity.js';
import { EbayFulfillmentApiService } from '../channels/ebay/ebay-fulfillment-api.service.js';
import { OrdersService } from './orders.service.js';
import { Order } from './entities/order.entity.js';
import type {
  EbayOrder,
  EbayLineItem,
} from '../channels/ebay/ebay-api.types.js';
import {
  ebayChannelStatus,
  ebayChannelStatusDetail,
  ebayShipBy,
} from './order-channel-status.util.js';

/** First import for a store looks back this far. */
const FIRST_RUN_WINDOW_MS = 60 * 60_000;
/**
 * Each run re-reads this far behind the watermark: eBay can surface an order a
 * few minutes after it changed. Re-reading is safe — import is idempotent.
 */
const LOOKBACK_MS = 10 * 60_000;
/** An order that keeps failing holds the watermark back at most this long. */
const MAX_RETRY_WINDOW_MS = 7 * 24 * 60 * 60_000;
/**
 * A store whose eBay login has expired is retried this often instead of on
 * every poll — each attempt is a failed token refresh against eBay. It is
 * retried at once when its eBay account is reconnected.
 */
export const AUTH_RETRY_MS = 60 * 60_000;

/** The store's eBay login is gone (refresh token rejected or missing): only a reconnect fixes it. */
export function isExpiredLoginError(err: unknown): boolean {
  if (err instanceof UnauthorizedException) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /authorization expired|token refresh failed|rejected the access token/i.test(
    message,
  );
}

/**
 * EbayOrderImportService — Pulls orders from eBay via Fulfillment API
 * and imports them into the local Order table (idempotent).
 *
 * Phase 4 core service:
 *  - Scheduled import (ORDER_IMPORT_CRON, default every 5 min)
 *  - Manual trigger via controller
 *  - Per-store import with since-date windowing
 *  - New orders trigger 'order.new' (emitted by OrdersService.importOrder) for stock allocation
 */
/** Status refresh / order history backfill window. */
const STATUS_REFRESH_MAX_DAYS = 90;
/**
 * In an order history backfill, orders newer than this are imported as normal
 * sales (stock + cross-store sync); older ones only for the record.
 */
const HISTORY_LIVE_WINDOW_MS = FIRST_RUN_WINDOW_MS;
/** stores.config key set once a store's order history has been backfilled. */
export const ORDER_HISTORY_MARKER = 'orderHistoryBackfilledAt';
/** Boot backfill waits this long so it does not compete with startup. */
const STATUS_BACKFILL_DELAY_MS = 2 * 60_000;

@Injectable()
export class EbayOrderImportService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EbayOrderImportService.name);
  /** Stores whose eBay login failed: when it failed and when to try again. In memory only. */
  private readonly loginExpired = new Map<
    string,
    { since: number; until: number }
  >();
  private lastSkippedKey = '';

  constructor(
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    @InjectRepository(ConnectedEbayAccount)
    private readonly connectedAccountRepo: Repository<ConnectedEbayAccount>,
    @InjectRepository(Order)
    private readonly orderRepo: Repository<Order>,
    private readonly fulfillmentApi: EbayFulfillmentApiService,
    private readonly ordersService: OrdersService,
  ) {}

  /**
   * Import orders from every eBay store we should poll (see resolveStoresToPoll).
   * Called by the scheduler (ORDER_IMPORT_CRON, default every 5 minutes).
   */
  async importFromAllStores(): Promise<
    { storeId: string; imported: number; errors: number }[]
  > {
    const { stores, reconnectedAt } = await this.resolveStoresToPoll();

    const results: { storeId: string; imported: number; errors: number }[] = [];
    const skipped: string[] = [];

    for (const store of stores) {
      const now = Date.now();
      const backoff = this.loginExpired.get(store.id);
      if (
        backoff &&
        now < backoff.until &&
        (reconnectedAt.get(store.id) ?? 0) <= backoff.since
      ) {
        skipped.push(store.storeName ?? store.id);
        continue;
      }
      try {
        const result = await this.importFromStore(store.id);
        this.loginExpired.delete(store.id);
        results.push(result);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isExpiredLoginError(err)) {
          this.loginExpired.set(store.id, {
            since: now,
            until: now + AUTH_RETRY_MS,
          });
          this.logger.warn(
            `Order poll: eBay login expired for store ${store.storeName ?? store.id} (${store.id}); skipping it until it is reconnected, retrying hourly. ${msg}`,
          );
        } else {
          this.logger.error(
            `Failed to import orders from store ${store.id}: ${msg}`,
          );
        }
        results.push({ storeId: store.id, imported: 0, errors: 1 });
      }
    }

    const skippedKey = skipped.sort().join(', ');
    if (skippedKey !== this.lastSkippedKey) {
      this.lastSkippedKey = skippedKey;
      if (skipped.length) {
        this.logger.log(
          `Order poll skips ${skipped.length} store(s) with an expired eBay login: ${skippedKey}`,
        );
      }
    }

    return results;
  }

  /**
   * Active eBay stores, plus the primary store of every active connected eBay
   * account even when that store row is paused/suspended — sales still happen on
   * eBay and must reach Omni. Archived stores are never polled.
   */
  private async resolveStoresToPoll(): Promise<{
    stores: Store[];
    /** Latest update of an active connected account per primary store (ms). */
    reconnectedAt: Map<string, number>;
  }> {
    const active = await this.storeRepo.find({
      where: { channel: 'ebay', status: 'active' },
    });
    const known = new Set(active.map((s) => s.id));
    const accounts = await this.connectedAccountRepo.find({
      where: { connectionStatus: 'active' },
    });
    const reconnectedAt = new Map<string, number>();
    for (const a of accounts) {
      if (!a.primaryStoreId) continue;
      const at = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      reconnectedAt.set(
        a.primaryStoreId,
        Math.max(reconnectedAt.get(a.primaryStoreId) ?? 0, at),
      );
    }
    const missing = [
      ...new Set(
        accounts
          .map((a) => a.primaryStoreId)
          .filter((id): id is string => !!id && !known.has(id)),
      ),
    ];
    if (!missing.length) return { stores: active, reconnectedAt };
    const extra = await this.storeRepo.find({
      where: { id: In(missing), channel: 'ebay', status: Not('archived') },
    });
    return { stores: [...active, ...extra], reconnectedAt };
  }

  /**
   * Import orders for an org-scoped connected eBay account (uses bridged primary_store_id).
   */
  async importFromConnectedAccount(
    ebayAccountId: string,
    organizationId: string,
  ): Promise<{ storeId: string; imported: number; errors: number }> {
    const account = await this.connectedAccountRepo.findOne({
      where: { id: ebayAccountId, organizationId },
    });
    if (!account) {
      throw new NotFoundException(
        'eBay account not found for this organization',
      );
    }
    if (account.connectionStatus !== 'active') {
      throw new NotFoundException(
        `eBay account is not active (${account.connectionStatus})`,
      );
    }
    return this.importFromStore(account.primaryStoreId);
  }

  /**
   * Import orders from a specific eBay store since its watermark.
   *
   * stores.last_sync_at is the order-import watermark: every eBay order created
   * or changed before it has been seen. The poll asks for orders *modified*
   * since then (a new order's lastModifiedDate is its creation or later), so
   * one call per store brings both new orders and status changes (paid,
   * shipped, cancelled, refunded) of known ones. It only moves past an order
   * once that order is saved — a failed order holds it back so the next run
   * retries it.
   */
  async importFromStore(
    storeId: string,
  ): Promise<{ storeId: string; imported: number; errors: number }> {
    const store = await this.storeRepo.findOneBy({ id: storeId });
    if (!store) throw new Error(`Store ${storeId} not found`);

    // A store's first poll: bring in the sales it made before joining Omni.
    if (!store.lastSyncAt && !this.hasOrderHistory(store)) {
      await this.backfillOrderHistory(store);
    }

    const runStartedAt = new Date();
    const watermark =
      store.lastSyncAt ??
      new Date(runStartedAt.getTime() - FIRST_RUN_WINDOW_MS);
    const since = new Date(watermark.getTime() - LOOKBACK_MS);

    this.logger.log(
      `Importing eBay orders for store ${store.storeName} since ${since.toISOString()}`,
    );

    let imported = 0;
    let errors = 0;
    let earliestFailure: Date | null = null;
    let offset = 0;
    const limit = 50;
    let hasMore = true;

    while (hasMore) {
      const filter = `lastmodifieddate:[${since.toISOString()}..]`;
      const page = await this.fulfillmentApi.getOrders(storeId, {
        filter,
        limit,
        offset,
      });
      const orders = page.orders ?? [];

      for (const ebayOrder of orders) {
        try {
          const wasNew = await this.importSingleOrder(ebayOrder, store);
          if (wasNew) imported++;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `Failed to import eBay order ${ebayOrder.orderId} for store ${store.storeName} (will retry next run): ${msg}`,
          );
          errors++;
          const changedAt = new Date(
            ebayOrder.lastModifiedDate ?? ebayOrder.creationDate,
          );
          if (
            !Number.isNaN(changedAt.getTime()) &&
            (!earliestFailure || changedAt < earliestFailure)
          ) {
            earliestFailure = changedAt;
          }
        }
      }

      offset += limit;
      hasMore = orders.length === limit && offset < (page.total ?? 0);
    }

    await this.storeRepo.update(store.id, {
      lastSyncAt: this.nextWatermark(store, runStartedAt, earliestFailure),
    });

    this.logger.log(
      `Store ${store.storeName}: imported ${imported} new orders, ${errors} errors`,
    );

    return { storeId, imported, errors };
  }

  /**
   * Clean run → the run's start time. A failed order → that order's creation
   * time, so the next run fetches it again; capped at MAX_RETRY_WINDOW_MS so
   * one permanently broken order cannot pin the window forever.
   */
  private nextWatermark(
    store: Store,
    runStartedAt: Date,
    earliestFailure: Date | null,
  ): Date {
    if (!earliestFailure) return runStartedAt;
    const floor = new Date(runStartedAt.getTime() - MAX_RETRY_WINDOW_MS);
    if (earliestFailure < floor) {
      this.logger.error(
        `Store ${store.storeName}: giving up retrying eBay orders created before ${floor.toISOString()} — import them manually`,
      );
      return floor;
    }
    return earliestFailure;
  }

  /**
   * Once after boot: backfill the order history (last 90 days) of every polled
   * store that has not had it yet — sales made before the store was added to
   * Omni were never imported (the first poll only looks back an hour). Runs
   * outside the orders queue so the one-minute poll is never held up. Off
   * switch: ORDER_STATUS_BACKFILL_ON_BOOT=0.
   */
  onApplicationBootstrap(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.ORDER_STATUS_BACKFILL_ON_BOOT === '0'
    )
      return;
    setTimeout(() => {
      void this.backfillStoresWithoutHistory().catch((err: unknown) =>
        this.logger.warn(
          `Order history backfill failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }, STATUS_BACKFILL_DELAY_MS).unref();
  }

  async backfillStoresWithoutHistory(): Promise<void> {
    const { stores } = await this.resolveStoresToPoll();
    for (const store of stores) {
      if (this.hasOrderHistory(store)) continue;
      try {
        await this.backfillOrderHistory(store);
      } catch (err: unknown) {
        this.logger.warn(
          `Order history backfill skipped for ${store.storeName ?? store.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private hasOrderHistory(store: Store): boolean {
    return Boolean(
      (store.config as Record<string, unknown> | null)?.[ORDER_HISTORY_MARKER],
    );
  }

  /**
   * Bring in a store's eBay orders of the last 90 days: known orders get their
   * eBay status refreshed, missing ones are imported. A missing order older
   * than an hour is imported as history only (no stock allocation, no
   * cross-store sale sync — the sale happened before Omni managed the store);
   * a newer one as a normal sale. Then marks the store so it runs once.
   */
  async backfillOrderHistory(store: Store): Promise<{
    seen: number;
    updated: number;
    importedHistory: number;
    importedLive: number;
  }> {
    const since = new Date(
      Date.now() - STATUS_REFRESH_MAX_DAYS * 24 * 60 * 60_000,
    );
    let seen = 0;
    let updated = 0;
    let importedHistory = 0;
    let importedLive = 0;
    let offset = 0;
    const limit = 50;
    let hasMore = true;
    while (hasMore) {
      const page = await this.fulfillmentApi.getOrders(store.id, {
        filter: `creationdate:[${since.toISOString()}..]`,
        limit,
        offset,
      });
      const orders = page.orders ?? [];
      for (const ebayOrder of orders) {
        seen++;
        const existing = await this.orderRepo.findOne({
          where: { channel: 'ebay', externalOrderId: ebayOrder.orderId },
        });
        if (existing) {
          if (await this.applyChannelStatus(existing, ebayOrder)) updated++;
          continue;
        }
        const createdAt = new Date(ebayOrder.creationDate).getTime();
        const historical = !(
          Number.isFinite(createdAt) &&
          createdAt >= Date.now() - HISTORY_LIVE_WINDOW_MS
        );
        await this.importSingleOrder(ebayOrder, store, { historical });
        if (historical) importedHistory++;
        else importedLive++;
      }
      offset += limit;
      hasMore = orders.length === limit && offset < (page.total ?? 0);
    }
    await this.storeRepo.query(
      `UPDATE stores SET config = COALESCE(config, '{}'::jsonb) || jsonb_build_object($2::text, to_jsonb(now())) WHERE id = $1`,
      [store.id, ORDER_HISTORY_MARKER],
    );
    this.logger.log(
      `Order history for ${store.storeName ?? store.id} (90d): ${seen} eBay order(s), ${updated} status update(s), ${importedHistory} past order(s) imported as history, ${importedLive} recent order(s) imported`,
    );
    return { seen, updated, importedHistory, importedLive };
  }

  /**
   * Re-read the eBay state of orders the polled eBay stores received in the
   * last `days` days (max 90) and update the ones Omni already has. It never
   * imports a missing order: importing an old sale now would start a
   * cross-store sale sync for it. Missing orders are only counted. One
   * getOrders call per 50 orders per store; the poll watermark is untouched.
   */
  async refreshRecentOrderStatuses(days: number): Promise<{
    stores: number;
    seen: number;
    updated: number;
    missing: number;
    failedStores: Array<{ storeId: string; error: string }>;
  }> {
    const windowDays = Math.min(
      Math.max(Math.floor(days) || 0, 1),
      STATUS_REFRESH_MAX_DAYS,
    );
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60_000);
    const { stores } = await this.resolveStoresToPoll();
    let seen = 0;
    let updated = 0;
    let missing = 0;
    const failedStores: Array<{ storeId: string; error: string }> = [];
    for (const store of stores) {
      try {
        let offset = 0;
        const limit = 50;
        let hasMore = true;
        while (hasMore) {
          const page = await this.fulfillmentApi.getOrders(store.id, {
            filter: `creationdate:[${since.toISOString()}..]`,
            limit,
            offset,
          });
          const orders = page.orders ?? [];
          for (const ebayOrder of orders) {
            seen++;
            const existing = await this.orderRepo.findOne({
              where: { channel: 'ebay', externalOrderId: ebayOrder.orderId },
            });
            if (!existing) {
              missing++;
              continue;
            }
            if (await this.applyChannelStatus(existing, ebayOrder)) updated++;
          }
          offset += limit;
          hasMore = orders.length === limit && offset < (page.total ?? 0);
        }
      } catch (err: unknown) {
        failedStores.push({
          storeId: store.id,
          error: (err instanceof Error ? err.message : String(err)).slice(
            0,
            300,
          ),
        });
      }
    }
    this.logger.log(
      `Order status refresh (${windowDays}d): ${stores.length} store(s), ${seen} order(s) seen, ${updated} updated, ${missing} not in Omni (left alone), ${failedStores.length} store(s) failed`,
    );
    return { stores: stores.length, seen, updated, missing, failedStores };
  }

  /** Save eBay's current state on a known order; true when it changed. */
  async applyChannelStatus(
    existing: Order,
    ebayOrder: EbayOrder,
  ): Promise<boolean> {
    const channelStatus = ebayChannelStatus(ebayOrder);
    const channelStatusDetail = ebayChannelStatusDetail(ebayOrder);
    // Compare field by field: jsonb read back from Postgres has its keys in
    // a different order, so comparing JSON strings always saw a change.
    const before = existing.channelStatusDetail ?? {};
    const shipBy = ebayShipBy(ebayOrder);
    const unchanged =
      existing.channelStatus === channelStatus &&
      (!shipBy || existing.shipBy?.getTime() === shipBy.getTime()) &&
      Object.keys(channelStatusDetail).every(
        (k) => (before[k] ?? null) === channelStatusDetail[k],
      );
    if (unchanged) return false;
    const changedAt = new Date(ebayOrder.lastModifiedDate);
    await this.orderRepo.update(existing.id, {
      channelStatus,
      channelStatusDetail,
      channelUpdatedAt: Number.isNaN(changedAt.getTime()) ? null : changedAt,
      ...(shipBy ? { shipBy } : {}),
    });
    return true;
  }

  /**
   * Import a single eBay order. Returns true if it was new (not a duplicate).
   * A known order only gets its eBay status refreshed.
   */
  private async importSingleOrder(
    ebayOrder: EbayOrder,
    store: Store,
    options: { historical?: boolean } = {},
  ): Promise<boolean> {
    const channelStatus = ebayChannelStatus(ebayOrder);
    const channelStatusDetail = ebayChannelStatusDetail(ebayOrder);
    const changedAt = new Date(ebayOrder.lastModifiedDate);
    const channelUpdatedAt = Number.isNaN(changedAt.getTime())
      ? null
      : changedAt;

    // Idempotency: check if already imported
    const existing = await this.orderRepo.findOne({
      where: { channel: 'ebay', externalOrderId: ebayOrder.orderId },
    });
    if (existing) {
      await this.applyChannelStatus(existing, ebayOrder);
      return false;
    }

    // Extract shipping from fulfillmentStartInstructions
    const shipTo =
      ebayOrder.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo;
    const contactAddress = shipTo?.contactAddress as
      | Record<string, string>
      | undefined;
    const fullName = shipTo?.fullName as string | undefined;

    const shipping: Record<string, string> = {};
    if (fullName) shipping.name = fullName;
    if (contactAddress) {
      if (contactAddress.addressLine1)
        shipping.address1 = contactAddress.addressLine1;
      if (contactAddress.addressLine2)
        shipping.address2 = contactAddress.addressLine2;
      if (contactAddress.city) shipping.city = contactAddress.city;
      if (contactAddress.stateOrProvince)
        shipping.state = contactAddress.stateOrProvince;
      if (contactAddress.postalCode) shipping.zip = contactAddress.postalCode;
      if (contactAddress.countryCode)
        shipping.country = contactAddress.countryCode;
    }

    // Map line items
    const items = ebayOrder.lineItems.map((li: EbayLineItem) => ({
      // lineItemId is what shipping fulfillment sends back to eBay.
      externalItemId: li.lineItemId,
      // eBay item number — joins to ebay_published_listings.ebay_item_id.
      externalListingId: li.legacyItemId ?? undefined,
      sku: li.sku ?? undefined,
      title: li.title,
      quantity: li.quantity,
      unitPrice: li.lineItemCost.value,
    }));

    // Calculate financials
    const subtotal =
      ebayOrder.pricingSummary.subtotal?.value ??
      ebayOrder.pricingSummary.total.value;
    const deliveryCost = ebayOrder.pricingSummary.deliveryCost?.value ?? '0';
    const total = ebayOrder.pricingSummary.total.value;
    const currency = ebayOrder.pricingSummary.total.currency;

    await this.ordersService.importOrder({
      channel: 'ebay',
      connectionId: store.connectionId,
      storeId: store.id,
      externalOrderId: ebayOrder.orderId,
      buyer: { username: ebayOrder.buyer?.username },
      shipping,
      financials: {
        subtotal,
        shippingCost: deliveryCost,
        total,
        currency,
      },
      items,
      orderedAt: new Date(ebayOrder.creationDate),
      channelStatus,
      channelStatusDetail,
      channelUpdatedAt,
      shipBy: ebayShipBy(ebayOrder),
      historical: options.historical ?? false,
    });

    // OrdersService.importOrder emits 'order.new' (stock allocation) for new orders.

    return true;
  }
}
