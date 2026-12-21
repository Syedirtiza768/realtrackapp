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
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PimCatalogQueryDto } from '../catalog-import/pim/pim.dto.js';
import {
  STORE_PRICE_ROUNDINGS,
  type StorePriceRounding,
} from '../listings/utils/store-price.js';

export const STORE_LIST_STAGES = [
  'picked',
  'needs_work',
  'ready',
  'publishing',
  'live',
  'failed',
  'ended',
  'sold_out',
] as const;
export type StoreListStage = (typeof STORE_LIST_STAGES)[number];

export class StoreListScopeDto {
  @IsUUID()
  organizationId!: string;
}

/** ids: comma-separated catalog product UUIDs (at most 200 are used). */
export class StoreListProductsQueryDto extends StoreListScopeDto {
  @IsString()
  @MaxLength(8000)
  ids!: string;
}

export class StoreListItemsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(STORE_LIST_STAGES)
  stage?: StoreListStage;

  @IsOptional()
  @IsIn(['picked', 'existing'])
  source?: 'picked' | 'existing';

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

/** Exactly one of catalogProductIds, listingIds or filter. */
export class AddStoreListItemsDto extends StoreListScopeDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds?: string[];

  /** Catalog page rows (listing_records); matched to the product by SKU. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  listingIds?: string[];

  /** Everything that matches this PIM page filter (at most MAX_FILTER_ADD). */
  @IsOptional()
  @ValidateNested()
  @Type(() => PimCatalogQueryDto)
  filter?: PimCatalogQueryDto;
}

export class RemoveStoreListItemsDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];
}

/** Parts to check or publish. */
export class StoreListPartsDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];
}

/**
 * set: this exact price. percent / amount: the PIM price changed by that much.
 * reset: back to the rule or the PIM price.
 */
export class SetPricesDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];

  @IsIn(['set', 'percent', 'amount', 'reset'])
  action!: 'set' | 'percent' | 'amount' | 'reset';

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-999999)
  @Max(999999)
  value?: number;

  /** Accept prices more than 30% under the PIM price. */
  @IsOptional()
  @IsBoolean()
  confirmLow?: boolean;
}

class SendPriceItemDto {
  @IsUUID()
  catalogProductId!: string;

  /** The price the user confirmed. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  price!: number;
}

export class SendPricesDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SendPriceItemDto)
  items!: SendPriceItemDto[];
}

export class PriceRuleDto extends StoreListScopeDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-90)
  @Max(1000)
  percent!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-99999)
  @Max(99999)
  amount!: number;

  @IsIn(STORE_PRICE_ROUNDINGS)
  rounding!: StorePriceRounding;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999999)
  minimum?: number;
}
