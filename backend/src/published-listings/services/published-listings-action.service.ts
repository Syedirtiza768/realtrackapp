import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../auth/entities/user.entity.js';
import { EbayInventoryApiService } from '../../channels/ebay/ebay-inventory-api.service.js';
import { offerReplaceBody } from '../../channels/ebay/ebay-offer-body.util.js';
import { EbayPublishService } from '../../channels/ebay/ebay-publish.service.js';
import { updateOffersVerified } from '../../channels/ebay/ebay-offer-quantity.util.js';
import {
  EbayTradingApiService,
  type TradingFixedPriceItemInput,
} from '../../channels/ebay/ebay-trading-api.service.js';
import type {
  EbayCompatibilityPayload,
  EbayOffer,
} from '../../channels/ebay/ebay-api.types.js';
import { correctUaeCityCountry } from '../../channels/ebay/ebay-inventory-location.util.js';
import { ListingActionLogWriterService } from '../../integrations/ebay/services/listing-action-log-writer.service.js';
import { EbayListingChannel } from '../../integrations/ebay/entities/ebay-listing-channel.entity.js';
import { EbayPublishedListing } from '../entities/ebay-published-listing.entity.js';
import type {
  RevisePublishedListingDto,
  UpdatePoliciesDto,
} from '../dto/published-listings.dto.js';
import { PublishedListingsHealthService } from './published-listings-health.service.js';
import { PublishedListingsAuditService } from './published-listings-audit.service.js';
import { PublishedListingsSyncService } from './published-listings-sync.service.js';

@Injectable()
export class PublishedListingsActionService {
  private readonly logger = new Logger(PublishedListingsActionService.name);
  /** Wait between offer read-backs; tests replace it. */
  offerUpdateSleep?: (ms: number) => Promise<void>;

  constructor(
    @InjectRepository(EbayPublishedListing)
    private readonly listingRepo: Repository<EbayPublishedListing>,
    @InjectRepository(EbayListingChannel)
    private readonly channelRepo: Repository<EbayListingChannel>,
    private readonly inventoryApi: EbayInventoryApiService,
    private readonly tradingApi: EbayTradingApiService,
    private readonly ebayPublish: EbayPublishService,
    private readonly health: PublishedListingsHealthService,
    private readonly audit: PublishedListingsAuditService,
    private readonly actionLog: ListingActionLogWriterService,
    private readonly sync: PublishedListingsSyncService,
  ) {}

  /**
   * Trading SellerList sync historically stored offerId=null. Resolve a live
   * Inventory offer id from the channel row or getOffersBySku before price/qty
   * revise, and persist it so subsequent revises skip the lookup.
   */
  private async resolveOfferId(
    listing: EbayPublishedListing,
  ): Promise<string | null> {
    if (listing.offerId) return listing.offerId;

    if (listing.ebayListingChannelId) {
      const linked = await this.channelRepo.findOne({
        where: { id: listing.ebayListingChannelId },
      });
      if (linked?.offerId) {
        listing.offerId = linked.offerId;
        await this.listingRepo.update(listing.id, { offerId: linked.offerId });
        return linked.offerId;
      }
    }

    if (listing.ebayItemId) {
      const byItem = await this.channelRepo.findOne({
        where: {
          ebayAccountId: listing.ebayAccountId,
          listingId: listing.ebayItemId,
        },
      });
      if (byItem?.offerId) {
        const channelPatch: {
          offerId: string;
          ebayListingChannelId?: string;
        } = { offerId: byItem.offerId };
        listing.offerId = byItem.offerId;
        if (byItem.id && !listing.ebayListingChannelId) {
          listing.ebayListingChannelId = byItem.id;
          channelPatch.ebayListingChannelId = byItem.id;
        }
        await this.listingRepo.update(listing.id, channelPatch);
        return byItem.offerId;
      }
    }

    if (listing.sku && listing.storeId) {
      try {
        const { offers } = await this.inventoryApi.getOffersBySku(
          listing.storeId,
          listing.sku,
        );
        const match =
          offers?.find(
            (o) =>
              o.listingId === listing.ebayItemId || o.status === 'PUBLISHED',
          ) ?? offers?.[0];
        if (match?.offerId) {
          listing.offerId = match.offerId;
          await this.listingRepo.update(listing.id, {
            offerId: match.offerId,
          });
          return match.offerId;
        }
      } catch (err) {
        this.logger.warn(
          `getOffersBySku failed for ${listing.sku}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return null;
  }

  async revise(
    id: string,
    organizationId: string,
    user: User,
    dto: RevisePublishedListingDto,
  ): Promise<EbayPublishedListing> {
    const listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');
    if (!listing.sku) throw new BadRequestException('Listing has no SKU');

    const before = {
      title: listing.title,
      description: listing.description,
      price: listing.price,
      quantityAvailable: listing.quantityAvailable,
      imageUrls: listing.imageUrls,
      itemSpecifics: listing.itemSpecifics,
    };

    const storeId = listing.storeId;

    if (
      dto.title != null ||
      dto.description != null ||
      dto.imageUrls != null ||
      dto.itemSpecifics != null
    ) {
      const current = await this.inventoryApi.getItem(storeId, listing.sku);
      const updatedItem = {
        ...current,
        product: {
          ...current.product,
          ...(dto.title != null ? { title: dto.title } : {}),
          ...(dto.description != null ? { description: dto.description } : {}),
          ...(dto.imageUrls != null ? { imageUrls: dto.imageUrls } : {}),
          ...(dto.itemSpecifics != null ? { aspects: dto.itemSpecifics } : {}),
        },
      };
      await this.inventoryApi.createOrReplaceItem(
        storeId,
        listing.sku,
        updatedItem,
      );

      if (listing.offerId && dto.description != null) {
        // The live description lives on the offer, and PUT /offer replaces
        // the whole offer: send it back complete with the new description.
        const currentOffer = await this.inventoryApi.getOffer(
          storeId,
          listing.offerId,
        );
        await this.inventoryApi.updateOffer(
          storeId,
          listing.offerId,
          offerReplaceBody(currentOffer, {
            listingDescription: dto.description,
          }),
        );
      }
    }

    if (dto.price != null || dto.quantity != null) {
      const offerId = await this.resolveOfferId(listing);
      if (!offerId) {
        throw new BadRequestException(
          'Listing has no offer ID for price/qty update — sync Inventory offers for this SKU first',
        );
      }
      // Bulk update, then GetItem read-back; re-saves the offer if the bulk
      // call did not reach the listing (KNOWN_ISSUES R36).
      try {
        await updateOffersVerified(
          {
            inventory: this.inventoryApi,
            trading: this.tradingApi,
            sleep: this.offerUpdateSleep,
          },
          storeId,
          [
            {
              offerId,
              itemId: listing.ebayItemId,
              marketplaceId: listing.marketplaceId,
              ...(dto.price != null
                ? {
                    price: {
                      value: Number(dto.price).toFixed(2),
                      currency: listing.currency ?? 'USD',
                    },
                  }
                : {}),
              ...(dto.quantity != null ? { quantity: dto.quantity } : {}),
            },
          ],
        );
      } catch (err) {
        throw new BadGatewayException(
          `eBay did not apply the price/quantity change: ${(err as Error).message}`,
        );
      }
    }

    await this.sync.syncListingById(listing.id, organizationId);

    const refreshed = await this.listingRepo.findOneByOrFail({ id });

    await this.audit.writeRevision({
      organizationId,
      publishedListingId: listing.id,
      ebayAccountId: listing.ebayAccountId,
      userId: user.id,
      actionType: 'revise',
      ebayItemId: listing.ebayItemId,
      beforeValue: before,
      afterValue: {
        title: refreshed.title,
        description: refreshed.description,
        price: refreshed.price,
        quantityAvailable: refreshed.quantityAvailable,
        imageUrls: refreshed.imageUrls,
        itemSpecifics: refreshed.itemSpecifics,
      },
      apiResult: 'success',
    });

    await this.actionLog.write({
      organizationId,
      userId: user.id,
      ebayAccountId: listing.ebayAccountId,
      marketplaceId: listing.marketplaceId,
      action: 'published_listing.revise',
      beforeSnapshot: before,
      afterSnapshot: {
        title: refreshed.title,
        price: refreshed.price,
        quantityAvailable: refreshed.quantityAvailable,
      },
      result: 'success',
    });

    return refreshed;
  }

  /**
   * Update business policies (fulfillment / payment / return) on an
   * already-published eBay listing.
   *
   * Resolves profile names → eBay policy IDs, fetches the existing offer,
   * replaces its listingPolicies, and re-publishes so the change goes live.
   */
  async updatePolicies(
    id: string,
    organizationId: string,
    user: User,
    dto: UpdatePoliciesDto,
  ): Promise<EbayPublishedListing> {
    const listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');
    if (!listing.offerId) {
      throw new BadRequestException(
        'Listing has no offer ID — cannot update policies',
      );
    }

    const storeId = listing.storeId;
    const account = listing.ebayAccountId;
    const marketplaceId = listing.marketplaceId;

    // Resolve profile names → policy IDs using the synced business policy table
    const fulfillmentPolicyId =
      dto.fulfillmentPolicyId?.trim() ||
      (dto.shippingProfileName
        ? await this.ebayPublish.resolvePolicyByName(
            account,
            marketplaceId,
            'fulfillment',
            dto.shippingProfileName,
          )
        : undefined);

    const paymentPolicyId =
      dto.paymentPolicyId?.trim() ||
      (dto.paymentProfileName
        ? await this.ebayPublish.resolvePolicyByName(
            account,
            marketplaceId,
            'payment',
            dto.paymentProfileName,
          )
        : undefined);

    const returnPolicyId =
      dto.returnPolicyId?.trim() ||
      (dto.returnProfileName
        ? await this.ebayPublish.resolvePolicyByName(
            account,
            marketplaceId,
            'return',
            dto.returnProfileName,
            listing.categoryId ?? undefined,
            listing.condition ?? undefined,
          )
        : undefined);

    if (!fulfillmentPolicyId && !paymentPolicyId && !returnPolicyId) {
      throw new BadRequestException(
        'At least one policy ID or profile name must be provided',
      );
    }

    const before = listing.listingPolicies ?? {};

    // PUT replaces the entire offer, so fetch the existing offer first to
    // preserve pricing, category, quantity, etc.
    const existingOffer = await this.inventoryApi.getOffer(
      storeId,
      listing.offerId,
    );

    const newPolicies = {
      ...existingOffer.listingPolicies,
      ...(fulfillmentPolicyId ? { fulfillmentPolicyId } : {}),
      ...(paymentPolicyId ? { paymentPolicyId } : {}),
      ...(returnPolicyId ? { returnPolicyId } : {}),
    };

    await this.inventoryApi.updateOffer(storeId, listing.offerId, {
      ...existingOffer,
      listingPolicies: newPolicies,
    });

    // Re-publish the offer so the policy change goes live on eBay
    await this.inventoryApi.publishOffer(storeId, listing.offerId);

    this.logger.log(
      `Updated policies on ${listing.sku} (${listing.offerId}): ` +
        `fulfillment=${fulfillmentPolicyId ?? 'unchanged'}, ` +
        `payment=${paymentPolicyId ?? 'unchanged'}, ` +
        `return=${returnPolicyId ?? 'unchanged'}`,
    );

    // Sync the local record to pick up the updated listingPolicies
    await this.sync.syncListingById(listing.id, organizationId);

    const refreshed = await this.listingRepo.findOneByOrFail({ id });

    await this.audit.writeRevision({
      organizationId,
      publishedListingId: listing.id,
      ebayAccountId: listing.ebayAccountId,
      userId: user.id,
      actionType: 'revise',
      ebayItemId: listing.ebayItemId,
      beforeValue: { listingPolicies: before },
      afterValue: { listingPolicies: newPolicies },
      apiResult: 'success',
    });

    await this.actionLog.write({
      organizationId,
      userId: user.id,
      ebayAccountId: listing.ebayAccountId,
      marketplaceId: listing.marketplaceId,
      action: 'published_listing.update_policies',
      beforeSnapshot: { listingPolicies: before },
      afterSnapshot: { listingPolicies: newPolicies },
      result: 'success',
    });

    return refreshed;
  }

  async endListing(
    id: string,
    organizationId: string,
    user: User,
  ): Promise<EbayPublishedListing> {
    const listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');
    if (!listing.offerId) {
      throw new BadRequestException('Listing has no offer ID');
    }

    await this.inventoryApi.withdrawOffer(listing.storeId, listing.offerId);

    listing.listingStatus = 'ended';
    listing.lastSyncedAt = new Date();
    await this.listingRepo.save(listing);

    await this.audit.writeRevision({
      organizationId,
      publishedListingId: listing.id,
      ebayAccountId: listing.ebayAccountId,
      userId: user.id,
      actionType: 'end_listing',
      ebayItemId: listing.ebayItemId,
      beforeValue: { listingStatus: 'active' },
      afterValue: { listingStatus: 'ended' },
      apiResult: 'success',
    });

    await this.actionLog.write({
      organizationId,
      userId: user.id,
      ebayAccountId: listing.ebayAccountId,
      marketplaceId: listing.marketplaceId,
      action: 'published_listing.end',
      beforeSnapshot: { listingStatus: 'active' },
      afterSnapshot: { listingStatus: 'ended' },
      result: 'success',
    });

    return listing;
  }

  async relist(
    id: string,
    organizationId: string,
    user: User,
  ): Promise<EbayPublishedListing> {
    const listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');
    const oldItemId = listing.ebayItemId;
    if (!oldItemId) {
      throw new BadRequestException('Listing has no eBay item ID');
    }

    let newItemId: string;
    const resolvedOfferId =
      listing.offerId ?? (await this.resolveOfferId(listing));
    if (resolvedOfferId) {
      const details = await this.tradingApi.getItemDetails(
        listing.storeId,
        oldItemId,
        listing.marketplaceId,
      );
      if (details.listingStatus?.toLowerCase() === 'active') {
        listing.listingStatus = 'active';
        listing.lastSyncedAt = new Date();
        await this.listingRepo.save(listing);
        return listing;
      }
      const offer = await this.inventoryApi.getOffer(
        listing.storeId,
        resolvedOfferId,
      );
      const input = correctUaeCityCountry(
        this.toTradingRelistInput(listing, details, offer),
      );

      try {
        if (offer.status?.toUpperCase() === 'PUBLISHED') {
          await this.inventoryApi.withdrawOffer(
            listing.storeId,
            resolvedOfferId,
          );
        }
        await this.inventoryApi.deleteOffer(listing.storeId, resolvedOfferId);
        // This replaces a listing that is already live, so a rejected
        // compatibility list must not leave it down.
        const result = await this.tradingApi.addFixedPriceItem(
          listing.storeId,
          { ...input, allowWithoutFitment: true },
          listing.marketplaceId,
        );
        newItemId = result.itemId;
        if (result.fitmentDropped) input.compatibility = undefined;
      } catch (error) {
        const restoredOffer = await this.restoreInventoryOffer(
          listing,
          oldItemId,
          offer,
          resolvedOfferId,
        );
        throw new BadRequestException(
          `Trading API relist failed; the original Inventory API listing was restored as ${restoredOffer.listingId ?? oldItemId}. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      listing.offerId = null;
      listing.price = String(input.price);
      listing.quantityAvailable = input.quantity;
      listing.title = input.title;
      listing.description = input.description;
      listing.categoryId = input.categoryId;
      listing.imageUrls = input.imageUrls;
      listing.itemSpecifics = input.itemSpecifics ?? {};
      listing.compatibility =
        (input.compatibility as Record<string, unknown> | null) ?? null;
      listing.listingPolicies = offer.listingPolicies ?? null;
    } else {
      const details = await this.tradingApi.getItemDetails(
        listing.storeId,
        oldItemId,
        listing.marketplaceId,
      );
      if (
        details.inventoryTrackingMethod &&
        details.inventoryTrackingMethod.toLowerCase() !== 'itemid'
      ) {
        throw new BadRequestException(
          'This ended listing is Inventory API-managed. Refresh its offer mapping before relisting.',
        );
      }
      if (details.listingStatus?.toLowerCase() === 'active') {
        listing.listingStatus = 'active';
        listing.lastSyncedAt = new Date();
        await this.listingRepo.save(listing);
        return listing;
      }
      const result = await this.tradingApi.relistFixedPriceItem(
        listing.storeId,
        oldItemId,
        listing.marketplaceId,
      );
      newItemId = result.itemId;
    }

    listing.ebayItemId = newItemId;
    listing.offerId = null;
    listing.listingStatus = 'active';
    listing.listingUrl = this.health.buildListingUrl(
      newItemId,
      listing.marketplaceId,
      'production',
    );
    listing.lastSyncedAt = new Date();
    await this.listingRepo.save(listing);
    await this.updateChannelAfterRelist(listing, oldItemId, newItemId, null);

    await this.audit.writeRevision({
      organizationId,
      publishedListingId: listing.id,
      ebayAccountId: listing.ebayAccountId,
      userId: user.id,
      actionType: 'relist',
      ebayItemId: oldItemId,
      beforeValue: { listingStatus: 'ended' },
      afterValue: { listingStatus: 'active', ebayItemId: newItemId },
      apiResult: 'success',
    });

    return listing;
  }

  private toTradingRelistInput(
    listing: EbayPublishedListing,
    details: Awaited<ReturnType<EbayTradingApiService['getItemDetails']>>,
    offer: EbayOffer,
  ): TradingFixedPriceItemInput {
    const policies = offer.listingPolicies ?? {};
    const paymentProfileId =
      policies.paymentPolicyId ?? details.paymentProfileId;
    const shippingProfileId =
      policies.fulfillmentPolicyId ?? details.shippingProfileId;
    const returnProfileId = policies.returnPolicyId ?? details.returnProfileId;
    if (!paymentProfileId || !shippingProfileId || !returnProfileId) {
      throw new BadRequestException(
        'This seller uses eBay business policies. Sync the listing policy IDs before relisting.',
      );
    }

    const price =
      details.price ??
      Number(offer.pricingSummary?.price?.value ?? listing.price);
    const quantityFromItem =
      details.quantity == null
        ? 0
        : details.quantity - (details.quantitySold ?? 0);
    const quantity =
      quantityFromItem > 0
        ? quantityFromItem
        : Number(offer.availableQuantity ?? listing.quantityAvailable);
    const imageUrls =
      details.imageUrls.length > 0
        ? details.imageUrls
        : (listing.imageUrls ?? []);
    const itemSpecifics = Object.keys(details.itemSpecifics).length
      ? details.itemSpecifics
      : listing.itemSpecifics;
    const categoryId =
      details.categoryId ?? offer.categoryId ?? listing.categoryId;
    const sku = details.sku ?? listing.sku ?? offer.sku;
    if (
      !details.title ||
      !(details.description ?? listing.description) ||
      !categoryId ||
      !details.conditionId ||
      !sku ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(quantity) ||
      quantity < 1 ||
      imageUrls.length === 0
    ) {
      throw new BadRequestException(
        'The ended listing is missing required live eBay details for a safe Trading API relist.',
      );
    }

    return {
      title: details.title,
      description: details.description ?? listing.description ?? '',
      categoryId,
      conditionId: details.conditionId,
      conditionDescription: details.conditionDescription ?? undefined,
      quantity: Math.trunc(quantity),
      price,
      currency:
        details.currency ??
        offer.pricingSummary?.price?.currency ??
        listing.currency,
      sku,
      imageUrls,
      itemSpecifics,
      compatibility:
        details.compatibility ??
        (listing.compatibility as EbayCompatibilityPayload | null),
      listingDuration: details.listingDuration ?? 'GTC',
      location: details.location,
      country: details.country,
      postalCode: details.postalCode,
      paymentProfileId,
      shippingProfileId,
      returnProfileId,
      immediatePayRequired: details.listingDetails.immediatePayRequired,
      bestOfferEnabled: details.listingDetails.bestOfferEnabled,
    };
  }

  private async restoreInventoryOffer(
    listing: EbayPublishedListing,
    oldItemId: string,
    offer: EbayOffer,
    offerId: string,
  ): Promise<{ listingId?: string }> {
    let restoredOfferId = offerId;
    let restoredItemId: string | undefined;
    try {
      const existing = await this.inventoryApi.getOffer(
        listing.storeId,
        offerId,
      );
      if (existing.status?.toUpperCase() === 'PUBLISHED') {
        restoredItemId =
          existing.listing?.listingId ?? existing.listingId ?? oldItemId;
      } else if (existing.status?.toUpperCase() === 'UNPUBLISHED') {
        const published = await this.inventoryApi.publishOffer(
          listing.storeId,
          offerId,
        );
        restoredItemId = published.listingId ?? oldItemId;
      } else {
        throw new Error(
          `Cannot safely restore Inventory offer in ${existing.status ?? 'unknown'} state`,
        );
      }
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response
        ?.status;
      if (status !== 404) throw error;
      const payload = { ...offer };
      delete payload.offerId;
      delete payload.listing;
      delete payload.listingId;
      delete payload.status;
      const created = await this.inventoryApi.createOffer(
        listing.storeId,
        payload,
      );
      restoredOfferId = created.offerId;
      const published = await this.inventoryApi.publishOffer(
        listing.storeId,
        restoredOfferId,
      );
      restoredItemId = published.listingId ?? oldItemId;
    }
    const finalItemId = restoredItemId ?? oldItemId;
    listing.ebayItemId = finalItemId;
    listing.offerId = restoredOfferId;
    listing.listingStatus = 'active';
    listing.listingUrl = this.health.buildListingUrl(
      finalItemId,
      listing.marketplaceId,
      'production',
    );
    listing.lastSyncedAt = new Date();
    await this.listingRepo.save(listing);
    await this.updateChannelAfterRelist(
      listing,
      oldItemId,
      finalItemId,
      restoredOfferId,
    );
    return { listingId: finalItemId };
  }

  private async updateChannelAfterRelist(
    listing: EbayPublishedListing,
    oldItemId: string,
    newItemId: string,
    offerId: string | null,
  ): Promise<void> {
    let channel = listing.ebayListingChannelId
      ? await this.channelRepo.findOne({
          where: { id: listing.ebayListingChannelId },
        })
      : null;
    channel ??= await this.channelRepo.findOne({
      where: { ebayAccountId: listing.ebayAccountId, listingId: oldItemId },
    });
    if (!channel) return;
    channel.listingId = newItemId;
    channel.offerId = offerId;
    channel.ebayInventorySku = offerId
      ? (listing.sku ?? channel.ebayInventorySku)
      : null;
    channel.listingUrl = listing.listingUrl;
    channel.channelPrice = listing.price ?? channel.channelPrice;
    channel.channelQuantity = listing.quantityAvailable;
    channel.listingStatus = 'published';
    channel.lastRevisedAt = new Date();
    channel.lastSyncedAt = new Date();
    channel.lastErrorCode = null;
    channel.lastErrorMessage = null;
    await this.channelRepo.save(channel);
  }

  async refreshListing(
    id: string,
    organizationId: string,
    user: User,
  ): Promise<EbayPublishedListing> {
    const listing = await this.listingRepo.findOne({
      where: { id, organizationId },
    });
    if (!listing) throw new NotFoundException('Published listing not found');

    const { syncLogIds } = await this.sync.enqueueSync({
      organizationId,
      ebayAccountId: listing.ebayAccountId,
      userId: user.id,
      listingIds: [id],
    });

    if (syncLogIds.length) {
      await this.sync.syncAccount({
        organizationId,
        ebayAccountId: listing.ebayAccountId,
        userId: user.id,
        syncLogId: syncLogIds[0],
        listingIds: [id],
        trigger: 'single',
      });
    }

    return this.listingRepo.findOneByOrFail({ id });
  }
}
