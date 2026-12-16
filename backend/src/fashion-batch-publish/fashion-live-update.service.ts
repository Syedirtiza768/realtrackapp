import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { formatEbayApiError } from '../channels/ebay/ebay-api-error.util.js';
import type { EbayInventoryItem, EbayOffer } from '../channels/ebay/ebay-api.types.js';
import { EbayInventoryApiService } from '../channels/ebay/ebay-inventory-api.service.js';
import { localizeAspectsForMarketplace } from '../channels/ebay/ebay-listing-aspects.util.js';
import { sanitizePublishListingText } from '../channels/ebay/ebay-listing-text.util.js';
import { toEbayInventoryApiMarketplaceId } from '../channels/ebay/ebay-marketplace-headers.util.js';
import { EbayMediaApiService } from '../channels/ebay/ebay-media-api.service.js';
import { conflictSafeSkuFor } from '../channels/ebay/ebay-sku.util.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import type { TradingItemDetails } from '../channels/ebay/ebay-trading-get-item.util.js';
import { EbayHostedImage } from '../integrations/ebay/entities/ebay-hosted-image.entity.js';
import { EbayListingChannel } from '../integrations/ebay/entities/ebay-listing-channel.entity.js';
import { ListingBuilderService } from '../integrations/ebay/services/listing-builder.service.js';
import { marketplaceForTradingSite } from '../orders/cross-store-sale-sync.util.js';
import type { FashionPublishBatch } from './entities/fashion-publish.entities.js';
import {
  dropUnsentIssues,
  inventoryItemBody,
  isLiveOffer,
  isSalePriceError,
  isVariationItem,
  offerBody,
  partsFromInventory,
  planLiveUpdate,
  type ListingParts,
  type LiveChange,
  type LiveUpdateField,
} from './fashion-live-update.rules.js';
import { preflightIssuesFromErrors } from './fashion-build-preflight.util.js';
import { studioPolicies } from './fashion-studio.rules.js';
import {
  isPlaceholderDescription,
  isTemplateDescription,
  localizeShippingText,
  shippingContextFrom,
  type ShippingTextContext,
} from './fashion-shipping-text.js';

export type LiveListing =
  | { api: 'inventory'; listingId: string | null; sku: string; offer: EbayOffer }
  | { api: 'trading'; listingId: string; details: TradingItemDetails };

export interface LiveLookup {
  listing: LiveListing | null;
  /** eBay could not be asked, so nothing may be created or updated. */
  checkError: string | null;
  /** Live, but not safe to update (several listings, another product's offer). */
  conflict: string | null;
  /** Said in the report; does not stop the row. */
  note: string | null;
  /** Omni's channel still names a Trading listing that eBay says has ended. */
  endedTradingChannelId: string | null;
}

/** A reason to stop and ask a person, with the issue code to show. */
export class LiveUpdateHold extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface LiveUpdateResult {
  changes: LiveChange[];
  listingId: string | null;
  api: 'inventory' | 'trading';
  notes: string[];
  snapshot: Record<string, unknown>;
}

const POLICY_KEYS = ['fulfillmentPolicyId', 'paymentPolicyId', 'returnPolicyId'] as const;
const TRADING_LOOKUP_TTL_MS = 30 * 60 * 1000;
const LOCATION_TTL_MS = 10 * 60 * 1000;
const errorText = (e: unknown) =>
  formatEbayApiError(e, e instanceof Error ? e.message : String(e));
const httpStatus = (e: unknown) =>
  (e as { response?: { status?: number } })?.response?.status ?? 0;
/** 400/404 on a lookup = eBay has nothing under this SKU or offer ID. */
const isMissing = (e: unknown) => [400, 404].includes(httpStatus(e));

/** One more try when eBay itself failed (5xx); eBay's own refusals are final. */
async function withRetry<T>(call: () => Promise<T>, waitMs = 3000): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (httpStatus(error) < 500) throw error;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return call();
  }
}

/**
 * Publish Studio: find the live eBay listing of a SKU on a store, and update
 * it. The Inventory API always comes first. The Trading API changes a listing
 * only when it has no Inventory offer (it was made in Seller Hub or another
 * tool), because the Inventory API cannot change those.
 */
@Injectable()
export class FashionLiveUpdateService {
  private readonly logger = new Logger(FashionLiveUpdateService.name);
  /** eBay merchant location addresses per store, for the shipping text. */
  private readonly locationAddresses = new Map<
    string,
    { at: number; byKey: Map<string, { city?: string | null; stateOrProvince?: string | null; country?: string | null }> }
  >();
  private readonly tradingLookups = new Map<
    string,
    { at: number; result: Promise<Map<string, string[]>> }
  >();

  constructor(
    private readonly db: DataSource,
    private readonly inventoryApi: EbayInventoryApiService,
    private readonly tradingApi: EbayTradingApiService,
    private readonly media: EbayMediaApiService,
    private readonly builder: ListingBuilderService,
    @InjectRepository(EbayHostedImage)
    private readonly hostedImageRepo: Repository<EbayHostedImage>,
  ) {}

  /** The live listing of this product on the run's store, asked of eBay. */
  async find(
    product: CatalogProduct,
    batch: FashionPublishBatch,
    storeId: string,
  ): Promise<LiveLookup> {
    const none: LiveLookup = {
      listing: null,
      checkError: null,
      conflict: null,
      note: null,
      endedTradingChannelId: null,
    };
    const [channel]: Array<{
      id: string;
      offerId: string | null;
      listingId: string | null;
      inventorySku: string | null;
    }> = await this.db.query(
      `SELECT id, offer_id AS "offerId", listing_id AS "listingId", ebay_inventory_sku AS "inventorySku"
         FROM ebay_listing_channels
        WHERE catalog_product_id = $1 AND ebay_account_id = $2 AND marketplace_id = $3
          AND listing_status IN ('published', 'active')
        ORDER BY updated_at DESC LIMIT 1`,
      [product.id, batch.ebayAccountId, batch.marketplaceId],
    );
    const sku = product.sku?.trim() || null;
    const skus = [
      ...new Set(
        [channel?.inventorySku, sku, sku ? conflictSafeSkuFor(sku) : null].filter(
          (s): s is string => !!s,
        ),
      ),
    ];
    const marketplace = toEbayInventoryApiMarketplaceId(batch.marketplaceId!);
    const onMarketplace = (o: EbayOffer) =>
      !o.marketplaceId || o.marketplaceId === marketplace;

    // 1. Inventory API: offers by SKU, then the offer Omni has on record.
    const offers: EbayOffer[] = [];
    for (const s of skus) {
      try {
        const page = await this.inventoryApi.getOffersBySku(storeId, s);
        offers.push(
          ...page.offers.filter(onMarketplace).map((o) => ({ ...o, sku: o.sku || s })),
        );
      } catch (error) {
        if (!isMissing(error)) return { ...none, checkError: errorText(error) };
      }
    }
    let channelOfferSeen =
      !!channel?.offerId && offers.some((o) => o.offerId === channel.offerId);
    if (channel?.offerId && !channelOfferSeen) {
      try {
        const offer = await this.inventoryApi.getOffer(storeId, channel.offerId);
        channelOfferSeen = true;
        if (onMarketplace(offer)) offers.push({ ...offer, offerId: channel.offerId });
      } catch (error) {
        if (!isMissing(error)) return { ...none, checkError: errorText(error) };
      }
    }
    let live = [
      ...new Map(offers.filter(isLiveOffer).map((o) => [o.offerId, o])).values(),
    ];
    if (live.length > 1) {
      const mine = live.find((o) => o.offerId === channel?.offerId);
      if (!mine)
        return {
          ...none,
          conflict: this.severalMessage(live.map((o) => this.listingIdOf(o) ?? o.offerId ?? '')),
        };
      live = [mine];
    }
    if (live.length === 1) {
      const offer = live[0];
      const [other]: Array<{ sku: string | null }> = await this.db.query(
        `SELECT p.sku FROM ebay_listing_channels c
           JOIN catalog_products p ON p.id = c.catalog_product_id
          WHERE c.offer_id = $1 AND c.ebay_account_id = $2 AND c.catalog_product_id <> $3
            AND c.listing_status IN ('published', 'active') LIMIT 1`,
        [offer.offerId, batch.ebayAccountId, product.id],
      );
      if (other)
        return {
          ...none,
          conflict: `eBay listing ${this.listingIdOf(offer) ?? ''} with this SKU belongs to another catalogue item in Omni (${other.sku ?? 'no SKU'}), so it was not changed.`,
        };
      return {
        ...none,
        listing: {
          api: 'inventory',
          listingId: this.listingIdOf(offer),
          sku: offer.sku,
          offer,
        },
      };
    }

    // 2. No live Inventory offer: is there a listing made outside it? One
    // Trading call covers 50 SKUs of the run.
    let itemIds: string[] = [];
    let lookupFailed: string | null = null;
    if (sku) {
      try {
        itemIds = (await this.tradingLookup(batch, storeId)).get(sku.toLowerCase()) ?? [];
      } catch (error) {
        lookupFailed = errorText(error);
      }
    }
    // Omni's own record of a listing, when no offer of it was seen on eBay.
    const hint = channel?.listingId && !channelOfferSeen ? channel.listingId : null;
    if (itemIds.length > 1 && hint && itemIds.includes(hint)) itemIds = [hint];
    if (itemIds.length > 1)
      return { ...none, conflict: this.severalMessage(itemIds) };
    const candidate = itemIds[0] ?? hint;
    if (candidate) {
      try {
        const details = await this.tradingApi.getItemDetails(
          storeId,
          candidate,
          batch.marketplaceId,
        );
        if (String(details.listingStatus ?? '').toUpperCase() === 'ACTIVE')
          return {
            ...none,
            listing: { api: 'trading', listingId: candidate, details },
          };
      } catch (error) {
        const message = errorText(error);
        if (!/invalid item|cannot be accessed|has been deleted|item not found/i.test(message))
          return { ...none, checkError: message };
      }
      // eBay says it has ended, so the listing is created again.
      return {
        ...none,
        endedTradingChannelId: hint && channel && !channel.offerId ? channel.id : null,
      };
    }
    return {
      ...none,
      note: lookupFailed
        ? `eBay could not be asked for listings made outside the Inventory API (${lookupFailed}). No listing with this SKU is known, so it counts as new.`
        : null,
    };
  }

  private severalMessage(ids: string[]) {
    return `This SKU is live on this store more than once (${ids.join(', ')}). End the extra listing first, then run it again.`;
  }

  private listingIdOf(offer: EbayOffer): string | null {
    return offer.listing?.listingId ?? offer.listingId ?? null;
  }

  /** SKU (lower case) → live item IDs on this marketplace, for the whole run. */
  private tradingLookup(
    batch: FashionPublishBatch,
    storeId: string,
  ): Promise<Map<string, string[]>> {
    const now = Date.now();
    for (const [key, entry] of this.tradingLookups)
      if (now - entry.at > TRADING_LOOKUP_TTL_MS) this.tradingLookups.delete(key);
    const cached = this.tradingLookups.get(batch.id);
    if (cached) return cached.result;
    const result = this.loadTradingLookup(batch, storeId);
    // A failure is kept too, so a used-up Trading quota is not asked 500 times.
    result.catch((error) =>
      this.logger.warn(
        `Publish Studio run ${batch.id}: Trading lookup by SKU failed: ${errorText(error)}`,
      ),
    );
    this.tradingLookups.set(batch.id, { at: now, result });
    return result;
  }

  private async loadTradingLookup(batch: FashionPublishBatch, storeId: string) {
    const rows: Array<{ sku: string | null }> = await this.db.query(
      `SELECT DISTINCT p.sku FROM fashion_publish_batch_items i
         JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE i.batch_id = $1 AND p.sku IS NOT NULL`,
      [batch.id],
    );
    const skus = rows.map((r) => r.sku?.trim()).filter((s): s is string => !!s);
    const found = new Map<string, string[]>();
    for (let i = 0; i < skus.length; i += 50) {
      const items = await this.tradingApi.findLiveItemsBySku(
        storeId,
        skus.slice(i, i + 50),
        batch.marketplaceId,
      );
      for (const item of items) {
        if (!item.sku || item.listingStatus.toUpperCase() !== 'ACTIVE') continue;
        const marketplace = marketplaceForTradingSite(item.site);
        if (marketplace && marketplace !== batch.marketplaceId) continue;
        const key = item.sku.trim().toLowerCase();
        found.set(key, [...new Set([...(found.get(key) ?? []), item.itemId])]);
      }
    }
    return found;
  }

  /**
   * Work out the update and, unless `dryRun`, send it. Only the chosen parts
   * that really differ change; every other live value goes back as it is.
   */
  async update(params: {
    product: CatalogProduct;
    /** Check-only: the listing as the AI check would leave it (not saved). */
    candidate: CatalogProduct;
    batch: FashionPublishBatch;
    storeId: string;
    listing: LiveListing;
    fields: LiveUpdateField[];
    dryRun: boolean;
    /** Called with a copy of the live listing before anything is sent. */
    onSnapshot?: (snapshot: Record<string, unknown>) => Promise<void>;
  }): Promise<LiveUpdateResult> {
    const { product, candidate, batch, storeId, listing, fields, dryRun } = params;
    const marketplaceId = batch.marketplaceId!;
    const picked = studioPolicies(batch);
    const built = await this.builder.build({
      catalogProductId: product.id,
      ebayAccountId: batch.ebayAccountId!,
      marketplaceId,
      listingRecordId: product.id,
      storeId,
      vertical: 'fashion',
      readOnly: true,
      policyOverrides: { ...picked },
    });
    const blocking = dropUnsentIssues(
      preflightIssuesFromErrors(built.blockingErrors),
      fields,
      picked,
    );
    if (blocking.length)
      throw new LiveUpdateHold(
        blocking[0].code,
        blocking.map((b) => b.message).join(' '),
      );
    const req = built.publishRequest;
    const text = sanitizePublishListingText({
      // A check-only run has not saved the AI text; show what it would send.
      title:
        dryRun && candidate.title !== product.title
          ? (candidate.title ?? req.title)
          : req.title,
      description:
        dryRun && candidate.description !== product.description
          ? (candidate.description ?? req.description)
          : req.description,
      sku: req.sku,
    });

    let item: EbayInventoryItem | null = null;
    let current: ListingParts;
    if (listing.api === 'inventory') {
      // Read again: the AI check took a while since the listing was found.
      const [freshItem, freshOffer] = await Promise.all([
        this.inventoryApi.getItem(storeId, listing.sku),
        this.inventoryApi.getOffer(storeId, listing.offer.offerId!),
      ]);
      if (!isLiveOffer(freshOffer))
        throw new LiveUpdateHold(
          'LIVE_CHECK_FAILED',
          `Listing ${listing.listingId ?? ''} ended while it was being checked. Run it again to list it as new.`,
        );
      item = freshItem;
      listing.offer = { ...freshOffer, offerId: listing.offer.offerId };
      if (isVariationItem(item))
        throw new LiveUpdateHold(
          'LIVE_VARIATION',
          `Listing ${listing.listingId ?? ''} holds several sizes or colours in one listing. Update it on eBay; the Studio updates single-item listings only.`,
        );
      current = partsFromInventory(item, listing.offer);
    } else {
      const d = listing.details;
      current = {
        title: d.title ?? '',
        description: d.description ?? '',
        categoryId: d.categoryId ?? '',
        aspects: d.itemSpecifics ?? {},
        imageUrls: d.imageUrls ?? [],
        price: d.price,
        currency: d.currency,
        quantity:
          d.quantity == null ? null : Math.max(0, d.quantity - (d.quantitySold ?? 0)),
        fulfillmentPolicyId: d.shippingProfileId,
        paymentPolicyId: d.paymentProfileId,
        returnPolicyId: d.returnProfileId,
      };
    }
    if (
      fields.includes('price') &&
      current.currency &&
      req.currency &&
      current.currency !== req.currency
    )
      throw new LiveUpdateHold(
        'LIVE_CURRENCY',
        `The live price is in ${current.currency} but the catalogue price would be sent in ${req.currency}. Leave Price out of the update, or change this listing by hand.`,
      );

    let imageUrls: string[] = [];
    let photosUnhosted = false;
    if (fields.includes('photos') && req.imageUrls.length) {
      if (dryRun) {
        // Never uploads: compare with the photos eBay already has from us.
        const hosted = await this.hostedImageRepo.find({
          where: { storeId, sourceUrl: In(req.imageUrls) },
        });
        const bySource = new Map(hosted.map((h) => [h.sourceUrl, h.hostedUrl]));
        const known = req.imageUrls.map((u) => bySource.get(u));
        photosUnhosted = known.some((u) => !u);
        imageUrls = known.map((u, i) => u ?? req.imageUrls[i]);
      } else {
        imageUrls = await this.media.removeNewConditionImages(
          await this.media.hostImages(storeId, req.imageUrls),
        );
      }
    }

    const desired: ListingParts = {
      title: text.title,
      description: text.description,
      categoryId: req.categoryId,
      aspects: localizeAspectsForMarketplace(req.aspects, marketplaceId),
      imageUrls,
      price: Number.isFinite(req.price) ? req.price : null,
      currency: req.currency ?? current.currency,
      quantity: req.quantity,
      // Only what was picked for this store; "Default" keeps the live value.
      fulfillmentPolicyId: picked.fulfillmentPolicyId ?? null,
      paymentPolicyId: picked.paymentPolicyId ?? null,
      returnPolicyId: picked.returnPolicyId ?? null,
      merchantLocationKey: picked.merchantLocationKey ?? null,
    };
    const notes: string[] = [];
    if (listing.api === 'trading') {
      if (desired.merchantLocationKey) {
        desired.merchantLocationKey = null;
        notes.push(
          'This listing was made outside the Inventory API, so its location stays as it is.',
        );
      }
      // The Trading API takes the three policies together.
      const picks = POLICY_KEYS.filter((k) => desired[k]);
      if (picks.length && POLICY_KEYS.some((k) => !(desired[k] || current[k]))) {
        for (const k of picks) desired[k] = null;
        notes.push(
          'Its policies stay as they are: this listing does not use eBay business policies. Pick a shipping, a payment and a return policy to change them.',
        );
      }
    }
    if (listing.api === 'inventory' && fields.includes('description')) {
      desired.description = await this.locatedDescription({
        storeId,
        marketplaceId,
        ebayAccountId: batch.ebayAccountId!,
        product,
        live: current.description,
        desired: desired.description,
        locationKey: desired.merchantLocationKey ?? current.merchantLocationKey ?? null,
        fulfillmentPolicyId: desired.fulfillmentPolicyId ?? current.fulfillmentPolicyId ?? null,
        returnPolicyId: desired.returnPolicyId ?? current.returnPolicyId ?? null,
      });
    }
    const plan = planLiveUpdate(current, desired, fields, { photosUnhosted });
    let changes = await this.namePolicies(plan.changes, batch.ebayAccountId!);
    const snapshot: Record<string, unknown> = {
      capturedAt: new Date().toISOString(),
      api: listing.api,
      listingId: listing.listingId,
      ...(listing.api === 'inventory'
        ? { inventorySku: listing.sku, inventoryItem: item, offer: listing.offer }
        : { item: listing.details }),
    };
    const result = {
      listingId: listing.listingId,
      api: listing.api,
      notes,
      snapshot,
    };
    if (dryRun) {
      if (listing.api === 'trading' && changes.length)
        notes.push('This listing has no Inventory API offer, so it is updated through the Trading API.');
      return { ...result, changes };
    }
    if (!changes.length) {
      await this.link(product, batch, listing, {});
      return { ...result, changes };
    }

    await params.onSnapshot?.(snapshot);
    if (listing.api === 'inventory') {
      const offerId = listing.offer.offerId!;
      const itemUpdate = inventoryItemBody(item!, plan.send);
      const offerUpdate = offerBody(listing.offer, plan.send);
      if (itemUpdate)
        await withRetry(() =>
          this.inventoryApi.createOrReplaceItem(storeId, listing.sku, itemUpdate),
        );
      if (offerUpdate) {
        try {
          await withRetry(() =>
            this.inventoryApi.updateOffer(storeId, offerId, offerUpdate),
          );
        } catch (error) {
          if (!isSalePriceError(errorText(error))) throw error;
          // In a sale eBay refuses any price, even the same one.
          const withoutPrice = { ...offerUpdate };
          delete withoutPrice.pricingSummary;
          await withRetry(() =>
            this.inventoryApi.updateOffer(storeId, offerId, withoutPrice),
          );
          if (plan.send.price !== undefined) {
            changes = changes.filter((c) => c.field !== 'price');
            delete plan.send.price;
            notes.push(
              'The price was not changed: the listing is in a sale, and eBay locks its price until the sale ends.',
            );
          }
        }
      }
      await this.verify(storeId, listing.sku, offerId, plan.send);
    } else {
      const s = plan.send;
      await this.tradingApi.reviseFixedPriceItem(
        storeId,
        listing.listingId,
        {
          ...(s.title !== undefined ? { title: s.title } : {}),
          ...(s.description !== undefined ? { description: s.description } : {}),
          ...(s.categoryId !== undefined ? { categoryId: s.categoryId } : {}),
          ...(s.aspects !== undefined ? { itemSpecifics: s.aspects } : {}),
          ...(s.imageUrls !== undefined ? { imageUrls: s.imageUrls } : {}),
          ...(s.price != null
            ? { price: s.price, currency: s.currency ?? undefined }
            : {}),
          ...(s.quantity != null ? { quantity: s.quantity } : {}),
          ...(POLICY_KEYS.some((k) => s[k])
            ? {
                shippingProfileId: s.fulfillmentPolicyId ?? current.fulfillmentPolicyId ?? undefined,
                paymentProfileId: s.paymentPolicyId ?? current.paymentPolicyId ?? undefined,
                returnProfileId: s.returnPolicyId ?? current.returnPolicyId ?? undefined,
              }
            : {}),
        },
        marketplaceId,
      );
      notes.push(
        'Updated through the Trading API: this listing has no Inventory API offer.',
      );
    }
    await this.link(product, batch, listing, plan.send);
    return { ...result, changes };
  }

  /**
   * The description to send, with the store template's shipping and returns
   * lines matching this listing's item location and policies (2026-12-16).
   * A live MergeKart template is kept when the catalogue has no description
   * of its own (empty or "Description for <SKU>"), instead of replacing it
   * with that placeholder.
   */
  private async locatedDescription(params: {
    storeId: string;
    marketplaceId: string;
    ebayAccountId: string;
    product: CatalogProduct;
    live: string;
    desired: string;
    locationKey: string | null;
    fulfillmentPolicyId: string | null;
    returnPolicyId: string | null;
  }): Promise<string> {
    const keepLive =
      isTemplateDescription(params.live) &&
      isPlaceholderDescription(params.product.description, params.product.sku);
    const base = keepLive ? params.live : params.desired;
    if (!isTemplateDescription(base)) return base;
    try {
      const ctx = await this.shippingContext(params);
      return localizeShippingText(base, ctx).html;
    } catch (error) {
      // Never block an update on this: the template's neutral text is true anyway.
      this.logger.warn(`Shipping text for ${params.product.sku ?? params.product.id} not localized: ${errorText(error)}`);
      return base;
    }
  }

  private async shippingContext(params: {
    storeId: string;
    marketplaceId: string;
    ebayAccountId: string;
    locationKey: string | null;
    fulfillmentPolicyId: string | null;
    returnPolicyId: string | null;
  }): Promise<ShippingTextContext> {
    const address = params.locationKey
      ? (await this.locationAddressesFor(params.storeId)).get(params.locationKey) ?? null
      : null;
    const ids = [params.fulfillmentPolicyId, params.returnPolicyId].filter((v): v is string => !!v);
    const rows: Array<{ ebay_policy_id: string; raw_payload: Record<string, unknown> | null }> = ids.length
      ? await this.db.query(
          `SELECT DISTINCT ON (ebay_policy_id) ebay_policy_id, raw_payload FROM ebay_business_policies
            WHERE ebay_account_id = $1 AND ebay_policy_id = ANY($2::text[])
            ORDER BY ebay_policy_id, updated_at DESC`,
          [params.ebayAccountId, ids],
        )
      : [];
    const raw = (id: string | null) => rows.find((r) => r.ebay_policy_id === id)?.raw_payload ?? null;
    return shippingContextFrom({
      address,
      fulfillmentPolicy: raw(params.fulfillmentPolicyId),
      returnPolicy: raw(params.returnPolicyId),
      marketplaceId: params.marketplaceId,
    });
  }

  private async locationAddressesFor(storeId: string) {
    const cached = this.locationAddresses.get(storeId);
    if (cached && Date.now() - cached.at < LOCATION_TTL_MS) return cached.byKey;
    const byKey = new Map<string, { city?: string | null; stateOrProvince?: string | null; country?: string | null }>();
    for (let offset = 0; offset < 200; offset += 50) {
      const { locations, total } = await this.inventoryApi.getLocations(storeId, 50, offset);
      for (const l of locations) byKey.set(l.merchantLocationKey, l.location?.address ?? {});
      if (offset + locations.length >= total || locations.length < 50) break;
    }
    this.locationAddresses.set(storeId, { at: Date.now(), byKey });
    return byKey;
  }

  /** The report shows policy names, not eBay's policy numbers. */
  private async namePolicies(changes: LiveChange[], ebayAccountId: string) {
    const ids = changes
      .filter((c) => c.field === 'policies')
      .flatMap((c) => [c.from, c.to])
      .filter((v): v is string => !!v);
    if (!ids.length) return changes;
    const rows: Array<{ id: string; name: string | null }> = await this.db.query(
      `SELECT ebay_policy_id AS id, name FROM ebay_business_policies
        WHERE ebay_account_id = $1 AND ebay_policy_id = ANY($2::text[])`,
      [ebayAccountId, ids],
    );
    const names = new Map(rows.map((r) => [r.id, r.name]));
    const named = (v: string | null) => (v ? names.get(v) || v : v);
    return changes.map((c) =>
      c.field === 'policies' ? { ...c, from: named(c.from), to: named(c.to) } : c,
    );
  }

  /** eBay accepted it; make sure the title and category really landed. */
  private async verify(
    storeId: string,
    sku: string,
    offerId: string,
    send: Partial<ListingParts>,
  ) {
    for (let attempt = 0; ; attempt += 1) {
      const [item, offer] = await Promise.all([
        send.title !== undefined ? this.inventoryApi.getItem(storeId, sku) : null,
        send.categoryId !== undefined
          ? this.inventoryApi.getOffer(storeId, offerId)
          : null,
      ]);
      const wrong = [
        item && item.product?.title?.trim() !== send.title ? 'title' : null,
        offer && offer.categoryId !== send.categoryId ? 'category' : null,
      ].filter(Boolean);
      if (!wrong.length) return;
      if (attempt >= 2)
        throw new Error(
          `eBay accepted the update but still shows the old ${wrong.join(' and ')}. Check the listing, then run it again.`,
        );
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }

  /** Keep Omni's record of the listing in step (and create it when missing). */
  private async link(
    product: CatalogProduct,
    batch: FashionPublishBatch,
    listing: LiveListing,
    send: Partial<ListingParts>,
  ) {
    const repo = this.db.getRepository(EbayListingChannel);
    const where = {
      organizationId: batch.organizationId,
      catalogProductId: product.id,
      ebayAccountId: batch.ebayAccountId!,
      marketplaceId: batch.marketplaceId!,
    };
    const channel =
      (await repo.findOne({ where, order: { updatedAt: 'DESC' } })) ??
      repo.create(where);
    const now = new Date();
    channel.vertical = 'fashion';
    channel.internalSku = product.sku;
    channel.ebayInventorySku = listing.api === 'inventory' ? listing.sku : null;
    channel.offerId =
      listing.api === 'inventory' ? (listing.offer.offerId ?? null) : null;
    channel.listingId = listing.listingId;
    channel.listingUrl = listing.listingId
      ? `https://www.ebay.com/itm/${listing.listingId}`
      : null;
    if (send.price != null) channel.channelPrice = String(send.price);
    if (send.quantity != null) channel.channelQuantity = send.quantity;
    channel.listingStatus = 'published';
    channel.publishedAt ??= now;
    if (Object.keys(send).length) channel.lastRevisedAt = now;
    channel.lastSyncedAt = now;
    channel.lastErrorCode = null;
    channel.lastErrorMessage = null;
    await repo.save(channel);
  }

  /**
   * eBay confirmed the Trading listing on this channel has ended. Forget its
   * item ID, so the new listing goes through the Inventory API instead of
   * trying to revise an ended one.
   */
  async releaseEndedTradingChannel(channelId: string) {
    await this.db
      .getRepository(EbayListingChannel)
      .update({ id: channelId }, { listingStatus: 'ended', listingId: null });
  }
}
