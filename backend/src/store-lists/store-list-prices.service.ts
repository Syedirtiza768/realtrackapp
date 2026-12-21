import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { EbayInventoryApiService } from '../channels/ebay/ebay-inventory-api.service.js';
import { updateOffersVerified } from '../channels/ebay/ebay-offer-quantity.util.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';
import { StorePriceRuleService } from '../integrations/ebay/services/store-price-rule.service.js';
import {
  productPartNumbers,
  titleShowsPartNumber,
} from '../listing-optimization/live-fitment-revise.service.js';
import { marketplaceKeyForEbay } from '../listings/utils/marketplace-price.js';
import {
  applyStorePriceRule,
  pimPriceForStore,
  type StorePriceRule,
} from '../listings/utils/store-price.js';
import { updateReturning } from '../virtual-stores/virtual-store-sql.js';
import { sourceRowJoin } from './store-list.sql.js';
import type { SetPricesDto, SendPricesDto } from './store-lists.dto.js';
import { StoreListsService, type StoreRow } from './store-lists.service.js';

export const STORE_LIST_PRICE_QUEUE = 'store-list-prices';
/** A store price this far under the PIM price needs a confirmation. */
export const LOW_PRICE_RATIO = 0.7;
/**
 * Trading calls kept for order sync, sale sync and the liveness pass. Sending
 * one price costs up to 3 (GetItem, ReviseFixedPriceItem, GetItem).
 */
export const PRICE_SEND_TRADING_RESERVE = 1_500;
const CALLS_PER_PRICE = 3;

export type ItemPrice = {
  /** The listing row a publish starts from; null when only the product exists. */
  sourceId: string | null;
  sku: string | null;
  /** PIM price in the store's currency; null without a price or a rate. */
  pimPrice: number | null;
  /** What this store asks: typed price, else rule, else PIM price. */
  storePrice: number | null;
  priceSource: 'typed' | 'rule' | 'pim';
  /** A typed price whose PIM price has moved since it was typed. */
  pimPriceMoved: boolean;
};

export type PriceSendJob = { itemId: string; price: number; userId: string };

const same = (a: number | null, b: number | null) =>
  a != null && b != null && Math.abs(a - b) < 0.005;

@Injectable()
export class StoreListPricesService {
  private readonly logger = new Logger(StoreListPricesService.name);
  /** Waits inside the verified offer update; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;

  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly rules: StorePriceRuleService,
    private readonly quota: EbayTradingQuotaService,
    private readonly trading: EbayTradingApiService,
    private readonly inventory: EbayInventoryApiService,
    @InjectQueue(STORE_LIST_PRICE_QUEUE)
    private readonly queue: Queue<PriceSendJob>,
  ) {}

  // ─── Rule ───

  async rule(user: User, org: string, storeId: string) {
    const store = await this.lists.resolveStore(user, org, storeId, 'view');
    return { rule: await this.rules.get(storeId), currency: store.currency };
  }

  async setRule(
    user: User,
    org: string,
    storeId: string,
    rule: StorePriceRule | null,
  ) {
    const store = await this.lists.resolveStore(user, org, storeId, 'operate');
    if (rule) await this.rules.set(storeId, rule, user.id);
    else await this.rules.clear(storeId);
    await this.lists.event(
      org,
      storeId,
      user.id,
      'price_rule',
      [],
      rule ?? { cleared: true },
    );
    return { rule, currency: store.currency };
  }

  // ─── Prices ───

  /** Parts outside the store's list are left out unless `unlisted` is set. */
  async pricesFor(
    store: StoreRow,
    productIds: string[],
    unlisted = false,
  ): Promise<Map<string, ItemPrice>> {
    if (!productIds.length) return new Map();
    const [rule, rows] = await Promise.all([
      this.rules.get(store.storeId),
      this.db.query<
        Array<{
          id: string;
          sku: string | null;
          source_id: string | null;
          row_price: string | null;
          row_marketplace: string | null;
          base_price: string | null;
          typed: string | null;
          set_against: string | null;
        }>
      >(
        `SELECT p.id, p.sku, src.id AS source_id, src.price AS row_price, src.marketplace AS row_marketplace,
                p.price AS base_price, o.price_override AS typed, i.price_set_against AS set_against
           FROM catalog_products p
           ${unlisted ? 'LEFT' : ''} JOIN store_list_items i ON i.catalog_product_id = p.id AND i.store_id = $1
           ${sourceRowJoin('$3::text')}
           LEFT JOIN listing_store_overrides o
             ON o.catalog_product_id = p.id AND o.ebay_account_id = $4 AND o.marketplace_id = $5
          WHERE p.id = ANY($2::uuid[])`,
        [
          store.storeId,
          productIds,
          marketplaceKeyForEbay(store.marketplaceId),
          store.accountId,
          store.marketplaceId,
        ],
      ),
    ]);
    const num = (v: string | null) => (v == null ? null : Number(v));
    return new Map(
      rows.map((r) => {
        const pimPrice = pimPriceForStore({
          rowPrice: num(r.row_price),
          rowMarketplace: r.row_marketplace,
          basePrice: num(r.base_price),
          marketplaceId: store.marketplaceId,
          currency: store.currency,
        });
        const typed = num(r.typed);
        const ruled =
          pimPrice == null ? null : applyStorePriceRule(pimPrice, rule);
        const against = num(r.set_against);
        return [
          r.id,
          {
            sourceId: r.source_id,
            sku: r.sku,
            pimPrice,
            storePrice: typed ?? ruled,
            priceSource: typed != null ? 'typed' : rule ? 'rule' : 'pim',
            pimPriceMoved:
              typed != null && against != null && !same(against, pimPrice),
          } satisfies ItemPrice,
        ];
      }),
    );
  }

  /** Sets, adjusts or clears this store's own price. Never touches eBay or the PIM price. */
  async setPrices(user: User, storeId: string, dto: SetPricesDto) {
    const store = await this.lists.resolveStore(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    if (!store.accountId)
      throw new BadRequestException(
        'This store has no eBay account. Connect it before setting prices.',
      );
    if (dto.action !== 'reset' && dto.value == null)
      throw new BadRequestException('Enter a number');
    const current = await this.pricesFor(store, dto.catalogProductIds);
    const next: Array<{ id: string; price: number; pim: number | null }> = [];
    const low: Array<{ sku: string | null; pimPrice: number; price: number }> =
      [];
    let withoutPimPrice = 0;
    if (dto.action !== 'reset')
      for (const [id, p] of current) {
        let price = dto.value!;
        if (dto.action !== 'set') {
          if (p.pimPrice == null) {
            withoutPimPrice += 1;
            continue;
          }
          price =
            dto.action === 'percent'
              ? p.pimPrice * (1 + dto.value! / 100)
              : p.pimPrice + dto.value!;
        }
        price = Math.round(price * 100) / 100;
        if (price <= 0)
          throw new BadRequestException(
            `That would make SKU ${p.sku} ${price.toFixed(2)}. Prices must be above zero.`,
          );
        if (p.pimPrice != null && price < p.pimPrice * LOW_PRICE_RATIO)
          low.push({ sku: p.sku, pimPrice: p.pimPrice, price });
        next.push({ id, price, pim: p.pimPrice });
      }
    if (low.length && !dto.confirmLow)
      return {
        changed: 0,
        withoutPimPrice,
        needsConfirmation: true,
        lowCount: low.length,
        low: low.slice(0, 10),
      };

    const changedIds =
      dto.action === 'reset' ? [...current.keys()] : next.map((n) => n.id);
    await this.db.transaction(async (m) => {
      if (dto.action === 'reset') {
        await m.query(
          `UPDATE listing_store_overrides SET price_override = NULL, updated_at = now()
            WHERE ebay_account_id = $1 AND marketplace_id = $2 AND catalog_product_id = ANY($3::uuid[])`,
          [store.accountId, store.marketplaceId, changedIds],
        );
        await m.query(
          `UPDATE store_list_items SET price_set_against = NULL WHERE store_id = $1 AND catalog_product_id = ANY($2::uuid[])`,
          [storeId, changedIds],
        );
        return;
      }
      await m.query(
        `INSERT INTO listing_store_overrides (catalog_product_id, ebay_account_id, marketplace_id, price_override)
         SELECT x.id, $1, $2, x.price FROM unnest($3::uuid[], $4::numeric[]) AS x(id, price)
         ON CONFLICT (catalog_product_id, ebay_account_id, marketplace_id)
         DO UPDATE SET price_override = EXCLUDED.price_override, updated_at = now()`,
        [
          store.accountId,
          store.marketplaceId,
          changedIds,
          next.map((n) => n.price),
        ],
      );
      await m.query(
        `UPDATE store_list_items i SET price_set_against = x.pim
           FROM unnest($2::uuid[], $3::numeric[]) AS x(id, pim)
          WHERE i.store_id = $1 AND i.catalog_product_id = x.id`,
        [storeId, changedIds, next.map((n) => n.pim)],
      );
    });
    await this.lists.event(
      dto.organizationId,
      storeId,
      user.id,
      dto.action === 'reset' ? 'price_reset' : 'price_set',
      changedIds,
      dto.action === 'reset' ? {} : { action: dto.action, value: dto.value },
    );
    return {
      changed: changedIds.length,
      withoutPimPrice,
      needsConfirmation: false,
      lowCount: low.length,
      low: [],
    };
  }

  // ─── Sending prices to live listings ───

  /**
   * Queues price changes for live listings. Each item carries the price the
   * user confirmed; it is refused when the store price has changed since.
   */
  async send(user: User, storeId: string, dto: SendPricesDto) {
    const store = await this.lists.resolveStore(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    if (!store.connected)
      throw new BadRequestException(
        "This store's eBay login has expired. Reconnect it first.",
      );
    const ids = dto.items.map((i) => i.catalogProductId);
    const prices = await this.pricesFor(store, ids);
    // Only a price this store set itself (typed or by rule) is ever sent.
    const accepted = dto.items.filter((i) => {
      const p = prices.get(i.catalogProductId);
      return p && p.priceSource !== 'pim' && same(p.storePrice, i.price);
    });
    if (accepted.length) {
      const { remaining, reset } = await this.quota.getPublishCapacity();
      if (
        remaining - accepted.length * CALLS_PER_PRICE <
        PRICE_SEND_TRADING_RESERVE
      )
        throw new BadRequestException(
          `eBay's daily call allowance is too low to change ${accepted.length} price(s) now. It resets at ${reset.toISOString()}.`,
        );
    }
    const rows = await updateReturning<{
      id: string;
      catalog_product_id: string;
    }>(
      this.db,
      `UPDATE store_list_items i
          SET price_send_status = 'queued', price_send_error = NULL, price_send_at = now()
         FROM unnest($2::uuid[], $3::numeric[]) AS x(id, price)
        WHERE i.store_id = $1 AND i.catalog_product_id = x.id AND i.live_status = 'live'
          AND i.ebay_item_id IS NOT NULL AND i.live_price IS DISTINCT FROM x.price
          AND (i.price_send_status <> 'queued' OR i.price_send_at < now() - interval '1 hour')
        RETURNING i.id, i.catalog_product_id`,
      [
        storeId,
        accepted.map((i) => i.catalogProductId),
        accepted.map((i) => i.price),
      ],
    );
    const priceOf = new Map(accepted.map((i) => [i.catalogProductId, i.price]));
    await this.queue.addBulk(
      rows.map((r) => ({
        name: 'send-price',
        data: {
          itemId: r.id,
          price: priceOf.get(r.catalog_product_id)!,
          userId: user.id,
        },
        // Not retried: the person sees the reason and decides.
        opts: { attempts: 1, removeOnComplete: 500, removeOnFail: 500 },
      })),
    );
    return { queued: rows.length, skipped: dto.items.length - rows.length };
  }

  /** Changes one live listing's price and proves it with a read-back. */
  async sendOne(job: PriceSendJob): Promise<void> {
    const [row] = await this.db.query<
      Array<{
        id: string;
        org: string;
        store_id: string;
        product_id: string;
        account_id: string | null;
        marketplace_id: string;
        item: string | null;
        live_status: string;
        sku: string | null;
        mpn: string | null;
        oem: string | null;
        by_omni: boolean;
        offer_id: string | null;
      }>
    >(
      `SELECT i.id, i.organization_id AS org, i.store_id, i.catalog_product_id AS product_id, a.id AS account_id,
              COALESCE(NULLIF(s.ebay_marketplace_id, ''), s.config->>'marketplace', 'EBAY_US') AS marketplace_id,
              i.ebay_item_id AS item, i.live_status, p.sku, p.mpn, p.oem_part_number AS oem,
              c.id IS NOT NULL AS by_omni,
              COALESCE(c.offer_id, l.offer_id) AS offer_id
         FROM store_list_items i
         JOIN stores s ON s.id = i.store_id
         JOIN catalog_products p ON p.id = i.catalog_product_id
         LEFT JOIN LATERAL (SELECT id FROM connected_ebay_accounts
                             WHERE primary_store_id = s.id AND connection_status = 'active' LIMIT 1) a ON true
         LEFT JOIN LATERAL (SELECT id, offer_id FROM ebay_listing_channels
                             WHERE catalog_product_id = p.id AND ebay_account_id = a.id
                               AND listing_id = i.ebay_item_id LIMIT 1) c ON true
         LEFT JOIN LATERAL (SELECT offer_id FROM ebay_published_listings
                             WHERE ebay_account_id = a.id AND ebay_item_id = i.ebay_item_id AND listing_status = 'active' LIMIT 1) l ON true
        WHERE i.id = $1`,
      [job.itemId],
    );
    if (!row) return;
    try {
      if (row.live_status !== 'live' || !row.item || !row.account_id)
        throw new Error('This part is no longer live in the store');
      await this.applyOnEbay(
        row as Parameters<typeof this.applyOnEbay>[0],
        job.price,
      );
      await this.db.transaction(async (m) => {
        await m.query(
          `UPDATE store_list_items SET price_send_status = 'none', price_send_error = NULL, live_price = $2 WHERE id = $1`,
          [row.id, job.price],
        );
        await m.query(
          `UPDATE ebay_published_listings SET price = $3, updated_at = now() WHERE ebay_account_id = $1 AND ebay_item_id = $2`,
          [row.account_id, row.item, job.price],
        );
        await m.query(
          `UPDATE ebay_listing_channels SET channel_price = $3, last_revised_at = now(), updated_at = now()
            WHERE ebay_account_id = $1 AND listing_id = $2`,
          [row.account_id, row.item, job.price],
        );
      });
      await this.lists.event(
        row.org,
        row.store_id,
        job.userId,
        'price_sent',
        [row.product_id],
        { item: row.item, price: job.price },
      );
    } catch (err) {
      const message = (err as Error).message.slice(0, 1000);
      this.logger.warn(
        `Price for eBay item ${row.item} not changed: ${message}`,
      );
      await this.db.query(
        `UPDATE store_list_items SET price_send_status = 'failed', price_send_error = $2 WHERE id = $1`,
        [row.id, message],
      );
    }
  }

  private async applyOnEbay(
    row: {
      store_id: string;
      marketplace_id: string;
      item: string;
      sku: string | null;
      mpn: string | null;
      oem: string | null;
      by_omni: boolean;
      offer_id: string | null;
    },
    price: number,
  ): Promise<void> {
    const read = () =>
      this.trading.getItemDetails(row.store_id, row.item, row.marketplace_id);
    const live = await read();
    if ((live.listingStatus ?? 'Active').toLowerCase() !== 'active')
      throw new Error('This listing has ended on eBay');
    // Listings Omni did not create are matched by SKU, and a SKU can be reused.
    if (
      !row.by_omni &&
      !titleShowsPartNumber(
        live.title,
        productPartNumbers({ mpn: row.mpn, oemPartNumber: row.oem }),
      )
    )
      throw new Error(
        "The eBay title doesn't show this part's number, so it may be a different part. Change its price on eBay.",
      );
    if (same(live.startPrice, price)) return;
    const currency = live.currency;
    if (!currency) throw new Error('eBay did not return the listing currency');
    const value = { value: price.toFixed(2), currency };
    const throughOffer = (offerId: string) =>
      updateOffersVerified(
        { inventory: this.inventory, trading: this.trading, sleep: this.sleep },
        row.store_id,
        [
          {
            offerId,
            itemId: row.item,
            marketplaceId: row.marketplace_id,
            price: value,
          },
        ],
      );
    if (row.offer_id) {
      await throughOffer(row.offer_id);
      return;
    }
    try {
      await this.trading.reviseListingPrice(
        row.store_id,
        row.item,
        value,
        row.marketplace_id,
      );
    } catch (err) {
      // 21919474: made with the Inventory API, so only its offer can change it.
      if (!/21919474/.test((err as Error).message) || !row.sku) throw err;
      const { offers } = await this.inventory.getOffersBySku(
        row.store_id,
        row.sku,
      );
      const offer = offers?.find(
        (o) => (o.listing?.listingId ?? o.listingId) === row.item,
      );
      if (!offer?.offerId) throw err;
      await throughOffer(offer.offerId);
      return;
    }
    const after = await read();
    if (!same(after.startPrice, price))
      throw new Error(
        `eBay accepted the change but still shows ${after.startPrice ?? 'no price'}`,
      );
  }
}
