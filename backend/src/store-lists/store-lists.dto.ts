import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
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

// ─── Export and import (release 3) ───

/** Chosen parts, or the parts the page's filters match; 200 per call. */
export class ExportPartsDto extends StoreListScopeDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  catalogProductIds?: string[];

  @IsOptional()
  @IsIn(STORE_LIST_STAGES)
  stage?: StoreListStage;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number;
}

class ImportVehicleDto {
  /** One year, or a range such as 2010-2015. */
  @IsString()
  @MaxLength(200)
  year!: string;

  @IsString()
  @MaxLength(120)
  make!: string;

  @IsString()
  @MaxLength(120)
  model!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  trim?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  engine?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

/** One part of a filled-in file. An empty or missing value means "no change". */
export class ImportRowDto {
  /** Row number in the file, for messages. */
  @IsInt()
  @Min(1)
  row!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  sku!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40_000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  specifics?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  conditionNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  price?: string;

  /** The full list of vehicles; replaces the part's vehicles for this store. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3000)
  @ValidateNested({ each: true })
  @Type(() => ImportVehicleDto)
  vehicles?: ImportVehicleDto[];

  /** Back to the PIM's vehicles. */
  @IsOptional()
  @IsBoolean()
  clearVehicles?: boolean;
}

export class PreviewImportDto extends StoreListScopeDto {
  /** Set from the second call on, when a file is sent in parts. */
  @IsOptional()
  @IsUUID()
  importId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ImportRowDto)
  rows!: ImportRowDto[];
}

export class ImportRowsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['ok', 'conflict', 'unchanged', 'refused'])
  status?: 'ok' | 'conflict' | 'unchanged' | 'refused';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ApplyImportDto extends StoreListScopeDto {
  /** Also save rows that were edited in Omni Core after the export. */
  @IsOptional()
  @IsBoolean()
  includeConflicts?: boolean;

  /** Accept prices more than 30% under the PIM price. */
  @IsOptional()
  @IsBoolean()
  confirmLow?: boolean;

  /** Import row ids the person unticked. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @IsUUID(undefined, { each: true })
  leaveOut?: string[];
}
