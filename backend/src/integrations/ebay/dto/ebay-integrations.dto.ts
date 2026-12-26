import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

/** Stores one publish or pre-publish check may target. Was 10 until 2026-12-26,
 *  which rejected "Select all" once a workspace had more stores than that. */
export const MAX_PUBLISH_STORES = 50;

export class EbayOAuthStartDto {
  /** Omni Core workspace (internal). Omit to use the user's default workspace. */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  internalStoreId?: string;

  @IsString()
  marketplaceId!: string;

  @IsIn(['sandbox', 'production'])
  environment!: 'sandbox' | 'production';

  /** Optional label in Omni Core; defaults to eBay username after OAuth. */
  @IsOptional()
  @IsString()
  accountDisplayName?: string;
}

export class EbayPublishTargetDto {
  @IsUUID()
  ebayAccountId!: string;

  @IsString()
  marketplaceId!: string;

  /** Optional connected-store policy/location values selected for this target. */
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
  merchantLocationKey?: string;

  @IsOptional()
  @IsString()
  requestedFulfillmentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedPaymentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedReturnPolicyName?: string;
}

export class EbayPublishJobDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  catalogProductId!: string;

  @IsOptional()
  @IsUUID()
  requestedByUserId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EbayPublishTargetDto)
  targets!: EbayPublishTargetDto[];

  @IsOptional()
  @IsString()
  idempotencyKey?: string;
}

export class EbayBulkPublishJobDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID(undefined, { each: true })
  listingIds!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PUBLISH_STORES)
  @IsUUID(undefined, { each: true })
  storeIds!: string[];

  /** Leave out stores where the listing's part is already live, instead of
   *  updating the live listing there. */
  @IsOptional()
  @IsBoolean()
  skipLive?: boolean;

  /** Optional policy selection for each destination store. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PUBLISH_STORES)
  @ValidateNested({ each: true })
  @Type(() => EbayBulkPublishStorePolicyDto)
  storePolicies?: EbayBulkPublishStorePolicyDto[];

  /** Optional shared profile names applied to every selected listing/store target. */
  @IsOptional()
  @IsString()
  requestedFulfillmentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedPaymentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedReturnPolicyName?: string;

  @IsOptional()
  @IsString()
  idempotencyKey?: string;
}

/** Pre-publish check of one listing for the chosen stores (slice 4). */
export class EbayListingCheckDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  listingId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PUBLISH_STORES)
  @IsUUID(undefined, { each: true })
  storeIds!: string[];

  @IsOptional()
  @IsString()
  requestedFulfillmentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedPaymentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedReturnPolicyName?: string;
}

export class EbayBulkPublishStorePolicyDto {
  @IsUUID()
  storeId!: string;

  @IsOptional()
  @IsString()
  @Matches(/^EBAY_[A-Z]+(?:_[A-Z]+)*$/)
  marketplaceId?: string;

  @IsOptional()
  @IsString()
  requestedFulfillmentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedPaymentPolicyName?: string;

  @IsOptional()
  @IsString()
  requestedReturnPolicyName?: string;
}

/** All optional: omitted fields default to the account being reconnected. */
export class EbayReconnectBodyDto {
  @IsOptional()
  @IsString()
  marketplaceId?: string;

  @IsOptional()
  @IsIn(['sandbox', 'production'])
  environment?: 'sandbox' | 'production';

  @IsOptional()
  @IsString()
  accountDisplayName?: string;

  @IsOptional()
  @IsUUID()
  internalStoreId?: string;
}

export class EbayValidateDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsUUID()
  catalogProductId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EbayPublishTargetDto)
  targets!: EbayPublishTargetDto[];
}

export class EbayDefaultPoliciesPatchDto {
  @IsString()
  marketplaceId!: string;

  @IsOptional()
  @IsString()
  defaultPaymentPolicyId?: string | null;

  @IsOptional()
  @IsString()
  defaultReturnPolicyId?: string | null;

  @IsOptional()
  @IsString()
  defaultFulfillmentPolicyId?: string | null;

  @IsOptional()
  @IsString()
  defaultInventoryLocationKey?: string | null;
}
