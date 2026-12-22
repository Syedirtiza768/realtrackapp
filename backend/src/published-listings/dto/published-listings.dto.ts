import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
  Matches,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  LISTING_SITE_FILTERS,
  type ListingSiteFilter,
} from '../listing-site.util.js';
import type { BulkJobAction } from '../entities/ebay-published-listing-bulk-job.entity.js';

export class ReconcilePimListingsDto {
  @IsUUID()
  organizationId!: string;

  @IsUUID()
  storeId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25000)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  @Matches(/\S/, { each: true })
  skus!: string[];
}

export class PublishedListingsQueryDto {
  /** Stable UUID keyset for dedicated Primemotive snapshot imports. Start at the nil UUID. */
  @IsOptional() @IsUUID() afterId?: string;
  /** Commit-ordered keyset cursor. Mutually exclusive with timestamp pagination. */
  @IsOptional() @Matches(/^(0|[1-9]\d{0,18})$/) afterSequence?: string;
  @IsOptional() @Matches(/^(0|[1-9]\d{0,18})$/) throughSequence?: string;
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  ebayAccountId?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  /**
   * Comma-separated eBay storefront slugs, e.g. `salvagea,blackline`
   * or `salvagea,blacklineusedautoparts`. Resolves to Omni Core store IDs.
   * Omit to default to Blackline + Salvage; use `all` for every connected store.
   */
  @IsOptional()
  @IsString()
  storeSlug?: string;

  @IsOptional()
  @IsString()
  offerId?: string;

  @IsOptional()
  @IsString()
  marketplaceId?: string;

  /**
   * eBay site the listing is on: `us` (eBay.com and Motors), `other` (every
   * other site) or one country code. Not the store's marketplace.
   */
  @IsOptional()
  @IsIn(LISTING_SITE_FILTERS)
  site?: ListingSiteFilter;

  /**
   * Listing status filter (case-sensitive lowercase).
   * - Default: `active` — buyable inventory (`quantityAvailable > 0`) from the
   *   latest successful live Trading sync on an active eBay connection
   * - `ended` — ended retention rows (reconciliation)
   * - `out_of_stock` — live offers with qty 0
   * - `unknown` — unclassified mirror rows
   * - `all` — no status filter (includes ended / out_of_stock / stale)
   */
  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  format?: string;

  @IsOptional()
  @IsString()
  condition?: string;

  @IsOptional()
  @IsString()
  categoryId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  priceMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  priceMax?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  quantityMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  quantityMax?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  soldMin?: number;

  @IsOptional()
  @IsString()
  listedFrom?: string;

  @IsOptional()
  @IsString()
  listedTo?: string;

  /** Only return mirror rows updated at or after this ISO timestamp. */
  @IsOptional()
  @IsDateString()
  updatedAfter?: string;

  /** Compatibility spelling supported by external API clients. */
  @IsOptional()
  @IsDateString()
  updateAfter?: string;

  @IsOptional()
  @IsString()
  lowStock?: string;

  @IsOptional()
  @IsString()
  search?: string;

  /** Exact SKU (as stored, trimmed): every listing of one part, via idx_epl_sku. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  sku?: string;

  /** Include the linked RealTrackApp catalog product source projection. */
  @IsOptional()
  @IsIn(['true', 'false'])
  includeCatalogData?: 'true' | 'false';

  @IsOptional()
  @IsString()
  sortBy?: string;

  @IsOptional()
  @IsEnum(['asc', 'desc'])
  sortDir?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(200)
  limit?: number = 50;
}

export class PrimemotiveSaleWebhookDto {
  @IsIn(['listing.sold'])
  eventType!: 'listing.sold';

  @IsString()
  @MinLength(1)
  @MaxLength(160)
  eventId!: string;

  /** UUID returned as `id` by the Primemotive listing feed. */
  @IsUUID()
  listingId!: string;

  @IsDateString()
  soldAt!: string;

  @IsInt()
  @Min(1)
  @Max(100000)
  quantity!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalOrderId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  unitPrice?: number;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;
}

export class SyncPublishedListingsDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  ebayAccountId?: string;

  @IsOptional()
  @IsString()
  marketplaceId?: string;

  @IsOptional()
  @IsString()
  @IsIn(['full', 'delta'])
  syncMode?: 'full' | 'delta';
}

export class RevisePublishedListingDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  price?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  quantity?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  imageUrls?: string[];

  @IsOptional()
  itemSpecifics?: Record<string, string[]>;
}

export class UpdatePoliciesDto {
  @IsOptional()
  @IsString()
  fulfillmentPolicyId?: string;

  @IsOptional()
  @IsString()
  paymentPolicyId?: string;

  @IsOptional()
  @IsString()
  returnPolicyId?: string;

  @IsOptional()
  @IsString()
  shippingProfileName?: string;

  @IsOptional()
  @IsString()
  returnProfileName?: string;

  @IsOptional()
  @IsString()
  paymentProfileName?: string;
}

export class BulkPublishedListingsDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsArray()
  @IsUUID(undefined, { each: true })
  listingIds!: string[];

  @IsString()
  action!: BulkJobAction;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class BulkPriceUpdatePayload {
  @IsOptional()
  @IsEnum([
    'set',
    'increase_percent',
    'decrease_percent',
    'increase_amount',
    'decrease_amount',
  ])
  mode?:
    | 'set'
    | 'increase_percent'
    | 'decrease_percent'
    | 'increase_amount'
    | 'decrease_amount';

  @Type(() => Number)
  @IsNumber()
  value!: number;
}

/** Body of POST /published-listings/liveness/reconcile. */
export class ReconcileListingLivenessDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Only the database pass against the listing mirror; no eBay calls. */
  @IsOptional()
  @IsBoolean()
  skipOffers?: boolean;

  /**
   * Also check Trading-only listings (no Inventory offer) on eBay. Uses the
   * shared Trading allowance (about 25 calls per 1,000 listings); it also
   * runs daily at 08:30 UTC.
   */
  @IsOptional()
  @IsBoolean()
  trading?: boolean;
}
