import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FeatureFlagService } from '../common/feature-flags/feature-flag.service.js';
import { Store } from '../channels/entities/store.entity.js';
import { ConnectedEbayAccount } from '../integrations/ebay/entities/connected-ebay-account.entity.js';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { ListingRecord } from '../listings/listing-record.entity.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import { EbaySellingMetadataService } from '../channels/ebay/ebay-selling-metadata.service.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import {
  attributesFromImportRow,
  DEFAULT_VERTICAL_CONFIG,
  normalizeVerticalConfig,
  validateVerticalAttributes,
  VERTICAL_PROFILES,
} from './vertical.config.js';
import {
  DEFAULT_PRODUCT_VERTICAL,
  isProductVertical,
  normalizeProductVertical,
} from './vertical.types.js';
import type {
  ProductAttributes,
  ProductVertical,
  VerticalCategoryMetadata,
  VerticalConfig,
  VerticalPublishProjection,
} from './vertical.types.js';
import {
  isRestrictedBusinessIndustrialFamily,
  validateBusinessIndustrialAttributes,
} from './business-industrial.config.js';
import {
  buildFashionListingContent,
  fashionAspectsFromAttributes,
  isFashionMetaKey,
  validateFashionAttributes,
} from './fashion.config.js';
import { ProductFamily } from './entities/product-family.entity.js';
import { ProductVariant } from './entities/product-variant.entity.js';
import { VariantMarketplaceMapping } from './entities/variant-marketplace-mapping.entity.js';
import { ProductMarketplaceCategory } from './entities/product-marketplace-category.entity.js';
import { BusinessIndustrialReview } from './entities/business-industrial-review.entity.js';
import { Repository } from 'typeorm';

/** eBay's longest aspect value. */
const EBAY_ASPECT_VALUE_LIMIT = 65;

/**
 * One value for a SINGLE-cardinality aspect whose stored text was split at
 * commas: a selection-only aspect keeps the first value eBay allows; a
 * free-text aspect gets the original text back (or its first part when that
 * is too long).
 */
export function singleAspectValue(
  values: string[],
  mode: string | undefined,
  allowed: string[],
): string {
  if (mode === 'SELECTION_ONLY') {
    const lower = new Map(allowed.map((value) => [value.toLowerCase(), value]));
    for (const value of values) {
      const hit = lower.get(value.trim().toLowerCase());
      if (hit) return hit;
    }
    return values[0];
  }
  const joined = values.map((value) => value.trim()).join(', ');
  return joined.length <= EBAY_ASPECT_VALUE_LIMIT ? joined : values[0];
}

/**
 * Value for an aspect eBay types as NUMBER (e.g. Fabric Weight): the first
 * number in the stored text, at most one decimal, or null when there is none.
 * eBay rejects the whole listing for a word such as "Heavy" there
 * ("Fabric weight must be greater than 0", 2026-12-01).
 */
export function numericAspectValue(values: string[]): string | null {
  for (const value of values) {
    const m = /(\d+(?:[.,]\d+)?)/.exec(value);
    if (!m) continue;
    const n = Math.round(Number(m[1].replace(',', '.')) * 10) / 10;
    if (n > 0) return String(n);
  }
  return null;
}

type ProductLike = Pick<
  CatalogProduct,
  | 'vertical'
  | 'verticalAttributes'
  | 'verticalValidationStatus'
  | 'manualReview'
  | 'title'
  | 'description'
  | 'brand'
  | 'mpn'
  | 'partType'
  | 'price'
  | 'quantity'
  | 'categoryId'
  | 'categoryName'
  | 'conditionId'
  | 'conditionLabel'
  | 'imageUrls'
>;

@Injectable()
export class VerticalsService {
  private readonly logger = new Logger(VerticalsService.name);
  private readonly metadataCache = new Map<
    string,
    { value: VerticalCategoryMetadata; expiresAt: number }
  >();
  private readonly metadataTtlMs = 24 * 60 * 60 * 1000;

  constructor(
    private readonly featureFlags: FeatureFlagService,
    private readonly taxonomy: EbayTaxonomyApiService,
    private readonly sellingMetadata: EbaySellingMetadataService,
    @InjectRepository(Store) private readonly storeRepo: Repository<Store>,
    @InjectRepository(ConnectedEbayAccount)
    private readonly accountRepo: Repository<ConnectedEbayAccount>,
    @InjectRepository(CatalogProduct)
    private readonly productRepo: Repository<CatalogProduct>,
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(ProductFamily)
    private readonly familyRepo: Repository<ProductFamily>,
    @InjectRepository(ProductVariant)
    private readonly variantRepo: Repository<ProductVariant>,
    @InjectRepository(VariantMarketplaceMapping)
    private readonly mappingRepo: Repository<VariantMarketplaceMapping>,
    @InjectRepository(ProductMarketplaceCategory)
    private readonly categoryRepo: Repository<ProductMarketplaceCategory>,
    @InjectRepository(BusinessIndustrialReview)
    private readonly businessIndustrialReviewRepo: Repository<BusinessIndustrialReview>,
  ) {}

  async assertFeatureEnabled(): Promise<void> {
    if (!(await this.featureFlags.isEnabled('multi_vertical_catalog'))) {
      throw new ServiceUnavailableException(
        'Business & Industrial and Fashion workflows are disabled. Enable the multi_vertical_catalog feature flag before configuring a pilot store.',
      );
    }
  }

  async assertIntakeVerticalEnabled(
    vertical: ProductVertical,
    storeId?: string,
  ): Promise<void> {
    if (vertical === DEFAULT_PRODUCT_VERTICAL) return;
    await this.assertFeatureEnabled();
    if (!storeId) return;
    const store = await this.storeRepo.findOneBy({ id: storeId });
    if (!store) throw new NotFoundException(`Store ${storeId} not found`);
    const config = this.getStoreConfig(store);
    if (!config.enabledVerticals.includes(vertical)) {
      throw new BadRequestException(
        `${VERTICAL_PROFILES[vertical].label} is not enabled for store ${store.storeName}`,
      );
    }
  }

  getProfiles() {
    return Object.values(VERTICAL_PROFILES);
  }

  getStoreConfig(store: Store): VerticalConfig {
    return normalizeVerticalConfig(
      store.verticalConfig ?? DEFAULT_VERTICAL_CONFIG,
    );
  }

  async listStoresForOrganization(
    organizationId: string,
  ): Promise<Array<Store & { verticalConfig: VerticalConfig }>> {
    const stores = await this.storeRepo
      .createQueryBuilder('store')
      .leftJoinAndMapOne(
        'store.ebayAccount',
        ConnectedEbayAccount,
        'account',
        'account.primary_store_id = store.id',
      )
      .where(
        'store.organization_id = :organizationId OR account.organization_id = :organizationId',
        { organizationId },
      )
      .orderBy('store.is_primary', 'DESC')
      .addOrderBy('store.store_name', 'ASC')
      .getMany();
    return stores.map((store) => ({
      ...store,
      verticalConfig: this.getStoreConfig(store),
    }));
  }

  async getStoreConfigForOrganization(
    storeId: string,
    organizationId: string,
  ): Promise<VerticalConfig> {
    const store = await this.assertStoreOrganization(storeId, organizationId);
    return this.getStoreConfig(store);
  }

  async updateFashionStoreConfig(
    storeId: string,
    organizationId: string,
    enabled: boolean,
  ): Promise<VerticalConfig> {
    const store = await this.assertStoreOrganization(storeId, organizationId);
    const current = this.getStoreConfig(store);
    if (enabled) await this.assertFeatureEnabled();
    const enabledVerticals = enabled
      ? [
          ...new Set([
            ...current.enabledVerticals,
            'fashion' as ProductVertical,
          ]),
        ]
      : current.enabledVerticals.filter((vertical) => vertical !== 'fashion');
    const defaultVertical =
      enabled || current.defaultVertical !== 'fashion'
        ? current.defaultVertical
        : DEFAULT_PRODUCT_VERTICAL;
    const next = normalizeVerticalConfig({
      ...current,
      enabledVerticals,
      defaultVertical,
    });
    store.verticalConfig = next;
    await this.storeRepo.save(store);
    return next;
  }

  async updateStoreConfig(
    storeId: string,
    organizationId: string,
    patch: Partial<VerticalConfig>,
  ): Promise<VerticalConfig> {
    const store = await this.assertStoreOrganization(storeId, organizationId);
    const current = this.getStoreConfig(store);
    const next = normalizeVerticalConfig({ ...current, ...patch });
    const newVerticals = next.enabledVerticals.filter(
      (v) => v !== DEFAULT_PRODUCT_VERTICAL,
    );
    if (
      newVerticals.length ||
      next.defaultVertical !== DEFAULT_PRODUCT_VERTICAL
    ) {
      await this.assertFeatureEnabled();
    }
    if (!next.enabledVerticals.includes(next.defaultVertical)) {
      throw new BadRequestException(
        'The store default vertical must be enabled for that store',
      );
    }
    store.verticalConfig = next;
    await this.storeRepo.save(store);
    return next;
  }

  resolveVertical(
    product: Pick<ProductLike, 'vertical'> | null | undefined,
    listing: Pick<ListingRecord, 'vertical'> | null | undefined,
    frozenVertical?: ProductVertical | null,
  ): ProductVertical {
    if (frozenVertical && isProductVertical(frozenVertical))
      return frozenVertical;
    if (product?.vertical && isProductVertical(product.vertical))
      return product.vertical;
    if (listing?.vertical && isProductVertical(listing.vertical))
      return listing.vertical;
    return DEFAULT_PRODUCT_VERTICAL;
  }

  normalizeIntakeVertical(value: unknown): ProductVertical {
    const vertical = normalizeProductVertical(value);
    if (
      value != null &&
      typeof value === 'string' &&
      !isProductVertical(value) &&
      vertical === DEFAULT_PRODUCT_VERTICAL
    ) {
      const normalized = value.trim().toLowerCase().replace(/[ -]+/g, '_');
      if (!['auto', 'motors', 'automotive'].includes(normalized)) {
        throw new BadRequestException(
          `Unsupported product vertical "${value}"`,
        );
      }
    }
    return vertical;
  }

  buildAttributes(
    vertical: ProductVertical,
    data: Record<string, string>,
  ): ProductAttributes {
    const candidate = attributesFromImportRow(vertical, data);
    const validated = validateVerticalAttributes(vertical, candidate);
    if (validated.errors.length)
      throw new BadRequestException(validated.errors);
    return validated.attributes;
  }

  async buildPublishProjection(params: {
    vertical: ProductVertical;
    product: ProductLike;
    listing: ListingRecord | null;
    storeId: string;
    marketplaceId: string;
  }): Promise<VerticalPublishProjection | null> {
    if (params.vertical === DEFAULT_PRODUCT_VERTICAL) return null;
    await this.assertIntakeVerticalEnabled(params.vertical, params.storeId);

    const productAttributes = validateVerticalAttributes(
      params.vertical,
      params.product.verticalAttributes ?? {},
    );
    const warnings = [
      ...productAttributes.errors.map(
        (error) => `Invalid vertical attributes: ${error}`,
      ),
    ];
    const blockingErrors: string[] = [];
    if (params.vertical === 'business_industrial') {
      const allowUnapprovedPublish =
        process.env.BUSINESS_INDUSTRIAL_ALLOW_UNAPPROVED_PUBLISH === 'true';
      const businessIndustrial = validateBusinessIndustrialAttributes(
        params.product.verticalAttributes ?? {},
      );
      for (const error of businessIndustrial.errors) {
        blockingErrors.push(
          `Invalid Business & Industrial attributes: ${error}`,
        );
      }
      warnings.push(...businessIndustrial.warnings);
      if (
        !allowUnapprovedPublish &&
        params.product.verticalValidationStatus !== 'approved'
      ) {
        blockingErrors.push(
          'Business & Industrial compliance review must be approved before publishing',
        );
      }
      const productIdentity = params.product as CatalogProduct;
      const review = await this.businessIndustrialReviewRepo.findOne({
        where: {
          organizationId: productIdentity.organizationId!,
          catalogProductId: productIdentity.id,
        },
      });
      if (!allowUnapprovedPublish && review?.status !== 'approved') {
        blockingErrors.push(
          'A recorded Business & Industrial compliance decision is required before publishing',
        );
      }
      const attributes = businessIndustrial.attributes;
      if (
        !allowUnapprovedPublish &&
        isRestrictedBusinessIndustrialFamily(attributes.categoryFamily) &&
        !review?.restrictedCategoryCleared
      ) {
        blockingErrors.push(
          'Restricted Business & Industrial categories require recorded compliance clearance before publishing',
        );
      }
      if (!allowUnapprovedPublish && params.product.manualReview) {
        blockingErrors.push(
          'Business & Industrial listing is quarantined and cannot be published',
        );
      }
      const shippingMode = attributes.shippingMode;
      if (!shippingMode)
        blockingErrors.push(
          'shippingMode is required for Business & Industrial publishing',
        );
      if (!attributes.dispatchLocation)
        blockingErrors.push(
          'dispatchLocation is required for Business & Industrial publishing',
        );
      if (!attributes.shippingCoverage)
        blockingErrors.push(
          'shippingCoverage is required for Business & Industrial publishing',
        );
      if (shippingMode === 'parcel' || shippingMode === 'freight') {
        for (const field of [
          'packedLength',
          'packedWidth',
          'packedHeight',
          'packedWeight',
          'packedDimensionsUnit',
          'packedWeightUnit',
        ]) {
          if (attributes[field] === undefined || attributes[field] === '')
            blockingErrors.push(
              `${field} is required for ${shippingMode} shipping`,
            );
        }
      }
      if (shippingMode === 'freight' && !attributes.freightLoadingFacilities) {
        blockingErrors.push(
          'freightLoadingFacilities is required for freight shipping',
        );
      }
    }
    if (params.vertical === 'fashion') {
      const fashionAttributes = params.product.verticalAttributes ?? {};
      if (
        fashionAttributes._sourceFormat === 'artisticserver-fashion-export' &&
        fashionAttributes._imageMirrorStatus !== 'complete'
      ) {
        blockingErrors.push(
          'All source catalogue photos must be copied to application storage as WebP before publishing; re-import the source catalogue to retry failed image copies',
        );
      }
      if (
        fashionAttributes._sourceFormat === 'artisticserver-fashion-export' &&
        fashionAttributes._measurementUnitReviewRequired === true
      ) {
        blockingErrors.push(
          'Confirm whether the imported source measurements are in cm or inches before publishing',
        );
      }
      const fashion = validateFashionAttributes(fashionAttributes);
      for (const error of fashion.errors) {
        blockingErrors.push(`Invalid Fashion attributes: ${error}`);
      }
      warnings.push(...fashion.warnings);
      if (params.product.verticalValidationStatus !== 'approved') {
        blockingErrors.push(
          'Fashion authenticity/compliance review must be approved before publishing',
        );
      }
      if (params.product.manualReview) {
        blockingErrors.push(
          'Fashion listing is quarantined and cannot be published',
        );
      }
    }
    const categoryId =
      params.listing?.categoryId?.trim() ||
      params.product.categoryId?.trim() ||
      '';
    const metadata = categoryId
      ? await this.getCategoryMetadata(
          params.storeId,
          params.marketplaceId,
          categoryId,
        ).catch((error: unknown) => {
          blockingErrors.push(
            `Category metadata could not be validated for ${categoryId}. Refresh eBay metadata and try again: ${error instanceof Error ? error.message : String(error)}`,
          );
          return null;
        })
      : null;
    if (!categoryId)
      blockingErrors.push(
        params.vertical === 'fashion'
          ? 'An eBay Fashion leaf category is required before publishing'
          : params.vertical === 'business_industrial'
            ? 'An eBay Business & Industrial leaf category is required before publishing'
            : 'An eBay leaf category is required before publishing',
      );

    let conditionId = (
      params.listing?.conditionId ||
      params.product.conditionId ||
      ''
    ).trim();
    let condition = this.mapCondition(
      conditionId,
      params.listing?.conditionLabel || params.product.conditionLabel,
    );
    if (!condition)
      blockingErrors.push(
        'A category-supported eBay condition is required; no condition was inferred',
      );
    if (metadata?.supportedConditions.length) {
      const supportedConditionId = this.pickSupportedConditionId(
        condition,
        metadata.supportedConditions,
        conditionId || null,
      );
      if (supportedConditionId) {
        if (supportedConditionId !== conditionId) {
          warnings.push(
            `Normalized eBay condition ${conditionId || '(inferred)'} to category-supported condition ${supportedConditionId} for category ${categoryId}`,
          );
        }
        conditionId = supportedConditionId;
        condition = this.mapCondition(conditionId, null);
      } else if (!conditionId) {
        blockingErrors.push(
          'Select an explicit eBay condition supported by the chosen category',
        );
      } else {
        blockingErrors.push(
          'eBay condition ' +
            conditionId +
            ' is not supported by category ' +
            categoryId,
        );
      }
    }
    const aspects = this.buildAspects(
      params.product,
      params.listing,
      productAttributes.attributes,
    );
    if (metadata) {
      for (const aspect of metadata.aspects) {
        const name = aspect.localizedAspectName;
        // Imported/editor keys are normalized; always emit eBay's canonical display name.
        const normalize = (key: string) =>
          key
            .trim()
            .replace(/[^a-zA-Z0-9]+(.)/g, (_match, ch: string) =>
              ch.toUpperCase(),
            )
            .toLowerCase();
        const matched = Object.keys(aspects).find(
          (key) => normalize(key) === normalize(name),
        );
        let values = aspects[name] ?? aspects[matched ?? ''] ?? [];
        if (matched && matched !== name) {
          aspects[name] = values;
          delete aspects[matched];
        }
        // eBay's NUMBER aspects take a number only; a word fails the publish.
        if (
          values.length &&
          aspect.aspectConstraint?.aspectDataType === 'NUMBER'
        ) {
          const number = numericAspectValue(values);
          if (number === null) {
            warnings.push(
              `eBay aspect "${name}" takes a number; "${values.join(', ')}" is left off`,
            );
            delete aspects[name];
            values = [];
          } else if (values.length !== 1 || values[0] !== number) {
            aspects[name] = [number];
            values = aspects[name];
          }
        }
        if (
          aspect.aspectConstraint?.aspectRequired &&
          values.length === 0 &&
          params.vertical !== 'business_industrial'
        ) {
          blockingErrors.push(
            `Required eBay aspect "${name}" is missing for category ${categoryId}`,
          );
        }
        if (
          aspect.aspectConstraint?.aspectRequired &&
          values.length === 0 &&
          params.vertical === 'business_industrial'
        ) {
          // A B&I uncertainty fallback is used only when eBay explicitly
          // advertises that exact value for the selected aspect.
          const allowedValues = (aspect.aspectValues ?? [])
            .map((value) => value.localizedValue?.trim())
            .filter((value): value is string => Boolean(value));
          const fallbackName = normalize(name) === 'brand'
            ? 'unbranded'
            : 'does not apply';
          const fallback = allowedValues.find(
            (value) => normalize(value) === fallbackName,
          );
          if (fallback) {
            aspects[name] = [fallback];
            values = aspects[name];
            warnings.push(
              `Required eBay aspect "${name}" was not evidenced; using the category-approved "${fallback}" value.`,
            );
          } else {
            blockingErrors.push(
              `Required eBay aspect "${name}" is missing for category ${categoryId}`,
            );
          }
        }
        // Stored values are split at commas, so one free-text value such as
        // "Machine Wash Cold, With Like Colors" arrives as two. eBay rejects
        // more than one value for a SINGLE aspect, so send one value.
        if (
          values.length > 1 &&
          aspect.aspectConstraint?.itemToAspectCardinality === 'SINGLE'
        ) {
          const single = singleAspectValue(
            values,
            aspect.aspectConstraint?.aspectMode,
            (aspect.aspectValues ?? [])
              .map((value) => value.localizedValue?.trim())
              .filter((value): value is string => Boolean(value)),
          );
          aspects[name] = [single];
          values = aspects[name];
          warnings.push(
            `eBay aspect "${name}" takes one value; sending "${single}"`,
          );
        }
        const maxValues = (aspect.aspectConstraint as Record<string, unknown>)
          ?.aspectMaxValues;
        if (typeof maxValues === 'number' && values.length > maxValues) {
          blockingErrors.push(
            `eBay aspect "${name}" allows at most ${maxValues} value(s)`,
          );
        }
      }
    }

    const fashionContent =
      params.vertical === 'fashion'
        ? buildFashionListingContent({
            brand: params.product.brand,
            title: params.listing?.title || params.product.title,
            attributes: productAttributes.attributes,
            conditionLabel:
              params.listing?.conditionLabel || params.product.conditionLabel,
          })
        : null;
    const title =
      params.listing?.title?.trim() ||
      params.product.title?.trim() ||
      fashionContent?.title ||
      '';
    const description =
      params.listing?.description?.trim() ||
      params.product.description?.trim() ||
      fashionContent?.description ||
      title;
    if (!title) blockingErrors.push('A product title is required');
    if (
      !params.product.imageUrls?.length &&
      !params.listing?.itemPhotoUrl?.trim()
    )
      warnings.push(
        'No image is currently stored; publish will require at least one HTTPS image',
      );

    return {
      vertical: params.vertical,
      title,
      description,
      categoryId,
      aspects,
      condition: condition ?? 'NEW',
      conditionDescription: params.product.conditionLabel ?? undefined,
      warnings,
      blockingErrors,
      taxonomyAspects: metadata?.aspects ?? [],
    };
  }

  async getCategoryMetadata(
    storeId: string,
    marketplaceId: string,
    categoryId: string,
  ): Promise<VerticalCategoryMetadata> {
    const normalizedCategory = categoryId.trim();
    const key = `${marketplaceId}:${normalizedCategory}`;
    const cached = this.metadataCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const treeId = await this.taxonomy.getDefaultCategoryTreeId(marketplaceId);
    const [aspects, policy] = await Promise.all([
      this.taxonomy.getItemAspectsForCategory(normalizedCategory, treeId),
      this.sellingMetadata
        .getCategoryPolicies(storeId, marketplaceId, normalizedCategory)
        .catch(() => null),
    ]);
    const metadata: VerticalCategoryMetadata = {
      marketplaceId,
      categoryTreeId: treeId,
      categoryId: normalizedCategory,
      aspects,
      supportedConditions: policy?.supportedConditions ?? [],
      supportsVariations: policy?.supportsVariations ?? null,
      fetchedAt: new Date().toISOString(),
    };
    this.metadataCache.set(key, {
      value: metadata,
      expiresAt: Date.now() + this.metadataTtlMs,
    });
    return metadata;
  }

  async persistCategoryMetadata(
    productId: string,
    organizationId: string | null,
    vertical: ProductVertical,
    metadata: VerticalCategoryMetadata,
  ) {
    const existing = await this.categoryRepo.findOne({
      where: {
        catalogProductId: productId,
        marketplaceId: metadata.marketplaceId,
      },
    });
    const row =
      existing ??
      this.categoryRepo.create({
        catalogProductId: productId,
        marketplaceId: metadata.marketplaceId,
      });
    Object.assign(row, {
      organizationId,
      vertical,
      categoryTreeId: metadata.categoryTreeId,
      categoryId: metadata.categoryId,
      categoryName: metadata.categoryName ?? null,
      aspectMetadata: metadata.aspects as unknown as Record<string, unknown>[],
      conditionMetadata: metadata.supportedConditions,
      supportsVariations: metadata.supportsVariations,
      fetchedAt: new Date(metadata.fetchedAt),
      invalidatedAt: null,
    });
    return this.categoryRepo.save(row);
  }

  async createFamily(input: {
    organizationId: string;
    catalogProductId: string;
    name: string;
    slug: string;
    vertical: ProductVertical;
  }) {
    if (input.vertical === DEFAULT_PRODUCT_VERTICAL) {
      throw new BadRequestException(
        'Product families are only available for pilot non-automotive verticals',
      );
    }
    await this.assertFeatureEnabledForNonAutomotive(input.vertical);
    const product = await this.productRepo.findOneBy({
      id: input.catalogProductId,
    });
    if (!product) throw new NotFoundException('Catalog product not found');
    if (product.vertical && product.vertical !== input.vertical)
      throw new ConflictException(
        'Product family vertical does not match the catalog product',
      );
    return this.familyRepo.save(this.familyRepo.create(input));
  }

  async createVariant(input: {
    organizationId: string;
    familyId: string;
    sku: string;
    price?: number;
    quantity?: number;
    attributes?: unknown;
    imageUrls?: string[];
    conditionId?: string;
  }) {
    const family = await this.familyRepo.findOneBy({
      id: input.familyId,
      organizationId: input.organizationId,
    });
    if (!family) throw new NotFoundException('Product family not found');
    const validated = validateVerticalAttributes(
      family.vertical,
      input.attributes ?? {},
    );
    if (validated.errors.length)
      throw new BadRequestException(validated.errors);
    const variant = this.variantRepo.create({
      organizationId: input.organizationId,
      familyId: family.id,
      catalogProductId: family.catalogProductId,
      vertical: family.vertical,
      sku: input.sku.trim(),
      price: input.price ?? null,
      quantity: input.quantity ?? 0,
      attributes: validated.attributes,
      imageUrls: input.imageUrls ?? [],
      conditionId: input.conditionId ?? null,
    });
    return this.variantRepo.save(variant);
  }

  async listVariants(familyId: string, organizationId: string) {
    return this.variantRepo.find({
      where: { familyId, organizationId },
      order: { sku: 'ASC' },
    });
  }

  async createVariantMapping(input: {
    organizationId: string;
    variantId: string;
    ebayAccountId: string;
    marketplaceId: string;
    inventorySku?: string;
  }) {
    const variant = await this.variantRepo.findOneBy({
      id: input.variantId,
      organizationId: input.organizationId,
    });
    if (!variant) throw new NotFoundException('Product variant not found');
    const account = await this.accountRepo.findOneBy({
      id: input.ebayAccountId,
      organizationId: input.organizationId,
    });
    if (!account)
      throw new NotFoundException(
        'eBay account not found in this organization',
      );
    return this.mappingRepo.save(
      this.mappingRepo.create({
        variantId: variant.id,
        ebayAccountId: account.id,
        marketplaceId: input.marketplaceId,
        inventorySku: input.inventorySku?.trim() || variant.sku,
        offerId: null,
        listingId: null,
        status: 'pending',
        lastError: null,
        resultPayload: null,
      }),
    );
  }

  private async assertStoreOrganization(
    storeId: string,
    organizationId: string,
  ): Promise<Store> {
    const store = await this.storeRepo.findOneBy({ id: storeId });
    if (!store) throw new NotFoundException(`Store ${storeId} not found`);
    if (store.organizationId === organizationId) return store;
    const account = await this.accountRepo.findOneBy({
      primaryStoreId: storeId,
      organizationId,
    });
    if (!account)
      throw new NotFoundException(
        `Store ${storeId} is not available in this organization`,
      );
    return store;
  }

  private async assertFeatureEnabledForNonAutomotive(
    vertical: ProductVertical,
  ) {
    if (vertical !== DEFAULT_PRODUCT_VERTICAL)
      await this.assertFeatureEnabled();
  }

  private buildAspects(
    product: ProductLike,
    listing: ListingRecord | null,
    attributes: ProductAttributes,
  ): Record<string, string[]> {
    if (product.vertical === 'fashion') {
      return fashionAspectsFromAttributes(attributes, listing?.cBrand ?? product.brand);
    }
    const result: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(attributes)) {
      if (isFashionMetaKey(key)) continue;
      const values = Array.isArray(value) ? value : [String(value)];
      if (values.length && values.every((item) => item.trim().length > 0))
        result[key] = values;
    }
    const fallback: Array<[string, string | null | undefined]> = [
      ['Brand', listing?.cBrand?.trim() || product.brand],
      ['MPN', listing?.cManufacturerPartNumber?.trim() || product.mpn],
      ['Model', attributes.model as string | undefined],
      [
        'Type',
        listing?.cType?.trim() ||
          product.partType ||
          (attributes.partType as string | undefined),
      ],
      [
        'Material',
        listing?.cMaterial ?? (attributes.material as string | undefined),
      ],
    ];
    for (const [key, value] of fallback)
      if (value?.trim() && !result[key]) result[key] = [value.trim()];
    if (
      product.vertical === 'business_industrial' &&
      !result['Form Factor'] &&
      /rack[ -]?mount/i.test(
        [product.title, product.partType, attributes.mounting]
          .filter(Boolean)
          .join(' '),
      )
    )
      result['Form Factor'] = ['Rack Mount'];
    if (
      product.vertical === 'business_industrial' &&
      !result.Model &&
      product.mpn?.trim() &&
      product.mpn.trim().toLowerCase() !== 'does not apply'
    )
      result.Model = [product.mpn.trim()];
    if (
      product.vertical === 'business_industrial' &&
      !result.Model &&
      product.mpn?.trim().toLowerCase() === 'does not apply'
    )
      result.Model = ['Model Not Specified'];
    return result;
  }

  private mapCondition(
    conditionId?: string | null,
    conditionLabel?: string | null,
  ): string | null {
    // eBay's category condition IDs are not interchangeable. In particular,
    // 3000 is the canonical "Used" condition for many Business & Industrial
    // categories, while 5000 is "Used - Good" and is rejected by categories
    // that do not expose that finer-grained condition. Preserve an explicit
    // imported numeric ID instead of collapsing every used item to 5000.
    if (conditionId?.trim() === '3000') return 'USED_EXCELLENT';
    if (!conditionId?.trim() && /^used$/i.test(conditionLabel?.trim() ?? '')) {
      return 'USED_EXCELLENT';
    }
    const raw = `${conditionId ?? ''} ${conditionLabel ?? ''}`.toLowerCase();
    if (raw.includes('1750')) return 'NEW_WITH_DEFECTS';
    if (raw.includes('1000') || raw.includes('new')) return 'NEW';
    if (raw.includes('1500') || raw.includes('open')) return 'NEW_OTHER';
    if (raw.includes('2000') || raw.includes('certified'))
      return 'CERTIFIED_REFURBISHED';
    if (raw.includes('2500') || raw.includes('refurb'))
      return 'SELLER_REFURBISHED';
    if (raw.includes('7000') || raw.includes('parts'))
      return 'FOR_PARTS_OR_NOT_WORKING';
    if (raw.includes('3000')) return 'USED_EXCELLENT';
    if (raw.includes('4000')) return 'USED_VERY_GOOD';
    if (raw.includes('5000')) return 'USED_GOOD';
    if (raw.includes('6000')) return 'USED_ACCEPTABLE';
    if (raw.includes('very good')) return 'USED_VERY_GOOD';
    if (raw.includes('acceptable')) return 'USED_ACCEPTABLE';
    if (raw.includes('good') || raw.includes('used')) return 'USED_GOOD';
    return null;
  }

  private pickSupportedConditionId(
    condition: string | null,
    supportedConditions: string[],
    preferredId: string | null,
  ): string | null {
    const supported = new Set(
      supportedConditions.map((value) => String(value).trim()).filter(Boolean),
    );
    if (preferredId && supported.has(preferredId)) return preferredId;

    const candidates =
      condition === 'FOR_PARTS_OR_NOT_WORKING'
        ? ['7000']
        : condition === 'NEW' ||
            condition === 'NEW_OTHER' ||
            condition === 'NEW_WITH_DEFECTS'
          ? ['1000', '1500', '1750']
          : condition === 'MANUFACTURER_REFURBISHED' ||
              condition === 'CERTIFIED_REFURBISHED' ||
              condition === 'SELLER_REFURBISHED'
            ? ['2000', '2500']
            : condition === 'USED_EXCELLENT' ||
                condition === 'USED_VERY_GOOD' ||
                condition === 'USED_GOOD' ||
                condition === 'USED_ACCEPTABLE'
              ? ['3000', '4000', '5000', '6000']
              : [];
    return candidates.find((candidate) => supported.has(candidate)) ?? null;
  }
}
