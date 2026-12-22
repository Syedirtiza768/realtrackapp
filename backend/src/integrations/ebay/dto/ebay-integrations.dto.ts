import { Type } from 'class-transformer';
import { IsBoolean,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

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
  /** Publish parts that have no vehicle compatibility instead of holding them. */
  @IsOptional()
  @IsBoolean()
  allowWithoutFitment?: boolean;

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
  @ArrayMaxSize(10)
  @IsUUID(undefined, { each: true })
  storeIds!: string[];

  /** Optional policy selection for each destination store. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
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
  @ArrayMaxSize(10)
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
