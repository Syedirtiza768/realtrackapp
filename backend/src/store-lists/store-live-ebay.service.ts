import { Injectable } from '@nestjs/common';
import type { EbayOffer } from '../channels/ebay/ebay-api.types.js';
import { EbayInventoryApiService } from '../channels/ebay/ebay-inventory-api.service.js';
import { offerReplaceBody } from '../channels/ebay/ebay-offer-body.util.js';
import { updateOffersVerified } from '../channels/ebay/ebay-offer-quantity.util.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import type { TradingItemDetails } from '../channels/ebay/ebay-trading-get-item.util.js';

/** What can be changed on a live listing; anything left out stays as it is. */
export type LiveFields = {
  title?: string;
  description?: string;
  price?: number;
  quantity?: number;
  categoryId?: string;
  imageUrls?: string[];
  itemSpecifics?: Record<string, string[]>;
  shippingPolicyId?: string;
  returnPolicyId?: string;
  paymentPolicyId?: string;
};
export type LiveTarget = {
  storeId: string;
  /** eBay item number. */
  item: string;
  /** The eBay site the listing is on; one store can sell on several. */
  marketplaceId: string;
  /** The store's own marketplace. */
  storeMarketplaceId: string;
  accountId: string;
  /** Row in the synced copy of eBay, when it has one. */
  mirrorId: string | null;
  /** Set when the listing is known to come from the Inventory API. */
  offerId: string | null;
  productId: string | null;
};

export const cents = (n: number) => Math.round(n * 100) / 100;
export const liveQuantity = (
  d: Pick<TradingItemDetails, 'quantity' | 'quantitySold'>,
) => Math.max(0, (d.quantity ?? 0) - (d.quantitySold ?? 0));
export const isActive = (d: Pick<TradingItemDetails, 'listingStatus'>) =>
  (d.listingStatus ?? 'Active').toLowerCase() === 'active';

const same = (a: number | null | undefined, b: number | null | undefined) =>
  a != null && b != null && Math.abs(a - b) < 0.005;
/** eBay rewrites markup, so descriptions are compared by their words. */
const words = (html: string | null | undefined) =>
  (html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Changes one live listing on eBay and proves it with a read-back. Listings
 * made by hand or with the Trading API are revised directly; listings made
 * with the Inventory API only accept changes through their item and offer.
 */
@Injectable()
export class StoreLiveEbayService {
  /** Waits inside the verified offer update; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;

  constructor(
    private readonly trading: EbayTradingApiService,
    private readonly inventory: EbayInventoryApiService,
  ) {}

  private read(t: LiveTarget) {
    return this.trading.getItemDetails(t.storeId, t.item, t.marketplaceId);
  }

  /** Runs the Trading call, or the offer's version when eBay requires it. */
  private async viaTradingOrOffer(
    t: LiveTarget,
    live: TradingItemDetails,
    trading: () => Promise<void>,
    offer: (offerId: string) => Promise<void>,
  ): Promise<void> {
    if (t.offerId) return offer(t.offerId);
    try {
      await trading();
    } catch (err) {
      // 21919474: made with the Inventory API. Any other refusal is passed on.
      if (!/21919474/.test((err as Error).message) || !live.sku) throw err;
      const { offers } = await this.inventory.getOffersBySku(
        t.storeId,
        live.sku,
      );
      const match = offers?.find(
        (o) => (o.listing?.listingId ?? o.listingId) === t.item,
      );
      if (!match?.offerId) throw err;
      await offer(match.offerId);
    }
  }

  async change(
    t: LiveTarget,
    live: TradingItemDetails,
    f: LiveFields,
  ): Promise<TradingItemDetails> {
    if (f.price != null && !live.currency)
      throw new Error('eBay did not return the listing currency');
    await this.viaTradingOrOffer(
      t,
      live,
      () => this.revise(t, live, f),
      (offerId) => this.reviseOffer(t, live, f, offerId),
    );
    const after = await this.read(t);
    const wrong: string[] = [];
    if (f.title != null && after.title?.trim() !== f.title.trim())
      wrong.push('title');
    if (
      f.description != null &&
      words(f.description) !== words(live.description) &&
      words(after.description) === words(live.description)
    )
      wrong.push('description');
    if (f.price != null && !same(after.startPrice ?? after.price, f.price))
      wrong.push('price');
    if (f.quantity != null && liveQuantity(after) !== f.quantity)
      wrong.push('quantity');
    if (f.imageUrls && after.imageUrls.length < f.imageUrls.length)
      wrong.push(`photos (${after.imageUrls.length} of ${f.imageUrls.length})`);
    if (f.shippingPolicyId && after.shippingProfileId !== f.shippingPolicyId)
      wrong.push('shipping policy');
    if (f.returnPolicyId && after.returnProfileId !== f.returnPolicyId)
      wrong.push('return policy');
    if (wrong.length)
      throw new Error(
        `eBay accepted the change but still shows the old ${wrong.join(', ')}. Check the listing in a few minutes.`,
      );
    return after;
  }

  private revise(t: LiveTarget, live: TradingItemDetails, f: LiveFields) {
    // eBay takes the three policies together: the ones not chosen are kept.
    const policies =
      f.shippingPolicyId || f.returnPolicyId || f.paymentPolicyId
        ? {
            shippingProfileId:
              f.shippingPolicyId ?? live.shippingProfileId ?? undefined,
            returnProfileId:
              f.returnPolicyId ?? live.returnProfileId ?? undefined,
            paymentProfileId:
              f.paymentPolicyId ?? live.paymentProfileId ?? undefined,
          }
        : {};
    return this.trading.reviseFixedPriceItem(
      t.storeId,
      t.item,
      {
        title: f.title,
        description: f.description,
        categoryId: f.categoryId,
        quantity: f.quantity,
        price: f.price,
        currency: live.currency ?? undefined,
        imageUrls: f.imageUrls,
        itemSpecifics: f.itemSpecifics,
        ...policies,
      },
      t.marketplaceId,
    );
  }

  private async reviseOffer(
    t: LiveTarget,
    live: TradingItemDetails,
    f: LiveFields,
    offerId: string,
  ) {
    const { storeId } = t;
    const policy = f.shippingPolicyId || f.returnPolicyId || f.paymentPolicyId;
    const current =
      f.description != null || f.categoryId || policy
        ? await this.inventory.getOffer(storeId, offerId)
        : null;
    if (current && f.price == null) {
      // PUT /offer also sends the offer's stored price; when it differs from
      // the live one the save would move the price (KNOWN_ISSUES R36).
      const stored = Number(current.pricingSummary?.price?.value);
      const shown = live.startPrice ?? live.price;
      if (!same(stored, shown))
        throw new Error(
          `eBay's stored offer price (${Number.isFinite(stored) ? stored.toFixed(2) : 'none'}) differs from the live price (${shown?.toFixed(2) ?? 'unknown'}), so this change would move the price. Set the price first.`,
        );
    }
    if (
      f.title != null ||
      f.description != null ||
      f.imageUrls ||
      f.itemSpecifics
    ) {
      if (!live.sku) throw new Error('This listing has no SKU on eBay');
      const item = await this.inventory.getItem(storeId, live.sku);
      await this.inventory.createOrReplaceItem(storeId, live.sku, {
        ...item,
        product: {
          ...item.product,
          ...(f.title != null ? { title: f.title } : {}),
          ...(f.description != null ? { description: f.description } : {}),
          ...(f.imageUrls ? { imageUrls: f.imageUrls } : {}),
          ...(f.itemSpecifics ? { aspects: f.itemSpecifics } : {}),
        },
      });
    }
    const price =
      f.price != null
        ? { value: f.price.toFixed(2), currency: live.currency! }
        : undefined;
    if (current) {
      const changes: Partial<EbayOffer> = {
        availableQuantity: f.quantity ?? liveQuantity(live),
        ...(price
          ? { pricingSummary: { ...current.pricingSummary, price } }
          : {}),
        ...(f.description != null ? { listingDescription: f.description } : {}),
        ...(f.categoryId ? { categoryId: f.categoryId } : {}),
        ...(policy
          ? {
              listingPolicies: {
                ...current.listingPolicies,
                ...(f.shippingPolicyId
                  ? { fulfillmentPolicyId: f.shippingPolicyId }
                  : {}),
                ...(f.returnPolicyId
                  ? { returnPolicyId: f.returnPolicyId }
                  : {}),
                ...(f.paymentPolicyId
                  ? { paymentPolicyId: f.paymentPolicyId }
                  : {}),
              },
            }
          : {}),
      };
      await this.inventory.updateOffer(
        storeId,
        offerId,
        offerReplaceBody(current, changes),
      );
    } else if (price || f.quantity != null)
      await updateOffersVerified(
        { inventory: this.inventory, trading: this.trading, sleep: this.sleep },
        storeId,
        [
          {
            offerId,
            itemId: t.item,
            marketplaceId: t.marketplaceId,
            ...(price ? { price } : {}),
            ...(f.quantity != null ? { quantity: f.quantity } : {}),
          },
        ],
      );
  }

  /** Ends the listing and returns it as eBay shows it afterwards. */
  async end(
    t: LiveTarget,
    live: TradingItemDetails,
  ): Promise<TradingItemDetails> {
    await this.viaTradingOrOffer(
      t,
      live,
      () => this.trading.endFixedPriceItem(t.storeId, t.item, t.marketplaceId),
      (offerId) => this.inventory.withdrawOffer(t.storeId, offerId),
    );
    const after = await this.read(t);
    if (isActive(after))
      throw new Error(
        'eBay accepted the request but the listing is still live',
      );
    return after;
  }

  /** Puts an ended listing back and returns its new item number. */
  async relist(t: LiveTarget): Promise<string> {
    const id = t.offerId
      ? (await this.inventory.publishOffer(t.storeId, t.offerId)).listingId
      : (
          await this.trading.relistFixedPriceItem(
            t.storeId,
            t.item,
            t.marketplaceId,
          )
        ).itemId;
    if (!id) throw new Error('eBay did not return the new item number');
    return id;
  }
}
