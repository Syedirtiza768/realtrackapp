import {
  Injectable,
  Logger,
  BadGatewayException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { updateOffersVerified } from './ebay-offer-quantity.util.js';
import type { ProductVertical } from '../../verticals/vertical.types.js';
import { isDedicatedFashionStore } from '../../verticals/vertical.config.js';
import { ConfigService } from '@nestjs/config';
import {
  resolvePreferredMerchantLocationKey,
  resolveTradingItemLocation,
} from './ebay-inventory-location.util.js';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { Store } from '../entities/store.entity.js';
import { ListingRecord } from '../../listings/listing-record.entity.js';
import { CatalogProduct } from '../../catalog-import/entities/catalog-product.entity.js';
import { pimPublishBlock } from '../../catalog-import/pim/pim-publish.js';
import { EbayCategory } from '../../listings/entities/ebay-category.entity.js';
import { EbayInventoryApiService } from './ebay-inventory-api.service.js';
import { EbayMediaApiService } from './ebay-media-api.service.js';
import { EbayPublishedCopyService } from './ebay-published-copy.service.js';
import { StoreDesignsService } from './store-designs.service.js';
import { listingKey, StorePhotosService } from './store-photos.service.js';
import { EbayCompatibilityReconciliationService } from './ebay-compatibility-reconciliation.service.js';
import { EbayTaxonomyApiService } from './ebay-taxonomy-api.service.js';
import { EbayTaxonomyCacheService } from './ebay-taxonomy-cache.service.js';
import { EbayAuthService } from './ebay-auth.service.js';
import { EbayTradingApiService } from './ebay-trading-api.service.js';
import { capEbayPublishQuantity } from './ebay-publish-quantity.util.js';
import {
  EbaySellAccountApiService,
  type EbayPolicyListItem,
} from '../../integrations/ebay/services/ebay-sell-account-api.service.js';
import { EbayPaReturnPolicyService } from '../../integrations/ebay/services/ebay-pa-return-policy.service.js';
import {
  resolveMarketplaceId,
  toEbayInventoryApiMarketplaceId,
} from './ebay-marketplace-headers.util.js';
import type {
  EbayInventoryItem,
  EbayOffer,
  EbayConditionEnum,
  EbayCompatibilityPayload,
  EbayPublishResponse,
  EbayCategoryNode,
} from './ebay-api.types.js';
import { ConnectedEbayAccount } from '../../integrations/ebay/entities/connected-ebay-account.entity.js';
import { EbayAccountMarketplace } from '../../integrations/ebay/entities/ebay-account-marketplace.entity.js';
import type { ListingBuilderResult } from '../../integrations/ebay/services/listing-builder.service.js';
import { EbayListingChannel } from '../../integrations/ebay/entities/ebay-listing-channel.entity.js';
import { SellerpunditListingAdapter } from '../../integrations/sellerpundit/sellerpundit-listing.adapter.js';
import { SellerpunditPolicySyncService } from '../../integrations/sellerpundit/sellerpundit-policy-sync.service.js';
import {
  parseSellerpunditPublishFallbackMode,
  shouldAttemptSellerpunditBulkCreate,
  shouldFallbackFromSellerpunditBulkCreate,
} from '../../integrations/sellerpundit/sellerpundit-publish.util.js';
import {
  buildEbayListingDescription,
  sanitizePublishListingText,
} from './ebay-listing-text.util.js';
import {
  EBAY_MAX_LISTING_IMAGES,
  sanitizeEbayImageUrls,
} from './ebay-listing-images.util.js';
import { mapToEbayConditionEnum } from './ebay-listing-condition.util.js';
import {
  extractEbayErrorParameter,
  formatEbayApiError,
  isEbayInvalidAccessTokenError,
  isEbayInvalidCategoryError,
  isEbayInvalidCompatibilitiesError,
  isEbayInvalidItemConditionError,
  isEbayAvailabilityMissingTransientError,
  isEbayOfferAlreadyExistsError,
  isEbayOfferUnavailableError,
  isEbayPartsAccessoriesReturnPolicyError,
  isEbayRecoverableBusinessPolicyError,
  isEbaySellingLimitError,
  isEbayTitleMissingTransientError,
} from './ebay-api-error.util.js';
import {
  EbayBusinessPolicy,
  type EbayPolicyType,
} from '../../integrations/ebay/entities/ebay-business-policy.entity.js';
import {
  coalesceValidPolicyId,
  hasValidDefaultPolicyIds,
  listingRequiresPartsAccessoriesReturnPolicy,
  partsAccessoriesReturnPolicyGuidance,
  pickPolicyIdForMarketplace,
  pickReturnPolicyIdForListing,
  readPolicyGeoSite,
} from '../../integrations/ebay/services/ebay-business-policy.util.js';
import { SellerpunditTokenSyncService } from '../../integrations/sellerpundit/sellerpundit-token-sync.service.js';
import { SellerpunditMarketplaceRegistry } from '../../integrations/sellerpundit/sellerpundit-marketplace.registry.js';
import { EbayMarketplaceConfigService } from '../../integrations/ebay/services/ebay-marketplace-config.service.js';
import {
  buildListingAspects,
  isUsedEbayCondition,
  localizeAspectsForMarketplace,
} from './ebay-listing-aspects.util.js';
import {
  compatibilityHasOptionalFields,
  fitmentDataToCompatibilityPayload,
  getFitmentValidationStatus,
  isSameMakeVariant,
  isTemplatedCompatibilityHeld,
  parseFitmentEntry,
  selectPublishFitmentSource,
  toCoreCompatibilityPayload,
} from '../../fitment/fitment-mvl.util.js';
import { EbayMvlService } from '../../fitment/ebay-mvl.service.js';
import {
  EBAY_AU_CATEGORY_TREE_ID,
  translateToAuFitment,
} from './au-fitment-translator.js';
import {
  FITMENT_GAP_TEXT,
  resolveListingFitment,
  type FitmentGap,
  type ListingFitment,
} from '../../fitment/listing-fitment.js';
import { conflictSafeSkuFor } from './ebay-sku.util.js';

/** Filter out S3 temp-path URLs that may have been cleaned up. */
function filterTempS3Urls(urls: string[]): string[] {
  const tempPattern = /\/temp\//;
  const durable = urls.filter((u) => !tempPattern.test(u));
  return durable.length > 0 ? durable : urls;
}

function normalizePublishedDescription(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isEndedTradingRevisionFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ReviseFixedPriceItem failed \(291\)/i.test(message);
}

/**
 * The shared New-condition photos F1, F2, F3 are auto-parts promo cards
 * ("Quality Car Parts & Accessories"). They belong only on automotive
 * listings. Fashion and Business & Industrial galleries are published as the
 * seller supplied them; before 2026-11-24 every NEW listing got the cards,
 * including PrimeWardrobe USA fashion listings.
 *
 * The vertical comes from the request, else from the catalog product (the
 * direct publish endpoint does not set one); a request with neither is a
 * legacy automotive publish. A store whose only enabled vertical is fashion
 * never gets the cards, whatever the request says.
 */
export function shouldAppendNewConditionImages(
  req: Pick<PublishRequest, 'condition' | 'vertical'>,
  store?: { verticalConfig?: Record<string, unknown> | null } | null,
  catalogVertical?: string | null,
): boolean {
  if (req.condition !== 'NEW') return false;
  const vertical = req.vertical ?? catalogVertical ?? 'automotive';
  if (vertical !== 'automotive') return false;
  return !isDedicatedFashionStore(store?.verticalConfig);
}

function appendImageUrlsAtEnd(
  imageUrls: string[],
  trailingImageUrls: string[],
  maxImages = EBAY_MAX_LISTING_IMAGES,
): string[] {
  const trailing: string[] = [];
  const trailingKeys = new Set<string>();
  for (const raw of trailingImageUrls) {
    const url = raw.trim();
    const key = url.toLowerCase();
    if (!url || trailingKeys.has(key)) continue;
    trailingKeys.add(key);
    trailing.push(url);
  }

  const required = trailing.slice(-maxImages);
  const seen = new Set(required.map((url) => url.toLowerCase()));
  const retained: string[] = [];
  const retainedLimit = Math.max(0, maxImages - required.length);
  for (const raw of imageUrls) {
    const url = raw.trim();
    const key = url.toLowerCase();
    if (!url || seen.has(key)) continue;
    seen.add(key);
    if (retained.length >= retainedLimit) continue;
    retained.push(url);
  }
  return [...retained, ...required];
}

/**
 * Publishing request payload from the frontend / caller.
 */
export interface PublishRequest {
  /** Internal listing/product ID */
  listingId: string;
  /** Resolved product vertical; omitted legacy requests resolve to automotive. */
  vertical?: ProductVertical;
  /** Target store(s) to publish to */
  storeIds: string[];
  /** SKU — must be unique per store */
  sku: string;
  /** Title for the eBay listing */
  title: string;
  /** HTML description */
  description: string;
  /**
   * Internal: the store's designed listing page, set per store at publish. It
   * goes on the listing; `description` stays the plain product text, which
   * eBay's inventory item limits to 4,000 characters.
   */
  listingHtml?: string;
  /** eBay category ID (from Taxonomy API) */
  categoryId: string;
  /** Condition: NEW, USED_EXCELLENT, USED_GOOD, etc. */
  condition: EbayConditionEnum;
  /** Condition description (required for used items) */
  conditionDescription?: string;
  /** Price in the store's currency */
  price: number;
  /** Currency (default USD) */
  currency?: string;
  /** Available quantity */
  quantity: number;
  /** Image URLs (first = primary) */
  imageUrls: string[];
  /** Item specifics (key-value pairs) */
  aspects: Record<string, string[]>;
  /** Vehicle compatibility data (fitment) */
  compatibility?: EbayCompatibilityPayload;
  /**
   * Publish even when a part that eBay takes compatibility for has none.
   * Without this such a new listing is held.
   */
  allowWithoutFitment?: boolean;
  /** Fulfillment policy ID */
  fulfillmentPolicyId?: string;
  /** Payment policy ID */
  paymentPolicyId?: string;
  /** Return policy ID */
  returnPolicyId?: string;
  /** Inventory location key */
  merchantLocationKey?: string;
  /** Format: FIXED_PRICE or AUCTION */
  listingFormat?: 'FIXED_PRICE' | 'AUCTION';
  /** Listing duration (e.g. GTC) */
  listingDuration?: string;
  /** Internal: skip SellerPundit bulk-create (direct eBay Inventory API retry) */
  forceDirectEbay?: boolean;
  /** Name of the user-selected shipping profile (for validation/debugging) */
  requestedFulfillmentPolicyName?: string;
  /** Name of the user-selected return profile (for validation/debugging) */
  requestedReturnPolicyName?: string;
  /** Name of the user-selected payment profile (for validation/debugging) */
  requestedPaymentPolicyName?: string;
}

/**
 * Per-store result from a publish operation.
 */
export interface PublishResult {
  storeId: string;
  storeName: string;
  success: boolean;
  offerId?: string;
  listingId?: string;
  /** Actual eBay Seller SKU; differs from the catalog SKU only on BLAP fallback. */
  effectiveSku?: string;
  error?: string;
  /** Things the seller should know about a listing that did go up. */
  warnings?: string[];
  /** Internal: SellerPundit bulk-create platform defect — triggers direct eBay fallback. */
  platformError?: boolean;
}

export interface CanonicalRecoveryProjection {
  sku: string;
  item: EbayInventoryItem;
  offer: EbayOffer;
  compatibility?: EbayCompatibilityPayload;
}

const FALLBACK_MOTORS_CATEGORY = {
  id: '9886',
  name: 'Other Car & Truck Parts & Accessories',
} as const;

interface LeafCategoryResolution {
  id: string;
  name: string;
  usedFallback: boolean;
}

/**
 * EbayPublishService — Multi-store listing publish orchestrator.
 *
 * Creates standard fixed-price listings with the Trading API so Seller Hub
 * can manage them. Existing offer-backed listings still use their owning
 * Inventory API for in-place revisions.
 *
 * Supports:
 *  - Multi-store: publish the same product to multiple eBay stores
 *  - Per-store SKU uniqueness validation
 *  - Partial success (some stores succeed, others fail)
 *  - Compatibility/fitment data attachment
 */
type AccountPolicyLists = {
  fulfill: EbayPolicyListItem[];
  payment: EbayPolicyListItem[];
  ret: EbayPolicyListItem[];
};

@Injectable()
export class EbayPublishService {
  private readonly logger = new Logger(EbayPublishService.name);
  /** Account API policy lists per `${storeId}:${marketplaceId}` (see loadAccountPolicyLists). */
  private readonly policyListMemo = new Map<
    string,
    { fetchedAt: number; lists: Promise<AccountPolicyLists> }
  >();
  private static readonly POLICY_LIST_TTL_MS = 10 * 60 * 1000;
  private static readonly POLICY_LIST_REJECTED_MAX_AGE_MS = 60 * 1000;
  private readonly compatibilityCategoryCache = new Map<string, boolean>();
  private readonly leafCategoryCache = new Map<
    string,
    LeafCategoryResolution
  >();

  constructor(
    private readonly config: ConfigService,
    private readonly inventoryApi: EbayInventoryApiService,
    private readonly tradingApi: EbayTradingApiService,
    private readonly taxonomyApi: EbayTaxonomyApiService,
    private readonly taxonomyCache: EbayTaxonomyCacheService,
    private readonly auth: EbayAuthService,
    private readonly sellAccount: EbaySellAccountApiService,
    private readonly paReturnPolicy: EbayPaReturnPolicyService,
    private readonly sellerpunditListing: SellerpunditListingAdapter,
    private readonly sellerpunditPolicies: SellerpunditPolicySyncService,
    private readonly sellerpunditTokens: SellerpunditTokenSyncService,
    private readonly sellerpunditRegistry: SellerpunditMarketplaceRegistry,
    private readonly mpConfig: EbayMarketplaceConfigService,
    @Optional() private readonly mvlService: EbayMvlService,
    @InjectRepository(Store)
    private readonly storeRepo: Repository<Store>,
    @InjectRepository(ConnectedEbayAccount)
    private readonly connectedAccountRepo: Repository<ConnectedEbayAccount>,
    @InjectRepository(EbayAccountMarketplace)
    private readonly mpRepo: Repository<EbayAccountMarketplace>,
    @InjectRepository(EbayBusinessPolicy)
    private readonly policyRepo: Repository<EbayBusinessPolicy>,
    @InjectRepository(EbayListingChannel)
    private readonly channelRepo: Repository<EbayListingChannel>,
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(CatalogProduct)
    private readonly catalogRepo: Repository<CatalogProduct>,
    @InjectRepository(EbayCategory)
    private readonly ebayCategoryRepo: Repository<EbayCategory>,
    private readonly ebayMedia: EbayMediaApiService,
    @Optional()
    private readonly compatibilityReconciler?: EbayCompatibilityReconciliationService,
    @Optional()
    private readonly storePhotos?: StorePhotosService,
    @Optional()
    private readonly storeDesigns?: StoreDesignsService,
    @Optional()
    private readonly publishedCopy?: EbayPublishedCopyService,
  ) {}

  /** eBay AU vehicle lists (make / model / variant), cached for a day per process. */
  private readonly auVehicleCache = new Map<
    string,
    { at: number; value: Promise<string[]> }
  >();

  private auVehicleValues(
    categoryId: string,
    property: string,
    filter?: Record<string, string>,
  ): Promise<string[]> {
    const key = `${categoryId}|${property}|${JSON.stringify(filter ?? {})}`;
    const hit = this.auVehicleCache.get(key);
    if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.value;
    const value = this.taxonomyApi
      .getCompatibilityPropertyValues(
        EBAY_AU_CATEGORY_TREE_ID,
        categoryId,
        property,
        filter,
      )
      .then((rows) => rows.map((r) => r.value));
    value.catch(() => this.auVehicleCache.delete(key));
    if (this.auVehicleCache.size > 5000) this.auVehicleCache.clear();
    this.auVehicleCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** eBay AU's version of US fitment rows, for export files. */
  async auFitmentFor(
    compatibility: EbayCompatibilityPayload,
    categoryId: string | null | undefined,
  ): Promise<ListingFitment> {
    const category = categoryId?.trim();
    if (!category) return { gap: 'au_unmatched' };
    try {
      const result = await translateToAuFitment(compatibility, category, {
        makes: (cat) => this.auVehicleValues(cat, 'Make'),
        models: (cat, make) =>
          this.auVehicleValues(cat, 'Model', { Make: make }),
        variants: (cat, make, model, year) =>
          this.auVehicleValues(cat, 'Variant', {
            Make: make,
            Model: model,
            Year: year,
          }),
      });
      this.logger.log(
        `AU fitment: ${result.inputRows} US row(s) → ${result.outputRows} AU variant row(s), ${result.unmatchedRows} unmatched`,
      );
      return result.payload
        ? { payload: result.payload }
        : { gap: 'au_unmatched' };
    } catch (err: unknown) {
      this.logger.warn(
        `AU fitment translation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { gap: 'au_lookup_failed' };
    }
  }

  /**
   * Ensure a category ID is a leaf on the eBay Motors tree.
   * Checks the local ebay_categories cache first, then falls back to the
   * Taxonomy API getCategorySubtree call. If the category is not a leaf,
   * walks children to find the first leaf descendant.
   * Never returns an unverified parent category. If eBay's taxonomy cannot be
   * reached, use the known publishable Motors leaf 9886 so the listing can
   * still be published and the source rows can be repaired.
   */
  private async ensureLeafCategoryId(
    categoryId: string,
    sku?: string,
  ): Promise<LeafCategoryResolution> {
    const normalizedCategoryId = categoryId?.trim() ?? '';
    if (!/^\d{1,10}$/.test(normalizedCategoryId)) {
      const fallback = {
        id: FALLBACK_MOTORS_CATEGORY.id,
        name: FALLBACK_MOTORS_CATEGORY.name,
        usedFallback: true,
      };
      this.logger.warn(
        `${normalizedCategoryId ? `Invalid` : `Missing`} eBay Motors category ID${normalizedCategoryId ? ` "${normalizedCategoryId}"` : ''}${sku ? ` for SKU ${sku}` : ''}; using fallback leaf ${fallback.id}`,
      );
      return fallback;
    }

    const cached = this.leafCategoryCache.get(normalizedCategoryId);
    if (cached !== undefined) return cached;

    if (normalizedCategoryId === FALLBACK_MOTORS_CATEGORY.id) {
      const fallback = {
        id: FALLBACK_MOTORS_CATEGORY.id,
        name: FALLBACK_MOTORS_CATEGORY.name,
        usedFallback: true,
      };
      this.leafCategoryCache.set(normalizedCategoryId, fallback);
      return fallback;
    }

    // Fast path: check local DB cache
    try {
      const local = await this.ebayCategoryRepo.findOne({
        where: {
          ebayCategoryId: normalizedCategoryId,
          treeId: EbayTaxonomyApiService.EBAY_MOTORS_TREE_ID,
        },
      });
      if (local?.isLeaf) {
        const resolved = {
          id: normalizedCategoryId,
          name: local.categoryName,
          usedFallback: false,
        };
        this.leafCategoryCache.set(normalizedCategoryId, resolved);
        return resolved;
      }
      // Found in local cache but NOT a leaf — try to find a leaf child
      if (local && !local.isLeaf) {
        const leafChild =
          await this.findFirstLeafDescendant(normalizedCategoryId);
        if (leafChild && leafChild.id !== normalizedCategoryId) {
          this.logger.log(
            `Category ${normalizedCategoryId} is not a leaf — resolved to leaf child ${leafChild.id}${sku ? ` for SKU ${sku}` : ''}`,
          );
          this.leafCategoryCache.set(normalizedCategoryId, {
            ...leafChild,
            usedFallback: false,
          });
          return { ...leafChild, usedFallback: false };
        }
      }
    } catch {
      // DB lookup failed — fall through to API
    }

    // Slow path: check via Taxonomy API
    try {
      const subtree = await this.taxonomyApi.getCategorySubtree(
        normalizedCategoryId,
        EbayTaxonomyApiService.EBAY_MOTORS_TREE_ID,
      );
      const node = subtree.categorySubtreeNode;
      if (node?.leafCategoryTreeNode) {
        const resolved = {
          id: node.category.categoryId,
          name: node.category.categoryName,
          usedFallback: false,
        };
        this.leafCategoryCache.set(normalizedCategoryId, resolved);
        return resolved;
      }
      // Not a leaf — walk children
      const leafDescendant = this.walkToFirstLeaf(node);
      if (leafDescendant && leafDescendant.id !== normalizedCategoryId) {
        this.logger.log(
          `Category ${normalizedCategoryId} is not a leaf (API) — resolved to leaf descendant ${leafDescendant.id}${sku ? ` for SKU ${sku}` : ''}`,
        );
        this.leafCategoryCache.set(normalizedCategoryId, {
          ...leafDescendant,
          usedFallback: false,
        });
        return { ...leafDescendant, usedFallback: false };
      }
    } catch (err) {
      this.logger.warn(
        `Could not verify leaf status for category ${normalizedCategoryId}: ${err instanceof Error ? err.message : err}`,
      );
    }

    const fallback = {
      id: FALLBACK_MOTORS_CATEGORY.id,
      name: FALLBACK_MOTORS_CATEGORY.name,
      usedFallback: true,
    };
    this.logger.warn(
      `Category ${normalizedCategoryId} could not be verified as an eBay Motors leaf${sku ? ` for SKU ${sku}` : ''}; using fallback leaf ${fallback.id}`,
    );
    this.leafCategoryCache.set(normalizedCategoryId, fallback);
    return fallback;
  }

  /**
   * Walk a category subtree node tree to find the first leaf category.
   */
  private walkToFirstLeaf(
    node: EbayCategoryNode | undefined,
  ): Omit<LeafCategoryResolution, 'usedFallback'> | undefined {
    if (!node) return undefined;
    if (node.leafCategoryTreeNode && node.category?.categoryId) {
      return {
        id: node.category.categoryId,
        name: node.category.categoryName,
      };
    }
    for (const child of node.childCategoryTreeNodes ?? []) {
      const leaf = this.walkToFirstLeaf(child);
      if (leaf) return leaf;
    }
    return undefined;
  }

  /**
   * Find first leaf descendant from local ebay_categories table.
   */
  private async findFirstLeafDescendant(
    parentCategoryId: string,
  ): Promise<Omit<LeafCategoryResolution, 'usedFallback'> | undefined> {
    // BFS through local category cache
    const visited = new Set<string>();
    const queue = [parentCategoryId];
    let depth = 0;

    while (queue.length > 0 && depth < 10) {
      const currentBatch = queue.splice(0);
      const children = await this.ebayCategoryRepo.find({
        where: {
          parentCategoryId: In(currentBatch),
          treeId: EbayTaxonomyApiService.EBAY_MOTORS_TREE_ID,
        },
      });

      for (const child of children) {
        if (visited.has(child.ebayCategoryId)) continue;
        visited.add(child.ebayCategoryId);
        if (child.isLeaf) {
          return { id: child.ebayCategoryId, name: child.categoryName };
        }
        queue.push(child.ebayCategoryId);
      }
      depth++;
    }
    return undefined;
  }

  /** Resolve images from listing_records / catalog_products when the caller omitted them. */
  private async resolvePublishImages(
    listingId: string,
    provided: string[] | null | undefined,
  ) {
    const initial = sanitizeEbayImageUrls(provided);
    if (initial.imageUrls.length) return initial;

    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    const catalog = await this.resolveCatalogProductForPublish(
      listingId,
      listing?.customLabelSku,
    );
    if (catalog?.imageUrls?.length) {
      const filtered = filterTempS3Urls(catalog.imageUrls);
      const fromCatalog = sanitizeEbayImageUrls(filtered);
      if (fromCatalog.imageUrls.length) return fromCatalog;
    }

    // Legacy Add Part rows may predate catalog image persistence. Keep the
    // single-photo fallback, but never let it win over the canonical full
    // catalog image set above.
    if (listing?.itemPhotoUrl) {
      const filtered = filterTempS3Urls([listing.itemPhotoUrl]);
      const fromListing = sanitizeEbayImageUrls(filtered);
      if (fromListing.imageUrls.length) return fromListing;
    }

    return initial;
  }

  /**
   * Bulk/stub publish payloads (inventory manager, channel queue) send placeholder
   * fields including `condition: 'NEW'`. Do not let that override listing_records.
   */
  private publishRequestLooksLikeStub(req: PublishRequest): boolean {
    return (
      !req.title?.trim() &&
      !req.description?.trim() &&
      !req.categoryId?.trim() &&
      req.price === 0 &&
      req.quantity === 0 &&
      !req.imageUrls?.length &&
      (req.sku === req.listingId || !req.sku?.trim())
    );
  }

  private async resolveCatalogProductForPublish(
    listingId: string,
    sku?: string | null,
  ): Promise<CatalogProduct | null> {
    const byId = await this.catalogRepo.findOne({ where: { id: listingId } });
    if (byId) return byId;
    const normalizedSku = sku?.trim();
    if (!normalizedSku) return null;
    return this.catalogRepo.findOne({ where: { sku: normalizedSku } });
  }

  private async compatibilityFromCatalog(
    catalog: CatalogProduct | null,
  ): Promise<EbayCompatibilityPayload | undefined> {
    return (await this.fitmentForCatalog(catalog)).payload;
  }

  private async fitmentForCatalog(
    catalog: CatalogProduct | null,
  ): Promise<ListingFitment> {
    if (!catalog) return { gap: 'no_fitment' };
    const found = await resolveListingFitment(
      catalog,
      async (rows, categoryId, options) =>
        this.mvlService
          ? this.mvlService.validateFitmentData(rows, categoryId, options)
          : { accepted: [], apiUnavailable: true },
    );
    if (found.gap === 'held_templated') {
      this.logger.warn(
        `Compatibility held for SKU ${catalog.sku}: templated batch fitment is not published`,
      );
    }
    if (found.gap !== 'not_approved') return found;

    // Rows exist but are all needs_review: MVL re-validation can promote the
    // ones whose Make/Model/Year are in the eBay MVL.
    const needsReviewRows = (
      Array.isArray(catalog.fitmentRows) ? catalog.fitmentRows : []
    ).filter(
      (r) =>
        typeof r === 'object' &&
        r !== null &&
        getFitmentValidationStatus(r) === 'needs_review',
    );
    if (needsReviewRows.length === 0) return found;
    const promoted = await this.promoteAndBuildCompatibility(
      catalog,
      needsReviewRows,
    );
    return promoted ? { payload: promoted } : found;
  }

  /**
   * Resolve the exact compatibility payload used by publishing for a catalog
   * product. Repair jobs use this entry point so MVL re-validation and its
   * persistence rules cannot drift from the normal publish path.
   */
  async resolveCatalogCompatibility(
    catalog: CatalogProduct,
  ): Promise<EbayCompatibilityPayload | undefined> {
    return this.compatibilityFromCatalog(catalog);
  }

  /**
   * Build a recovery payload exclusively from the reviewed local listing row.
   * Fresh-SKU recovery must use this source instead of copying the remote item
   * currently attached to a potentially collided SKU.
   */
  async buildCanonicalRecoveryProjection(
    listingRecordId: string,
    storeId: string,
  ): Promise<CanonicalRecoveryProjection> {
    const store = await this.storeRepo.findOneBy({ id: storeId });
    if (!store) throw new BadRequestException(`Store ${storeId} not found`);

    const base = this.stubPublishRequest(listingRecordId, [storeId]);
    const enriched = await this.enrichPublishRequest(base);
    const images = await this.resolvePublishImages(
      listingRecordId,
      enriched.imageUrls,
    );
    if (!images.imageUrls.length) {
      throw new BadRequestException(
        `Canonical recovery source ${listingRecordId} has no valid image URLs.`,
      );
    }

    const account = await this.connectedAccountRepo.findOne({
      where: { primaryStoreId: storeId },
    });
    const request = account
      ? await this.enrichPoliciesFromMarketplace(account, store, {
          ...enriched,
          imageUrls: await this.ebayMedia.hostImages(storeId, images.imageUrls),
        })
      : await this.enrichPoliciesFromStoreOnly(store, {
          ...enriched,
          imageUrls: await this.ebayMedia.hostImages(storeId, images.imageUrls),
        });

    return {
      sku: request.sku,
      item: this.buildInventoryItem(request, store),
      offer: this.buildOffer(request, store),
      compatibility: request.compatibility,
    };
  }

  /**
   * Re-validate needs_review fitment rows against the MVL DB. Rows whose
   * Make/Model/Year are confirmed valid are promoted and used to build
   * eBay compatibility data.  Updated rows are persisted so subsequent
   * publishes skip this step.
   */
  private async promoteAndBuildCompatibility(
    catalog: CatalogProduct,
    needsReviewRows: Record<string, unknown>[],
  ): Promise<EbayCompatibilityPayload | undefined> {
    try {
      // Expand year ranges into individual year rows because
      // validateFitmentData → parseFitmentEntry only handles single Year.
      const expanded: Record<string, unknown>[] = [];
      for (const row of needsReviewRows) {
        const make = row.make ?? row.Make;
        const model = row.model ?? row.Model;
        if (!make || !model) continue;

        const yearStart = row.yearStart ?? row.YearStart;
        const yearEnd = row.yearEnd ?? row.YearEnd;
        const singleYear = row.year ?? row.Year;

        if (singleYear) {
          expanded.push({ ...row, Year: singleYear, year: singleYear });
        } else if (yearStart != null && yearEnd != null) {
          const start = Number(yearStart);
          const end = Number(yearEnd);
          if (Number.isFinite(start) && Number.isFinite(end)) {
            for (let y = start; y <= end; y++) {
              expanded.push({
                ...row,
                Year: String(y),
                year: String(y),
                yearStart: undefined,
                yearEnd: undefined,
              });
            }
          }
        }
      }

      if (expanded.length === 0) return undefined;

      const result = await this.mvlService.validateFitmentData(
        expanded,
        catalog.categoryId ?? '',
        { keepNeedsReview: false },
      );

      if (result.validCount === 0) {
        this.logger.debug(
          `MVL re-validation for SKU ${catalog.sku}: 0/${expanded.length} rows promoted`,
        );
        return undefined;
      }

      // Build compatibility from the promoted valid rows
      const promoted = fitmentDataToCompatibilityPayload(result.accepted);

      // Persist promoted rows back to the original year-range format
      const existingRows = Array.isArray(catalog.fitmentRows)
        ? ([...catalog.fitmentRows] as Record<string, unknown>[])
        : [];
      // Update the MvlStatus on matching original rows
      for (const row of existingRows) {
        const r = row;
        const rMake = r.make ?? r.Make;
        const rModel = r.model ?? r.Model;
        if (!rMake || !rModel) continue;
        // Check if any accepted row matches this original row's make/model
        const matchingAccepted = result.accepted.filter(
          (a) =>
            (a.Make ?? a.make) === rMake && (a.Model ?? a.model) === rModel,
        );
        if (matchingAccepted.length > 0) {
          r.MvlStatus = 'valid';
          r.fitmentValidationStatus = 'valid';
        }
      }

      await this.catalogRepo.update(catalog.id, {
        fitmentRows: existingRows as any,
        fitmentData: result.accepted as any,
        fitmentStatus: 'valid',
      } as any);

      this.logger.log(
        `MVL re-validation for SKU ${catalog.sku}: promoted ${result.validCount}/${expanded.length} year-rows — compatibility data ready`,
      );

      return promoted ?? undefined;
    } catch (err) {
      this.logger.warn(
        `MVL re-validation for SKU ${catalog.sku} failed: ${err instanceof Error ? err.message : err}`,
      );
      return undefined;
    }
  }

  /**
   * Does eBay take vehicle compatibility for this category? Unknown (the
   * lookup failed) counts as no, so an eBay outage cannot stop publishing;
   * the listing still carries a warning.
   */
  private async categoryNeedsFitment(
    categoryId: string | null | undefined,
    marketplaceId: string,
  ): Promise<boolean> {
    const category = categoryId?.trim();
    if (!category) return false;
    const tree =
      marketplaceId === 'EBAY_AU'
        ? EBAY_AU_CATEGORY_TREE_ID
        : EbayMvlService.DEFAULT_TREE_ID;
    const key = `${tree}|${category}`;
    const known = this.compatibilityCategoryCache.get(key);
    if (known !== undefined) return known;
    try {
      const properties = await this.taxonomyApi.getCompatibilityProperties(
        tree,
        category,
      );
      const needs = properties.length > 0;
      this.compatibilityCategoryCache.set(key, needs);
      return needs;
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response
        ?.status;
      // eBay answers 400 for a category without compatibility.
      if (status === 400) this.compatibilityCategoryCache.set(key, false);
      else
        this.logger.warn(
          `Could not check whether category ${category} takes compatibility: ${err instanceof Error ? err.message : String(err)}`,
        );
      return false;
    }
  }

  private compatibilityRowKey(
    row: EbayCompatibilityPayload['compatibleProducts'][number],
  ): string {
    return row.compatibilityProperties
      .map((property) => ({
        name: property.name.trim().toLowerCase(),
        value: property.value.trim().toLowerCase(),
      }))
      .filter((property) => property.name && property.value)
      .sort((a, b) =>
        `${a.name}:${a.value}`.localeCompare(`${b.name}:${b.value}`),
      )
      .map((property) => `${property.name}:${property.value}`)
      .join('|');
  }

  private assertCompatibilityPersisted(
    sku: string,
    expected: EbayCompatibilityPayload,
    actual: EbayCompatibilityPayload,
  ): void {
    const actualRows = new Set(
      (actual.compatibleProducts ?? [])
        .map((row) => this.compatibilityRowKey(row))
        .filter(Boolean),
    );
    const missingRows = expected.compatibleProducts.filter(
      (row) => !actualRows.has(this.compatibilityRowKey(row)),
    );
    const expectedRows = new Set(
      expected.compatibleProducts
        .map((row) => this.compatibilityRowKey(row))
        .filter(Boolean),
    );
    const unexpectedRows = [...actualRows].filter(
      (key) => !expectedRows.has(key),
    );
    if (missingRows.length > 0 || unexpectedRows.length > 0) {
      throw new BadRequestException(
        `eBay compatibility verification failed for SKU ${sku}: ${missingRows.length} expected row(s) missing and ${unexpectedRows.length} stale row(s) present. The offer was not published.`,
      );
    }
    this.logger.log(
      `Verified ${expected.compatibleProducts.length} structured eBay compatibility row(s) for SKU ${sku}`,
    );
  }

  private async syncInventoryCompatibility(
    storeId: string,
    req: PublishRequest,
  ): Promise<void> {
    if (this.compatibilityReconciler) {
      await this.compatibilityReconciler.syncInventory(
        storeId,
        req.sku,
        req.compatibility,
      );
      return;
    }

    // Unit-test fallback for direct construction without Nest's provider.
    if (req.compatibility?.compatibleProducts?.length) {
      await this.inventoryApi.setCompatibility(
        storeId,
        req.sku,
        req.compatibility,
      );
      const persistedCompatibility = await this.inventoryApi.getCompatibility(
        storeId,
        req.sku,
      );
      this.assertCompatibilityPersisted(
        req.sku,
        req.compatibility,
        persistedCompatibility,
      );
      return;
    }

    await this.inventoryApi.deleteCompatibility(storeId, req.sku);
  }

  private async refreshPublishedOfferCompatibility(
    storeId: string,
    offerId: string,
    req: PublishRequest,
  ): Promise<void> {
    if (!this.compatibilityReconciler) return;
    await this.compatibilityReconciler.refreshPublishedOffer(
      storeId,
      offerId,
      req.sku,
      req.compatibility,
    );
  }

  /** Backfill SKU, text, category, condition, and pricing from listing_records when the client sends stubs. */
  private async enrichPublishRequest(
    req: PublishRequest,
  ): Promise<PublishRequest> {
    const listing = await this.listingRepo.findOne({
      where: { id: req.listingId },
    });

    const looksStub = this.publishRequestLooksLikeStub(req);
    const listingCondition = listing?.conditionId?.trim() || undefined;
    // PublishModal and bulk stubs send `condition: 'NEW'` when conditionId was not loaded.
    const clientSentNewPlaceholder =
      req.condition === 'NEW' && !!listingCondition;
    const conditionSource =
      looksStub || clientSentNewPlaceholder
        ? listingCondition
        : (req.condition ?? listingCondition ?? undefined);
    const mappedCondition = mapToEbayConditionEnum(
      typeof conditionSource === 'string' ? conditionSource : undefined,
    );

    if (!listing) {
      const catalog = await this.resolveCatalogProductForPublish(
        req.listingId,
        req.sku,
      );
      const skuLooksLikeListingId =
        !req.sku?.trim() || req.sku === req.listingId;
      const sku = skuLooksLikeListingId
        ? catalog?.sku?.trim() || req.sku
        : req.sku.trim();
      const desc = buildEbayListingDescription({
        description: req.description,
        title: req.title,
        sku,
      });
      return {
        ...req,
        sku,
        condition: mappedCondition,
        description: desc.description,
        quantity: capEbayPublishQuantity(req.quantity),
        compatibility: req.compatibility?.compatibleProducts?.length
          ? req.compatibility
          : await this.compatibilityFromCatalog(catalog),
      };
    }

    const skuLooksLikeListingId =
      !req.sku?.trim() || req.sku === req.listingId || req.sku === listing.id;
    const sku = skuLooksLikeListingId
      ? listing.customLabelSku?.trim() || req.sku
      : req.sku.trim();
    const catalog = await this.resolveCatalogProductForPublish(listing.id, sku);
    const compatibility = req.compatibility?.compatibleProducts?.length
      ? req.compatibility
      : await this.compatibilityFromCatalog(catalog);

    const parsedPrice = parseFloat(listing.startPrice ?? '');
    const parsedQty = parseInt(listing.quantity ?? '', 10);
    const title = req.title?.trim() || listing.title?.trim() || '';
    const desc = buildEbayListingDescription({
      description: req.description?.trim() || listing.description?.trim() || '',
      title,
      brand: listing.cBrand,
      mpn: listing.cManufacturerPartNumber,
      sku,
      partType: listing.cType,
    });

    const aspects = buildListingAspects({
      brand: listing.cBrand || listing.manufacturerName,
      mpn: listing.cManufacturerPartNumber,
      partType: listing.cType,
      upc: listing.pUpc,
      oeOemPartNumber: listing.cOeOemPartNumber,
      existing: req.aspects,
    });

    if (!aspects.Brand?.length) {
      aspects.Brand = ['Unbranded'];
    }

    const conditionDescription =
      req.conditionDescription?.trim() ||
      (isUsedEbayCondition(mappedCondition)
        ? listing.cType?.trim() || title || 'Used item'
        : undefined);

    const listingDuration =
      req.listingDuration?.trim() ||
      (listing.duration?.trim().toUpperCase() === 'GTC' ? 'GTC' : undefined) ||
      'GTC';

    let categoryId = req.categoryId?.trim() || listing.categoryId?.trim() || '';

    // When categoryId is empty, try to resolve from catalog product's categoryName
    // via the eBay Taxonomy API category suggestions. Use the Motors tree (100)
    // to avoid matching non-automotive categories (e.g. "Lawn Mower Parts" or
    // "Gas/Nitro Engines" from the default US tree).
    if (!categoryId && catalog) {
      const categoryName = catalog.categoryName;
      if (categoryName?.trim()) {
        try {
          const suggestions = await this.taxonomyApi.getCategorySuggestions(
            categoryName.trim(),
            EbayTaxonomyApiService.EBAY_MOTORS_TREE_ID,
          );
          // Pick the first suggestion whose ancestor chain includes 6000
          // (Parts & Accessories) — guarantees a valid Motors leaf category.
          const motorsMatch = suggestions.find((s) =>
            s.categoryTreeNodeAncestors?.some((a) => a.categoryId === '6000'),
          );
          const match = motorsMatch ?? suggestions[0];
          if (match?.category?.categoryId) {
            categoryId = match.category.categoryId;
            const underMotors =
              motorsMatch != null ||
              match.categoryTreeNodeAncestors?.some(
                (a) => a.categoryId === '6000',
              );
            this.logger.log(
              `Resolved eBay category for SKU ${sku}: "${categoryName}" → ${categoryId} (${match.category.categoryName}) [Motors=${underMotors}]`,
            );
            if (!underMotors) {
              this.logger.warn(
                `Category ${categoryId} (${match.category.categoryName}) for SKU ${sku} is NOT under Motors tree 6000 — may be invalid for eBay Motors listings`,
              );
            }
            // Persist the resolved category back to the catalog product
            await this.catalogRepo.update(catalog.id, {
              categoryId,
              categoryName: match.category.categoryName ?? categoryName,
            } as any);
          }
        } catch (err) {
          this.logger.warn(
            `Failed to resolve eBay category from "${categoryName}" for SKU ${sku}: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
    }

    const resolvedQuantity =
      !looksStub && Number.isFinite(req.quantity) && req.quantity >= 0
        ? req.quantity
        : Number.isFinite(parsedQty) && parsedQty >= 0
          ? parsedQty
          : Number.isFinite(req.quantity) && req.quantity >= 0
            ? req.quantity
            : 1;

    return {
      ...req,
      sku,
      title,
      description: desc.description,
      categoryId,
      condition: mappedCondition,
      conditionDescription,
      listingDuration,
      aspects,
      compatibility,
      price:
        req.price > 0
          ? req.price
          : Number.isFinite(parsedPrice)
            ? parsedPrice
            : req.price,
      quantity: capEbayPublishQuantity(resolvedQuantity),
      requestedFulfillmentPolicyName:
        req.requestedFulfillmentPolicyName?.trim() ||
        listing.shippingProfileName?.trim() ||
        undefined,
      requestedReturnPolicyName:
        req.requestedReturnPolicyName?.trim() ||
        listing.returnProfileName?.trim() ||
        undefined,
      requestedPaymentPolicyName:
        req.requestedPaymentPolicyName?.trim() ||
        listing.paymentProfileName?.trim() ||
        undefined,
    };
  }

  /** Extract and log policy details for debugging shipping cost discrepancies. */
  private async logPolicyDetails(
    fulfillmentPolicyId: string | undefined,
    storeName: string,
    sku: string,
  ): Promise<void> {
    if (!fulfillmentPolicyId) return;

    try {
      const policy = await this.policyRepo.findOne({
        where: { ebayPolicyId: fulfillmentPolicyId },
      });

      if (!policy) {
        this.logger.warn(
          `Policy ${fulfillmentPolicyId} not found in database for SKU ${sku} on "${storeName}"`,
        );
        return;
      }

      const raw = policy.rawPayload;
      const shippingOptions = raw?.shippingOptions as
        | Array<Record<string, unknown>>
        | undefined;
      let shippingCost: string | undefined;
      let serviceCode: string | undefined;

      if (shippingOptions?.[0]?.shippingServices) {
        const services = shippingOptions[0].shippingServices as Array<
          Record<string, unknown>
        >;
        if (services[0]?.shippingCost) {
          const cost = services[0].shippingCost as {
            value?: string;
            currency?: string;
          };
          shippingCost = cost.value
            ? `${cost.value} ${cost.currency || 'USD'}`
            : undefined;
        }
        serviceCode = services[0]?.shippingServiceCode as string;
      }

      this.logger.log(
        `Policy details for SKU ${sku} on "${storeName}": ` +
          `ID=${fulfillmentPolicyId}, Name="${policy.name}", ` +
          `ShippingCost=${shippingCost || 'N/A'}, Service=${serviceCode || 'N/A'}`,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to log policy details for ${fulfillmentPolicyId}: ${err}`,
      );
    }
  }

  private validateDirectOffer(offer: EbayOffer, store: Store): string | null {
    const policies = offer.listingPolicies ?? {};
    if (!policies.fulfillmentPolicyId?.trim()) {
      return `Missing fulfillment policy for "${store.storeName}". Sync eBay policies in Settings → eBay Integrations.`;
    }
    if (!policies.paymentPolicyId?.trim()) {
      return `Missing payment policy for "${store.storeName}". Sync eBay policies in Settings → eBay Integrations.`;
    }
    if (!policies.returnPolicyId?.trim()) {
      return `Missing return policy for "${store.storeName}". Sync eBay policies in Settings → eBay Integrations.`;
    }
    if (!offer.categoryId?.trim()) {
      return 'eBay category is required before publishing.';
    }
    if (!offer.merchantLocationKey?.trim()) {
      return `Missing inventory location for "${store.storeName}". Sync policies from eBay or map a merchant location key.`;
    }
    return null;
  }

  private shouldUseTradingApi(
    req: PublishRequest,
    existingChannel?: { listingId?: string | null; offerId?: string | null } | null,
  ): boolean {
    // Fashion publishes use the Inventory API, so each listing is an offer.
    // A fashion listing that exists only as a Trading listing keeps that
    // identity and is revised through Trading, never published a second time.
    if (req.vertical === 'fashion') {
      return Boolean(existingChannel?.listingId) && !existingChannel?.offerId;
    }
    // Every other new single-item listing created by this publisher uses the
    // Trading API so Seller Hub can edit it. EBAY_LISTING_API_MODE is retired
    // (2026-10-06). Existing Inventory API offers are routed through their
    // owning API before this check; maintenance and variation-family flows
    // keep their dedicated Inventory API handling.
    return true;
  }

  /**
   * Publish a listing to one or more eBay stores.
   * Returns per-store success/failure results.
   */
  async publish(req: PublishRequest): Promise<PublishResult[]> {
    if (!req.storeIds.length) {
      throw new BadRequestException('At least one storeId is required');
    }

    const enriched = await this.enrichPublishRequest(req);
    const listing = await this.listingRepo.findOne({
      where: { id: enriched.listingId },
    });
    const listingOem =
      listing?.cOeOemPartNumber ?? listing?.cManufacturerPartNumber ?? '';

    // Fitment-derived make/year range. catalog_products.fitmentData resolves
    // make against the canonical fitment_makes table during enrichment,
    // correcting spelling issues that survive uncorrected in the raw
    // listing_records column (observed live on eBay: "Bently"/"Lincon"
    // instead of "Bentley"/"Lincoln", with no year at all since this path
    // never derived one). This mirrors the same fix already applied to
    // ListingBuilderService.build() — that fixed the bulk multi-store queue
    // path (EbayListingPublishProcessor), but this single/catalog-page
    // publish path (EbayPublishController -> publish()) builds its title
    // independently via sanitizePublishListingText and was missing it.
    const catalogForText = await this.resolveCatalogProductForPublish(
      enriched.listingId,
      enriched.sku,
    );
    const pimBlock = pimPublishBlock(catalogForText, enriched.condition);
    if (pimBlock) throw new BadRequestException(pimBlock);
    const parsedFitmentRows = (catalogForText?.fitmentData ?? [])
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

    // Fitment data commonly includes legitimate cross-brand platform-sharing
    // applications (a Nissan part's compatible-vehicle rows can list
    // Infiniti; a Lincoln part on a Ford platform can list Ford) — those are
    // a DIFFERENT manufacturer than the part itself, not a typo, and must
    // not override the raw brand. Only prefer fitmentMake when it's a
    // typo/formatting variant of the same make (isSameMakeVariant), or as a
    // fallback when the raw brand is missing entirely.
    const rawMake = (listing?.cBrand ?? listing?.extractedMake ?? '').trim();
    const resolvedMake =
      (rawMake && fitmentMake && isSameMakeVariant(rawMake, fitmentMake)
        ? fitmentMake
        : rawMake) ||
      fitmentMake ||
      null;

    const sanitized = sanitizePublishListingText({
      title: enriched.title,
      description: enriched.description,
      sku: enriched.sku,
      brand: listing?.cBrand,
      mpn: listing?.cManufacturerPartNumber,
      partType: listing?.cType,
      yearRange: fitmentYearRange,
      make: resolvedMake,
      model: (listing?.extractedModel ?? '').trim() || null,
      position: (listing?.cPlacement ?? '').trim() || null,
      partName: (listing?.cType ?? '').trim() || null,
      oemPartNumber: listingOem.trim() || null,
    });
    if (sanitized.warnings.length) {
      this.logger.debug(
        `Publish text warnings for "${enriched.sku}": ${sanitized.warnings.join('; ')}`,
      );
    }
    const images = await this.resolvePublishImages(
      enriched.listingId,
      enriched.imageUrls,
    );
    if (!images.imageUrls.length) {
      throw new BadRequestException(
        'At least one valid image URL (http/https) is required to publish',
      );
    }
    const normalizedReq: PublishRequest = {
      ...enriched,
      title: sanitized.title,
      description: sanitized.description,
      imageUrls: images.imageUrls,
    };

    const results: PublishResult[] = [];

    // Process stores in parallel (eBay rate limits are per-app, so serial may be safer at scale)
    for (const storeId of req.storeIds) {
      const sent: {
        save?: (result: PublishResult) => Promise<void>;
        fitmentWarning?: string;
      } = {};
      const result = await this.publishToStore(
        storeId,
        normalizedReq,
        catalogForText?.vertical ?? listing?.vertical ?? null,
        sent,
      );
      if (result.success) await sent.save?.(result);
      results.push(
        result.success && sent.fitmentWarning
          ? {
              ...result,
              warnings: [...(result.warnings ?? []), sent.fitmentWarning],
            }
          : result,
      );
    }

    const succeeded = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    this.logger.log(
      `Publish "${req.sku}" complete: ${succeeded} succeeded, ${failed} failed across ${req.storeIds.length} stores`,
    );

    if (succeeded > 0) {
      const firstSuccess = results.find((r) => r.success);
      try {
        await this.listingRepo.update(req.listingId, {
          status: 'published',
          publishedAt: new Date(),
          ...(firstSuccess?.listingId
            ? { ebayListingId: firstSuccess.listingId }
            : {}),
        });
      } catch (writeErr) {
        this.logger.warn(
          `Failed to write publish status for listing ${req.listingId}: ${(writeErr as Error).message}`,
        );
      }

      // Sync profile names from listing_records → catalog_products so the
      // catalog always reflects the profiles used for the most recent publish.
      try {
        const listing = await this.listingRepo.findOne({
          where: { id: req.listingId },
        });
        if (listing?.customLabelSku) {
          const catalog = await this.catalogRepo.findOne({
            where: { sku: listing.customLabelSku },
          });
          if (catalog) {
            let dirty = false;
            if (
              firstSuccess?.listingId &&
              catalog.ebayItemId !== firstSuccess.listingId
            ) {
              catalog.ebayItemId = firstSuccess.listingId;
              dirty = true;
            }
            if (
              listing.shippingProfileName?.trim() &&
              listing.shippingProfileName.trim() !==
                (catalog.shippingProfile ?? '')
            ) {
              catalog.shippingProfile = listing.shippingProfileName.trim();
              dirty = true;
            }
            if (
              listing.returnProfileName?.trim() &&
              listing.returnProfileName.trim() !== (catalog.returnProfile ?? '')
            ) {
              catalog.returnProfile = listing.returnProfileName.trim();
              dirty = true;
            }
            if (
              listing.paymentProfileName?.trim() &&
              listing.paymentProfileName.trim() !==
                (catalog.paymentProfile ?? '')
            ) {
              catalog.paymentProfile = listing.paymentProfileName.trim();
              dirty = true;
            }
            if (dirty) {
              await this.catalogRepo.save(catalog);
            }
          }
        }
      } catch (syncErr) {
        this.logger.warn(
          `Failed to sync profiles to catalog after publish for listing ${req.listingId}: ${(syncErr as Error).message}`,
        );
      }
    }

    return results;
  }

  /**
   * Batch publish listing records using backend enrichment (images, condition, policies).
   * Callers may pass stub fields; `enrichPublishRequest` backfills from `listing_records`.
   */
  async publishByListingIds(
    listingIds: string[],
    storeIds: string[],
    options?: {
      fulfillmentPolicyId?: string;
      paymentPolicyId?: string;
      returnPolicyId?: string;
      shippingProfileName?: string;
      returnProfileName?: string;
      paymentProfileName?: string;
    },
  ): Promise<Array<{ listingId: string; results: PublishResult[] }>> {
    if (!storeIds.length) {
      throw new BadRequestException('At least one storeId is required');
    }

    if (
      options?.shippingProfileName ||
      options?.returnProfileName ||
      options?.paymentProfileName
    ) {
      await this.applyListingProfileNames(listingIds, options);
    }

    const CONCURRENCY = 5;
    const allResults: Array<{ listingId: string; results: PublishResult[] }> =
      [];

    for (let i = 0; i < listingIds.length; i += CONCURRENCY) {
      const chunk = listingIds.slice(i, i + CONCURRENCY);
      const chunkResults = await Promise.allSettled(
        chunk.map((id) =>
          this.publish(this.stubPublishRequest(id, storeIds, options)),
        ),
      );
      for (let j = 0; j < chunk.length; j++) {
        const settled = chunkResults[j];
        allResults.push({
          listingId: chunk[j],
          results:
            settled.status === 'fulfilled'
              ? settled.value
              : storeIds.map((storeId) => ({
                  storeId,
                  storeName: storeId,
                  success: false as const,
                  error:
                    settled.reason instanceof Error
                      ? settled.reason.message
                      : 'Unknown error',
                })),
        });
      }
    }
    return allResults;
  }

  private async applyListingProfileNames(
    listingIds: string[],
    options: {
      shippingProfileName?: string;
      returnProfileName?: string;
      paymentProfileName?: string;
    },
  ): Promise<void> {
    const listings = await this.listingRepo.findBy({ id: In(listingIds) });
    for (const listing of listings) {
      if (options.shippingProfileName) {
        listing.shippingProfileName = options.shippingProfileName;
      }
      if (options.returnProfileName) {
        listing.returnProfileName = options.returnProfileName;
      }
      if (options.paymentProfileName) {
        listing.paymentProfileName = options.paymentProfileName;
      }
    }
    if (listings.length) {
      await this.listingRepo.save(listings);
    }
  }

  /** Minimal publish payload; enrichment fills title, SKU, images, condition, policies. */
  stubPublishRequest(
    listingId: string,
    storeIds: string[],
    options?: {
      fulfillmentPolicyId?: string;
      paymentPolicyId?: string;
      returnPolicyId?: string;
      shippingProfileName?: string;
      returnProfileName?: string;
      paymentProfileName?: string;
    },
  ): PublishRequest {
    return {
      listingId,
      storeIds,
      sku: listingId,
      title: '',
      description: '',
      categoryId: '',
      // Placeholder only — enrichPublishRequest reads listing_records.conditionId.
      condition: 'NEW',
      price: 0,
      quantity: 0,
      imageUrls: [],
      aspects: {},
      fulfillmentPolicyId: options?.fulfillmentPolicyId,
      paymentPolicyId: options?.paymentPolicyId,
      returnPolicyId: options?.returnPolicyId,
      requestedFulfillmentPolicyName: options?.shippingProfileName,
      requestedReturnPolicyName: options?.returnProfileName,
      requestedPaymentPolicyName: options?.paymentProfileName,
    };
  }

  /** Keep the canonical catalog and all SKU-linked source rows in sync. */
  private async persistResolvedCategory(
    req: PublishRequest,
    resolution: LeafCategoryResolution,
  ): Promise<void> {
    try {
      const categoryName = resolution.name || FALLBACK_MOTORS_CATEGORY.name;
      const listing = await this.listingRepo.findOne({
        where: { id: req.listingId },
      });
      const sku = req.sku?.trim() || listing?.customLabelSku?.trim();
      const catalog = await this.resolveCatalogProductForPublish(
        req.listingId,
        sku,
      );

      if (catalog) {
        await this.catalogRepo.update(catalog.id, {
          categoryId: resolution.id,
          categoryName,
          optimizationPayload: {
            ...(catalog.optimizationPayload ?? {}),
            categoryId: resolution.id,
            categoryName,
          },
        } as any);
      }

      if (listing) {
        await this.listingRepo.update(listing.id, {
          categoryId: resolution.id,
          categoryName,
        });
      }

      if (sku) {
        await this.listingRepo.update(
          { customLabelSku: sku },
          { categoryId: resolution.id, categoryName },
        );
      }

      this.logger.warn(
        `Persisted eBay Motors leaf category ${resolution.id} (${categoryName}) for SKU ${sku ?? req.listingId}${resolution.usedFallback ? ' using fallback' : ''}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to persist resolved eBay category ${resolution.id} for ${req.sku || req.listingId}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /**
   * Publish a listing to a single store.
   */
  private async publishToStore(
    storeId: string,
    req: PublishRequest,
    catalogVertical: string | null = null,
    /** Gets the step that puts the listing into Omni's copy of eBay. */
    sent: {
      save?: (result: PublishResult) => Promise<void>;
      /** Why the listing goes up without compatibility. */
      fitmentWarning?: string;
    } = {},
  ): Promise<PublishResult> {
    const store = await this.storeRepo.findOneBy({ id: storeId });
    if (!store) {
      return {
        storeId,
        storeName: 'Unknown',
        success: false,
        error: `Store ${storeId} not found`,
      };
    }

    const account = await this.connectedAccountRepo.findOne({
      where: { primaryStoreId: storeId },
    });

    const marketplaceId = account
      ? this.resolvePublishMarketplaceId(account, store)
      : resolveMarketplaceId(store);

    let hostedImageUrls: string[];
    // The store's own photo design and closing photos, if it has any.
    let beforeDesign: string[] | null = null;
    try {
      const sourceImages = req.imageUrls;
      const styled = await this.storePhotos?.forPublish(
        storeId,
        req.sku,
        sourceImages,
      );
      const hostedListingImages = await this.ebayMedia.hostImages(
        storeId,
        styled?.photos ?? sourceImages,
      );
      const appendNewConditionImages = shouldAppendNewConditionImages(
        req,
        store,
        catalogVertical,
      );
      if (appendNewConditionImages) {
        const requiredSourceImages =
          await this.ebayMedia.getNewConditionImageUrls();
        const hostedRequiredImages = await this.ebayMedia.hostImages(
          storeId,
          requiredSourceImages,
        );
        if (hostedRequiredImages.length !== requiredSourceImages.length) {
          throw new Error(
            `Could not host all ${requiredSourceImages.length} required New-condition images; listing was not published`,
          );
        }
        const distinctBaseImages = hostedListingImages.filter(
          (url) =>
            !hostedRequiredImages.some(
              (requiredUrl) => requiredUrl.toLowerCase() === url.toLowerCase(),
            ),
        );
        if (
          distinctBaseImages.length >
          EBAY_MAX_LISTING_IMAGES - hostedRequiredImages.length
        ) {
          this.logger.warn(
            `New-condition listing ${req.sku} exceeds eBay's ${EBAY_MAX_LISTING_IMAGES}-image limit; trimming earlier gallery images to append F1, F2, and F3`,
          );
        }
        hostedImageUrls = appendImageUrlsAtEnd(
          hostedListingImages,
          hostedRequiredImages,
        );
      } else {
        // A gallery copied from a listing that already carried the cards
        // (or an old backfilled image field) must not send them again.
        hostedImageUrls =
          await this.ebayMedia.removeNewConditionImages(hostedListingImages);
        if (hostedImageUrls.length < hostedListingImages.length) {
          this.logger.warn(
            `Removed ${hostedListingImages.length - hostedImageUrls.length} New-condition card image(s) from ${req.sku} on "${store.storeName}"`,
          );
        }
        if (!hostedImageUrls.length) {
          throw new Error(
            'Listing has no photos other than the shared New-condition cards; add product photos before publishing',
          );
        }
      }
      if (styled) {
        const cards = hostedImageUrls.filter(
          (url) => !hostedListingImages.includes(url),
        );
        beforeDesign = [...sourceImages, ...cards];
        if (styled.closing.length)
          hostedImageUrls = appendImageUrlsAtEnd(
            hostedImageUrls,
            await this.ebayMedia.hostImages(storeId, styled.closing),
          );
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `eBay image hosting failed for "${store.storeName}" / SKU ${req.sku}: ${message}`,
      );
      return {
        storeId,
        storeName: store.storeName,
        success: false,
        error: message,
      };
    }
    req = { ...req, imageUrls: hostedImageUrls };
    if (beforeDesign)
      await this.storePhotos?.saveOriginals(
        storeId,
        listingKey(req.sku),
        beforeDesign,
      );

    // Before the vehicles are dropped or translated for the site below.
    const listingHtml = await this.storeDesigns?.forPublish(
      store,
      marketplaceId,
      req,
    );
    req = { ...req, listingHtml: listingHtml ?? undefined };

    const marketplace = this.mpConfig.require(marketplaceId);
    let fitmentGap: FitmentGap | undefined;
    if (!marketplace.supportsMotorsFitment) {
      fitmentGap = 'marketplace_unsupported';
    }
    if (
      !marketplace.supportsMotorsFitment &&
      req.compatibility?.compatibleProducts?.length
    ) {
      // enrichPublishRequest runs once before the multi-store loop and may
      // reconstruct compatibility from the catalog. Apply the marketplace
      // capability gate at the final per-store boundary as well, otherwise a
      // DE/GB target can receive US Motors fitment rows and eBay rejects the
      // offer with "all compatibilities are invalid".
      this.logger.debug(
        `Omitting structured Motors fitment for ${marketplaceId} on "${store.storeName}"`,
      );
      req = { ...req, compatibility: undefined };
    }
    if (
      marketplaceId === 'EBAY_AU' &&
      req.compatibility?.compatibleProducts?.length
    ) {
      // eBay AU needs a Variant on every fitment row (2026-12-20).
      const au = await this.auFitmentFor(req.compatibility, req.categoryId);
      req = { ...req, compatibility: au.payload };
      fitmentGap = au.gap;
    }
    if (marketplaceId === 'EBAY_MOTORS_US') {
      const currentCategoryId = req.categoryId?.trim() ?? '';
      const resolved = await this.ensureLeafCategoryId(
        currentCategoryId,
        req.sku,
      );
      if (resolved.id !== currentCategoryId) {
        await this.persistResolvedCategory(req, resolved);
      }
      if (req.categoryId !== resolved.id) {
        req = { ...req, categoryId: resolved.id };
      }
    }

    // The photos and category are final here.
    const final = req;
    sent.save = async (result) => {
      if (!account || !result.listingId) return;
      await this.publishedCopy?.record(store, account, {
        item: result.listingId,
        offerId: result.offerId,
        sku: result.effectiveSku ?? final.sku,
        sourceId: final.listingId,
        title: final.title,
        categoryId: final.categoryId,
        price: final.price,
        currency: final.currency ?? marketplace.currency,
        quantity: final.quantity,
        imageUrls: final.imageUrls,
        itemSpecifics: final.aspects,
      });
    };

    const existingChannel = account
      ? await this.channelRepo.findOne({
          where: {
            ebayAccountId: account.id,
            marketplaceId,
            internalSku: req.sku,
          },
          order: { updatedAt: 'DESC' },
        })
      : null;

    // A part without compatibility: hold a new listing, warn on an update.
    const automotive =
      (req.vertical ?? catalogVertical ?? 'automotive') === 'automotive';
    if (automotive && !req.compatibility?.compatibleProducts?.length) {
      const reason =
        FITMENT_GAP_TEXT[
          fitmentGap ??
            (
              await this.fitmentForCatalog(
                await this.resolveCatalogProductForPublish(
                  req.listingId,
                  req.sku,
                ),
              )
            ).gap ??
            'no_fitment'
        ];
      if (
        marketplace.supportsMotorsFitment &&
        !existingChannel?.listingId &&
        !req.allowWithoutFitment &&
        (await this.categoryNeedsFitment(req.categoryId, marketplaceId))
      ) {
        return {
          storeId,
          storeName: store.storeName,
          success: false,
          error: `Held: category ${req.categoryId} takes vehicle compatibility and ${reason}. Add the fitment, or choose to publish without it.`,
        };
      }
      sent.fitmentWarning = `Published without vehicle compatibility: ${reason}.`;
      this.logger.warn(`SKU ${req.sku}: ${sent.fitmentWarning}`);
    }

    // Inventory API offers cannot be revised through Trading API. Preserve
    // their offer identity and use updateOffer for live listings, or publish
    // the same offer again when eBay reports that it is unpublished.
    if (existingChannel?.offerId && existingChannel.ebayInventorySku) {
      const inventoryReq = account
        ? await this.enrichPoliciesFromMarketplace(account, store, req)
        : await this.enrichPoliciesFromStoreOnly(store, req);
      return this.reviseExistingInventoryListing(
        store,
        storeId,
        inventoryReq,
        account,
        existingChannel,
      );
    }

    // New standard listings use Trading API so they remain editable in Seller
    // Hub, except Fashion (see shouldUseTradingApi). Existing offer-backed
    // channels returned through the branch above are revised by the Inventory
    // API that created them.
    if (this.shouldUseTradingApi(req, existingChannel)) {
      this.logger.log(`Using eBay Trading API for SKU ${req.sku}`);
      const tradingReq = account
        ? await this.enrichPoliciesFromMarketplace(account, store, req)
        : await this.enrichPoliciesFromStoreOnly(store, req);
      if (existingChannel?.listingId) {
        return this.reviseExistingTradingListing(
          store,
          storeId,
          tradingReq,
          account,
          marketplaceId,
          existingChannel,
        );
      }
      return this.publishViaTradingApi(store, storeId, tradingReq, account);
    }

    // eBay inventory SKUs are account-scoped. Before either the SellerPundit
    // or direct path writes an item, prove that an existing remote item is
    // owned by this local channel. If eBay has an unrelated item under the
    // same SKU, fail closed instead of overwriting it or deriving a fresh SKU
    // from the unrelated remote payload.
    try {
      await this.assertRemoteSkuOwnership(storeId, store, req, account);
    } catch (collisionErr: unknown) {
      const canonicalSku = req.sku;
      const alternateSku = conflictSafeSkuFor(canonicalSku);
      if (!alternateSku) {
        return this.formatDirectPublishFailure(
          store,
          storeId,
          req,
          collisionErr,
          account,
        );
      }

      const alternateReq = { ...req, sku: alternateSku };
      try {
        await this.assertRemoteSkuOwnership(
          storeId,
          store,
          alternateReq,
          account,
        );
        req = alternateReq;
        this.logger.warn(
          `Canonical eBay SKU ${canonicalSku} is occupied; ` +
            `using deterministic conflict-safe SKU ${req.sku}.`,
        );
      } catch (alternateErr: unknown) {
        return this.formatDirectPublishFailure(
          store,
          storeId,
          alternateReq,
          alternateErr,
          account,
        );
      }
    }

    const fallbackMode = parseSellerpunditPublishFallbackMode(
      this.config.get<string>('SELLERPUNDIT_PUBLISH_FALLBACK'),
    );

    if (
      account?.connectionSource === 'sellerpundit' &&
      !req.compatibility?.compatibleProducts?.length &&
      shouldAttemptSellerpunditBulkCreate(fallbackMode, req.forceDirectEbay)
    ) {
      const spResult = await this.publishViaSellerpundit(store, account, req);
      if (spResult.success) {
        try {
          await this.syncInventoryCompatibility(storeId, req);
           if (spResult.offerId) {
             await this.refreshPublishedOfferCompatibility(
               storeId,
               spResult.offerId,
               req,
             );
          }
          if (!spResult.offerId || !spResult.listingId) {
            throw new BadRequestException(
              `SellerPundit returned an incomplete eBay publish result for SKU ${req.sku}; ` +
                'the listing cannot be accepted without both offer and listing IDs.',
            );
          }
          const verifiedRequest = await this.enrichPoliciesFromMarketplace(
            account,
            store,
            req,
          );
          await this.verifyPublishedProjection(
            storeId,
            spResult.offerId,
            spResult.listingId,
            verifiedRequest,
            store,
          );
        } catch (err: unknown) {
          if (spResult.offerId) {
            await this.inventoryApi
              .withdrawOffer(storeId, spResult.offerId)
              .catch((withdrawErr) =>
                this.logger.error(
                  `Could not withdraw SellerPundit offer ${spResult.offerId} after compatibility verification failed`,
                  withdrawErr,
                ),
              );
          }
          return this.formatDirectPublishFailure(
            store,
            storeId,
            req,
            err,
            account,
          );
        }
        return { ...spResult, effectiveSku: req.sku };
      }
      if (shouldFallbackFromSellerpunditBulkCreate(fallbackMode, spResult)) {
        this.logger.warn(
          `SellerPundit bulk-create unavailable for "${store.storeName}"` +
            (spResult.error ? ` (${spResult.error})` : '') +
            ' — falling back to direct eBay Inventory API',
        );
        const enriched = await this.enrichPoliciesFromMarketplace(
          account,
          store,
          req,
        );
        const directResult = await this.publishViaDirectEbay(
          store,
          storeId,
          {
            ...enriched,
            forceDirectEbay: true,
          },
          account,
        );
        return directResult.success
          ? { ...directResult, effectiveSku: req.sku }
          : directResult;
      }
      return spResult;
    }

    const directReq = account
      ? await this.enrichPoliciesFromMarketplace(account, store, req)
      : await this.enrichPoliciesFromStoreOnly(store, req);
    const directResult = await this.publishViaDirectEbay(
      store,
      storeId,
      directReq,
      account,
    );
    return directResult.success
      ? { ...directResult, effectiveSku: req.sku }
      : directResult;
  }

  private tradingConditionId(condition: EbayConditionEnum): number {
    switch (mapToEbayConditionEnum(condition)) {
      case 'NEW':
        return 1000;
      case 'NEW_OTHER':
        return 1500;
      case 'FOR_PARTS_OR_NOT_WORKING':
        return 7000;
      case 'MANUFACTURER_REFURBISHED':
      case 'CERTIFIED_REFURBISHED':
      case 'EXCELLENT_REFURBISHED':
      case 'VERY_GOOD_REFURBISHED':
      case 'GOOD_REFURBISHED':
      case 'SELLER_REFURBISHED':
        return 2000;
      default:
        return 3000;
    }
  }

  private async reviseExistingInventoryListing(
    store: Store,
    storeId: string,
    req: PublishRequest,
    account: ConnectedEbayAccount | null,
    channel: EbayListingChannel,
  ): Promise<PublishResult> {
    const offerId = channel.offerId;
    const sku = channel.ebayInventorySku?.trim();
    try {
      if (!offerId || !sku) {
        throw new BadRequestException(
          `The existing eBay channel for SKU ${req.sku} is missing its Inventory API offer mapping.`,
        );
      }
      const inventoryReq = sku === req.sku ? req : { ...req, sku };
      if (account?.connectionSource === 'sellerpundit') {
        await this.sellerpunditTokens.ensureFreshAccessToken(account.id, {
          force: true,
        });
      }

      const marketplaceId = this.resolvePublishMarketplaceId(account, store);
      const expectedOffer = this.buildOffer(inventoryReq, store);
      let currentOffer: EbayOffer | null = null;
      let staleOfferConfirmedEnded = false;
      try {
        currentOffer = await this.inventoryApi.getOffer(storeId, offerId);
      } catch (error: unknown) {
        if (!isEbayOfferUnavailableError(error)) throw error;
        if (!channel.listingId) {
          throw new BadRequestException(
            `eBay offer ${offerId} is unavailable and has no mapped listing ID; replacement stopped to avoid creating a duplicate.`,
          );
        }
        const linkedListing = await this.tradingApi.getItemDetails(
          storeId,
          channel.listingId,
          this.resolvePublishMarketplaceId(account, store),
        );
        const linkedStatus = String(
          linkedListing.listingStatus ?? '',
        ).toUpperCase();
        if (linkedStatus !== 'COMPLETED' && linkedStatus !== 'ENDED') {
          throw new BadRequestException(
            `eBay offer ${offerId} is unavailable, but linked listing ${channel.listingId} is ${linkedStatus || 'unknown'}; replacement is allowed only after eBay confirms the listing has ended.`,
          );
        }
        staleOfferConfirmedEnded = true;
        this.logger.warn(
          `eBay confirmed linked listing ${channel.listingId} ended while Inventory offer ${offerId} is unavailable; creating a replacement offer for SKU ${sku}.`,
        );
      }
      if (
        !staleOfferConfirmedEnded &&
        (currentOffer?.sku !== sku ||
          currentOffer?.marketplaceId !== expectedOffer.marketplaceId)
      ) {
        throw new BadRequestException(
          `The stored eBay offer ${offerId} no longer matches SKU ${sku} and marketplace ${marketplaceId}; publishing stopped to avoid changing a different listing.`,
        );
      }
      const offerStatus = staleOfferConfirmedEnded
        ? 'UNPUBLISHED'
        : String(currentOffer?.status ?? '').toUpperCase();
      if (offerStatus !== 'PUBLISHED' && offerStatus !== 'UNPUBLISHED') {
        throw new BadRequestException(
          `eBay returned an unrecognized status (${offerStatus || 'missing'}) for offer ${offerId}; publishing stopped to avoid creating a duplicate listing.`,
        );
      }
      let listingId =
        offerStatus === 'PUBLISHED'
          ? currentOffer?.listingId ??
            currentOffer?.listing?.listingId ??
            channel.listingId ??
            ''
          : '';
      if (offerStatus === 'PUBLISHED' && !listingId) {
        throw new BadRequestException(
          `eBay reports offer ${offerId} as published but returned no listing ID. Refresh the eBay channel mapping before retrying.`,
        );
      }

      const validationError = this.validateDirectOffer(expectedOffer, store);
      if (validationError) throw new BadRequestException(validationError);

      await this.inventoryApi.createOrReplaceItem(
        storeId,
        sku,
        this.buildInventoryItem(inventoryReq, store),
      );
      await this.syncInventoryCompatibility(storeId, inventoryReq);
      let publishedOfferId = offerId;
      try {
        if (staleOfferConfirmedEnded) {
          throw new Error(
            'This Offer is not available (25713) after confirming the linked listing ended.',
          );
        }
        await this.inventoryApi.updateOffer(
          storeId,
          publishedOfferId,
          expectedOffer,
        );
        await this.refreshPublishedOfferCompatibility(
          storeId,
          publishedOfferId,
          inventoryReq,
        );

        if (offerStatus === 'UNPUBLISHED') {
          const published = await this.publishOfferWithRetries(
            storeId,
            publishedOfferId,
            store,
            account,
            inventoryReq,
          );
          listingId = published.listingId;
        }
      } catch (error: unknown) {
        if (
          offerStatus !== 'UNPUBLISHED' ||
          !isEbayOfferUnavailableError(error)
        ) {
          throw error;
        }

        this.logger.warn(
          `eBay offer ${publishedOfferId} for SKU ${sku} is unavailable; replacing only that unpublished offer and retaining the Inventory SKU.`,
        );
        await this.inventoryApi
          .deleteOffer(storeId, publishedOfferId)
          .catch((deleteError) => {
            if (
              !this.isEbayNotFound(deleteError) &&
              !isEbayOfferUnavailableError(deleteError)
            ) {
              throw deleteError;
            }
            this.logger.warn(
              `eBay no longer exposes unavailable offer ${publishedOfferId}; trying a fresh offer for SKU ${sku}.`,
            );
          });
        let replacementStatus: string;
        let replacementListingId: string | undefined;
        try {
          const replacement = await this.inventoryApi.createOffer(
            storeId,
            expectedOffer,
          );
          publishedOfferId = replacement.offerId;
          replacementStatus = 'UNPUBLISHED';
        } catch (createError: unknown) {
          if (!isEbayOfferAlreadyExistsError(createError)) throw createError;
          const existingId = extractEbayErrorParameter(
            createError,
            'offerId',
          );
          let existingOffer: EbayOffer | undefined;
          if (existingId) {
            existingOffer = await this.inventoryApi.getOffer(
              storeId,
              existingId,
            );
          } else {
            const { offers } = await this.inventoryApi.getOffersBySku(
              storeId,
              sku,
            );
            const matches = offers.filter(
              (candidate) =>
                candidate.sku === sku &&
                candidate.marketplaceId === expectedOffer.marketplaceId,
            );
            if (matches.length !== 1) throw createError;
            existingOffer = matches[0];
          }
          if (
            existingOffer.sku !== sku ||
            existingOffer.marketplaceId !== expectedOffer.marketplaceId
          ) {
            throw new BadRequestException(
              `eBay's existing offer does not match SKU ${sku} and marketplace ${expectedOffer.marketplaceId}; recovery stopped.`,
            );
          }
          if (!existingOffer.offerId && !existingId) {
            throw new BadRequestException(
              `eBay returned an existing offer for SKU ${sku} without its offer ID; recovery stopped.`,
            );
          }
          publishedOfferId = existingOffer.offerId ?? existingId!;
          replacementStatus = String(
            existingOffer.status ?? '',
          ).toUpperCase();
          if (
            replacementStatus !== 'PUBLISHED' &&
            replacementStatus !== 'UNPUBLISHED'
          ) {
            throw new BadRequestException(
              `eBay returned status ${replacementStatus || 'unknown'} for existing offer ${publishedOfferId}; recovery stopped.`,
            );
          }
          await this.inventoryApi.updateOffer(
            storeId,
            publishedOfferId,
            expectedOffer,
          );
          if (replacementStatus === 'PUBLISHED') {
            replacementListingId =
              existingOffer.listingId ?? existingOffer.listing?.listingId;
            if (!replacementListingId) {
              throw new BadRequestException(
                `eBay reports existing offer ${publishedOfferId} as published without a listing ID; recovery stopped.`,
              );
            }
          }
          this.logger.warn(
            `Reusing verified ${replacementStatus} offer ${publishedOfferId} for SKU ${sku} after eBay rejected a duplicate offer creation.`,
          );
        }
        await this.refreshPublishedOfferCompatibility(
          storeId,
          publishedOfferId,
          inventoryReq,
        );
        if (replacementStatus === 'PUBLISHED') {
          listingId = replacementListingId!;
        } else {
          const published = await this.publishOfferWithRetries(
            storeId,
            publishedOfferId,
            store,
            account,
            inventoryReq,
          );
          listingId = published.listingId;
        }
      }

      await this.verifyPublishedProjection(
        storeId,
        publishedOfferId,
        listingId,
        inventoryReq,
        store,
      );
      channel.internalSku = req.sku;
      channel.ebayInventorySku = sku;
      channel.offerId = publishedOfferId;
      channel.listingId = listingId;
      channel.channelPrice = String(req.price);
      channel.channelQuantity = req.quantity;
      channel.listingStatus = 'published';
      channel.lastRevisedAt = new Date();
      channel.lastSyncedAt = new Date();
      channel.lastErrorCode = null;
      channel.lastErrorMessage = null;
      await this.channelRepo.save(channel);

      return {
        storeId,
        storeName: store.storeName,
        success: true,
        offerId: publishedOfferId,
        listingId,
        effectiveSku: sku,
      };
    } catch (error: unknown) {
      return this.formatDirectPublishFailure(
        store,
        storeId,
        req,
        error,
        account,
      );
    }
  }

  private async reviseExistingTradingListing(
    store: Store,
    storeId: string,
    req: PublishRequest,
    account: ConnectedEbayAccount | null,
    marketplaceId: string,
    channel: EbayListingChannel,
  ): Promise<PublishResult> {
    if (!channel.listingId) {
      return {
        storeId,
        storeName: store.storeName,
        success: false,
        error: `The existing eBay channel for SKU ${req.sku} has no listing ID.`,
      };
    }
    try {
      if (account?.connectionSource === 'sellerpundit') {
        await this.sellerpunditTokens.ensureFreshAccessToken(account.id, {
          force: true,
        });
      }
      // A successful Trading API revise response confirms the update. An
      // immediate GetItem readback may be stale and must not mark the publish
      // target as failed after eBay accepted the revision.
      await this.tradingApi.reviseFixedPriceItem(
        storeId,
        channel.listingId,
        {
          title: req.title,
          description: req.listingHtml ?? req.description,
          categoryId: req.categoryId,
          price: req.price,
          quantity: req.quantity,
          currency: req.currency ?? this.mpConfig.require(marketplaceId).currency,
          imageUrls: req.imageUrls,
          itemSpecifics: localizeAspectsForMarketplace(
            req.aspects,
            marketplaceId,
          ),
          compatibility: req.compatibility,
        },
        marketplaceId,
      );
      channel.internalSku = req.sku;
      channel.channelPrice = String(req.price);
      channel.channelQuantity = req.quantity;
      channel.listingStatus = 'published';
      channel.lastRevisedAt = new Date();
      channel.lastSyncedAt = new Date();
      channel.lastErrorCode = null;
      channel.lastErrorMessage = null;
      await this.channelRepo.save(channel);
      return {
        storeId,
        storeName: store.storeName,
        success: true,
        listingId: channel.listingId,
        effectiveSku: req.sku,
      };
    } catch (error: unknown) {
      return this.formatDirectPublishFailure(
        store,
        storeId,
        req,
        error,
        account,
      );
    }
  }

  private async publishViaTradingApi(
    store: Store,
    storeId: string,
    req: PublishRequest,
    account?: ConnectedEbayAccount | null,
  ): Promise<PublishResult> {
    if ((req.listingFormat ?? 'FIXED_PRICE') !== 'FIXED_PRICE') {
      return {
        storeId,
        storeName: store.storeName,
        success: false,
        error: 'Trading API migration mode currently supports fixed-price listings only',
      };
    }

    try {
      if (account?.connectionSource === 'sellerpundit') {
        await this.sellerpunditTokens.ensureFreshAccessToken(account.id, {
          force: true,
        });
      }

      // Legacy keys ("default", "US") are normalised to AE_Dubai here, as
      // they are for Inventory API offers.
      const locationKey = resolvePreferredMerchantLocationKey(
        this.config,
        store,
        req.merchantLocationKey,
      );
      const liveLocation = await this.inventoryApi
        .getLocation(storeId, locationKey)
        .catch((err: unknown) => {
          this.logger.warn(
            `Could not read inventory location "${locationKey}" for "${store.storeName}"; using the Dubai, AE ship-from default: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        });
      // City and country come from the location's address (never its name,
      // never the marketplace's country). See resolveTradingItemLocation.
      const { location, country, postalCode } = resolveTradingItemLocation(
        this.config,
        store,
        liveLocation,
      );
      const marketplaceId = this.resolvePublishMarketplaceId(
        account,
        store,
      );
      const created = await this.tradingApi.addFixedPriceItem(
        storeId,
        {
          title: req.title,
          description: req.listingHtml ?? req.description,
          categoryId: req.categoryId,
          conditionId: this.tradingConditionId(req.condition),
          quantity: req.quantity,
          price: req.price,
          currency:
            req.currency ?? this.mpConfig.require(marketplaceId).currency,
          sku: req.sku,
          imageUrls: req.imageUrls,
          itemSpecifics: localizeAspectsForMarketplace(
            req.aspects,
            marketplaceId,
          ),
          compatibility: req.compatibility,
          allowWithoutFitment: req.allowWithoutFitment,
          listingDuration: req.listingDuration ?? 'GTC',
          location,
          country,
          postalCode,
          conditionDescription: req.conditionDescription,
          paymentProfileId: req.paymentPolicyId,
          shippingProfileId: req.fulfillmentPolicyId,
          returnProfileId: req.returnPolicyId,
        },
        marketplaceId,
      );
      return {
        storeId,
        storeName: store.storeName,
        success: true,
        listingId: created.itemId,
        effectiveSku: req.sku,
        ...(created.fitmentDropped
          ? {
              warnings: [
                'eBay rejected the compatibility rows, so this listing went up without them.',
              ],
            }
          : {}),
      };
    } catch (error: unknown) {
      return this.formatDirectPublishFailure(
        store,
        storeId,
        req,
        error,
        account,
      );
    }
  }

  private async publishViaDirectEbay(
    store: Store,
    storeId: string,
    req: PublishRequest,
    account?: ConnectedEbayAccount | null,
  ): Promise<PublishResult> {
    const runDirectPublish = async (): Promise<PublishResult> => {
      const inventoryItem = this.buildInventoryItem(req, store);
      await this.inventoryApi.createOrReplaceItem(
        storeId,
        req.sku,
        inventoryItem,
      );
      await this.syncInventoryCompatibility(storeId, req);

      const offer = this.buildOffer(req, store);

      // Log policy details for debugging shipping cost discrepancies
      await this.logPolicyDetails(
        offer.listingPolicies?.fulfillmentPolicyId,
        store.storeName,
        req.sku,
      );

      const offerValidationError = this.validateDirectOffer(offer, store);
      if (offerValidationError) {
        return {
          storeId,
          storeName: store.storeName,
          success: false,
          error: offerValidationError,
        };
      }

      const offerId = await this.resolveOrCreateOfferId(
        storeId,
        offer,
        store,
        inventoryItem,
      );

       await this.refreshPublishedOfferCompatibility(storeId, offerId, req);

      let publishResult: EbayPublishResponse;
      let publishedOfferId = offerId;
      try {
        publishResult = await this.publishOfferWithRetries(
          storeId,
          offerId,
          store,
          account,
          req,
        );
      } catch (publishErr: unknown) {
        if (isEbayInvalidItemConditionError(publishErr)) {
          const fallbackCondition = this.fallbackConditionForCategory(req);
          if (fallbackCondition && fallbackCondition !== req.condition) {
            this.logger.warn(
              `Publish rejected condition "${req.condition}" for SKU ${req.sku} — retrying with ${fallbackCondition}`,
            );
            const retryItem = this.buildInventoryItem(
              {
                ...req,
                condition: fallbackCondition,
              },
              store,
            );
            await this.inventoryApi.createOrReplaceItem(
              storeId,
              req.sku,
              retryItem,
            );
            publishResult = await this.publishOfferWithRetries(
              storeId,
              offerId,
              store,
              account,
              { ...req, condition: fallbackCondition },
            );
          } else {
            throw publishErr;
          }
        } else if (isEbayInvalidCategoryError(publishErr)) {
          // Re-resolve the category to a valid leaf — the stored category may
          // be a non-leaf parent that eBay rejects with error 25005.
          const resolvedCategory = await this.ensureLeafCategoryId(
            req.categoryId,
            req.sku,
          );
          const resolvedLeaf = resolvedCategory.id;
          if (resolvedLeaf && resolvedLeaf !== req.categoryId) {
            this.logger.warn(
              `SKU ${req.sku}: category ${req.categoryId} rejected as non-leaf — re-resolved to leaf ${resolvedLeaf}, purging and retrying`,
            );
            await this.persistResolvedCategory(req, resolvedCategory);
            const correctedReq = { ...req, categoryId: resolvedLeaf };
            await this.purgeStaleEbayInventory(
              storeId,
              req.sku,
              offerId,
              inventoryItem,
            );
            const correctedItem = this.buildInventoryItem(correctedReq, store);
            await this.inventoryApi.createOrReplaceItem(
              storeId,
              correctedReq.sku,
              correctedItem,
            );
            await this.syncInventoryCompatibility(storeId, correctedReq);
            const correctedOffer = this.buildOffer(correctedReq, store);
            const freshOfferId = await this.resolveOrCreateOfferId(
              storeId,
              correctedOffer,
              store,
              correctedItem,
            );
            publishedOfferId = freshOfferId;
            publishResult = await this.publishOfferWithRetries(
              storeId,
              freshOfferId,
              store,
              account,
              correctedReq,
            );
          } else {
            this.logger.warn(
              `Publish for SKU ${req.sku} failed with invalid category — purging stale offer ${offerId} and retrying`,
            );
            await this.purgeStaleEbayInventory(
              storeId,
              req.sku,
              offerId,
              inventoryItem,
            );
            const freshOfferId = await this.resolveOrCreateOfferId(
              storeId,
              offer,
              store,
              inventoryItem,
            );
            publishedOfferId = freshOfferId;
            await this.syncInventoryCompatibility(storeId, req);
            publishResult = await this.publishOfferWithRetries(
              storeId,
              freshOfferId,
              store,
              account,
              req,
            );
          }
        } else {
          throw publishErr;
        }
      }

      try {
         await this.refreshPublishedOfferCompatibility(
           storeId,
           publishedOfferId,
           req,
         );
        await this.verifyPublishedProjection(
          storeId,
          publishedOfferId,
          publishResult.listingId,
          req,
          store,
        );
      } catch (compatibilityErr: unknown) {
        await this.inventoryApi
          .withdrawOffer(storeId, publishedOfferId)
          .catch((withdrawErr) =>
            this.logger.error(
              `Could not withdraw offer ${publishedOfferId} after live compatibility verification failed`,
              withdrawErr,
            ),
          );
        throw compatibilityErr;
      }

      return {
        storeId,
        storeName: store.storeName,
        success: true,
        offerId: publishedOfferId,
        listingId: publishResult.listingId,
      };
    };

    try {
      if (account?.connectionSource === 'sellerpundit') {
        await this.sellerpunditTokens.ensureFreshAccessToken(account.id, {
          force: true,
        });
      }
      return await runDirectPublish();
    } catch (err: unknown) {
      if (
        account?.connectionSource === 'sellerpundit' &&
        isEbayInvalidAccessTokenError(err)
      ) {
        this.logger.warn(
          `eBay rejected SellerPundit token for "${store.storeName}" — forcing SellerPundit re-fetch and retrying publish`,
        );
        try {
          await this.sellerpunditTokens.refreshTokenFromSellerpundit(account);
          return await runDirectPublish();
        } catch (retryErr: unknown) {
          return this.formatDirectPublishFailure(
            store,
            storeId,
            req,
            retryErr,
            account,
          );
        }
      }
      return this.formatDirectPublishFailure(store, storeId, req, err, account);
    }
  }

  /**
   * Refuse to write an eBay inventory item unless an existing remote item is
   * demonstrably owned by the local channel. eBay accepts PUT by SKU and will
   * otherwise happily overwrite a different seller item that happens to use
   * the same SKU. This is the guard that prevents the A2123520202/Cadillac
   * cross-listing failure from recurring.
   */
  private async assertRemoteSkuOwnership(
    storeId: string,
    store: Store,
    req: PublishRequest,
    account?: ConnectedEbayAccount | null,
  ): Promise<void> {
    let existing: EbayInventoryItem;
    try {
      existing = await this.inventoryApi.getItem(storeId, req.sku);
    } catch (error: unknown) {
      if (this.isEbayNotFound(error)) return;
      throw new BadRequestException(
        `Cannot verify eBay SKU ${req.sku} before publishing: ${formatEbayApiError(
          error,
          error instanceof Error ? error.message : 'eBay inventory lookup failed',
        )}`,
      );
    }

    const [offersPage, listing, catalog] = await Promise.all([
      this.inventoryApi.getOffersBySku(storeId, req.sku, 100, 0),
      this.listingRepo.findOne({ where: { id: req.listingId } }),
      this.catalogRepo.findOne({ where: { sku: req.sku } }),
    ]);
    const existingListingIds = new Set(
      offersPage.offers
        .map((offer) => offer.listingId)
        .filter((listingId): listingId is string => Boolean(listingId)),
    );
    if (listing?.ebayListingId) existingListingIds.add(listing.ebayListingId);

    const marketplaceId = this.resolvePublishMarketplaceId(account, store);
    let localChannel: EbayListingChannel | null = null;
    if (account && catalog) {
      localChannel = await this.channelRepo.findOne({
        where: {
          catalogProductId: catalog.id,
          ebayAccountId: account.id,
          marketplaceId,
        },
      });
      if (localChannel?.listingId && existingListingIds.has(localChannel.listingId)) {
        return;
      }
      if (
        localChannel?.ebayInventorySku === req.sku &&
        this.remoteItemMatchesCanonicalRequest(existing, req)
      ) {
        this.logger.warn(
          `Reattaching orphaned eBay SKU ${req.sku} to its local channel by exact canonical identity; ` +
            'the stored listing ID did not match the current remote offer.',
        );
        return;
      }
    }

    const remoteOfferCount =
      typeof offersPage.total === 'number'
        ? offersPage.total
        : offersPage.offers.length;
    const remoteOffersAreUnpublished = offersPage.offers.every(
      (offer) =>
        !offer.listingId &&
        String(offer.status ?? '').toUpperCase() !== 'PUBLISHED',
    );
    if (
      account &&
      catalog &&
      !localChannel &&
      existingListingIds.size === 0 &&
      remoteOfferCount <= offersPage.offers.length &&
      remoteOffersAreUnpublished
    ) {
      this.logger.warn(
        `Reclaiming orphaned unpublished eBay SKU ${req.sku} for catalog product ${catalog.id}; ` +
          'no local channel or published remote listing owns the SKU.',
      );
      return;
    }

    const remoteTitle = existing.product?.title?.trim() || '<untitled>';
    throw new BadRequestException(
      `eBay SKU collision: ${req.sku} is already assigned to a different remote item ` +
        `("${remoteTitle}", listing ${[...existingListingIds][0] ?? 'not published'}). ` +
        'Publishing was stopped; resolve the account-level SKU ownership explicitly.',
    );
  }

  /** Verify the canonical fields immediately after eBay reports success. */
  private async verifyPublishedProjection(
    storeId: string,
    offerId: string,
    listingId: string,
    req: PublishRequest,
    store: Store,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const [item, offer] = await Promise.all([
          this.inventoryApi.getItem(storeId, req.sku),
          this.inventoryApi.getOffer(storeId, offerId),
        ]);
        const actualTitle = item.product?.title?.trim() ?? '';
        if (actualTitle !== req.title.trim()) {
          throw new BadRequestException(
            `eBay title verification failed for SKU ${req.sku}, listing ${listingId}. ` +
              `Expected "${req.title}" but eBay returned "${actualTitle}".`,
          );
        }
        const expectedImageCount = req.imageUrls.length;
        const actualImageCount = item.product?.imageUrls?.length ?? 0;
        if (actualImageCount !== expectedImageCount) {
          throw new BadRequestException(
            `eBay image verification failed for SKU ${req.sku}, listing ${listingId}. ` +
              `Expected ${expectedImageCount} image(s) but eBay returned ${actualImageCount}.`,
          );
        }
        const expectedDescription = normalizePublishedDescription(req.description);
        const actualDescription = normalizePublishedDescription(
          item.product?.description,
        );
        if (expectedDescription && actualDescription !== expectedDescription) {
          throw new BadRequestException(
            `eBay description verification failed for SKU ${req.sku}, listing ${listingId}.`,
          );
        }

        const expectedCompatibility = req.compatibility ?? {
          compatibleProducts: [],
        };
        let actualCompatibility: EbayCompatibilityPayload;
        try {
          actualCompatibility = await this.inventoryApi.getCompatibility(
            storeId,
            req.sku,
          );
        } catch (error: unknown) {
          if (!this.isEbayNotFound(error)) throw error;
          actualCompatibility = { compatibleProducts: [] };
        }
        this.assertCompatibilityPersisted(
          req.sku,
          expectedCompatibility,
          actualCompatibility,
        );

        const expectedOffer = this.buildOffer(req, store);
        const expectedPolicies = expectedOffer.listingPolicies ?? {};
        const actualPolicies = offer.listingPolicies ?? {};
        for (const key of [
          'fulfillmentPolicyId',
          'paymentPolicyId',
          'returnPolicyId',
        ] as const) {
          const expectedId = expectedPolicies[key];
          if (expectedId && actualPolicies[key] !== expectedId) {
            throw new BadRequestException(
              `eBay ${key} verification failed for SKU ${req.sku}, listing ${listingId}. ` +
                `Expected ${expectedId} but eBay returned ${actualPolicies[key] ?? '<missing>'}.`,
            );
          }
        }
        const expectedLocation = expectedOffer.merchantLocationKey?.trim();
        if (expectedLocation && offer.merchantLocationKey !== expectedLocation) {
          throw new BadRequestException(
            `eBay location verification failed for SKU ${req.sku}, listing ${listingId}. ` +
              `Expected ${expectedLocation} but eBay returned ${offer.merchantLocationKey ?? '<missing>'}.`,
          );
        }
        return;
      } catch (error: unknown) {
        lastError = error;
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        }
      }
    }
    throw lastError;
  }

  private isEbayNotFound(error: unknown): boolean {
    const status =
      error && typeof error === 'object' && 'response' in error
        ? (error as { response?: { status?: number } }).response?.status
        : undefined;
    return (
      status === 404 ||
      /status code 404|not found/i.test(
        formatEbayApiError(error, error instanceof Error ? error.message : ''),
      )
    );
  }

  private remoteItemMatchesCanonicalRequest(
    existing: EbayInventoryItem,
    req: PublishRequest,
  ): boolean {
    if (
      normalizePublishedDescription(existing.product?.title) ===
      normalizePublishedDescription(req.title)
    ) {
      return true;
    }
    const expectedMpn = Object.entries(req.aspects ?? {})
      .find(([name]) =>
        /^(mpn|manufacturerpartnumber|oempartnumber|oempartnumber)/i.test(
          name.replace(/[^a-z0-9]/gi, ''),
        ),
      )?.[1]?.[0];
    const remoteMpn =
      existing.product?.mpn ??
      Object.entries(existing.product?.aspects ?? {}).find(([name]) =>
        /^(mpn|manufacturerpartnumber|oempartnumber|oempartnumber)/i.test(
          name.replace(/[^a-z0-9]/gi, ''),
        ),
      )?.[1]?.[0];
    return Boolean(
      expectedMpn &&
        remoteMpn &&
        normalizePublishedDescription(expectedMpn) ===
          normalizePublishedDescription(remoteMpn),
    );
  }

  private formatDirectPublishFailure(
    store: Store,
    storeId: string,
    req: PublishRequest,
    err: unknown,
    account?: ConnectedEbayAccount | null,
  ): PublishResult {
    let errorMsg = formatEbayApiError(
      err,
      err instanceof Error ? err.message : 'Publish failed',
    );
    if (isEbayInvalidAccessTokenError(err)) {
      if (account?.connectionSource === 'sellerpundit') {
        void this.connectedAccountRepo
          .update(account.id, {
            connectionStatus: 'reconnect_required',
            lastErrorMessage:
              'eBay rejected the OAuth token supplied by SellerPundit — reconnect eBay for this store in SellerPundit, then Re-sync stores here',
          })
          .catch((updateErr) =>
            this.logger.warn(
              `Could not mark SellerPundit account ${account.id} reconnect_required`,
              updateErr,
            ),
          );
        errorMsg =
          `eBay rejected the OAuth token for "${store.storeName}". ` +
          "RealTrackApp is connected to SellerPundit, but SellerPundit's eBay authorization for this store is invalid or expired. " +
          'Reconnect eBay in SellerPundit for this account, then use Settings → eBay Integrations → Re-sync stores.';
      } else {
        errorMsg = `eBay authorization failed for "${store.storeName}". Re-sync or reconnect this store in Settings → eBay Integrations.`;
      }
    }

    if (isEbaySellingLimitError(err)) {
      errorMsg =
        `eBay DE selling limit reached for "${store.storeName}". ` +
        'Your eBay DE account has exceeded its monthly listing value limit (€3,000,000.00). ' +
        'New listings cannot be created until the limit resets (typically at the start of the next month) ' +
        'or eBay approves a limit increase. ' +
        'Request a limit increase at: https://www.ebay.de/help/selling/listings/selling-limits?id=4107';
    }
    const responseData = (err as { response?: { data?: unknown } })?.response
      ?.data;
    if (responseData) {
      this.logger.error(
        `eBay API error for "${req.sku}" on "${store.storeName}": ${JSON.stringify(responseData)}`,
      );
    }
    this.logger.error(
      `Failed to publish "${req.sku}" to store ${storeId}: ${errorMsg}`,
    );
    return {
      storeId,
      storeName: store.storeName,
      success: false,
      error: errorMsg,
    };
  }

  private async enrichPoliciesFromStoreOnly(
    store: Store,
    req: PublishRequest,
  ): Promise<PublishRequest> {
    const merchantLocationKey = await this.resolveMerchantLocationKey(
      store,
      req,
    );
    return {
      ...req,
      fulfillmentPolicyId:
        req.fulfillmentPolicyId ?? store.fulfillmentPolicyId ?? undefined,
      paymentPolicyId:
        req.paymentPolicyId ?? store.paymentPolicyId ?? undefined,
      returnPolicyId: req.returnPolicyId ?? store.returnPolicyId ?? undefined,
      merchantLocationKey,
    };
  }

  private resolvePublishMarketplaceId(
    account: ConnectedEbayAccount | null | undefined,
    store: Store,
  ): string {
    const fromStore = resolveMarketplaceId(store);
    if (!account || account.connectionSource !== 'sellerpundit') return fromStore;
    return this.sellerpunditRegistry.resolveMarketplaceForAccount(
      account.sellerpunditAccountName ??
        account.accountDisplayName ??
        store.storeName ??
        '',
      fromStore,
    );
  }

  private async ensureMarketplaceRow(
    ebayAccountId: string,
    marketplaceId: string,
  ): Promise<EbayAccountMarketplace> {
    let mpRow = await this.mpRepo.findOne({
      where: { ebayAccountId, marketplaceId },
    });
    if (!mpRow) {
      const mp = this.mpConfig.require(marketplaceId);
      mpRow = this.mpRepo.create({
        ebayAccountId,
        marketplaceId,
        currency: mp.currency,
        locale: mp.locale,
        enabled: true,
      });
      mpRow = await this.mpRepo.save(mpRow);
    } else if (!mpRow.enabled) {
      mpRow.enabled = true;
      mpRow = await this.mpRepo.save(mpRow);
    }
    return mpRow;
  }

  private async enrichPoliciesFromMarketplace(
    account: ConnectedEbayAccount,
    store: Store,
    req: PublishRequest,
  ): Promise<PublishRequest> {
    const marketplaceId = this.resolvePublishMarketplaceId(account, store);

    if (
      account.connectionSource === 'sellerpundit' &&
      store.ebayMarketplaceId !== marketplaceId
    ) {
      store.ebayMarketplaceId = marketplaceId;
      store.config = {
        ...(store.config ?? {}),
        marketplace: marketplaceId,
      };
      await this.storeRepo.save(store);
    }

    let mpRow = await this.ensureMarketplaceRow(account.id, marketplaceId);

    if (account.connectionSource === 'sellerpundit') {
      const policyCount = await this.policyRepo.count({
        where: { ebayAccountId: account.id, marketplaceId },
      });
      if (policyCount === 0 || !hasValidDefaultPolicyIds(mpRow)) {
        const policyResult =
          await this.sellerpunditPolicies.ensurePoliciesFresh(
            account.id,
            account.organizationId,
            marketplaceId,
          );
        if (!policyResult.ok) {
          throw new BadRequestException(policyResult.message);
        }
        mpRow = await this.ensureMarketplaceRow(account.id, marketplaceId);
      }
    }

    const merchantLocationKey = await this.resolveMerchantLocationKey(
      store,
      req,
      mpRow?.defaultInventoryLocationKey,
      account.id,
    );

    // eBay's June 2025 rule covers Parts & Accessories. The category-range check
    // also matches apparel IDs, so Fashion listings must never trigger it (it
    // would block New items or switch the seller to a free-returns policy).
    const paReturnRequired =
      req.vertical !== 'fashion' &&
      listingRequiresPartsAccessoriesReturnPolicy(
        marketplaceId,
        req.categoryId,
        req.condition,
      );

    const synced = await this.resolvePoliciesFromSyncedTable(
      account.id,
      marketplaceId,
      req.categoryId,
      req.condition,
    );

    // Resolve profile NAMES → policy IDs using the synced ebay_business_policies
    // table. This ensures a listing_records.shippingProfileName like
    // "BLAP shipping policy 3 KG" is resolved to the correct eBay fulfillment
    // policy ID instead of silently falling back to the marketplace default.
    const nameResolvedFulfillment = await this.resolvePolicyByName(
      account.id,
      marketplaceId,
      'fulfillment',
      req.requestedFulfillmentPolicyName,
    );
    const nameResolvedPayment = await this.resolvePolicyByName(
      account.id,
      marketplaceId,
      'payment',
      req.requestedPaymentPolicyName,
    );
    const nameResolvedReturn = await this.resolvePolicyByName(
      account.id,
      marketplaceId,
      'return',
      req.requestedReturnPolicyName,
      req.categoryId,
      req.condition,
    );

    const resolvedFulfillment = coalesceValidPolicyId(
      nameResolvedFulfillment,
      req.fulfillmentPolicyId,
      synced.fulfillmentPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultFulfillmentPolicyId
        : undefined,
    );
    const resolvedPayment = coalesceValidPolicyId(
      nameResolvedPayment,
      req.paymentPolicyId,
      synced.paymentPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultPaymentPolicyId
        : undefined,
    );
    const resolvedReturn = coalesceValidPolicyId(
      nameResolvedReturn,
      req.returnPolicyId,
      synced.returnPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultReturnPolicyId
        : undefined,
    );
    const needsAccountApiRefresh =
      !resolvedFulfillment ||
      !resolvedPayment ||
      !resolvedReturn ||
      (paReturnRequired && !resolvedReturn) ||
      Boolean(req.requestedFulfillmentPolicyName && !nameResolvedFulfillment) ||
      Boolean(req.requestedPaymentPolicyName && !nameResolvedPayment) ||
      Boolean(req.requestedReturnPolicyName && !nameResolvedReturn);
    const refreshed = needsAccountApiRefresh
      ? await this.refreshPoliciesFromEbayApi(store, account, {
          persist: true,
          categoryId: req.categoryId,
          condition: req.condition,
          requestedFulfillmentPolicyName: req.requestedFulfillmentPolicyName,
          requestedPaymentPolicyName: req.requestedPaymentPolicyName,
          requestedReturnPolicyName: req.requestedReturnPolicyName,
        })
      : {};

    const effectiveNamedFulfillment =
      nameResolvedFulfillment ??
      (req.requestedFulfillmentPolicyName
        ? refreshed.fulfillmentPolicyId
        : undefined);
    const effectiveNamedPayment =
      nameResolvedPayment ??
      (req.requestedPaymentPolicyName ? refreshed.paymentPolicyId : undefined);
    const effectiveNamedReturn =
      nameResolvedReturn ??
      (req.requestedReturnPolicyName ? refreshed.returnPolicyId : undefined);

    // If a named profile can't be resolved on the target store after
    // refresh, fall back to the marketplace default policy (if set) with a
    // warning. This enables cross-store publishing where listings created
    // for one account are published to a different account that doesn't
    // have a matching policy name.
    if (req.requestedFulfillmentPolicyName && !effectiveNamedFulfillment) {
      const fallback = hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultFulfillmentPolicyId
        : undefined;
      if (fallback) {
        this.logger.warn(
          `Shipping profile "${req.requestedFulfillmentPolicyName}" not found on "${store.storeName}" (${marketplaceId}) — falling back to default policy ${fallback}`,
        );
      } else {
        throw new BadRequestException(
          `Shipping profile "${req.requestedFulfillmentPolicyName}" is not available for "${store.storeName}" on ${marketplaceId} and no default policy is set. Sync or create a matching eBay policy before publishing.`,
        );
      }
    }
    if (req.requestedPaymentPolicyName && !effectiveNamedPayment) {
      const fallback = hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultPaymentPolicyId
        : undefined;
      if (fallback) {
        this.logger.warn(
          `Payment profile "${req.requestedPaymentPolicyName}" not found on "${store.storeName}" (${marketplaceId}) — falling back to default policy ${fallback}`,
        );
      } else {
        throw new BadRequestException(
          `Payment profile "${req.requestedPaymentPolicyName}" is not available for "${store.storeName}" on ${marketplaceId} and no default policy is set. Sync or create a matching eBay policy before publishing.`,
        );
      }
    }
    if (req.requestedReturnPolicyName && !effectiveNamedReturn) {
      const fallback = hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultReturnPolicyId
        : undefined;
      if (fallback) {
        this.logger.warn(
          `Return profile "${req.requestedReturnPolicyName}" not found on "${store.storeName}" (${marketplaceId}) — falling back to default policy ${fallback}`,
        );
      } else {
        throw new BadRequestException(
          `Return profile "${req.requestedReturnPolicyName}" is unavailable for "${store.storeName}" on ${marketplaceId} and no default policy is set. Sync or correct the matching eBay policy before publishing.`,
        );
      }
    }

    const fulfillmentPolicyId = coalesceValidPolicyId(
      effectiveNamedFulfillment,
      req.fulfillmentPolicyId,
      refreshed.fulfillmentPolicyId,
      synced.fulfillmentPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultFulfillmentPolicyId
        : undefined,
      store.fulfillmentPolicyId,
    );
    const paymentPolicyId = coalesceValidPolicyId(
      effectiveNamedPayment,
      req.paymentPolicyId,
      refreshed.paymentPolicyId,
      synced.paymentPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultPaymentPolicyId
        : undefined,
      store.paymentPolicyId,
    );
    // When a named return profile was requested but not found on the target
    // marketplace (common in cross-store publishing), deprioritise
    // req.returnPolicyId — it likely belongs to a different store/marketplace
    // (e.g. a US policy being sent to EBAY_DE). Prefer the refreshed or
    // marketplace-default policy instead.
    const returnNameMiss =
      Boolean(req.requestedReturnPolicyName) && !effectiveNamedReturn;
    const returnMpDefault = hasValidDefaultPolicyIds(mpRow)
      ? mpRow?.defaultReturnPolicyId
      : undefined;
    let returnPolicyId = returnNameMiss
      ? coalesceValidPolicyId(
          effectiveNamedReturn,
          refreshed.returnPolicyId,
          returnMpDefault,
          synced.returnPolicyId,
          store.returnPolicyId,
          req.returnPolicyId,
        )
      : coalesceValidPolicyId(
          effectiveNamedReturn,
          req.returnPolicyId,
          refreshed.returnPolicyId,
          synced.returnPolicyId,
          returnMpDefault,
          store.returnPolicyId,
        );

    if (paReturnRequired) {
      const ensured = await this.paReturnPolicy.ensureCompliantReturnPolicy({
        store,
        account,
        marketplaceId,
        categoryId: req.categoryId,
        condition: req.condition,
        currentReturnPolicyId: returnPolicyId,
      });
      if (ensured.action === 'blocked') {
        throw new BadRequestException(
          ensured.blockedMessage ?? partsAccessoriesReturnPolicyGuidance(),
        );
      }
      if (ensured.returnPolicyId) {
        if (ensured.action === 'upgraded' || ensured.action === 'created') {
          this.logger.log(
            `P&A return policy ${ensured.action}: ${ensured.returnPolicyId} for store "${store.storeName}"`,
          );
        }
        returnPolicyId = ensured.returnPolicyId;
      } else if (paReturnRequired) {
        throw new BadRequestException(partsAccessoriesReturnPolicyGuidance());
      }
    }

    // Log which source provided each policy ID
    const fulfillmentSource = this.policyResolutionSource(
      req.fulfillmentPolicyId,
      effectiveNamedFulfillment,
      refreshed.fulfillmentPolicyId,
      synced.fulfillmentPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultFulfillmentPolicyId
        : undefined,
      store.fulfillmentPolicyId,
    );
    const paymentSource = this.policyResolutionSource(
      req.paymentPolicyId,
      effectiveNamedPayment,
      refreshed.paymentPolicyId,
      synced.paymentPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultPaymentPolicyId
        : undefined,
      store.paymentPolicyId,
    );
    const returnSource = this.policyResolutionSource(
      req.returnPolicyId,
      effectiveNamedReturn,
      refreshed.returnPolicyId,
      synced.returnPolicyId,
      hasValidDefaultPolicyIds(mpRow)
        ? mpRow?.defaultReturnPolicyId
        : undefined,
      store.returnPolicyId,
    );
    this.logger.log(
      `Policy resolution for "${store.storeName}" (${marketplaceId}): ` +
        `fulfillment=${fulfillmentPolicyId ?? 'NONE'} [${fulfillmentSource}], ` +
        `payment=${paymentPolicyId ?? 'NONE'} [${paymentSource}], ` +
        `return=${returnPolicyId ?? 'NONE'} [${returnSource}]`,
    );

    // A persisted key can outlive the corresponding eBay Inventory
    // Location. The resolver now verifies/reconciles it before the offer is
    // built. Persist the repaired key when the request used the marketplace
    // default, but do not overwrite a listing-specific location override.
    if (
      mpRow &&
      merchantLocationKey &&
      mpRow.defaultInventoryLocationKey !== merchantLocationKey &&
      (!mpRow.defaultInventoryLocationKey ||
        req.merchantLocationKey?.trim() ===
          mpRow.defaultInventoryLocationKey.trim())
    ) {
      mpRow.defaultInventoryLocationKey = merchantLocationKey;
      await this.mpRepo.save(mpRow);
    }

    const currency = this.mpConfig.require(marketplaceId).currency;

    if (!mpRow) {
      return {
        ...req,
        currency,
        fulfillmentPolicyId:
          fulfillmentPolicyId ?? store.fulfillmentPolicyId ?? undefined,
        paymentPolicyId: paymentPolicyId ?? store.paymentPolicyId ?? undefined,
        returnPolicyId: returnPolicyId ?? store.returnPolicyId ?? undefined,
        merchantLocationKey,
      };
    }

    return {
      ...req,
      currency,
      fulfillmentPolicyId,
      paymentPolicyId,
      returnPolicyId,
      merchantLocationKey,
    };
  }

  private async resolvePoliciesFromSyncedTable(
    ebayAccountId: string,
    marketplaceId: string,
    categoryId?: string,
    condition?: string,
  ): Promise<{
    fulfillmentPolicyId?: string;
    paymentPolicyId?: string;
    returnPolicyId?: string;
  }> {
    const rows = await this.policyRepo.find({
      where: { ebayAccountId, marketplaceId },
    });
    const toCandidates = (policyType: EbayBusinessPolicy['policyType']) =>
      rows
        .filter((r) => r.policyType === policyType)
        .map((r) => ({
          ebayPolicyId: r.ebayPolicyId,
          isDefault: r.isDefault,
          geoSite: readPolicyGeoSite(r.rawPayload ?? {}),
          rawPayload: r.rawPayload ?? {},
        }));

    return {
      fulfillmentPolicyId:
        pickPolicyIdForMarketplace(
          toCandidates('fulfillment'),
          marketplaceId,
        ) ?? undefined,
      paymentPolicyId:
        pickPolicyIdForMarketplace(toCandidates('payment'), marketplaceId) ??
        undefined,
      returnPolicyId:
        pickReturnPolicyIdForListing(
          toCandidates('return'),
          marketplaceId,
          categoryId,
          condition,
        ) ?? undefined,
    };
  }

  /**
   * Resolve a business-policy NAME to its eBay policy ID using the synced
   * ebay_business_policies table.
   *
   * This closes the bug where listing_records store profile names (e.g.
   * "BLAP shipping policy 3 KG") but the publish coalesce only checked
   * pre-existing numeric IDs — causing silent fallback to the marketplace
   * default policy (which may be a free-shipping policy).
   */
  async resolvePolicyByName(
    ebayAccountId: string,
    marketplaceId: string,
    policyType: EbayPolicyType,
    name: string | null | undefined,
    categoryId?: string,
    condition?: string,
  ): Promise<string | undefined> {
    const trimmed = name?.trim();
    if (!trimmed) return undefined;

    const rows = await this.policyRepo.find({
      where: { ebayAccountId, marketplaceId, policyType },
    });

    const candidates = rows
      .filter((r) => r.name?.trim().toLowerCase() === trimmed.toLowerCase())
      .map((r) => ({
        ebayPolicyId: r.ebayPolicyId,
        isDefault: r.isDefault,
        geoSite: readPolicyGeoSite(r.rawPayload ?? {}),
        rawPayload: r.rawPayload ?? {},
      }));

    if (!candidates.length) {
      this.logger.warn(
        `Profile name "${trimmed}" (${policyType}) not found in synced policies ` +
          `for account ${ebayAccountId} / ${marketplaceId}. Publishing will be blocked to prevent a profile mismatch.`,
      );
      return undefined;
    }

    const resolved =
      policyType === 'return'
        ? pickReturnPolicyIdForListing(
            candidates,
            marketplaceId,
            categoryId,
            condition,
          )
        : pickPolicyIdForMarketplace(candidates, marketplaceId);

    return coalesceValidPolicyId(resolved ?? undefined);
  }

  private async pickCompliantReturnPolicyFromStore(
    ebayAccountId: string,
    marketplaceId: string,
    categoryId?: string,
    condition?: string,
  ): Promise<string | undefined> {
    const synced = await this.resolvePoliciesFromSyncedTable(
      ebayAccountId,
      marketplaceId,
      categoryId,
      condition,
    );
    return synced.returnPolicyId;
  }

  /** Pull marketplace-scoped business policies from eBay Account API. */
  private async refreshPoliciesFromEbayApi(
    store: Store,
    account: ConnectedEbayAccount,
    options?: {
      persist?: boolean;
      categoryId?: string;
      condition?: string;
      requestedFulfillmentPolicyName?: string;
      requestedPaymentPolicyName?: string;
      requestedReturnPolicyName?: string;
      /** Reuse policy lists fetched at most this long ago (default 10 min). */
      maxAgeMs?: number;
    },
  ): Promise<{
    fulfillmentPolicyId?: string;
    paymentPolicyId?: string;
    returnPolicyId?: string;
  }> {
    const HARD_TIMEOUT_MS = 60_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HARD_TIMEOUT_MS);

    try {
      // Use normal token expiry logic — don't force-refresh from SellerPundit
      // since the token was already refreshed during the earlier publish step.
      const marketplaceId = resolveMarketplaceId(store);
      const { lists, fresh } = await this.loadAccountPolicyLists(
        store,
        marketplaceId,
        controller.signal,
        options?.maxAgeMs,
      );
      const { fulfill, payment, ret } = lists;
      // Prefer an exact match on the originally-requested profile name (e.g.
      // "BLAP shipping policy 3 KG") over eBay's isDefault flag or array order.
      // Without this, a mid-publish policy rejection (see
      // publishOfferWithRetries) fell back to whichever policy eBay happened
      // to list first for the account — on accounts with no isDefault policy
      // set, that's an arbitrary policy unrelated to what was configured,
      // silently changing the live listing's shipping/payment/return terms.
      const pick = (
        items: { ebayPolicyId: string; isDefault: boolean; name: string }[],
        requestedName?: string,
      ) => {
        const wanted = requestedName?.trim().toLowerCase();
        const named = wanted
          ? items.find((x) => x.name?.trim().toLowerCase() === wanted)
          : undefined;
        if (wanted) return named?.ebayPolicyId;
        return (
          items.find((x) => x.isDefault)?.ebayPolicyId ?? items[0]?.ebayPolicyId
        );
      };
      const fulfillmentPolicyId = coalesceValidPolicyId(
        pick(fulfill, options?.requestedFulfillmentPolicyName),
      );
      const paymentPolicyId = coalesceValidPolicyId(
        pick(payment, options?.requestedPaymentPolicyName),
      );
      // Return policy keeps its existing P&A-compliance-aware selection
      // unchanged (pickReturnPolicyIdForListing) — narrowing its candidate
      // pool by name here would risk excluding the only compliant policy for
      // P&A-required listings. Return policy resolved correctly in the
      // incident that prompted this fix; only fulfillment/payment did not.
      const returnPolicyId = coalesceValidPolicyId(
        pickReturnPolicyIdForListing(
          ret
            .filter(
              (row) =>
                !options?.requestedReturnPolicyName ||
                row.name?.trim().toLowerCase() ===
                  options.requestedReturnPolicyName.trim().toLowerCase(),
            )
            .map((r) => ({
              ebayPolicyId: r.ebayPolicyId,
              isDefault: r.isDefault,
              geoSite: readPolicyGeoSite(r.raw),
              rawPayload: r.raw,
            })),
          marketplaceId,
          options?.categoryId,
          options?.condition,
        ),
      );

      if (
        options?.persist &&
        fresh &&
        (fulfillmentPolicyId || paymentPolicyId || returnPolicyId)
      ) {
        await this.persistAccountApiPolicies(
          account.id,
          marketplaceId,
          { fulfill, payment, ret },
          {
            fulfillmentPolicyId: coalesceValidPolicyId(pick(fulfill)),
            paymentPolicyId: coalesceValidPolicyId(pick(payment)),
            returnPolicyId: coalesceValidPolicyId(pick(ret)),
          },
        );
      }

      if (fulfillmentPolicyId || paymentPolicyId || returnPolicyId) {
        this.logger.debug(
          `Refreshed eBay policies for "${store.storeName}" (${marketplaceId})`,
        );
      }
      return { fulfillmentPolicyId, paymentPolicyId, returnPolicyId };
    } catch (err: unknown) {
      const aborted = controller.signal.aborted;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        aborted
          ? `eBay policy refresh timed out for "${store.storeName}" after ${HARD_TIMEOUT_MS / 1000}s`
          : `Could not refresh eBay policies for "${store.storeName}": ${message}`,
      );
      return {};
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The store's fulfillment / payment / return policy lists from the eBay
   * Account API (3 calls), shared for a few minutes per store + marketplace.
   *
   * A bulk publish whose requested policy names are missing on a store used
   * to re-fetch all three lists for every single listing (1,000 refreshes =
   * 3,000 Account API calls in one 30-minute run on 2026-12-04). Policies do
   * not change between listings of one run, so one fetch serves the batch.
   */
  private async loadAccountPolicyLists(
    store: Store,
    marketplaceId: string,
    signal: AbortSignal,
    maxAgeMs = EbayPublishService.POLICY_LIST_TTL_MS,
  ): Promise<{ lists: AccountPolicyLists; fresh: boolean }> {
    const key = `${store.id}:${marketplaceId}`;
    const cached = this.policyListMemo.get(key);
    if (cached && Date.now() - cached.fetchedAt <= maxAgeMs) {
      return { lists: await cached.lists, fresh: false };
    }

    const lists = (async (): Promise<AccountPolicyLists> => {
      // Use normal token expiry logic — don't force-refresh from SellerPundit
      // since the token was already refreshed during the earlier publish step.
      const token = await this.auth.getAccessToken(store.id);
      const baseUrl = await this.auth.getApiBaseUrlForStore(store.id);
      const [fulfill, payment, ret] = await Promise.all([
        this.sellAccount.listFulfillmentPolicies(
          token,
          baseUrl,
          marketplaceId,
          signal,
        ),
        this.sellAccount.listPaymentPolicies(
          token,
          baseUrl,
          marketplaceId,
          signal,
        ),
        this.sellAccount.listReturnPolicies(
          token,
          baseUrl,
          marketplaceId,
          signal,
        ),
      ]);
      return { fulfill, payment, ret };
    })();
    const entry = { fetchedAt: Date.now(), lists };
    this.policyListMemo.set(key, entry);
    try {
      return { lists: await lists, fresh: true };
    } catch (err) {
      if (this.policyListMemo.get(key) === entry) {
        this.policyListMemo.delete(key);
      }
      throw err;
    }
  }

  /** Determine which source provided the winning policy ID for logging. */
  private policyResolutionSource(
    reqId?: string | null,
    nameResolvedId?: string | null,
    refreshedId?: string | null,
    syncedId?: string | null,
    defaultId?: string | null,
    storeId?: string | null,
  ): string {
    if (nameResolvedId && coalesceValidPolicyId(nameResolvedId))
      return 'profile-name';
    if (reqId && coalesceValidPolicyId(reqId)) return 'user-selected';
    if (refreshedId && coalesceValidPolicyId(refreshedId))
      return 'ebay-api-refresh';
    if (syncedId && coalesceValidPolicyId(syncedId)) return 'synced-table';
    if (defaultId && coalesceValidPolicyId(defaultId))
      return 'marketplace-default';
    if (storeId && coalesceValidPolicyId(storeId)) return 'store-fallback';
    return 'none';
  }

  private async persistAccountApiPolicies(
    ebayAccountId: string,
    marketplaceId: string,
    lists: {
      fulfill: Array<{
        ebayPolicyId: string;
        name: string;
        isDefault: boolean;
        raw: Record<string, unknown>;
      }>;
      payment: Array<{
        ebayPolicyId: string;
        name: string;
        isDefault: boolean;
        raw: Record<string, unknown>;
      }>;
      ret: Array<{
        ebayPolicyId: string;
        name: string;
        isDefault: boolean;
        raw: Record<string, unknown>;
      }>;
    },
    defaults: {
      fulfillmentPolicyId?: string;
      paymentPolicyId?: string;
      returnPolicyId?: string;
    },
  ): Promise<void> {
    if (!lists.fulfill.length && !lists.payment.length && !lists.ret.length) {
      return;
    }

    // Atomic replace: delete old + insert new in a single transaction
    await this.policyRepo.manager.transaction(async (trx) => {
      await trx.delete(EbayBusinessPolicy, { ebayAccountId, marketplaceId });

      for (const p of lists.fulfill) {
        await trx.save(
          trx.create(EbayBusinessPolicy, {
            ebayAccountId,
            marketplaceId,
            policyType: 'fulfillment',
            ebayPolicyId: p.ebayPolicyId,
            name: p.name,
            rawPayload: p.raw,
            isDefault: p.isDefault,
          }),
        );
      }
      for (const p of lists.payment) {
        await trx.save(
          trx.create(EbayBusinessPolicy, {
            ebayAccountId,
            marketplaceId,
            policyType: 'payment',
            ebayPolicyId: p.ebayPolicyId,
            name: p.name,
            rawPayload: p.raw,
            isDefault: p.isDefault,
          }),
        );
      }
      for (const p of lists.ret) {
        await trx.save(
          trx.create(EbayBusinessPolicy, {
            ebayAccountId,
            marketplaceId,
            policyType: 'return',
            ebayPolicyId: p.ebayPolicyId,
            name: p.name,
            rawPayload: p.raw,
            isDefault: p.isDefault,
          }),
        );
      }
    });

    const mpRow = await this.mpRepo.findOne({
      where: { ebayAccountId, marketplaceId },
    });
    if (!mpRow) return;

    let dirty = false;
    if (
      defaults.fulfillmentPolicyId &&
      mpRow.defaultFulfillmentPolicyId !== defaults.fulfillmentPolicyId
    ) {
      mpRow.defaultFulfillmentPolicyId = defaults.fulfillmentPolicyId;
      dirty = true;
    }
    if (
      defaults.paymentPolicyId &&
      mpRow.defaultPaymentPolicyId !== defaults.paymentPolicyId
    ) {
      mpRow.defaultPaymentPolicyId = defaults.paymentPolicyId;
      dirty = true;
    }
    if (
      defaults.returnPolicyId &&
      mpRow.defaultReturnPolicyId !== defaults.returnPolicyId
    ) {
      mpRow.defaultReturnPolicyId = defaults.returnPolicyId;
      dirty = true;
    }
    if (dirty) await this.mpRepo.save(mpRow);
  }

  /** Resolve merchantLocationKey from request, DB, sibling marketplace, or eBay API (create if needed). */
  private async resolveMerchantLocationKey(
    store: Store,
    req: PublishRequest,
    mpDefaultKey?: string | null,
    ebayAccountId?: string,
  ): Promise<string | undefined> {
    let merchantLocationKey =
      req.merchantLocationKey?.trim() ||
      mpDefaultKey?.trim() ||
      store.locationKey?.trim() ||
      undefined;

    const storeConfig = store.config ?? {};
    if (!merchantLocationKey && typeof storeConfig.locationKey === 'string') {
      merchantLocationKey = storeConfig.locationKey.trim() || undefined;
    }

    if (!merchantLocationKey && ebayAccountId) {
      const sibling = await this.mpRepo.findOne({
        where: {
          ebayAccountId,
          defaultInventoryLocationKey: Not(IsNull()),
        },
      });
      if (sibling?.defaultInventoryLocationKey?.trim()) {
        merchantLocationKey = sibling.defaultInventoryLocationKey.trim();
      }
    }

    // Do not trust a database key blindly. eBay locations can be deleted or
    // disabled independently of this app, which otherwise produces the
    // opaque Inventory API error 25002 at offer publish time.
    const configuredLocationKey = merchantLocationKey;
    const ensured = await this.inventoryApi.ensureMerchantLocation(
      store.id,
      merchantLocationKey ?? req.merchantLocationKey ?? store.locationKey,
    );
    if (ensured) {
      if (configuredLocationKey && configuredLocationKey !== ensured) {
        this.logger.warn(
          `Reconciled inventory location for "${store.storeName}" from "${configuredLocationKey}" to "${ensured}" before publish`,
        );
      }
      merchantLocationKey = ensured;
    } else if (!merchantLocationKey) {
      this.logger.warn(
        `No inventory location for "${store.storeName}" — map a merchant location key in Settings → eBay Integrations.`,
      );
    }

    return merchantLocationKey;
  }

  /** Publish via SellerPundit bulk-create API; falls back to direct eBay on platform errors. */
  private async publishViaSellerpundit(
    store: Store,
    account: ConnectedEbayAccount,
    req: PublishRequest,
  ): Promise<PublishResult> {
    const marketplaceId = this.resolvePublishMarketplaceId(account, store);

    let enrichedReq: PublishRequest;
    try {
      enrichedReq = await this.enrichPoliciesFromMarketplace(
        account,
        store,
        req,
      );
    } catch (err: unknown) {
      if (err instanceof BadRequestException) {
        const response = err.getResponse();
        const message =
          typeof response === 'string'
            ? response
            : typeof response === 'object' &&
                response !== null &&
                'message' in response
              ? String((response as { message: unknown }).message)
              : err.message;
        return {
          storeId: store.id,
          storeName: store.storeName,
          success: false,
          error: message,
        };
      }
      throw err;
    }
    this.logger.log(
      `SellerPundit publish policies for "${store.storeName}" (${marketplaceId}, category=${enrichedReq.categoryId ?? 'n/a'}): ` +
        `fulfillment=${enrichedReq.fulfillmentPolicyId ?? 'missing'}, ` +
        `payment=${enrichedReq.paymentPolicyId ?? 'missing'}, ` +
        `return=${enrichedReq.returnPolicyId ?? 'missing'}`,
    );

    const built: ListingBuilderResult = {
      publishRequest: { ...enrichedReq, storeIds: [store.id] },
      warnings: [],
      blockingErrors: [],
    };

    const spResult = await this.sellerpunditListing.publish(
      built,
      account,
      marketplaceId,
    );

    if (spResult.success) {
      return {
        storeId: store.id,
        storeName: store.storeName,
        success: true,
        offerId: spResult.offerId,
        listingId: spResult.listingId,
      };
    }

    const error =
      spResult.error ??
      spResult.errors?.join('; ') ??
      'SellerPundit publish failed';

    if (!spResult.platformError) {
      this.logger.error(
        `SellerPundit publish failed for "${req.sku}" on "${store.storeName}": ${error}`,
      );
    }

    return {
      storeId: store.id,
      storeName: store.storeName,
      success: false,
      error,
      platformError: spResult.platformError,
    };
  }

  /**
   * Delete a stale offer + inventory item on eBay so a fresh offer with the
   * correct category can be created. This is needed when a previous publish
   * created an offer with an invalid category that eBay refuses to update
   * (errorId 25005).
   */
  private async purgeStaleEbayInventory(
    storeId: string,
    sku: string,
    offerId?: string,
    inventoryItem?: EbayInventoryItem,
  ): Promise<void> {
    try {
      if (offerId) {
        // Withdraw first if the offer is published
        try {
          await this.inventoryApi.withdrawOffer(storeId, offerId);
          this.logger.log(`Withdrew stale offer ${offerId} for SKU ${sku}`);
        } catch {
          // Offer may not be published — try deleting directly
        }
        try {
          await this.inventoryApi.deleteOffer(storeId, offerId);
          this.logger.log(`Deleted stale offer ${offerId} for SKU ${sku}`);
        } catch {
          // Offer may have been withdrawn already
        }
      }

      // Find and delete any remaining offers for this SKU
      try {
        const { offers } = await this.inventoryApi.getOffersBySku(storeId, sku);
        for (const o of offers) {
          if (!o.offerId) continue;
          try {
            if (o.status === 'PUBLISHED') {
              await this.inventoryApi.withdrawOffer(storeId, o.offerId);
            }
            await this.inventoryApi.deleteOffer(storeId, o.offerId);
            this.logger.log(
              `Deleted remaining offer ${o.offerId} for SKU ${sku}`,
            );
          } catch {
            // Best effort
          }
        }
      } catch {
        // No offers found — fine
      }

      // Delete the inventory item itself
      await this.inventoryApi.deleteItem(storeId, sku);
      this.logger.log(
        `Purged stale inventory item for SKU ${sku} — ready for fresh publish`,
      );

      // Recreate the inventory item so createOffer can succeed
      if (inventoryItem) {
        await this.inventoryApi.createOrReplaceItem(
          storeId,
          sku,
          inventoryItem,
        );
        this.logger.log(`Recreated inventory item for SKU ${sku}`);
      }
    } catch (err) {
      this.logger.warn(
        `Could not fully purge stale inventory for SKU ${sku}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /** Reuse an unpublished offer for the SKU when createOffer returns 25002. */
  private async resolveOrCreateOfferId(
    storeId: string,
    offer: EbayOffer,
    store?: Store,
    inventoryItem?: EbayInventoryItem,
  ): Promise<string> {
    try {
      const created = await this.inventoryApi.createOffer(storeId, offer);
      return created.offerId;
    } catch (err: unknown) {
      if (!isEbayOfferAlreadyExistsError(err)) throw err;

      const existingOfferId = extractEbayErrorParameter(err, 'offerId');
      if (existingOfferId) {
        this.logger.warn(
          `Offer already exists for SKU ${offer.sku} — updating offer ${existingOfferId}`,
        );
        try {
          await this.inventoryApi.updateOffer(storeId, existingOfferId, offer);
          return existingOfferId;
        } catch (updateErr: unknown) {
          if (!isEbayInvalidCategoryError(updateErr)) throw updateErr;
          this.logger.warn(
            `Offer ${existingOfferId} for SKU ${offer.sku} has a stale/invalid category — purging and recreating`,
          );
          await this.purgeStaleEbayInventory(
            storeId,
            offer.sku,
            existingOfferId,
            inventoryItem,
          );
          const recreated = await this.inventoryApi.createOffer(storeId, offer);
          return recreated.offerId;
        }
      }

      const { offers } = await this.inventoryApi.getOffersBySku(
        storeId,
        offer.sku,
      );
      const unpublished = offers.find(
        (o) => o.status !== 'PUBLISHED' && o.offerId,
      );
      if (!unpublished?.offerId) throw err;

      this.logger.warn(
        `Offer already exists for SKU ${offer.sku} — updating offer ${unpublished.offerId}`,
      );
      try {
        await this.inventoryApi.updateOffer(
          storeId,
          unpublished.offerId,
          offer,
        );
        return unpublished.offerId;
      } catch (updateErr: unknown) {
        if (!isEbayInvalidCategoryError(updateErr)) throw updateErr;
        this.logger.warn(
          `Offer ${unpublished.offerId} for SKU ${offer.sku} has a stale/invalid category — purging and recreating`,
        );
        await this.purgeStaleEbayInventory(
          storeId,
          offer.sku,
          unpublished.offerId,
          inventoryItem,
        );
        const recreated = await this.inventoryApi.createOffer(storeId, offer);
        return recreated.offerId;
      }
    }
  }

  /**
   * Publish an offer, retrying on eBay's title-propagation-lag error (25016).
   * Only seen after updating an existing offer (see resolveOrCreateOfferId)
   * and publishing it moments later — eBay's publish-validation path
   * occasionally reads a snapshot that predates our just-written inventory
   * item title. The title is correct on both our side and the inventory item
   * we just upserted; waiting briefly and retrying the same publish call
   * (no data changes needed) resolves it once eBay's backend catches up.
   */
  private async publishOfferWithTitlePropagationRetry(
    storeId: string,
    offerId: string,
    maxAttempts = 3,
  ): Promise<EbayPublishResponse> {
    const delaysMs = [2000, 4000];
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await this.inventoryApi.publishOffer(storeId, offerId);
      } catch (err: unknown) {
        lastErr = err;
        const titleLag = isEbayTitleMissingTransientError(err);
        const availabilityLag = isEbayAvailabilityMissingTransientError(err);
        if ((!titleLag && !availabilityLag) || attempt >= maxAttempts - 1) {
          throw err;
        }
        const wait = delaysMs[attempt] ?? 4000;
        this.logger.warn(
          `Publish for offer ${offerId} hit eBay ${availabilityLag ? 'availability' : 'title'}-propagation lag — retry ${attempt + 1}/${maxAttempts - 1} in ${wait}ms`,
        );
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    throw lastErr;
  }

  private async publishOfferWithRetries(
    storeId: string,
    offerId: string,
    store: Store,
    account: ConnectedEbayAccount | null | undefined,
    req: PublishRequest,
  ): Promise<EbayPublishResponse> {
    try {
      return await this.publishOfferWithTitlePropagationRetry(storeId, offerId);
    } catch (publishErr: unknown) {
      // Handle "All compatibilities are invalid" (error 25002). Inventory PUT
      // can persist Trim/Engine/Submodel values that US Motors later rejects
      // at publishOffer. Retry once with unique Make/Model/Year only.
      if (isEbayInvalidCompatibilitiesError(publishErr)) {
        const coreCompatibility = toCoreCompatibilityPayload(req.compatibility);
        if (
          coreCompatibility &&
          compatibilityHasOptionalFields(req.compatibility)
        ) {
          this.logger.warn(
            `Publish for offer ${offerId} (SKU ${req.sku}) rejected due to invalid compatibilities — retrying with core Make/Model/Year`,
          );
          req.compatibility = coreCompatibility;
          await this.syncInventoryCompatibility(storeId, req);
          return this.publishOfferWithTitlePropagationRetry(storeId, offerId);
        }

        this.logger.warn(
          `Publish for offer ${offerId} (SKU ${req.sku}) rejected due to invalid compatibilities — reconciling and retrying`,
        );
        await this.syncInventoryCompatibility(storeId, req);
        return this.publishOfferWithTitlePropagationRetry(storeId, offerId);
      }

      if (!account || !isEbayRecoverableBusinessPolicyError(publishErr)) {
        throw publishErr;
      }

      const marketplaceId = resolveMarketplaceId(store);
      const paReturnIssue = isEbayPartsAccessoriesReturnPolicyError(publishErr);

      this.logger.warn(
        paReturnIssue
          ? `Publish rejected P&A return policy for offer ${offerId} — selecting compliant return policy and retrying`
          : `Publish rejected business policies for offer ${offerId} — refreshing from eBay Account API and retrying`,
      );

      const refreshed = await this.refreshPoliciesFromEbayApi(store, account, {
        persist: true,
        categoryId: req.categoryId,
        condition: req.condition,
        requestedFulfillmentPolicyName: req.requestedFulfillmentPolicyName,
        requestedPaymentPolicyName: req.requestedPaymentPolicyName,
        requestedReturnPolicyName: req.requestedReturnPolicyName,
        // eBay just rejected the policies: only reuse a very recent fetch.
        maxAgeMs: EbayPublishService.POLICY_LIST_REJECTED_MAX_AGE_MS,
      });

      let returnPolicyId: string | undefined;
      const paReturnRequired =
        req.vertical !== 'fashion' &&
        listingRequiresPartsAccessoriesReturnPolicy(
          marketplaceId,
          req.categoryId,
          req.condition,
        );

      if (paReturnIssue && !paReturnRequired) {
        throw new BadRequestException(
          `eBay reported a Parts & Accessories return policy error, but this listing condition (${req.condition ?? 'unknown'}) is not New or New Other — seller-paid return shipping is only mandatory for those conditions per eBay Seller Center. Verify the condition sent to eBay (expect 3000 / USED_EXCELLENT for used parts). If the condition is correct, contact eBay support or SellerPundit — the API may be over-enforcing the rule.`,
        );
      }

      if (paReturnRequired) {
        const ensured = await this.paReturnPolicy.ensureCompliantReturnPolicy({
          store,
          account,
          marketplaceId,
          categoryId: req.categoryId,
          condition: req.condition,
          currentReturnPolicyId: refreshed.returnPolicyId ?? req.returnPolicyId,
        });
        if (ensured.action === 'blocked') {
          throw new BadRequestException(
            ensured.blockedMessage ?? partsAccessoriesReturnPolicyGuidance(),
          );
        }
        returnPolicyId = ensured.returnPolicyId ?? undefined;
      } else {
        returnPolicyId =
          refreshed.returnPolicyId ??
          (await this.pickCompliantReturnPolicyFromStore(
            account.id,
            marketplaceId,
            req.categoryId,
            req.condition,
          ));
      }

      if (
        !refreshed.fulfillmentPolicyId ||
        !refreshed.paymentPolicyId ||
        !returnPolicyId
      ) {
        if (paReturnIssue) {
          throw new BadRequestException(partsAccessoriesReturnPolicyGuidance());
        }
        throw publishErr;
      }

      // Fetch existing offer first — PUT replaces the entire offer, so we must
      // include all existing fields (pricing, category, etc.) to avoid wiping them.
      const existingOffer = await this.inventoryApi.getOffer(storeId, offerId);
      await this.inventoryApi.updateOffer(storeId, offerId, {
        ...existingOffer,
        listingPolicies: {
          fulfillmentPolicyId: refreshed.fulfillmentPolicyId,
          paymentPolicyId: refreshed.paymentPolicyId,
          returnPolicyId,
        },
      });
      return this.inventoryApi.publishOffer(storeId, offerId);
    }
  }

  /**
   * Motors P&A categories often reject USED_GOOD for legacy 3000-Used imports.
   */
  private fallbackConditionForCategory(
    req: PublishRequest,
  ): EbayConditionEnum | undefined {
    const current = mapToEbayConditionEnum(req.condition);
    const usedLike = new Set<EbayConditionEnum>([
      'USED_GOOD',
      'USED_VERY_GOOD',
      'USED_ACCEPTABLE',
    ]);
    if (!usedLike.has(current)) return undefined;
    return 'USED_EXCELLENT';
  }

  /**
   * Build an EbayInventoryItem from the publish request.
   */
  private buildInventoryItem(
    req: PublishRequest,
    store: Store,
  ): EbayInventoryItem {
    const condition = mapToEbayConditionEnum(req.condition);
    const marketplaceId = resolveMarketplaceId(store);
    const item: EbayInventoryItem = {
      availability: {
        shipToLocationAvailability: {
          quantity: req.quantity,
        },
      },
      condition,
      conditionDescription: req.conditionDescription,
      product: {
        title: req.title,
        description: req.description,
        aspects: localizeAspectsForMarketplace(req.aspects, marketplaceId),
        imageUrls: req.imageUrls,
      },
    };

    return item;
  }

  /**
   * Build an EbayOffer from the publish request and store config.
   */
  private buildOffer(req: PublishRequest, store: Store): EbayOffer {
    const storeConfig = (store.config ?? {}) as Record<string, any>;
    const marketplace = resolveMarketplaceId(store);

    const format = req.listingFormat ?? 'FIXED_PRICE';

    const offer: EbayOffer = {
      sku: req.sku,
      marketplaceId: toEbayInventoryApiMarketplaceId(marketplace),
      // Compatibility is application-owned. eBay defaults this field to true
      // when omitted, which can add catalog fitment rows that are not present
      // in our approved catalog/MVL source.
      includeCatalogProductDetails: false,
      format,
      listingDescription: req.listingHtml ?? req.description,
      pricingSummary: {
        price: {
          value: req.price.toFixed(2),
          currency: req.currency ?? this.mpConfig.require(marketplace).currency,
        },
      },
      categoryId: req.categoryId,
      listingPolicies: {
        fulfillmentPolicyId:
          req.fulfillmentPolicyId ?? storeConfig.fulfillmentPolicyId,
        paymentPolicyId: req.paymentPolicyId ?? storeConfig.paymentPolicyId,
        returnPolicyId: req.returnPolicyId ?? storeConfig.returnPolicyId,
      },
      merchantLocationKey: req.merchantLocationKey ?? storeConfig.locationKey,
    };

    offer.listingDuration =
      req.listingDuration ?? (format === 'FIXED_PRICE' ? 'GTC' : undefined);

    return offer;
  }

  /** Wait between offer read-backs; tests replace it. */
  offerUpdateSleep?: (ms: number) => Promise<void>;

  /**
   * Update price and quantity for existing published listings. Each listing
   * is read back with GetItem and the offer re-saved where the bulk call did
   * not reach it (KNOWN_ISSUES R36). Returns one verified result per offer.
   */
  async updatePriceQuantity(
    storeId: string,
    offers: {
      offerId: string;
      price: number;
      quantity: number;
      currency?: string;
    }[],
  ) {
    try {
      const results = await updateOffersVerified(
        {
          inventory: this.inventoryApi,
          trading: this.tradingApi,
          sleep: this.offerUpdateSleep,
        },
        storeId,
        offers.map((o) => ({
          offerId: o.offerId,
          price: { value: o.price.toFixed(2), currency: o.currency ?? 'USD' },
          quantity: o.quantity,
        })),
      );
      return { results };
    } catch (err) {
      throw new BadGatewayException(
        `eBay did not apply every price/quantity change: ${(err as Error).message}`,
      );
    }
  }

  /**
   * End a listing by withdrawing the offer.
   */
  async endListing(storeId: string, offerId: string): Promise<void> {
    await this.inventoryApi.withdrawOffer(storeId, offerId);
    this.logger.log(`Ended listing (offer ${offerId}) on store ${storeId}`);
  }
}
