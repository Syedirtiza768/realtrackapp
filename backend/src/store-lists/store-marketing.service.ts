import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import {
  EbaySellerDeskApiService,
  type EbayAmount,
  type EbayItemPromotion,
  type EbayMarkdownSale,
} from '../channels/ebay/ebay-seller-desk-api.service.js';
import { plainTitle } from '../channels/ebay/ebay-trading-desk.util.js';
import type {
  AdsQueryDto,
  CampaignListingsDto,
  CampaignStateDto,
  CreateCampaignDto,
  CreateDiscountDto,
  CreateSaleDto,
  DeskPageQueryDto,
  MoneyQueryDto,
  PromotionsQueryDto,
  WatcherOffersDto,
} from './store-desk.dto.js';
import {
  ebayMessage,
  isUnclear,
  StoreOrderActionsService,
} from './store-order-actions.service.js';

const CACHE_MS = 60_000;
/** A discount or ad rate above these needs a second "yes". */
export const LARGE_DISCOUNT_PERCENT = 30;
export const LARGE_AD_RATE_PERCENT = 15;

const amount = (a?: EbayAmount | null) =>
  a && Number.isFinite(Number(a.value))
    ? { value: Number(a.value), currency: a.currency }
    : null;

/**
 * Sales, promoted listings, offers to watchers, payouts and the selling limit
 * of one store, for every vertical. Read from eBay when the view opens and
 * kept for a minute; only the log of what was sent is stored.
 * Rules: docs/product/store-workspace.md, releases C to E.
 */
@Injectable()
export class StoreMarketingService {
  private readonly logger = new Logger(StoreMarketingService.name);
  private readonly cache = new Map<
    string,
    { at: number; value: Promise<unknown> }
  >();

  constructor(
    private readonly db: DataSource,
    private readonly actions: StoreOrderActionsService,
    private readonly ebay: EbaySellerDeskApiService,
  ) {}

  // ─── Shared ───

  private async read<T>(
    key: string,
    refresh: boolean,
    load: () => Promise<T>,
  ): Promise<T & { readAt: string }> {
    const last = this.cache.get(key);
    if (last && !refresh && Date.now() - last.at < CACHE_MS)
      return last.value as Promise<T & { readAt: string }>;
    const value = (async () => {
      try {
        return { ...(await load()), readAt: new Date().toISOString() };
      } catch (err) {
        throw this.refusal(err, key);
      }
    })();
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.delete(key));
    if (this.cache.size > 500)
      for (const [k, v] of this.cache)
        if (Date.now() - v.at > CACHE_MS) this.cache.delete(k);
    return value;
  }

  private refusal(err: unknown, what: string): HttpException {
    if (err instanceof HttpException) return err;
    const status = (err as { response?: { status?: number } }).response?.status;
    this.logger.warn(`${what}: ${(err as Error).message}`);
    if (status === 403 || status === 401)
      return new BadRequestException(
        "This store's eBay login does not allow this. Reconnect the store in the eBay settings, then try again.",
      );
    if (status && status < 500 && !isUnclear(err))
      return new BadRequestException(ebayMessage(err));
    return new BadRequestException(
      'eBay could not be reached. Try again in a minute.',
    );
  }

  private forget(storeId: string, kind: string): void {
    for (const key of this.cache.keys())
      if (key.startsWith(`${storeId}:${kind}`)) this.cache.delete(key);
  }

  /** Titles and prices of listings eBay names only by number. */
  private async listings(storeId: string, itemIds: string[]) {
    if (!itemIds.length) return new Map<string, Record<string, unknown>>();
    const rows = await this.db.query<
      Array<{ itemId: string } & Record<string, unknown>>
    >(
      `SELECT DISTINCT ON (l.ebay_item_id) l.ebay_item_id AS "itemId", l.title, l.sku, l.price, l.currency,
              l.quantity_available AS quantity, l.image_urls->>0 AS "imageUrl"
         FROM ebay_published_listings l
        WHERE l.store_id = $1 AND l.ebay_item_id = ANY($2::text[])
        ORDER BY l.ebay_item_id, (l.listing_status = 'active') DESC`,
      [storeId, itemIds],
    );
    // Some titles are kept with their XML escapes (KNOWN_ISSUES R41).
    return new Map(
      rows.map((r) => [
        r.itemId,
        typeof r.title === 'string' ? { ...r, title: plainTitle(r.title) } : r,
      ]),
    );
  }

  /** Only listings of this store  /** Only listings of this store may be put on sale, advertised or offered. */
  private async assertOwn(storeId: string, itemIds: string[]): Promise<void> {
    const known = await this.listings(storeId, itemIds);
    const unknown = itemIds.filter((id) => !known.has(id));
    if (unknown.length)
      throw new BadRequestException(
        `${unknown.length === 1 ? 'Listing' : 'Listings'} ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? '…' : ''} ${unknown.length === 1 ? 'is' : 'are'} not among this store's listings. Read the store from eBay again if ${unknown.length === 1 ? 'it is' : 'they are'} new.`,
      );
  }

  /**
   * Fashion stores: the listings a discount would take under their MergeKart
   * price, the lowest a fashion item may be sold for (owner rule, 2026-12-16;
   * kept with the catalogue product, 0 means no floor). The floor is in US dollars, so only dollar listings are
   * compared. Empty for every other store.
   */
  async underFloor(
    storeId: string,
    itemIds: string[],
    percentOff: number,
  ): Promise<Set<string>> {
    if (!itemIds.length) return new Set();
    const rows = await this.db.query<Array<{ itemId: string }>>(
      `SELECT l.ebay_item_id AS "itemId"
         FROM stores s
         JOIN ebay_published_listings l ON l.store_id = s.id AND l.ebay_item_id = ANY($2::text[])
         JOIN LATERAL (
           SELECT max(NULLIF(regexp_replace(p.vertical_attributes->'_sellerpundit'->>'Price', '[^0-9.]', '', 'g'), '')::numeric) AS floor
             FROM catalog_products p
            WHERE p.sku = l.sku AND p.vertical = 'fashion'
         ) f ON f.floor > 0
        WHERE s.id = $1
          AND COALESCE(s.vertical_config->>'ownerVertical', s.vertical_config->>'defaultVertical') = 'fashion'
          AND COALESCE(l.currency, 'USD') = 'USD'
          AND l.price::numeric * (1 - $3::numeric / 100) < f.floor`,
      [storeId, itemIds, percentOff],
    );
    return new Set(rows.map((r) => r.itemId));
  }

  /**
   * How many of a fashion store's live listings a discount on the whole store
   * would take under their MergeKart price. A whole-store promotion cannot
   * leave listings out, so the number is shown before it is confirmed.
   */
  async underFloorInStore(
    storeId: string,
    percentOff: number,
  ): Promise<number> {
    const [row] = await this.db.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n
         FROM stores s
         JOIN ebay_published_listings l ON l.store_id = s.id AND l.listing_status = 'active'
         JOIN LATERAL (
           SELECT max(NULLIF(regexp_replace(p.vertical_attributes->'_sellerpundit'->>'Price', '[^0-9.]', '', 'g'), '')::numeric) AS floor
             FROM catalog_products p
            WHERE p.sku = l.sku AND p.vertical = 'fashion'
         ) f ON f.floor > 0
        WHERE s.id = $1
          AND COALESCE(s.vertical_config->>'ownerVertical', s.vertical_config->>'defaultVertical') = 'fashion'
          AND COALESCE(l.currency, 'USD') = 'USD'
          AND l.price::numeric * (1 - $2::numeric / 100) < f.floor`,
      [storeId, percentOff],
    );
    return row?.n ?? 0;
  }

  /** A picture for a promotion's banner: one of its listings' own photos on eBay. */
  private async promotionImage(
    storeId: string,
    itemIds: string[],
  ): Promise<string | null> {
    const [row] = await this.db.query<Array<{ url: string }>>(
      `SELECT l.image_urls->>0 AS url FROM ebay_published_listings l
        WHERE l.store_id = $1 AND l.listing_status = 'active'
          AND ($2::text[] IS NULL OR l.ebay_item_id = ANY($2::text[]))
          AND l.image_urls->>0 LIKE 'https://i.ebayimg.com/%'
        ORDER BY l.sku, l.id LIMIT 1`,
      [storeId, itemIds.length ? itemIds : null],
    );
    return row?.url ?? null;
  }

  /** The newest sales, ads and offers sent from this store. */
  async log(user: User, org: string, storeId: string) {
    await this.actions.store(user, org, storeId, 'view');
    return this.db.query<Array<Record<string, unknown>>>(
      `SELECT a.id, a.subject, a.action, a.status, a.result, a.created_at AS "createdAt",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS "by"
         FROM store_order_actions a LEFT JOIN users u ON u.id = a.requested_by
        WHERE a.store_id = $1 AND a.subject ~ '^(sale|promotion|campaign|watchers):'
        ORDER BY a.created_at DESC LIMIT 100`,
      [storeId],
    );
  }

  // ─── Sales and discounts ───

  async promotions(user: User, storeId: string, query: PromotionsQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const offset = query.offset ?? 0;
    return this.read(
      `${storeId}:promotions:${query.status ?? 'any'}:${offset}`,
      query.refresh === 'yes',
      async () => {
        const [list, summary] = await Promise.all([
          this.ebay.promotions(storeId, store.marketplaceId, {
            status: query.status,
            offset,
          }),
          // The report is an extra: without it the list is still shown.
          this.ebay
            .promotionSummary(storeId, store.marketplaceId)
            .catch(() => null),
        ]);
        return {
          items: (list.promotions ?? []).map((p) => ({
            id: p.promotionId,
            name: p.name,
            type: p.promotionType,
            status: p.promotionStatus,
            startDate: p.startDate ?? null,
            endDate: p.endDate ?? null,
            couponCode: p.couponCode ?? null,
            /** sale = markdown; the others are order discounts, volume pricing, coupons */
            isSale: p.promotionType === 'MARKDOWN_SALE',
            canEnd: p.promotionStatus !== 'ENDED',
            canPause:
              p.promotionType !== 'MARKDOWN_SALE' &&
              ['RUNNING', 'PAUSED'].includes(p.promotionStatus),
          })),
          total: list.total ?? 0,
          offset,
          summary: summary && {
            withoutPromotion: amount(summary.baseSale),
            withPromotion: amount(summary.promotionSale),
            total: amount(summary.totalSale),
            lift: summary.percentageSalesLift ?? null,
            updatedAt: summary.lastUpdated ?? null,
          },
        };
      },
    );
  }

  /** One sale with its listings. */
  async sale(user: User, org: string, storeId: string, promotionId: string) {
    const store = await this.actions.store(user, org, storeId, 'view');
    return this.read(`${storeId}:sale:${promotionId}`, false, async () => {
      const sale = await this.ebay.markdownSale(
        storeId,
        store.marketplaceId,
        promotionId,
      );
      const ids = sale.selectedInventoryDiscounts.flatMap(
        (d) => d.inventoryCriterion.listingIds ?? [],
      );
      const known = await this.listings(storeId, ids.slice(0, 500));
      return {
        id: promotionId,
        name: sale.name,
        status: sale.promotionStatus,
        startDate: sale.startDate,
        endDate: sale.endDate,
        wholeStore: sale.selectedInventoryDiscounts.some(
          (d) =>
            d.inventoryCriterion.inventoryCriterionType === 'INVENTORY_ANY',
        ),
        discounts: sale.selectedInventoryDiscounts.map((d) => ({
          percentOff: d.discountBenefit.percentageOffItem
            ? Number(d.discountBenefit.percentageOffItem)
            : null,
          amountOff: amount(d.discountBenefit.amountOffItem),
          listings: (d.inventoryCriterion.listingIds ?? []).length,
        })),
        listings: ids
          .slice(0, 500)
          .map((id) => known.get(id) ?? { itemId: id, title: null }),
        listingCount: ids.length,
      };
    });
  }

  async createSale(user: User, storeId: string, dto: CreateSaleDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const itemIds = [...new Set(dto.itemIds ?? [])];
    if (dto.wholeStore ? itemIds.length : !itemIds.length)
      throw new BadRequestException(
        'Choose the listings for the sale, or the whole store, not both.',
      );
    if (
      (dto.percentOff > LARGE_DISCOUNT_PERCENT || dto.wholeStore) &&
      !dto.confirmLarge
    )
      throw new BadRequestException(
        dto.wholeStore
          ? `This puts every listing of the store on sale.${await this.wholeStoreFloorNote(storeId, dto.percentOff)} Confirm it to go on.`
          : `${dto.percentOff}% is a large discount. Confirm it to go on.`,
      );
    // eBay wants the start a little in the future.
    const start = dto.startDate
      ? new Date(dto.startDate)
      : new Date(Date.now() + 5 * 60_000);
    const end = new Date(dto.endDate);
    if (!(end.getTime() > start.getTime() + 3600_000))
      throw new BadRequestException(
        'The sale has to end at least an hour after it starts.',
      );
    if (end.getTime() - start.getTime() > 45 * 24 * 3600_000)
      throw new BadRequestException('A sale can run for 45 days at most.');
    if (itemIds.length) await this.assertOwn(storeId, itemIds);
    const tooLow = await this.underFloor(storeId, itemIds, dto.percentOff);
    const onSale = itemIds.filter((id) => !tooLow.has(id));
    if (itemIds.length && !onSale.length)
      throw new BadRequestException(
        `${dto.percentOff}% off would take every chosen listing under its MergeKart price, the lowest a fashion item may be sold for.`,
      );

    const sale: EbayMarkdownSale = {
      name: dto.name.trim(),
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      marketplaceId:
        store.marketplaceId === 'EBAY_MOTORS_US'
          ? 'EBAY_US'
          : store.marketplaceId,
      promotionStatus: 'SCHEDULED',
      applyFreeShipping: false,
      autoSelectFutureInventory: dto.wholeStore === true,
      blockPriceIncreaseInItemRevision: false,
      selectedInventoryDiscounts: [
        {
          discountBenefit: { percentageOffItem: String(dto.percentOff) },
          ruleOrder: 1,
          inventoryCriterion: dto.wholeStore
            ? { inventoryCriterionType: 'INVENTORY_ANY' }
            : {
                inventoryCriterionType: 'INVENTORY_BY_VALUE',
                listingIds: onSale,
              },
        },
      ],
    };
    let id: string | null = null;
    const out = await this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject: `sale:new:${dto.name.trim()}`.slice(0, 120),
        externalOrderId: null,
        action: 'create_sale',
        payload: {
          name: sale.name,
          percentOff: dto.percentOff,
          startDate: sale.startDate,
          endDate: sale.endDate,
          wholeStore: dto.wholeStore === true,
          listings: onSale.length,
          leftOutUnderFloor: tooLow.size,
        },
      },
      async () => {
        id = await this.ebay.createMarkdownSale(
          storeId,
          store.marketplaceId,
          sale,
        );
        const left = tooLow.size
          ? `. ${tooLow.size} left out: the discount would take ${tooLow.size === 1 ? 'it' : 'them'} under the MergeKart price`
          : '';
        return `Sale created on eBay${id ? ` (${id})` : ''}: ${dto.percentOff}% off ${dto.wholeStore ? 'every listing' : `${onSale.length} listing${onSale.length === 1 ? '' : 's'}`}${left}`;
      },
    );
    this.forget(storeId, 'promotions');
    return { ...out, id, leftOut: [...tooLow] };
  }

  /**
   * Ends a sale. A running one cannot be deleted on eBay, so its end is moved
   * to a few minutes from now; one that has not started is deleted.
   */
  async endSale(user: User, org: string, storeId: string, promotionId: string) {
    const store = await this.actions.store(user, org, storeId, 'operate');
    const out = await this.actions.run(
      user,
      org,
      storeId,
      {
        subject: `sale:${promotionId}`,
        externalOrderId: null,
        action: 'end_sale',
        payload: {},
      },
      async () => {
        const sale = await this.ebay.markdownSale(
          storeId,
          store.marketplaceId,
          promotionId,
        );
        if (sale.promotionStatus === 'ENDED')
          return 'The sale had already ended';
        if (sale.promotionStatus !== 'RUNNING') {
          await this.ebay.deleteMarkdownSale(
            storeId,
            store.marketplaceId,
            promotionId,
          );
          return 'The sale had not started and was removed';
        }
        await this.ebay.updateMarkdownSale(
          storeId,
          store.marketplaceId,
          promotionId,
          {
            ...sale,
            endDate: new Date(Date.now() + 5 * 60_000).toISOString(),
          },
        );
        return 'The sale ends within minutes; eBay then puts the prices back';
      },
    );
    this.forget(storeId, 'promotions');
    this.forget(storeId, `sale:${promotionId}`);
    return out;
  }

  /** Order discounts, volume pricing and coupons: pause or resume. */
  async pausePromotion(
    user: User,
    org: string,
    storeId: string,
    promotionId: string,
    resume: boolean,
  ) {
    const store = await this.actions.store(user, org, storeId, 'operate');
    const out = await this.actions.run(
      user,
      org,
      storeId,
      {
        subject: `promotion:${promotionId}`,
        externalOrderId: null,
        action: resume ? 'resume_promotion' : 'pause_promotion',
        payload: {},
      },
      async () => {
        await this.ebay.pausePromotion(
          storeId,
          store.marketplaceId,
          promotionId,
          resume,
        );
        return resume ? 'Promotion running again' : 'Promotion paused';
      },
    );
    this.forget(storeId, 'promotions');
    return out;
  }

  private async wholeStoreFloorNote(
    storeId: string,
    percentOff: number,
  ): Promise<string> {
    const n = await this.underFloorInStore(storeId, percentOff);
    return n
      ? ` ${n.toLocaleString('en-US')} listing${n === 1 ? '' : 's'} would go under ${n === 1 ? 'its' : 'their'} MergeKart price, and a whole-store promotion cannot leave ${n === 1 ? 'it' : 'them'} out: choose listings instead to keep the floor.`
      : '';
  }

  // ─── Volume pricing, order discounts, coupons ───

  /** One of these promotions with its rules, in plain terms. */
  async discount(
    user: User,
    org: string,
    storeId: string,
    promotionId: string,
  ) {
    const store = await this.actions.store(user, org, storeId, 'view');
    return this.read(`${storeId}:discount:${promotionId}`, false, async () => {
      const p = await this.ebay.itemPromotion(
        storeId,
        store.marketplaceId,
        promotionId,
      );
      const ids = p.inventoryCriterion.listingIds ?? [];
      const known = await this.listings(storeId, ids.slice(0, 500));
      return {
        id: promotionId,
        name: p.name,
        type: p.promotionType,
        status: p.promotionStatus,
        startDate: p.startDate,
        endDate: p.endDate,
        couponCode: p.couponConfiguration?.couponCode ?? null,
        privateCoupon:
          p.couponConfiguration?.couponType === 'PRIVATE_SINGLE_SELLER_COUPON',
        sameItemOnly: p.applyDiscountToSingleItemOnly === true,
        wholeStore:
          p.inventoryCriterion.inventoryCriterionType !== 'INVENTORY_BY_VALUE',
        rules: p.discountRules
          .map((r) => ({
            minQuantity: r.discountSpecification.minQuantity ?? null,
            minAmount: amount(r.discountSpecification.minAmount),
            percentOff: r.discountBenefit.percentageOffOrder
              ? Number(r.discountBenefit.percentageOffOrder)
              : null,
            amountOff: amount(r.discountBenefit.amountOffOrder),
            maxDiscount: amount(r.maxDiscountAmount),
          }))
          // Volume pricing carries a first step of "1 item, 0% off".
          .filter((r) => r.percentOff !== 0 || r.amountOff),
        listings: ids
          .slice(0, 500)
          .map((id) => known.get(id) ?? { itemId: id, title: null }),
        listingCount: ids.length,
      };
    });
  }

  /**
   * Creates volume pricing (buy more of one item, save more), an order
   * discount (buy or spend this much, save on the order) or a coupon. The
   * shapes follow promotions these stores already run on eBay.
   */
  async createDiscount(user: User, storeId: string, dto: CreateDiscountDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const refuse = (message: string): never => {
      throw new BadRequestException(message);
    };
    const currency = store.currency;
    const money = (value: number): EbayAmount => ({
      value: value.toFixed(2),
      currency,
    });
    const itemIds = [...new Set(dto.itemIds ?? [])];
    if (dto.wholeStore ? itemIds.length : !itemIds.length)
      refuse('Choose the listings, or the whole store, not both.');

    let rules: EbayItemPromotion['discountRules'];
    let largest: number;
    if (dto.kind === 'volume') {
      const tiers = [...(dto.tiers ?? [])].sort(
        (a, b) => a.quantity - b.quantity,
      );
      if (!tiers.length)
        refuse('Give at least one step, such as 10% off for 2.');
      if (new Set(tiers.map((t) => t.quantity)).size !== tiers.length)
        refuse('Each quantity can have one step only.');
      if (tiers[0].quantity !== 2)
        refuse('The first step is for buying 2 of an item.');
      tiers.forEach((t, i) => {
        if (t.quantity !== i + 2)
          refuse('The steps are for 2, 3 and 4 or more, without a gap.');
        if (i && t.percentOff < tiers[i - 1].percentOff)
          refuse('A larger quantity cannot save less than a smaller one.');
      });
      largest = tiers[tiers.length - 1].percentOff;
      // eBay wants the price of a single item as the first step.
      rules = [{ quantity: 1, percentOff: 0 }, ...tiers].map((t, i) => ({
        discountSpecification: { minQuantity: t.quantity },
        discountBenefit: { percentageOffOrder: String(t.percentOff) },
        ruleOrder: i + 1,
      }));
    } else {
      if ((dto.percentOff == null) === (dto.amountOff == null))
        refuse(
          'Give the discount as a percentage or as an amount, one of the two.',
        );
      if (
        dto.kind === 'order' &&
        (dto.minQuantity == null) === (dto.minAmount == null)
      )
        refuse(
          'Say when the discount applies: a number of items, or an amount spent, one of the two.',
        );
      if (dto.kind === 'coupon' && !dto.couponCode)
        refuse('Give the coupon code: 4 to 15 capital letters and digits.');
      if (
        dto.amountOff != null &&
        dto.minAmount != null &&
        dto.amountOff >= dto.minAmount
      )
        refuse(
          'The amount off has to be less than the amount the buyer must spend.',
        );
      if (
        dto.amountOff != null &&
        dto.minAmount == null &&
        dto.kind === 'coupon'
      )
        refuse(
          'A coupon for an amount off needs a minimum the buyer must spend.',
        );
      largest = dto.percentOff ?? 0;
      rules = [
        {
          discountSpecification:
            dto.minAmount != null
              ? { minAmount: money(dto.minAmount) }
              : { minQuantity: dto.minQuantity ?? 1 },
          discountBenefit:
            dto.percentOff != null
              ? { percentageOffOrder: String(dto.percentOff) }
              : { amountOffOrder: money(dto.amountOff!) },
          ruleOrder: 1,
          ...(dto.kind === 'coupon' && dto.maxDiscount != null
            ? { maxDiscountAmount: money(dto.maxDiscount) }
            : {}),
        },
      ];
    }
    if (
      (largest > LARGE_DISCOUNT_PERCENT || dto.wholeStore) &&
      !dto.confirmLarge
    )
      refuse(
        dto.wholeStore
          ? `This applies to every listing of the store.${await this.wholeStoreFloorNote(storeId, largest)} Confirm it to go on.`
          : `${largest}% is a large discount. Confirm it to go on.`,
      );

    const start = dto.startDate
      ? new Date(dto.startDate)
      : new Date(Date.now() + 5 * 60_000);
    const end = new Date(dto.endDate);
    if (!(end.getTime() > start.getTime() + 3600_000))
      refuse('It has to end at least an hour after it starts.');
    if (itemIds.length) await this.assertOwn(storeId, itemIds);
    const tooLow = largest
      ? await this.underFloor(storeId, itemIds, largest)
      : new Set<string>();
    const chosen = itemIds.filter((id) => !tooLow.has(id));
    if (itemIds.length && !chosen.length)
      refuse(
        `${largest}% off would take every chosen listing under its MergeKart price, the lowest a fashion item may be sold for.`,
      );
    // eBay shows a banner for order discounts and coupons, so they need a picture.
    const image =
      dto.kind === 'volume' ? null : await this.promotionImage(storeId, chosen);
    if (dto.kind !== 'volume' && !image)
      refuse(
        'eBay needs a picture for this promotion and none of these listings has a photo kept on eBay. Read the store from eBay again, or choose other listings.',
      );

    const site =
      store.marketplaceId === 'EBAY_MOTORS_US'
        ? 'EBAY_US'
        : store.marketplaceId;
    const promotion: EbayItemPromotion = {
      name: dto.name.trim(),
      ...(dto.kind === 'coupon' ? { description: dto.name.trim() } : {}),
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      marketplaceId: site,
      promotionStatus: 'SCHEDULED',
      promotionType: {
        volume: 'VOLUME_DISCOUNT',
        order: 'ORDER_DISCOUNT',
        coupon: 'CODED_COUPON',
      }[dto.kind],
      ...(image ? { promotionImageUrl: image } : {}),
      ...(dto.kind === 'volume' ? { applyDiscountToSingleItemOnly: true } : {}),
      ...(dto.kind === 'coupon'
        ? {
            couponConfiguration: {
              couponCode: dto.couponCode!,
              couponType: dto.privateCoupon
                ? 'PRIVATE_SINGLE_SELLER_COUPON'
                : 'PUBLIC_SINGLE_SELLER_COUPON',
            },
          }
        : {}),
      discountRules: rules,
      inventoryCriterion: dto.wholeStore
        ? { inventoryCriterionType: 'INVENTORY_ANY' }
        : { inventoryCriterionType: 'INVENTORY_BY_VALUE', listingIds: chosen },
    };
    const what = {
      volume: 'Volume pricing',
      order: 'Order discount',
      coupon: `Coupon ${dto.couponCode ?? ''}`.trim(),
    }[dto.kind];
    let id: string | null = null;
    const out = await this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject: `promotion:new:${dto.name.trim()}`.slice(0, 120),
        externalOrderId: null,
        action: `create_${dto.kind}`,
        payload: {
          name: promotion.name,
          rules,
          startDate: promotion.startDate,
          endDate: promotion.endDate,
          wholeStore: dto.wholeStore === true,
          listings: chosen.length,
          leftOutUnderFloor: tooLow.size,
        },
      },
      async () => {
        id = await this.ebay.createItemPromotion(
          storeId,
          store.marketplaceId,
          promotion,
        );
        const left = tooLow.size
          ? `. ${tooLow.size} left out: the discount would take ${tooLow.size === 1 ? 'it' : 'them'} under the MergeKart price`
          : '';
        return `${what} created on eBay${id ? ` (${id})` : ''} for ${dto.wholeStore ? 'every listing' : `${chosen.length} listing${chosen.length === 1 ? '' : 's'}`}${left}`;
      },
    );
    this.forget(storeId, 'promotions');
    return { ...out, id, leftOut: [...tooLow] };
  }

  /**
   * Ends volume pricing, an order discount or a coupon. As with sales, a
   * running one cannot be deleted: its end is moved to a few minutes from now.
   */
  async endDiscount(
    user: User,
    org: string,
    storeId: string,
    promotionId: string,
  ) {
    const store = await this.actions.store(user, org, storeId, 'operate');
    const out = await this.actions.run(
      user,
      org,
      storeId,
      {
        subject: `promotion:${promotionId}`,
        externalOrderId: null,
        action: 'end_promotion',
        payload: {},
      },
      async () => {
        const p = await this.ebay.itemPromotion(
          storeId,
          store.marketplaceId,
          promotionId,
        );
        if (p.promotionStatus === 'ENDED') return 'It had already ended';
        if (!['RUNNING', 'PAUSED'].includes(p.promotionStatus)) {
          await this.ebay.deleteItemPromotion(
            storeId,
            store.marketplaceId,
            promotionId,
          );
          return 'It had not started and was removed';
        }
        await this.ebay.updateItemPromotion(
          storeId,
          store.marketplaceId,
          promotionId,
          { ...p, endDate: new Date(Date.now() + 5 * 60_000).toISOString() },
        );
        return 'It ends within minutes';
      },
    );
    this.forget(storeId, 'promotions');
    this.forget(storeId, `discount:${promotionId}`);
    return out;
  }

  // ─── Promoted listings ───

  async campaigns(user: User, storeId: string, query: AdsQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    return this.read(
      `${storeId}:ads:${query.status ?? 'any'}`,
      query.refresh === 'yes',
      async () => {
        const list = await this.ebay.adCampaigns(storeId, store.marketplaceId, {
          status: query.status,
          limit: 100,
        });
        return {
          items: (list.campaigns ?? []).map((c) => {
            const f = c.fundingStrategy ?? {};
            const dynamic = f.dynamicAdRatePreferences?.[0];
            return {
              id: c.campaignId,
              name: c.campaignName,
              status: c.campaignStatus,
              marketplaceId: c.marketplaceId ?? null,
              startDate: c.startDate ?? null,
              endDate: c.endDate ?? null,
              /** general = paid per sale, priority = paid per click */
              kind:
                f.fundingModel === 'COST_PER_CLICK' ? 'priority' : 'general',
              ratePercent: f.bidPercentage ? Number(f.bidPercentage) : null,
              rateCapPercent: dynamic?.adRateCapPercent
                ? Number(dynamic.adRateCapPercent)
                : null,
              /** eBay picks the listings by rule, so none are added by hand. */
              byRule: Boolean(c.campaignCriterion),
              // Listings are added here only to fixed-rate, per-sale campaigns.
              canAddListings:
                f.fundingModel !== 'COST_PER_CLICK' &&
                f.adRateStrategy !== 'DYNAMIC' &&
                !c.campaignCriterion &&
                ['RUNNING', 'PAUSED', 'SCHEDULED'].includes(c.campaignStatus),
            };
          }),
          total: list.total ?? list.campaigns?.length ?? 0,
        };
      },
    );
  }

  async createCampaign(user: User, storeId: string, dto: CreateCampaignDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    if (dto.ratePercent > LARGE_AD_RATE_PERCENT && !dto.confirmLarge)
      throw new BadRequestException(
        `${dto.ratePercent}% of every advertised sale goes to eBay at this rate. Confirm it to go on.`,
      );
    let id: string | null = null;
    const out = await this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject: `campaign:new:${dto.name.trim()}`.slice(0, 120),
        externalOrderId: null,
        action: 'create_campaign',
        payload: { name: dto.name.trim(), ratePercent: dto.ratePercent },
      },
      async () => {
        id = await this.ebay.createAdCampaign(storeId, store.marketplaceId, {
          name: dto.name.trim(),
          ratePercent: dto.ratePercent,
          startDate: new Date(Date.now() + 60_000).toISOString(),
        });
        return `Campaign created on eBay${id ? ` (${id})` : ''} at ${dto.ratePercent}%. It advertises nothing until listings are added.`;
      },
    );
    this.forget(storeId, 'ads');
    return { ...out, id };
  }

  async campaignState(
    user: User,
    storeId: string,
    campaignId: string,
    dto: CampaignStateDto,
  ) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const out = await this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject: `campaign:${campaignId}`,
        externalOrderId: null,
        action: `${dto.to}_campaign`,
        payload: {},
      },
      async () => {
        await this.ebay.adCampaignState(
          storeId,
          store.marketplaceId,
          campaignId,
          dto.to,
        );
        return {
          pause: 'Campaign paused',
          resume: 'Campaign running again',
          end: 'Campaign ended',
        }[dto.to];
      },
    );
    this.forget(storeId, 'ads');
    return out;
  }

  /** Adds listings to a campaign, or takes them out. eBay answers per listing. */
  async campaignListings(
    user: User,
    storeId: string,
    campaignId: string,
    dto: CampaignListingsDto,
  ) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const itemIds = [...new Set(dto.itemIds)];
    await this.assertOwn(storeId, itemIds);
    const rate = dto.ratePercent;
    if (dto.action === 'add') {
      if (rate == null)
        throw new BadRequestException('Give the ad rate for these listings');
      if (rate > LARGE_AD_RATE_PERCENT && !dto.confirmLarge)
        throw new BadRequestException(
          `${rate}% of every advertised sale goes to eBay at this rate. Confirm it to go on.`,
        );
    }
    let refused: Array<{ itemId: string; reason: string }> = [];
    const out = await this.actions.run(
      user,
      dto.organizationId,
      storeId,
      {
        subject: `campaign:${campaignId}`,
        externalOrderId: null,
        action: dto.action === 'add' ? 'add_ads' : 'remove_ads',
        payload: { listings: itemIds.length, ratePercent: rate ?? null },
      },
      async () => {
        const answer =
          dto.action === 'add'
            ? await this.ebay.addAds(
                storeId,
                store.marketplaceId,
                campaignId,
                itemIds,
                rate!,
              )
            : await this.ebay.removeAds(
                storeId,
                store.marketplaceId,
                campaignId,
                itemIds,
              );
        refused = (answer.responses ?? [])
          .filter((r) => r.errors?.length || (r.statusCode ?? 200) >= 300)
          .map((r) => ({
            itemId: r.listingId,
            reason:
              r.errors?.[0]?.longMessage ??
              r.errors?.[0]?.message ??
              'eBay refused it',
          }));
        const done = itemIds.length - refused.length;
        return `${done} listing${done === 1 ? '' : 's'} ${dto.action === 'add' ? 'advertised' : 'taken out'}${refused.length ? `, ${refused.length} refused` : ''}`;
      },
    );
    return { ...out, refused };
  }

  // ─── Offers to buyers who watch a listing ───

  async watcherListings(user: User, storeId: string, query: DeskPageQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const page = query.page ?? 1;
    return this.read(
      `${storeId}:watchers:${page}`,
      query.refresh === 'yes',
      async () => {
        const found = await this.ebay.offerEligible(
          storeId,
          store.marketplaceId,
          { limit: 100, offset: (page - 1) * 100 },
        );
        // eBay answers with nothing at all when no listing is eligible.
        const ids =
          typeof found === 'object'
            ? (found.eligibleItems ?? []).map((i) => i.listingId)
            : [];
        const known = await this.listings(storeId, ids);
        return {
          items: ids.map((id) => known.get(id) ?? { itemId: id, title: null }),
          total: typeof found === 'object' ? (found.total ?? ids.length) : 0,
          page,
        };
      },
    );
  }

  /** One offer per listing; a refused listing does not stop the others. */
  async offerToWatchers(user: User, storeId: string, dto: WatcherOffersDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    if (dto.percentOff > LARGE_DISCOUNT_PERCENT && !dto.confirmLarge)
      throw new BadRequestException(
        `${dto.percentOff}% is a large discount. Confirm it to go on.`,
      );
    const itemIds = [...new Set(dto.itemIds)];
    await this.assertOwn(storeId, itemIds);
    const tooLow = await this.underFloor(storeId, itemIds, dto.percentOff);
    const results: Array<{ itemId: string; ok: boolean; result: string }> = [];
    for (const itemId of itemIds) {
      if (tooLow.has(itemId)) {
        results.push({
          itemId,
          ok: false,
          result: `Not sent: ${dto.percentOff}% off would take it under its MergeKart price.`,
        });
        continue;
      }
      try {
        const { result } = await this.actions.run(
          user,
          dto.organizationId,
          storeId,
          {
            subject: `watchers:${itemId}`,
            externalOrderId: null,
            action: 'offer_watchers',
            payload: {
              percentOff: dto.percentOff,
              message: dto.message ?? null,
            },
          },
          async () => {
            const sent = await this.ebay.sendOfferToWatchers(
              storeId,
              store.marketplaceId,
              {
                listingId: itemId,
                percentOff: dto.percentOff,
                message: dto.message,
              },
            );
            const n = sent.offers?.length ?? 0;
            return `${dto.percentOff}% offer sent to ${n} buyer${n === 1 ? '' : 's'}, open for 2 days`;
          },
        );
        results.push({ itemId, ok: true, result });
      } catch (err) {
        results.push({ itemId, ok: false, result: (err as Error).message });
      }
    }
    this.forget(storeId, 'watchers');
    return {
      results,
      sent: results.filter((r) => r.ok).length,
      refused: results.filter((r) => !r.ok).length,
    };
  }

  // ─── Money ───

  async money(user: User, storeId: string, query: MoneyQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const offset = query.offset ?? 0;
    return this.read(`${storeId}:money:${offset}`, false, async () => {
      const [funds, payouts] = await Promise.all([
        this.ebay.funds(storeId, store.marketplaceId).catch(() => null),
        this.ebay.payouts(storeId, store.marketplaceId, { limit: 25, offset }),
      ]);
      const f = funds && typeof funds === 'object' ? funds : null;
      return {
        funds: f && {
          total: amount(f.totalFunds),
          available: amount(f.availableFunds),
          onHold: amount(f.fundsOnHold),
          processing: amount(f.processingFunds),
        },
        payouts: (payouts.payouts ?? []).map((p) => ({
          id: p.payoutId,
          status: p.payoutStatus,
          statusText: p.payoutStatusDescription ?? null,
          amount: amount(p.amount),
          date: p.payoutDate,
          transactions: p.transactionCount ?? null,
          to: p.payoutInstrument
            ? [
                p.payoutInstrument.nickname ??
                  p.payoutInstrument.instrumentType,
                p.payoutInstrument.accountLastFourDigits &&
                  `…${p.payoutInstrument.accountLastFourDigits}`,
              ]
                .filter(Boolean)
                .join(' ')
            : null,
        })),
        total: payouts.total ?? null,
        offset,
      };
    });
  }

  /** Sales, refunds, fees and other entries; of one payout when it is named. */
  async moneyEntries(user: User, storeId: string, query: MoneyQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const offset = query.offset ?? 0;
    const filter = query.payoutId
      ? `payoutId:{${query.payoutId}}`
      : query.type
        ? `transactionType:{${query.type}}`
        : undefined;
    return this.read(
      `${storeId}:entries:${filter ?? 'all'}:${offset}`,
      false,
      async () => {
        const found = await this.ebay.moneyTransactions(
          storeId,
          store.marketplaceId,
          { limit: 50, offset, filter },
        );
        return {
          items: (found.transactions ?? []).map((t) => ({
            id: t.transactionId,
            type: t.transactionType,
            date: t.transactionDate,
            amount: amount(t.amount),
            fees: amount(t.totalFeeAmount),
            /** in = to the store, out = from the store */
            direction: t.bookingEntry === 'DEBIT' ? 'out' : 'in',
            status: t.transactionStatus ?? null,
            orderId: t.orderId ?? null,
            payoutId: t.payoutId ?? null,
            note: t.transactionMemo ?? t.feeType ?? null,
            buyer: t.buyer?.username ?? null,
            itemId:
              t.references?.find((r) => r.referenceType === 'ITEM_ID')
                ?.referenceId ?? null,
          })),
          total: found.total ?? null,
          offset,
        };
      },
    );
  }

  /** How much eBay lets the account list in a month. */
  async sellingLimit(user: User, org: string, storeId: string) {
    const store = await this.actions.store(user, org, storeId, 'view');
    return this.read(`${storeId}:limit`, false, async () => {
      const [found, [live]] = await Promise.all([
        this.ebay.sellingLimit(storeId, store.marketplaceId),
        this.db.query<Array<{ listings: number; value: string | null }>>(
          `SELECT count(*)::int AS listings, sum(price * GREATEST(quantity_available, 1)) AS value
             FROM ebay_published_listings WHERE store_id = $1 AND listing_status = 'active'`,
          [storeId],
        ),
      ]);
      return {
        registered: found.sellerRegistrationCompleted ?? null,
        amount: amount(found.sellingLimit?.amount),
        quantity: found.sellingLimit?.quantity ?? null,
        // From the synced copy: a rough guide, eBay counts the month's sales too.
        activeListings: live?.listings ?? 0,
        activeValue: live?.value != null ? Number(live.value) : null,
      };
    });
  }
}
