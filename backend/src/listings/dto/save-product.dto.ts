import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** Fields of this marketplace version only (title, text, condition, logistics). */
export class SaveProductListingFieldsDto {
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() conditionId?: string;
  /** eBay category ids are per site, so each marketplace version keeps its own (slice 4). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,10}$/, {
    message: 'categoryId must be an eBay category number',
  })
  categoryId?: string;
  @IsOptional() @IsString() location?: string;
  @IsOptional() @IsString() customLabelSku?: string;
  @IsOptional() @IsString() shippingProfileName?: string;
  @IsOptional() @IsString() returnProfileName?: string;
  @IsOptional() @IsString() paymentProfileName?: string;
}

/** Fields shared by every marketplace version of the SKU. */
export class SaveProductSharedFieldsDto {
  @IsOptional() @IsString() brand?: string;
  @IsOptional() @IsString() mpn?: string;
  @IsOptional() @IsString() oemPartNumber?: string;
  @IsOptional() @IsString() partType?: string;
  @IsOptional() @IsString() placement?: string;
  @IsOptional() @IsString() material?: string;
  @IsOptional() @IsString() features?: string;
  @IsOptional() @IsString() countryOfOrigin?: string;

  /** In this listing's currency; the other versions get it converted. */
  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'startPrice must be a valid price (e.g. 19.99)',
  })
  startPrice?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'quantity must be a whole number' })
  quantity?: string;
}

/** PATCH /api/listings/:id/product (Phase 3 slice 3c). */
export class SaveProductDto {
  @IsInt({ message: 'version must be an integer for optimistic locking' })
  @Min(1)
  version!: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => SaveProductListingFieldsDto)
  listing?: SaveProductListingFieldsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => SaveProductSharedFieldsDto)
  product?: SaveProductSharedFieldsDto;
}
