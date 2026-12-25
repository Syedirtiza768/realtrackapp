import { Injectable } from '@nestjs/common';
import axios, { type AxiosInstance } from 'axios';
import { EbayAuthService } from './ebay-auth.service.js';

/** eBay sends amounts as text: `{ "value": "20.73", "currency": "USD" }`. */
export type EbayAmount = { value: string; currency: string };

export type EbayPromotion = {
  promotionId: string;
  name: string;
  description?: string;
  /** DRAFT, SCHEDULED, RUNNING, PAUSED, ENDED, INVALID */
  promotionStatus: string;
  /** MARKDOWN_SALE, ORDER_DISCOUNT, VOLUME_DISCOUNT, CODED_COUPON */
  promotionType: string;
  startDate?: string;
  endDate?: string;
  marketplaceId?: string;
  couponCode?: string;
};

export type EbayMarkdownSale = {
  name: string;
  description?: string;
  startDate: string;
  endDate: string;
  marketplaceId: string;
  /** DRAFT or SCHEDULED when it is created. */
  promotionStatus: string;
  promotionImageUrl?: string;
  applyFreeShipping?: boolean;
  autoSelectFutureInventory?: boolean;
  blockPriceIncreaseInItemRevision?: boolean;
  selectedInventoryDiscounts: Array<{
    discountBenefit: { percentageOffItem?: string; amountOffItem?: EbayAmount };
    ruleOrder?: number;
    discountId?: string;
    inventoryCriterion: {
      /** INVENTORY_BY_VALUE (listed ids), INVENTORY_ANY (whole store), INVENTORY_BY_RULE */
      inventoryCriterionType: string;
      listingIds?: string[] | null;
    };
  }>;
};

/** An order discount, volume pricing or coupon ("threshold promotion"). */
export type EbayItemPromotion = {
  name: string;
  description?: string;
  startDate: string;
  endDate: string;
  marketplaceId: string;
  promotionStatus: string;
  /** ORDER_DISCOUNT, VOLUME_DISCOUNT or CODED_COUPON */
  promotionType: string;
  promotionImageUrl?: string;
  priority?: string;
  applyDiscountToSingleItemOnly?: boolean;
  couponConfiguration?: { couponCode: string; couponType: string };
  discountRules: Array<{
    discountSpecification: { minQuantity?: number; minAmount?: EbayAmount };
    discountBenefit: {
      percentageOffOrder?: string;
      amountOffOrder?: EbayAmount;
    };
    ruleOrder?: number;
    maxDiscountAmount?: EbayAmount;
  }>;
  inventoryCriterion: {
    inventoryCriterionType: string;
    listingIds?: string[] | null;
  };
};

export type EbayAdCampaign = {
  campaignId: string;
  campaignName: string;
  /** DRAFT, SCHEDULED, RUNNING, PAUSED, ENDED… */
  campaignStatus: string;
  startDate?: string;
  endDate?: string | null;
  marketplaceId?: string;
  fundingStrategy?: {
    /** COST_PER_SALE (general) or COST_PER_CLICK (priority) */
    fundingModel?: string;
    /** FIXED or DYNAMIC */
    adRateStrategy?: string;
    bidPercentage?: string;
    dynamicAdRatePreferences?: Array<{
      adRateAdjustmentPercent?: string;
      adRateCapPercent?: string;
    }>;
  };
  /** Present when eBay picks the listings by rule. */
  campaignCriterion?: { autoSelectFutureInventory?: boolean };
};

export type EbayPayout = {
  payoutId: string;
  payoutStatus: string;
  payoutStatusDescription?: string;
  amount: EbayAmount;
  payoutDate: string;
  transactionCount?: number;
  payoutInstrument?: {
    instrumentType?: string;
    nickname?: string;
    accountLastFourDigits?: string;
  };
};

export type EbayMoneyTransaction = {
  transactionId: string;
  orderId?: string;
  payoutId?: string;
  /** SALE, REFUND, CREDIT, DISPUTE, NON_SALE_CHARGE, SHIPPING_LABEL, TRANSFER… */
  transactionType: string;
  amount: EbayAmount;
  totalFeeAmount?: EbayAmount;
  /** CREDIT (to the seller) or DEBIT */
  bookingEntry?: string;
  transactionDate: string;
  transactionStatus?: string;
  transactionMemo?: string;
  feeType?: string;
  buyer?: { username?: string };
  references?: Array<{ referenceId: string; referenceType: string }>;
};

export type EbayFundsSummary = {
  totalFunds?: EbayAmount;
  processingFunds?: EbayAmount;
  availableFunds?: EbayAmount;
  fundsOnHold?: EbayAmount;
};

type Page = { total?: number; limit?: number; offset?: number };

/** The id eBay returns in the `Location` header of a create call. */
const created = (location: unknown): string | null => {
  const last = (typeof location === 'string' ? location : '')
    .split('?')[0]
    .split('/')
    .pop();
  return last ? decodeURIComponent(last) : null;
};

/**
 * eBay's selling APIs behind the store workspace's Promotions, Offers and
 * Money views: Marketing, Negotiation, Finances and the account's selling
 * limit. Every store's login already has these permissions (checked on
 * production 2026-12-25); Analytics, payment disputes and the Stores API do
 * not, see docs/product/store-workspace.md.
 */
@Injectable()
export class EbaySellerDeskApiService {
  private readonly http: AxiosInstance;

  constructor(private readonly auth: EbayAuthService) {
    this.http = axios.create({ timeout: 30_000 });
  }

  /** Finances lives on eBay's `apiz` host; everything else on `api`. */
  private base(storeBase: string, finances: boolean): string {
    return finances
      ? storeBase.replace('://api.', '://apiz.')
      : storeBase.replace(/\/$/, '');
  }

  private async call<T>(
    storeId: string,
    marketplaceId: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options: {
      data?: unknown;
      params?: Record<string, string | number | undefined>;
      finances?: boolean;
      location?: boolean;
    } = {},
  ): Promise<T> {
    const [token, storeBase] = await Promise.all([
      this.auth.getAccessToken(storeId),
      this.auth.getApiBaseUrlForStore(storeId),
    ]);
    const response = await this.http.request<T>({
      method,
      url: `${this.base(storeBase, options.finances === true)}${path}`,
      data: options.data,
      params: options.params,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Accept-Language': 'en-US',
        'Content-Language': 'en-US',
        'X-EBAY-C-MARKETPLACE-ID': site(marketplaceId),
      },
    });
    if (options.location)
      return created(response.headers?.location) as unknown as T;
    return response.data;
  }

  // ─── Sales and discounts (Marketing API) ───

  promotions(
    storeId: string,
    marketplaceId: string,
    query: { status?: string; type?: string; limit?: number; offset?: number },
  ) {
    return this.call<{ promotions?: EbayPromotion[] } & Page>(
      storeId,
      marketplaceId,
      'GET',
      '/sell/marketing/v1/promotion',
      {
        params: {
          marketplace_id: site(marketplaceId),
          promotion_status: query.status,
          promotion_type: query.type,
          limit: query.limit ?? 50,
          offset: query.offset ?? 0,
        },
      },
    );
  }

  /** Sales with and without a promotion; eBay refreshes it about once a day. */
  promotionSummary(storeId: string, marketplaceId: string) {
    return this.call<{
      baseSale?: EbayAmount;
      promotionSale?: EbayAmount;
      totalSale?: EbayAmount;
      percentageSalesLift?: string;
      lastUpdated?: string;
    }>(
      storeId,
      marketplaceId,
      'GET',
      '/sell/marketing/v1/promotion_summary_report',
      { params: { marketplace_id: site(marketplaceId) } },
    );
  }

  markdownSale(storeId: string, marketplaceId: string, promotionId: string) {
    return this.call<EbayMarkdownSale>(
      storeId,
      marketplaceId,
      'GET',
      `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
    );
  }

  /** Returns the new promotion's id. */
  createMarkdownSale(
    storeId: string,
    marketplaceId: string,
    sale: EbayMarkdownSale,
  ) {
    return this.call<string | null>(
      storeId,
      marketplaceId,
      'POST',
      '/sell/marketing/v1/item_price_markdown',
      { data: sale, location: true },
    );
  }

  /** eBay replaces the whole sale: send every field, not only the changed one. */
  updateMarkdownSale(
    storeId: string,
    marketplaceId: string,
    promotionId: string,
    sale: EbayMarkdownSale,
  ) {
    return this.call<void>(
      storeId,
      marketplaceId,
      'PUT',
      `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
      { data: sale },
    );
  }

  /** Not for a running sale: eBay refuses; shorten its end date instead. */
  deleteMarkdownSale(
    storeId: string,
    marketplaceId: string,
    promotionId: string,
  ) {
    return this.call<void>(
      storeId,
      marketplaceId,
      'DELETE',
      `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
    );
  }

  itemPromotion(storeId: string, marketplaceId: string, promotionId: string) {
    return this.call<EbayItemPromotion>(
      storeId,
      marketplaceId,
      'GET',
      `/sell/marketing/v1/item_promotion/${encodeURIComponent(promotionId)}`,
    );
  }

  /** Returns the new promotion's id. */
  createItemPromotion(
    storeId: string,
    marketplaceId: string,
    promotion: EbayItemPromotion,
  ) {
    return this.call<string | null>(
      storeId,
      marketplaceId,
      'POST',
      '/sell/marketing/v1/item_promotion',
      { data: promotion, location: true },
    );
  }

  /** eBay replaces the whole promotion: send every field. */
  updateItemPromotion(
    storeId: string,
    marketplaceId: string,
    promotionId: string,
    promotion: EbayItemPromotion,
  ) {
    return this.call<void>(
      storeId,
      marketplaceId,
      'PUT',
      `/sell/marketing/v1/item_promotion/${encodeURIComponent(promotionId)}`,
      { data: promotion },
    );
  }

  /** Not for a running promotion: shorten its end date instead. */
  deleteItemPromotion(
    storeId: string,
    marketplaceId: string,
    promotionId: string,
  ) {
    return this.call<void>(
      storeId,
      marketplaceId,
      'DELETE',
      `/sell/marketing/v1/item_promotion/${encodeURIComponent(promotionId)}`,
    );
  }

  /** Order discounts, volume pricing and coupons can be paused; sales cannot. */
  pausePromotion(
    storeId: string,
    marketplaceId: string,
    promotionId: string,
    resume: boolean,
  ) {
    return this.call<void>(
      storeId,
      marketplaceId,
      'POST',
      `/sell/marketing/v1/promotion/${encodeURIComponent(promotionId)}/${resume ? 'resume' : 'pause'}`,
    );
  }

  // ─── Promoted listings (Marketing API) ───

  adCampaigns(
    storeId: string,
    marketplaceId: string,
    query: { status?: string; limit?: number; offset?: number },
  ) {
    return this.call<{ campaigns?: EbayAdCampaign[] } & Page>(
      storeId,
      marketplaceId,
      'GET',
      '/sell/marketing/v1/ad_campaign',
      {
        params: {
          campaign_status: query.status,
          limit: query.limit ?? 50,
          offset: query.offset ?? 0,
        },
      },
    );
  }

  /** A general (cost per sale) campaign at one ad rate; returns its id. */
  createAdCampaign(
    storeId: string,
    marketplaceId: string,
    campaign: { name: string; ratePercent: number; startDate: string },
  ) {
    return this.call<string | null>(
      storeId,
      marketplaceId,
      'POST',
      '/sell/marketing/v1/ad_campaign',
      {
        data: {
          campaignName: campaign.name,
          startDate: campaign.startDate,
          marketplaceId: site(marketplaceId),
          fundingStrategy: {
            fundingModel: 'COST_PER_SALE',
            bidPercentage: campaign.ratePercent.toFixed(1),
          },
        },
        location: true,
      },
    );
  }

  adCampaignState(
    storeId: string,
    marketplaceId: string,
    campaignId: string,
    to: 'pause' | 'resume' | 'end',
  ) {
    return this.call<void>(
      storeId,
      marketplaceId,
      'POST',
      `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaignId)}/${to}`,
    );
  }

  /** eBay answers per listing; a refused one carries `errors`. */
  addAds(
    storeId: string,
    marketplaceId: string,
    campaignId: string,
    listingIds: string[],
    ratePercent: number,
  ) {
    return this.call<{
      responses?: Array<{
        listingId: string;
        statusCode?: number;
        adId?: string;
        errors?: Array<{ message?: string; longMessage?: string }>;
      }>;
    }>(
      storeId,
      marketplaceId,
      'POST',
      `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaignId)}/bulk_create_ads_by_listing_id`,
      {
        data: {
          requests: listingIds.map((listingId) => ({
            listingId,
            bidPercentage: ratePercent.toFixed(1),
          })),
        },
      },
    );
  }

  removeAds(
    storeId: string,
    marketplaceId: string,
    campaignId: string,
    listingIds: string[],
  ) {
    return this.call<{
      responses?: Array<{
        listingId: string;
        statusCode?: number;
        errors?: Array<{ message?: string; longMessage?: string }>;
      }>;
    }>(
      storeId,
      marketplaceId,
      'POST',
      `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaignId)}/bulk_delete_ads_by_listing_id`,
      { data: { requests: listingIds.map((listingId) => ({ listingId })) } },
    );
  }

  // ─── Offers to buyers who watch a listing (Negotiation API) ───

  /** Listings with watchers or carts that may get an offer now. */
  offerEligible(
    storeId: string,
    marketplaceId: string,
    query: { limit?: number; offset?: number },
  ) {
    return this.call<
      ({ eligibleItems?: Array<{ listingId: string }> } & Page) | ''
    >(
      storeId,
      marketplaceId,
      'GET',
      '/sell/negotiation/v1/find_eligible_items',
      {
        params: { limit: query.limit ?? 200, offset: query.offset ?? 0 },
      },
    );
  }

  /** eBay sets the rules: 2 days, no counter-offer, at least 5% off. */
  sendOfferToWatchers(
    storeId: string,
    marketplaceId: string,
    offer: { listingId: string; percentOff: number; message?: string },
  ) {
    return this.call<{
      offers?: Array<{
        offerId?: string;
        offerStatus?: string;
        buyer?: { maskedUsername?: string };
      }>;
    }>(
      storeId,
      marketplaceId,
      'POST',
      '/sell/negotiation/v1/send_offer_to_interested_buyers',
      {
        data: {
          allowCounterOffer: false,
          message: offer.message?.trim() || undefined,
          offerDuration: { unit: 'DAY', value: 2 },
          offeredItems: [
            {
              listingId: offer.listingId,
              quantity: 1,
              discountPercentage: String(offer.percentOff),
            },
          ],
        },
      },
    );
  }

  // ─── Money (Finances API) ───

  payouts(
    storeId: string,
    marketplaceId: string,
    query: { limit?: number; offset?: number },
  ) {
    return this.call<{ payouts?: EbayPayout[] } & Page>(
      storeId,
      marketplaceId,
      'GET',
      '/sell/finances/v1/payout',
      {
        finances: true,
        params: {
          sort: '-payoutDate',
          limit: query.limit ?? 50,
          offset: query.offset ?? 0,
        },
      },
    );
  }

  /** Empty when the account holds no funds. */
  funds(storeId: string, marketplaceId: string) {
    return this.call<EbayFundsSummary | ''>(
      storeId,
      marketplaceId,
      'GET',
      '/sell/finances/v1/seller_funds_summary',
      { finances: true },
    );
  }

  moneyTransactions(
    storeId: string,
    marketplaceId: string,
    query: {
      limit?: number;
      offset?: number;
      /** e.g. `payoutId:{123}` or `transactionType:{REFUND}` */
      filter?: string;
    },
  ) {
    return this.call<{ transactions?: EbayMoneyTransaction[] } & Page>(
      storeId,
      marketplaceId,
      'GET',
      '/sell/finances/v1/transaction',
      {
        finances: true,
        params: {
          sort: '-transactionDate',
          filter: query.filter,
          limit: query.limit ?? 50,
          offset: query.offset ?? 0,
        },
      },
    );
  }

  // ─── The account ───

  /** How much eBay lets the account list in a month. */
  sellingLimit(storeId: string, marketplaceId: string) {
    return this.call<{
      sellerRegistrationCompleted?: boolean;
      sellingLimit?: { amount?: EbayAmount; quantity?: number };
    }>(storeId, marketplaceId, 'GET', '/sell/account/v1/privilege');
  }
}

/** Motors listings are sold on, and belong to, the US site. */
function site(marketplaceId: string): string {
  return marketplaceId === 'EBAY_MOTORS_US' ? 'EBAY_US' : marketplaceId;
}
