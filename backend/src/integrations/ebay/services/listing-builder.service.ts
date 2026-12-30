import type { ProductVertical } from '../../../verticals/vertical.types.js';
import { VerticalsService } from '../../../verticals/verticals.service.js';
import { Optional } from '@nestjs/common';
import { Injectable } from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { Repository } from 'typeorm';

import { applyStorePriceRule } from '../../../listings/utils/store-price.js';
import { StorePriceRuleService } from './store-price-rule.service.js';
import { ListingStoreOverride } from '../entities/listing-store-override.entity.js';

import { EbayAccountMarketplace } from '../entities/ebay-account-marketplace.entity.js';
import { EbayBusinessPolicy } from '../entities/ebay-business-policy.entity.js';

import type { PublishRequest } from '../../../channels/ebay/ebay-publish.service.js';

import { EbayMarketplaceConfigService } from './ebay-marketplace-config.service.js';
import { convertUsdToCurrency } from './ebay-fx-rate.util.js';
import {
  marketplaceKeyForEbay,
  marketplaceMultiplier,
  toBasePrice,
  fromBasePrice,
} from '../../../listings/utils/marketplace-price.js';
import { pickNearestWeightBandPolicy } from './shipping-weight-band.util.js';

import { ConnectedEbayAccount } from '../entities/connected-ebay-account.entity.js';

import {
  buildEbayListingTitle,
  buildEbayListingDescription,
} from '../../../channels/ebay/ebay-listing-text.util.js';

import { applyImageOrderOverride } from '../../../channels/ebay/ebay-listing-images.util.js';
import {
  resolveSafePublishCategory,
  SAFE_PUBLISH_FALLBACK_CATEGORY_NAME,
} from '../../../channels/ebay/ebay-publish-category.util.js';

import { CatalogPublishResolverService } from './catalog-publish-resolver.service.js';
import { pimPublishBlock } from '../../../catalog-import/pim/pim-publish.js';

import { mapToEbayConditionEnum } from '../../../channels/ebay/ebay-listing-condition.util.js';
import {
  listingRequiresPartsAccessoriesReturnPolicy,
  partsAccessoriesReturnPolicyGuidance,
  pickPolicyIdForMarketplace,
  pickReturnPolicyIdForListing,
  readPolicyGeoSite,
} from './ebay-business-policy.util.js';
import { EbayInventoryApiService } from '../../../channels/ebay/ebay-inventory-api.service.js';
import {
  buildListingAspects,
  isUsedEbayCondition,
  storedItemSpecifics,
} from '../../../channels/ebay/ebay-listing-aspects.util.js';
import {
  fitmentDataToCompatibilityPayload,
  isSameMakeVariant,
  parseFitmentEntry,
  selectPublishFitmentSource,
} from '../../../fitment/fitment-mvl.util.js';
import type {
  EbayCompatibilityPayload,
  EbayConditionEnum,
} from '../../../channels/ebay/ebay-api.types.js';

export interface ListingBuilderResult {
  publishRequest: PublishRequest;

  warnings: string[];

  blockingErrors: string[];

  /**
   * Names of the policies the request carries, looked up by id in the
   * store's synced policies (null when the id is not in the local cache).
   * Shown by "Check before publishing".
   */
  policyNames?: {
    shipping: string | null;
    return: string | null;
    payment: string | null;
  };
}

@Injectable()
export class ListingBuilderService {
  constructor(
    @InjectRepository(ListingStoreOverride)
    private readonly overrideRepo: Repository<ListingStoreOverride>,

    @InjectRepository(EbayAccountMarketplace)
    private readonly mpRepo: Repository<EbayAccountMarketplace>,

    @InjectRepository(EbayBusinessPolicy)
    private readonly policyRepo: Repository<EbayBusinessPolicy>,

    @InjectRepository(ConnectedEbayAccount)
    private readonly accountRepo: Repository<ConnectedEbayAccount>,

    private readonly marketplaceConfig: EbayMarketplaceConfigService,

    private readonly publishResolver: CatalogPublishResolverService,

    private readonly inventoryApi: EbayInventoryApiService,
    @Optional() private readonly verticals?: VerticalsService,
    @Optional() private readonly priceRules?: StorePriceRuleService,
  ) {}

  async build(params: {
    catalogProductId: string;

    sourceListingId?: string;

    ebayAccountId: string;

    marketplaceId: string;

    listingRecordId: string;

    storeId: string;
    vertical?: ProductVertical;
    /** Connected-store policy/profile values selected at publish time. */
    policyOverrides?: Record<string, unknown>;
    /** Preflight only: report a missing merchant location instead of creating one on eBay. */
    readOnly?: boolean;
  }): Promise<ListingBuilderResult> {
    const warnings: string[] = [];

    const blockingErrors: string[] = [];

    // D6 (slice 4): the SKU's row for the target marketplace wins over the
    // selected source row (see CatalogPublishResolverService.resolveForMarketplace).
    let resolved = await this.publishResolver.resolveForMarketplace(
      params.sourceListingId ?? params.catalogProductId,
      params.marketplaceId,
    );

    // Durable jobs intentionally retain the reviewed source listing ID, but a
    // source row may later be soft-deleted or removed during catalog cleanup.
    // The canonical catalog product is still a valid publish source, so do not
    // strand the target when only that historical source reference is gone.
    if (
      !resolved &&
      params.sourceListingId &&
      params.sourceListingId !== params.catalogProductId
    ) {
      warnings.push(
        'Stored source listing was not found; fell back to the canonical catalog product',
      );
      resolved = await this.publishResolver.resolveForMarketplace(
        params.catalogProductId,
        params.marketplaceId,
      );
    }

    if (!resolved) {
      blockingErrors.push('Catalog product or listing record not found');

      return this.emptyResult(blockingErrors, warnings, params);
    }

    const { snapshot } = resolved;

    warnings.push(...resolved.warnings);

    const ov = await this.overrideRepo.findOne({
      where: {
        catalogProductId: snapshot.catalogProductId,

        ebayAccountId: params.ebayAccountId,

        marketplaceId: params.marketplaceId,
      },
    });

    const sku = snapshot.sku;

    const listingRecord = resolved.listingRecord;
    const catalogProduct = resolved.catalogProduct;
    // The Fashion projection must read the same source as the snapshot. When a
    // publish starts from the catalog product (Publish Studio, batch publish),
    // a legacy listing record found by SKU must not override the catalog's
    // title, description or category: that made Studio title and category
    // fixes never reach eBay (2026-11-30).
    const projectionListing =
      (params.vertical ?? snapshot.vertical ?? catalogProduct?.vertical) ===
        'fashion' &&
      catalogProduct &&
      resolved.fromListingRecord === false
        ? null
        : listingRecord;
    const vertical: ProductVertical =
      params.vertical ??
      snapshot.vertical ??
      catalogProduct?.vertical ??
      listingRecord?.vertical ??
      'automotive';
    const projection =
      vertical !== 'automotive' && this.verticals
        ? await this.verticals.buildPublishProjection({
            vertical,
            product: (catalogProduct ?? {
              vertical,
              verticalAttributes: listingRecord?.verticalAttributes ?? {},
              title: snapshot.title,
              description: snapshot.description,
              brand: snapshot.brand,
              mpn: snapshot.mpn,
              price: snapshot.price,
              quantity: snapshot.quantity,
              categoryId: snapshot.categoryId,
              categoryName: null,
              conditionId: snapshot.conditionId,
              conditionLabel: snapshot.conditionLabel,
              imageUrls: snapshot.imageUrls,
            }) as any,
            listing: projectionListing,
            storeId: params.storeId,
            marketplaceId: params.marketplaceId,
          })
        : null;
    if (projection) {
      warnings.push(...projection.warnings);
      blockingErrors.push(...projection.blockingErrors);
    }

    // Fitment-derived make/year range. catalog_products.fitmentData resolves
    // make against the canonical fitment_makes table during enrichment, which
    // corrects spelling issues that can exist in raw source columns like
    // listingRecord.cBrand (observed: "Bently" survived uncorrected into a
    // recomposed title because this call site previously used cBrand
    // directly and never derived a year range at all). Fitment rows also
    // give us the actual compatible year span for the composed title.
    const parsedFitmentRows = (
      vertical === 'automotive' ? (catalogProduct?.fitmentData ?? []) : []
    )
      .map((row) => parseFitmentEntry(row))
      .filter((row): row is NonNullable<typeof row> => row !== null);
    const fitmentMake = parsedFitmentRows[0]?.make?.trim() || null;
    const fitmentYears = parsedFitmentRows
      .map((row) => Number(row.year))
      .filter((y) => Number.isFinite(y));
    const fitmentYearRange = fitmentYears.length
      ? (() => {
          const min = Math.min(...fitmentYears);
          const max = Math.max(...fitmentYears);
          return min === max ? String(min) : `${min}-${max}`;
        })()
      : null;

    // Structured (deterministic) composition fields — sourced from stored
    // catalog/listing columns, preferring fitment-resolved values where
    // available (see fitmentMake/fitmentYearRange above). Fitment data
    // commonly includes legitimate cross-brand platform-sharing applications
    // (a Nissan part's compatible-vehicle rows can list Infiniti; a Lincoln
    // part on a Ford platform can list Ford) — those are a DIFFERENT
    // manufacturer than the part itself, not a typo, so fitmentMake only
    // overrides the raw brand when isSameMakeVariant confirms it's the same
    // make (a spelling/formatting correction), or as a fallback when the raw
    // brand is missing entirely.
    const rawMake = (
      snapshot.brand ??
      listingRecord?.cBrand ??
      listingRecord?.extractedMake ??
      ''
    ).trim();
    const structuredMake =
      (rawMake && fitmentMake && isSameMakeVariant(rawMake, fitmentMake)
        ? fitmentMake
        : rawMake) ||
      fitmentMake ||
      null;
    const structuredModel =
      (listingRecord?.extractedModel ?? '').trim() || null;
    const structuredPosition =
      (catalogProduct?.placement ?? listingRecord?.cPlacement ?? '').trim() ||
      null;
    const structuredPartName =
      (snapshot.partType ?? listingRecord?.cType ?? '').trim() || null;
    const structuredOem =
      (
        catalogProduct?.oemPartNumber ??
        listingRecord?.cOeOemPartNumber ??
        snapshot.mpn ??
        listingRecord?.cManufacturerPartNumber ??
        ''
      ).trim() || null;

    const titleResult = buildEbayListingTitle({
      title: snapshot.title,

      titleOverride: ov?.titleOverride,

      brand: snapshot.brand,

      partType: snapshot.partType,

      mpn: snapshot.mpn,

      sku,

      yearRange: fitmentYearRange,

      make: structuredMake,

      model: structuredModel,

      position: structuredPosition,

      partName: structuredPartName,

      oemPartNumber: structuredOem,
    });

    if (vertical === 'automotive') warnings.push(...titleResult.warnings);

    const title =
      vertical === 'automotive'
        ? titleResult.title
        : ov?.titleOverride?.trim() || projection?.title || snapshot.title;

    const descResult = buildEbayListingDescription({
      description: ov?.descriptionOverride?.trim() || snapshot.description,

      title,

      brand: snapshot.brand,

      mpn: snapshot.mpn,

      sku,

      partType: snapshot.partType,
    });

    if (vertical === 'automotive') warnings.push(...descResult.warnings);

    const description =
      vertical === 'automotive'
        ? descResult.description
        : ov?.descriptionOverride?.trim() ||
          projection?.description ||
          snapshot.description ||
          title;

    const price =
      ov?.priceOverride != null
        ? Number(ov.priceOverride)
        : Number(snapshot.price ?? 0);

    const quantity = ov?.quantityOverride ?? snapshot.quantity ?? 0;

    let categoryId =
      ov?.categoryIdOverride?.trim() || snapshot.categoryId || '';

    if (vertical === 'automotive') {
      const safeCategory = resolveSafePublishCategory({
        categoryId,
        // The stored name belongs to the PIM's category, not to the store's own.
        categoryName: ov?.categoryIdOverride?.trim()
          ? null
          : (catalogProduct?.categoryName ?? listingRecord?.categoryName),
        listingText: [
          snapshot.title,
          snapshot.partType,
          catalogProduct?.title,
          listingRecord?.cType,
        ]
          .filter(Boolean)
          .join(' '),
      });
      if (safeCategory.changed) {
        warnings.push(
          `Replaced stale generic engine category ${categoryId || '(name only)'} with ${SAFE_PUBLISH_FALLBACK_CATEGORY_NAME} (${safeCategory.categoryId})`,
        );
        categoryId = safeCategory.categoryId;
      }
    }

    const condition: EbayConditionEnum =
      vertical === 'automotive'
        ? mapToEbayConditionEnum(
            ov?.conditionOverride ?? snapshot.conditionId,
            'USED_GOOD',
          )
        : ((projection?.condition as EbayConditionEnum) ?? 'NEW');
    const pimBlock = pimPublishBlock(catalogProduct, condition);
    if (pimBlock) blockingErrors.push(pimBlock);

    if (!categoryId) {
      warnings.push(
        'Using empty category — publish will likely fail until taxonomy is set',
      );
    }

    const mpRow = await this.mpRepo.findOne({
      where: {
        ebayAccountId: params.ebayAccountId,

        marketplaceId: params.marketplaceId,
      },
    });

    let fulfillmentPolicyId = mpRow?.defaultFulfillmentPolicyId ?? undefined;

    let paymentPolicyId = mpRow?.defaultPaymentPolicyId ?? undefined;

    let returnPolicyId = mpRow?.defaultReturnPolicyId ?? undefined;

    let merchantLocationKey = mpRow?.defaultInventoryLocationKey ?? undefined;

    // A queued publish may carry the connected-store selection made in the
    // catalog modal. It takes precedence over a stale saved override while
    // still falling back to the durable per-product override row.
    const po = {
      ...(ov?.policyOverrides ?? {}),
      ...(params.policyOverrides ?? {}),
    } as Record<string, unknown>;
    let explicitFulfillmentPolicy = false;
    let explicitPaymentPolicy = false;
    let explicitReturnPolicy = false;

    if (po && typeof po === 'object') {
      const o = po;

      if (
        typeof o.fulfillmentPolicyId === 'string' &&
        o.fulfillmentPolicyId.trim()
      ) {
        fulfillmentPolicyId = o.fulfillmentPolicyId.trim();
        explicitFulfillmentPolicy = true;
      }

      if (typeof o.paymentPolicyId === 'string' && o.paymentPolicyId.trim()) {
        paymentPolicyId = o.paymentPolicyId.trim();
        explicitPaymentPolicy = true;
      }

      if (typeof o.returnPolicyId === 'string' && o.returnPolicyId.trim()) {
        returnPolicyId = o.returnPolicyId.trim();
        explicitReturnPolicy = true;
      }

      if (
        typeof o.merchantLocationKey === 'string' &&
        o.merchantLocationKey.trim()
      ) {
        merchantLocationKey = o.merchantLocationKey.trim();
      }
    }

    const policyRows = await this.policyRepo.find({
      where: {
        ebayAccountId: params.ebayAccountId,
        marketplaceId: params.marketplaceId,
      },
    });

    const overrideProfileName = (key: string): string | undefined =>
      typeof po[key] === 'string' && (po[key] as string).trim()
        ? (po[key] as string).trim()
        : undefined;
    const requestedFulfillmentPolicyName =
      overrideProfileName('requestedFulfillmentPolicyName') ||
      listingRecord?.shippingProfileName?.trim() ||
      catalogProduct?.shippingProfile?.trim() ||
      undefined;
    const requestedReturnPolicyName =
      overrideProfileName('requestedReturnPolicyName') ||
      listingRecord?.returnProfileName?.trim() ||
      catalogProduct?.returnProfile?.trim() ||
      undefined;
    const requestedPaymentPolicyName =
      overrideProfileName('requestedPaymentPolicyName') ||
      listingRecord?.paymentProfileName?.trim() ||
      catalogProduct?.paymentProfile?.trim() ||
      undefined;
    const normalizedPolicyName = (name: string) => name.trim().toLowerCase();
    const candidates = (rows: EbayBusinessPolicy[]) =>
      rows.map((r) => ({
        ebayPolicyId: r.ebayPolicyId,
        isDefault: r.isDefault,
        geoSite: readPolicyGeoSite(r.rawPayload ?? {}),
        rawPayload: r.rawPayload ?? {},
      }));
    const rowsByName = (
      policyType: EbayBusinessPolicy['policyType'],
      name: string,
    ) =>
      policyRows.filter(
        (row) =>
          row.policyType === policyType &&
          normalizedPolicyName(row.name) === normalizedPolicyName(name),
      );
    const resolveNamedPolicy = (
      policyType: EbayBusinessPolicy['policyType'],
      name: string,
    ): string | null => {
      const matching = rowsByName(policyType, name);
      if (policyType === 'return') {
        return pickReturnPolicyIdForListing(
          candidates(matching),
          params.marketplaceId,
          categoryId,
          condition,
        );
      }
      return pickPolicyIdForMarketplace(
        candidates(matching),
        params.marketplaceId,
      );
    };

    if (!explicitFulfillmentPolicy && requestedFulfillmentPolicyName) {
      const resolvedId = resolveNamedPolicy(
        'fulfillment',
        requestedFulfillmentPolicyName,
      );
      const band = resolvedId
        ? null
        : pickNearestWeightBandPolicy(
            requestedFulfillmentPolicyName,
            policyRows.filter((row) => row.policyType === 'fulfillment'),
          );
      if (resolvedId) fulfillmentPolicyId = resolvedId;
      else if (band?.kind === 'band') {
        // Not on this account by name: its nearest weight band at or above
        // the part's weight (owner decision 2026-12-20). The chosen policy's
        // own name is passed on, so the eBay call does not look the
        // requested name up again.
        fulfillmentPolicyId = band.policy.ebayPolicyId;
        explicitFulfillmentPolicy = true;
        warnings.push(
          `Shipping profile "${requestedFulfillmentPolicyName}" is not on this account; using its nearest weight band up, "${band.policy.name}" (${band.bandKg} kg).`,
        );
      } else if (band?.kind === 'too_heavy') {
        blockingErrors.push(
          `Shipping profile "${requestedFulfillmentPolicyName}" (${band.weightKg} kg) is heavier than this account's heaviest shipping band, "${band.heaviest.name}" (${band.heaviestKg} kg). Add a heavier shipping policy to this store on eBay, or publish it to a store that has one.`,
        );
      } else {
        warnings.push(
          `Shipping profile "${requestedFulfillmentPolicyName}" is not in the local policy cache; it will be refreshed and verified against eBay before publishing.`,
        );
      }
    }
    if (!explicitPaymentPolicy && requestedPaymentPolicyName) {
      const resolvedId = resolveNamedPolicy(
        'payment',
        requestedPaymentPolicyName,
      );
      if (resolvedId) paymentPolicyId = resolvedId;
      else {
        warnings.push(
          `Payment profile "${requestedPaymentPolicyName}" is not in the local policy cache; it will be refreshed and verified against eBay before publishing.`,
        );
      }
    }
    if (!explicitReturnPolicy && requestedReturnPolicyName) {
      const resolvedId = resolveNamedPolicy(
        'return',
        requestedReturnPolicyName,
      );
      if (resolvedId) returnPolicyId = resolvedId;
      else {
        warnings.push(
          `Return profile "${requestedReturnPolicyName}" is not usable from the local policy cache; it will be refreshed and verified against eBay before publishing.`,
        );
      }
    }

    const returnRows = policyRows.filter((r) => r.policyType === 'return');
    // The store's own default return policy wins when it is usable here: on
    // this marketplace and, where eBay's US P&A rule applies, compliant with
    // it. Only otherwise does the builder pick one (owner decision
    // 2026-12-20; it used to pick even over a usable default).
    const defaultReturnRow = returnPolicyId
      ? returnRows.find((r) => r.ebayPolicyId === returnPolicyId)
      : undefined;
    const storeDefaultReturnUsable =
      !!defaultReturnRow &&
      pickReturnPolicyIdForListing(
        candidates([defaultReturnRow]),
        params.marketplaceId,
        categoryId,
        condition,
      ) === defaultReturnRow.ebayPolicyId;
    if (
      !explicitReturnPolicy &&
      !requestedReturnPolicyName &&
      !storeDefaultReturnUsable &&
      returnRows.length
    ) {
      const compliantReturnId = pickReturnPolicyIdForListing(
        candidates(returnRows),
        params.marketplaceId,
        categoryId,
        condition,
      );
      if (compliantReturnId) {
        returnPolicyId = compliantReturnId;
      } else if (
        // Fashion categories fall inside the P&A ID range check but are not P&A.
        vertical !== 'fashion' &&
        listingRequiresPartsAccessoriesReturnPolicy(
          params.marketplaceId,
          categoryId,
          condition,
        )
      ) {
        blockingErrors.push(partsAccessoriesReturnPolicyGuidance());
      }
    }

    let currency: string | undefined;

    try {
      currency = this.marketplaceConfig.require(params.marketplaceId).currency;
    } catch {
      warnings.push(
        `Unknown marketplace ${params.marketplaceId} — defaulting currency in offer may be wrong`,
      );
    }

    // Auto parts (owner decision D1/D6, slice 4): the snapshot price is in the
    // source row's currency (`priceMarketplace`). When that is not the target
    // marketplace, restate it through the US-dollar base at the shared rates
    // (AU x1.55, DE x0.92). Until 2026-12-20 a US row sent to an AU or DE
    // store went out at its US-dollar number. A store price override is taken
    // as entered. Fashion and B&I prices are unchanged here.
    let basePrice = price;
    let offerPrice = price;
    const targetKey = marketplaceKeyForEbay(params.marketplaceId);
    const priceMarketplace = snapshot.priceMarketplace ?? 'US';
    if (
      vertical === 'automotive' &&
      ov?.priceOverride == null &&
      priceMarketplace !== targetKey
    ) {
      const base = toBasePrice(price, priceMarketplace);
      if (base == null) {
        blockingErrors.push(
          `The price is stored in ${priceMarketplace} currency, which has no conversion rate; set the price for this SKU before publishing to ${params.marketplaceId}`,
        );
      } else {
        basePrice = base;
        offerPrice =
          marketplaceMultiplier(targetKey) != null
            ? (fromBasePrice(base, targetKey) ?? base)
            : base;
        if (offerPrice !== price) {
          warnings.push(
            `Price converted from the ${priceMarketplace} version (${price}) to ${offerPrice} for ${params.marketplaceId}`,
          );
        }
      }
    }

    // Catalogue prices are USD. GBP listings (EBAY_GB) need the configured USD to GBP rate;
    // an explicit price override is taken as entered in GBP. Other currencies are unchanged.
    // Ported from production hotfix fx-rate-20261117, which was never committed.
    if (currency === 'GBP' && ov?.priceOverride == null) {
      try {
        offerPrice = convertUsdToCurrency(basePrice, currency);
      } catch (error) {
        blockingErrors.push((error as Error).message);
      }
    }

    // A store's price rule (store lists, 2026-12-21) works on the PIM price in
    // the store's currency. A price typed for the store wins over the rule.
    if (
      vertical === 'automotive' &&
      ov?.priceOverride == null &&
      offerPrice > 0 &&
      this.priceRules
    ) {
      const ruled = applyStorePriceRule(
        offerPrice,
        await this.priceRules.get(params.storeId),
      );
      if (ruled !== offerPrice) {
        warnings.push(
          `Price changed from ${offerPrice} to ${ruled} by this store's price rule`,
        );
        offerPrice = ruled;
      }
    }

    const account = await this.accountRepo.findOne({
      where: { id: params.ebayAccountId },
    });

    const isSellerpundit = account?.connectionSource === 'sellerpundit';

    if (
      (!fulfillmentPolicyId && !requestedFulfillmentPolicyName) ||
      (!paymentPolicyId && !requestedPaymentPolicyName) ||
      (!returnPolicyId && !requestedReturnPolicyName)
    ) {
      blockingErrors.push(
        isSellerpundit
          ? 'Missing fulfillment, payment, or return policy IDs — sync SellerPundit policies.'
          : 'Missing fulfillment, payment, or return policy IDs — sync policies and map defaults.',
      );
    }

    if (!merchantLocationKey) {
      // readOnly never creates a merchant location on eBay; it reports the blocker below.
      const ensured = params.readOnly
        ? null
        : await this.inventoryApi.ensureMerchantLocation(
            params.storeId,

            merchantLocationKey,
          );

      if (ensured) {
        merchantLocationKey = ensured;

        if (mpRow) {
          mpRow.defaultInventoryLocationKey = ensured;

          await this.mpRepo.save(mpRow);
        }
      } else {
        blockingErrors.push(
          isSellerpundit
            ? 'Missing merchant location — required when SellerPundit falls back to direct eBay publish. Sync policies from eBay or set a default ship-from address.'
            : 'Missing merchant location — sync policies from eBay or set a default ship-from address.',
        );
      }
    }

    const automotiveAspects = buildListingAspects({
      brand: snapshot.brand,
      mpn: snapshot.mpn,
      partType: snapshot.partType,
      upc: listingRecord?.pUpc ?? catalogProduct?.upc,
      // This store's own specifics win (store lists, release 3).
      existing: {
        ...storedItemSpecifics(catalogProduct, params.marketplaceId),
        ...(ov?.aspectOverrides ?? {}),
      },
    });

    const aspects =
      vertical === 'automotive'
        ? automotiveAspects
        : (projection?.aspects ?? {});

    if (vertical === 'automotive' && !aspects.Brand?.length) {
      aspects.Brand = ['Unbranded'];
      warnings.push(
        'Brand/Hersteller is missing — using "Unbranded" as fallback. Set the brand on the catalog product for better search ranking.',
      );
    }

    const imageUrls = applyImageOrderOverride(
      snapshot.imageUrls,

      ov?.imageOrderOverride,
    );

    if (!imageUrls.length) {
      blockingErrors.push(
        'At least one valid image URL (http/https) is required — add images to the catalog listing or linked image assets',
      );
    }

    const listingRecordId =
      snapshot.listingRecordId ??
      params.listingRecordId ??
      snapshot.catalogProductId;

    let compatibility: EbayCompatibilityPayload | undefined;
    if (vertical === 'automotive') {
      const fitmentOverride = ov?.fitmentOverride;
      const fitmentSource =
        Array.isArray(fitmentOverride) && fitmentOverride.length > 0
          ? (fitmentOverride as Record<string, unknown>[])
          : selectPublishFitmentSource(
              resolved.catalogProduct?.fitmentData,
              resolved.catalogProduct?.fitmentRows,
              { requireValidated: true },
            );
      compatibility = fitmentDataToCompatibilityPayload(fitmentSource);
    }

    if (compatibility) {
      let supportsMotorsFitment = true;
      try {
        supportsMotorsFitment = this.marketplaceConfig.require(
          params.marketplaceId,
        ).supportsMotorsFitment;
      } catch {
        supportsMotorsFitment = false;
      }

      if (!supportsMotorsFitment) {
        warnings.push(
          'Marketplace does not support Motors fitment — compatibility omitted from publish',
        );
        compatibility = undefined;
      } else {
        warnings.push(
          `Including ${compatibility.compatibleProducts.length} eBay MVL fitment row(s) in publish payload`,
        );
      }
    }

    const publishRequest: PublishRequest = {
      listingId: listingRecordId,

      vertical,

      storeIds: [params.storeId],

      sku,

      title,

      description,

      categoryId,

      condition,

      conditionDescription:
        vertical === 'automotive'
          ? ov?.conditionNoteOverride?.trim() ||
            snapshot.conditionLabel?.trim() ||
            (isUsedEbayCondition(condition)
              ? snapshot.partType?.trim() || title
              : undefined)
          : projection?.conditionDescription ||
            snapshot.conditionLabel?.trim() ||
            undefined,
      listingDuration: 'GTC',

      price: offerPrice,

      currency,

      quantity,

      imageUrls,

      aspects,

      compatibility,

      fulfillmentPolicyId,

      paymentPolicyId,

      returnPolicyId,

      requestedFulfillmentPolicyName: explicitFulfillmentPolicy
        ? policyRows.find(
            (row) =>
              row.policyType === 'fulfillment' &&
              row.ebayPolicyId === fulfillmentPolicyId,
          )?.name
        : requestedFulfillmentPolicyName,

      requestedReturnPolicyName: explicitReturnPolicy
        ? policyRows.find(
            (row) =>
              row.policyType === 'return' &&
              row.ebayPolicyId === returnPolicyId,
          )?.name
        : requestedReturnPolicyName,

      requestedPaymentPolicyName: explicitPaymentPolicy
        ? policyRows.find(
            (row) =>
              row.policyType === 'payment' &&
              row.ebayPolicyId === paymentPolicyId,
          )?.name
        : requestedPaymentPolicyName,

      merchantLocationKey,
    };

    const policyNameById = (
      policyType: EbayBusinessPolicy['policyType'],
      id: string | undefined,
    ): string | null =>
      (id &&
        policyRows.find(
          (row) => row.policyType === policyType && row.ebayPolicyId === id,
        )?.name) ||
      null;

    return {
      publishRequest,
      warnings,
      blockingErrors,
      policyNames: {
        shipping: policyNameById('fulfillment', fulfillmentPolicyId),
        return: policyNameById('return', returnPolicyId),
        payment: policyNameById('payment', paymentPolicyId),
      },
    };
  }

  private emptyResult(
    blockingErrors: string[],

    warnings: string[],

    params: { listingRecordId: string; storeId: string },
  ): ListingBuilderResult {
    return {
      blockingErrors,

      warnings,

      publishRequest: {
        listingId: params.listingRecordId,

        storeIds: [params.storeId],

        sku: 'missing',

        title: 'missing',

        description: 'missing',

        categoryId: '',

        condition: 'USED_GOOD',

        price: 0,

        quantity: 0,

        imageUrls: [],

        aspects: {},
      },
    };
  }
}
