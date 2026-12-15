import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CLAIM_STATUSES, type ClaimStatus } from './entities/virtual-store-claim.entity.js';

export class VirtualStoreScopeDto {
  @IsUUID()
  organizationId!: string;
}

/** ids: comma-separated catalog product UUIDs (at most 200 are used). */
export class AvailabilityQueryDto extends VirtualStoreScopeDto {
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  ids?: string;
}

export class ClaimItemDto {
  @IsUUID()
  catalogProductId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  qty!: number;
}

export class CreateClaimsDto extends VirtualStoreScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ClaimItemDto)
  items!: ClaimItemDto[];
}

export class ClaimQueryDto extends VirtualStoreScopeDto {
  /** mine (default), all (needs virtual_store.view_all) */
  @IsOptional()
  @IsIn(['mine', 'all'])
  scope?: 'mine' | 'all';

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  @IsOptional()
  @IsIn([...CLAIM_STATUSES, 'open'])
  status?: ClaimStatus | 'open';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class UpdateClaimDto extends VirtualStoreScopeDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  qty!: number;
}

export class ReleaseClaimDto extends VirtualStoreScopeDto {
  /** End the claim's live eBay listings first (otherwise refused while live). */
  @IsOptional()
  @IsBoolean()
  endListings?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  reason?: string;
}

export class ReassignClaimDto extends VirtualStoreScopeDto {
  @IsUUID()
  toUserId!: string;
}

export class PublishTargetDto {
  @IsUUID()
  storeId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  qty!: number;

  /** Optional price for this store only (listing_store_overrides.price_override). */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  price?: number;

  @IsOptional()
  @IsString()
  fulfillmentPolicyId?: string;

  @IsOptional()
  @IsString()
  paymentPolicyId?: string;

  @IsOptional()
  @IsString()
  returnPolicyId?: string;
}

export class PublishClaimDto extends VirtualStoreScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PublishTargetDto)
  targets!: PublishTargetDto[];
}
