import type { ProductVertical } from '../../../verticals/vertical.types.js';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  marketplaceKeyForEbay,
  normaliseMarketplace,
} from '../../../listings/utils/marketplace-price.js';
import { CatalogProduct } from '../../../catalog-import/entities/catalog-product.entity.js';
import { ListingRecord } from '../../../listings/listing-record.entity.js';
import { ImageAsset } from '../../../storage/entities/image-asset.entity.js';
import { StorageService } from '../../../storage/storage.service.js';
import { fashionEbayMasterImages } from '../../../fashion-batch-publish/fashion-ebay-images.util.js';
import {
  flattenImageUrlInputs,
  isSingleImageBrand,
  sanitizeEbayImageUrls,
  selectPrimaryImageForBrand,
} from '../../../channels/ebay/ebay-listing-images.util.js';

/** Filter out S3 temp-path URLs that may have been deleted after cleanup.
 *  Returns only durable URLs (catalog-images/, originals/, etc). If all URLs
 *  were temp, returns the raw temp URLs as a last resort so we don't lose images. */
function filterTempUrls(urls: string[] | string | null | undefined): string[] {
  const arr = Array.isArray(urls) ? urls : urls ? [urls] : [];
  const tempPattern = /\/temp\//;
  const durable = arr.filter((u) => u && !tempPattern.test(u));
  return durable.length > 0 ? durable : arr.filter(Boolean);
}

function isDurableUrl(url: string): boolean {
  return !/\/temp\//.test(url);
}

/** Unified publish snapshot from catalog_products and/or listing_records. */
export interface CatalogPublishSnapshot {
  catalogProductId: string;
  listingRecordId: string | null;
  sku: string;
  title: string;
  description: string | null;
  brand: string | null;
  mpn: string | null;
  partType: string | null;
  price: number | null;
  /**
   * Marketplace whose currency `price` is in: the listing row's marketplace
   * (US / AU / DE) when the price came from the row, `US` when it came from
   * the catalogue's US-dollar base price.
   */
  priceMarketplace?: string;
  quantity: number | null;
  categoryId: string | null;
  conditionId: string | null;
  conditionLabel: string | null;
  imageUrls: string[];
  /** Frozen product vertical; omitted legacy snapshots resolve to automotive. */
  vertical?: ProductVertical | null;
}

export interface ResolvedCatalogPublishSource {
  snapshot: CatalogPublishSnapshot;
  catalogProduct: CatalogProduct | null;
  listingRecord: ListingRecord | null;
  warnings: string[];
  /**
   * True when the reference ID was a listing_records.id (the listing record is
   * the source and wins in the snapshot); false when it was a catalog product
   * and the listing record was only found by SKU.
   */
  fromListingRecord?: boolean;
}

@Injectable()
export class CatalogPublishResolverService {
  constructor(
    @InjectRepository(CatalogProduct)
    private readonly catalogRepo: Repository<CatalogProduct>,
    @InjectRepository(ListingRecord)
    private readonly listingRepo: Repository<ListingRecord>,
    @InjectRepository(ImageAsset)
    private readonly assetRepo: Repository<ImageAsset>,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Resolve a catalog browse/publish reference ID.
   * Accepts either catalog_products.id or listing_records.id (catalog UI uses the latter).
   */
  async resolve(
    productRefId: string,
  ): Promise<ResolvedCatalogPublishSource | null> {
    const warnings: string[] = [];

    let catalogProduct = await this.catalogRepo.findOne({
      where: { id: productRefId },
    });
    let listingRecord = await this.listingRepo.findOne({
      where: { id: productRefId },
    });
    const resolvedFromListingId = Boolean(listingRecord);

    if (!catalogProduct && listingRecord?.customLabelSku) {
      catalogProduct = await this.catalogRepo.findOne({
        where: { sku: listingRecord.customLabelSku },
      });
      if (catalogProduct) {
        warnings.push('Resolved catalog product by SKU from listing record');
      }
    }

    if (!listingRecord && catalogProduct?.sku) {
      listingRecord = await this.listingRepo.findOne({
        where: { customLabelSku: catalogProduct.sku },
        order: {
          publishedAt: { direction: 'DESC', nulls: 'LAST' } as any,
          updatedAt: 'DESC',
        },
      });
    }

    if (!catalogProduct && !listingRecord) {
      return null;
    }

    if (!catalogProduct && listingRecord) {
      catalogProduct = await this.ensureCatalogProductFromListing(
        listingRecord,
        warnings,
      );
    } else if (catalogProduct && listingRecord) {
      catalogProduct = await this.backfillCatalogProductFromListing(
        catalogProduct,
        listingRecord,
        warnings,
      );
    }

    const imageBrand = resolvedFromListingId
      ? (listingRecord?.cBrand ?? catalogProduct?.brand)
      : (catalogProduct?.brand ?? listingRecord?.cBrand);
    const resolvedImageUrls = await this.resolveImageUrls(
      catalogProduct,
      listingRecord,
      warnings,
      resolvedFromListingId,
      imageBrand,
    );

    const imageUrls = isSingleImageBrand(imageBrand)
      ? selectPrimaryImageForBrand(resolvedImageUrls, imageBrand)
      : resolvedImageUrls;

    const preferListing = <T>(
      listingValue: T | null | undefined,
      catalogValue: T | null | undefined,
    ): T | null =>
      resolvedFromListingId
        ? (listingValue ?? catalogValue ?? null)
        : (catalogValue ?? listingValue ?? null);
    const preferListingText = (
      listingValue: string | null | undefined,
      catalogValue: string | null | undefined,
    ): string | null => {
      const listingText = listingValue?.trim();
      const catalogText = catalogValue?.trim();
      return resolvedFromListingId
        ? listingText || catalogText || null
        : catalogText || listingText || null;
    };
    const listingSku = listingRecord?.customLabelSku?.trim();
    const catalogSku = catalogProduct?.sku?.trim();
    if (listingSku && catalogSku && listingSku !== catalogSku) {
      warnings.push(
        resolvedFromListingId
          ? 'Catalog SKU differs from the reviewed listing custom label SKU; using the listing value for publish'
          : 'Listing custom label SKU differs from the catalog SKU; using the catalog value for publish',
      );
    }
    const publishSku = resolvedFromListingId
      ? listingSku || catalogSku
      : catalogSku || listingSku;

    const listingPrice = listingRecord?.startPriceNum ?? null;
    const catalogPrice =
      catalogProduct?.price != null ? Number(catalogProduct.price) : null;
    const priceFromListing = resolvedFromListingId
      ? listingPrice != null
      : catalogPrice == null && listingPrice != null;

    const snapshot: CatalogPublishSnapshot = {
      catalogProductId: catalogProduct!.id,
      listingRecordId: listingRecord?.id ?? null,
      sku:
        publishSku ||
        catalogProduct?.id ||
        listingRecord!.id,
      title:
        preferListing(listingRecord?.title, catalogProduct?.title)?.trim() ||
        '',
      description: preferListing(
        listingRecord?.description,
        catalogProduct?.description,
      ),
      brand: preferListingText(
        listingRecord?.cBrand ?? listingRecord?.manufacturerName,
        catalogProduct?.brand,
      ),
      mpn: preferListingText(
        listingRecord?.cManufacturerPartNumber,
        catalogProduct?.mpn,
      ),
      partType: preferListingText(
        listingRecord?.cType,
        catalogProduct?.partType,
      ),
      price: preferListing(listingPrice, catalogPrice),
      priceMarketplace: priceFromListing
        ? normaliseMarketplace(listingRecord?.marketplace)
        : 'US',
      quantity: preferListing(
        listingRecord?.quantityNum,
        catalogProduct?.quantity,
      ),
      categoryId: preferListing(
        listingRecord?.categoryId,
        catalogProduct?.categoryId,
      ),
      conditionId: preferListing(
        listingRecord?.conditionId,
        catalogProduct?.conditionId,
      ),
      conditionLabel: catalogProduct?.conditionLabel ?? null,
      imageUrls,
      vertical: catalogProduct?.vertical ?? listingRecord?.vertical ?? null,
    };

    return {
      snapshot,
      catalogProduct,
      listingRecord,
      warnings,
      fromListingRecord: resolvedFromListingId,
    };
  }

  /**
   * Resolve the publish source for one target marketplace.
   *
   * Owner decision D6 (Phase 3 slice 4, 2026-12-20): an auto-parts SKU keeps
   * one listing row per marketplace (US / AU / DE), each with its own title
   * and description and its price in that marketplace's currency. Publishing
   * to a store on another marketplace uses the SKU's row for that marketplace
   * when one exists, so an AU store gets the AU row and its AUD price instead
   * of a copy of whichever row was selected. Without such a row the selected
   * source is kept; the listing builder then converts its price.
   *
   * Fashion and Business & Industrial are left as they are: their rows carry
   * no marketplace and their publish flows choose their own source.
   */
  async resolveForMarketplace(
    productRefId: string,
    marketplaceId: string,
  ): Promise<ResolvedCatalogPublishSource | null> {
    const resolved = await this.resolve(productRefId);
    if (!resolved) return null;

    const vertical = resolved.snapshot.vertical ?? null;
    if (vertical && vertical !== 'automotive') return resolved;

    const target = marketplaceKeyForEbay(marketplaceId);
    const row = resolved.listingRecord;
    const current =
      resolved.fromListingRecord && row
        ? normaliseMarketplace(row.marketplace)
        : 'US';
    if (current === target) return resolved;

    const sku =
      row?.customLabelSku?.trim() || resolved.catalogProduct?.sku?.trim();
    if (!sku) return resolved;

    const sibling = await this.findMarketplaceRow(
      sku,
      target,
      row?.organizationId ?? resolved.catalogProduct?.organizationId ?? null,
    );
    if (!sibling || sibling.id === row?.id) return resolved;

    const swapped = await this.resolve(sibling.id);
    if (!swapped) return resolved;
    swapped.warnings.push(
      `Publishing the SKU's ${target} version (listing ${sibling.id}) to this ${target} store`,
    );
    return swapped;
  }

  /** The SKU's live (not deleted) auto-parts row for one marketplace key. */
  private async findMarketplaceRow(
    sku: string,
    marketplaceKey: string,
    organizationId: string | null,
  ): Promise<{ id: string } | null> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .select(['l.id'])
      .where('l.customLabelSku = :sku', { sku })
      .andWhere("(l.vertical IS NULL OR l.vertical = 'automotive')")
      .andWhere('l.organizationId IS NOT DISTINCT FROM :org', {
        org: organizationId,
      });
    if (marketplaceKey === 'US') {
      qb.andWhere(
        "(l.marketplace IS NULL OR upper(regexp_replace(l.marketplace, '^EBAY_', '')) IN ('', 'US'))",
      );
    } else if (marketplaceKey === 'GB') {
      // Pipeline rows say UK, eBay says GB.
      qb.andWhere("upper(regexp_replace(l.marketplace, '^EBAY_', '')) IN ('GB', 'UK')");
    } else {
      qb.andWhere("upper(regexp_replace(l.marketplace, '^EBAY_', '')) = :mkt", {
        mkt: marketplaceKey,
      });
    }
    return qb
      .orderBy('l.publishedAt', 'DESC', 'NULLS LAST')
      .addOrderBy('l.updatedAt', 'DESC')
      .getOne();
  }

  private async resolveImageUrls(
    catalogProduct: CatalogProduct | null,
    listingRecord: ListingRecord | null,
    warnings: string[],
    preferListingRecord = false,
    brandOrTitle?: string | null,
  ): Promise<string[]> {
    const masters = fashionEbayMasterImages(catalogProduct);
    if (masters) {
      warnings.push(
        `Using ${masters.length} eBay master image(s) from the Fashion publish pipeline`,
      );
      return masters;
    }

    const candidates: string[] = [];

    const addListingImages = () => {
      if (listingRecord?.itemPhotoUrl)
        candidates.push(...filterTempUrls(listingRecord.itemPhotoUrl));
    };
    const addCatalogImages = () => {
      if (catalogProduct?.imageUrls?.length) {
        candidates.push(...filterTempUrls(catalogProduct.imageUrls));
      }
    };
    if (preferListingRecord) {
      addListingImages();
      addCatalogImages();
    } else {
      addCatalogImages();
      addListingImages();
    }
    if (listingRecord?.itemPhotoUrl && !catalogProduct?.imageUrls?.length) {
      warnings.push('Using images from listing record itemPhotoUrl');
    }

    const hasOnlyTempUrls =
      candidates.length > 0 && !candidates.some(isDurableUrl);

    if (listingRecord?.id && (!candidates.length || hasOnlyTempUrls)) {
      const assets = await this.assetRepo.find({
        where: { listingId: listingRecord.id },
        order: { sortOrder: 'ASC', uploadedAt: 'ASC' },
      });
      const durableAssets = assets
        .filter((a) => a.cdnUrl && isDurableUrl(a.cdnUrl))
        .map((a) => a.cdnUrl!);
      if (durableAssets.length) {
        if (hasOnlyTempUrls) {
          warnings.push(
            `Replaced ${candidates.length} temp S3 URL(s) with ${durableAssets.length} durable image_assets URL(s)`,
          );
          candidates.length = 0;
        }
        candidates.push(...durableAssets);
        warnings.push('Using images from linked image_assets records');
      } else if (!candidates.length) {
        for (const asset of assets) {
          if (asset.cdnUrl) candidates.push(asset.cdnUrl);
        }
        if (assets.length) {
          warnings.push('Using images from linked image_assets records');
        }
      }
    }

    const sanitized = sanitizeEbayImageUrls(
      candidates,
      isSingleImageBrand(brandOrTitle)
        ? {
            maxImages: Math.max(flattenImageUrlInputs(candidates).length, 1),
          }
        : undefined,
    );
    warnings.push(...sanitized.warnings);
    return Promise.all(
      sanitized.imageUrls.map((url) =>
        this.storageService.getPreferredImageUrl(url),
      ),
    );
  }

  /**
   * Create a catalog_products row from a listing record so publish jobs / FKs
   * can reference catalog_products.id (catalog browse uses listing_records.id).
   */
  private async ensureCatalogProductFromListing(
    listing: ListingRecord,
    warnings: string[],
  ): Promise<CatalogProduct> {
    const sku = listing.customLabelSku?.trim() || `listing:${listing.id}`;
    const existing = await this.catalogRepo.findOne({ where: { sku } });
    if (existing) {
      warnings.push('Linked existing catalog product by SKU for publish');
      return this.backfillCatalogProductFromListing(
        existing,
        listing,
        warnings,
      );
    }

    const listingImages = filterTempUrls(listing.itemPhotoUrl);
    const imageUrls = isSingleImageBrand(listing.cBrand)
      ? selectPrimaryImageForBrand(listingImages, listing.cBrand)
      : sanitizeEbayImageUrls(listingImages).imageUrls;

    const title =
      listing.title?.trim() ||
      listing.cBrand?.trim() ||
      sku ||
      'Automotive Part';

    const product = this.catalogRepo.create({
      sku,
      title,
      description: listing.description,
      brand: listing.cBrand,
      mpn: listing.cManufacturerPartNumber,
      partType: listing.cType,
      price: listing.startPriceNum,
      quantity: listing.quantityNum,
      categoryId: listing.categoryId,
      categoryName: listing.categoryName,
      conditionId: listing.conditionId,
      location: listing.location,
      format: listing.format,
      duration: listing.duration,
      shippingProfile: listing.shippingProfileName,
      returnProfile: listing.returnProfileName,
      paymentProfile: listing.paymentProfileName,
      imageUrls,
      vertical: listing.vertical,
      verticalAttributes: listing.verticalAttributes ?? {},
      sourceFile: listing.sourceFileName,
      sourceRow: listing.sourceRowNumber,
    });

    const saved = await this.catalogRepo.save(product);
    warnings.push('Created catalog product from listing record for publish');
    return saved;
  }

  /** Copy listing images/metadata onto catalog product when catalog row is stale or empty. */
  private async backfillCatalogProductFromListing(
    product: CatalogProduct,
    listing: ListingRecord,
    warnings: string[],
  ): Promise<CatalogProduct> {
    let dirty = false;
    const rawListingImages = filterTempUrls(listing.itemPhotoUrl);
    const listingImages = isSingleImageBrand(listing.cBrand)
      ? selectPrimaryImageForBrand(rawListingImages, listing.cBrand)
      : sanitizeEbayImageUrls(rawListingImages).imageUrls;

    if (!product.vertical && listing.vertical) {
      product.vertical = listing.vertical;
      product.verticalAttributes = listing.verticalAttributes ?? {};
      dirty = true;
    }
    if (!product.imageUrls?.length && listingImages.length) {
      product.imageUrls = listingImages;
      dirty = true;
      warnings.push('Backfilled catalog product images from listing record');
    }
    if (!product.title?.trim() && listing.title?.trim()) {
      product.title = listing.title.trim();
      dirty = true;
    }
    if (product.price == null && listing.startPriceNum != null) {
      product.price = listing.startPriceNum;
      dirty = true;
    }
    if (product.quantity == null && listing.quantityNum != null) {
      product.quantity = listing.quantityNum;
      dirty = true;
    }
    if (!product.categoryId?.trim() && listing.categoryId?.trim()) {
      product.categoryId = listing.categoryId;
      product.categoryName = listing.categoryName;
      dirty = true;
    }

    // Sync business policy profile names from listing record to catalog.
    // listing_records is the source of truth for imported/configured profiles;
    // catalog_products should always reflect the latest values so the UI and
    // future publish jobs see consistent data.
    if (
      listing.shippingProfileName?.trim() &&
      listing.shippingProfileName.trim() !== (product.shippingProfile ?? '')
    ) {
      product.shippingProfile = listing.shippingProfileName.trim();
      dirty = true;
    }
    if (
      listing.returnProfileName?.trim() &&
      listing.returnProfileName.trim() !== (product.returnProfile ?? '')
    ) {
      product.returnProfile = listing.returnProfileName.trim();
      dirty = true;
    }
    if (
      listing.paymentProfileName?.trim() &&
      listing.paymentProfileName.trim() !== (product.paymentProfile ?? '')
    ) {
      product.paymentProfile = listing.paymentProfileName.trim();
      dirty = true;
    }

    return dirty ? this.catalogRepo.save(product) : product;
  }
}
