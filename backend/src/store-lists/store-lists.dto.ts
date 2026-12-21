import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PimCatalogQueryDto } from '../catalog-import/pim/pim.dto.js';

export const STORE_LIST_STAGES = [
  'picked',
  'live',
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
