import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

// The workbench list query (InventoryListingsQueryDto), its sort modes and
// stock levels were retired in Phase 3 slice 3f-3 with GET
// /api/inventory/listings; Catalog's Intake view uses GET /api/listings/search.

export class InventoryPartLookupDto {
  @IsUUID()
  listingId!: string;
}

export class InventoryBulkPartLookupDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  listingIds!: string[];
}

export class InventoryEnrichDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  listingIds!: string[];
}

export class UpdateListingImagesDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  imageUrls!: string[];

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  uploadedAssetIds?: string[];

  /**
   * Start AI enrichment when the listing has 2+ photos (default true, the
   * Workbench / Add Part intake flow). The Catalog detail panel sends false:
   * owner decision D3 (2026-12-19), enrichment there runs only on request.
   */
  @IsOptional()
  @IsBoolean()
  autoEnrich?: boolean;
}

export class ReorderImagesDto {
  @IsArray()
  @IsString({ each: true })
  imageUrls!: string[];
}

export class UpdateDonorVehicleDto {
  @IsOptional()
  @IsString()
  donorVin?: string;

  @IsOptional()
  @IsString()
  donorYear?: string;

  @IsOptional()
  @IsString()
  donorMake?: string;

  @IsOptional()
  @IsString()
  donorModel?: string;
}

export class InventoryInlineEnrichDto {
  @IsUUID()
  listingId!: string;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class InventorySendToCatalogDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  listingIds!: string[];
}
