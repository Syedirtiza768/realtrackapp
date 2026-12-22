import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * The order body PartsBazar360 already sends to SalvageOS
 * (`POST /partsbazar/orders`), so the same sender works here by changing its
 * base URL. Looser on purpose: a sale must reach Omni Core, and end its eBay
 * listings, even when an address field or one line's SKU is missing.
 */
export class PartsbazarShipToDto {
  @IsOptional() @IsString() @MaxLength(200) fullName?: string;
  @IsOptional() @IsString() @MaxLength(60) phone?: string;
  @IsOptional() @IsString() @MaxLength(500) addressLine1?: string;
  @IsOptional() @IsString() @MaxLength(500) addressLine2?: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string;
  @IsOptional() @IsString() @MaxLength(100) stateOrProvince?: string;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @IsOptional() @IsString() @Length(2, 2) countryCode?: string;
}

export class PartsbazarOrderItemDto {
  @IsString() @Length(1, 100) lineItemId!: string;
  @IsOptional() @IsString() @MaxLength(100) sku?: string;
  @IsInt() @Min(1) @Max(100_000) quantity!: number;
  @IsNumber() @Min(0) unitPrice!: number;
  @IsOptional() @IsString() @MaxLength(1000) title?: string;
}

export class PartsbazarTotalsDto {
  @IsNumber() items!: number;
  @IsNumber() shipping!: number;
  @IsNumber() tax!: number;
  @IsNumber() total!: number;
}

export class PartsbazarOrderDto {
  /** PartsBazar360 seller order id: the idempotency key. */
  @IsString() @Length(1, 100) orderId!: string;
  @IsOptional() @IsString() @MaxLength(100) orderNumber?: string;
  /** PartsBazar360 seller id, matched to a connected PartsBazar360 store. */
  @IsOptional() @IsString() @MaxLength(100) sellerId?: string;
  @IsOptional() @IsIn(['card', 'cod']) paymentMethod?: 'card' | 'cod';
  @IsDateString() paidAt!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @ValidateNested()
  @Type(() => PartsbazarShipToDto)
  shipTo!: PartsbazarShipToDto;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PartsbazarOrderItemDto)
  items!: PartsbazarOrderItemDto[];
  @ValidateNested()
  @Type(() => PartsbazarTotalsDto)
  totals!: PartsbazarTotalsDto;
}
