import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** Sources of the two SellerPundit / SalvageOS routes. Warehouse sheets have their own (warehouse-sheet.dto.ts). */
export const LOCATION_IMPORT_SOURCES = ['sellerpundit'] as const;
export type LocationImportSource = (typeof LOCATION_IMPORT_SOURCES)[number];

/** Rows per import request (keeps each request well under proxy body limits). */
export const MAX_IMPORT_ROWS = 1000;

export class ItemLocationsQueryDto {
  @IsOptional() @IsUUID() organizationId?: string;
  @IsOptional() @IsString() @MaxLength(160) q?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsUUID() locationId?: string;
  /**
   * `unbinned` = no bin set; `needs_push` = changed in Omni, not sent back yet;
   * the rest are states of items whose quantity Omni follows. Items that were sent
   * or taken out only show with their own filter.
   */
  @IsOptional()
  @IsIn([
    'unbinned',
    'needs_push',
    'edited',
    'in_stock',
    'reserved',
    'sent',
    'check',
    'removed',
  ])
  filter?: string;
  @IsOptional()
  @IsIn(['omni', 'sellerpundit', 'warehouse_sheet'])
  source?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

export class ItemLocationsBySkuDto {
  @IsOptional() @IsUUID() organizationId?: string;
  /** Comma-separated SKUs (stock labels or parent SKUs). */
  @IsString() @MaxLength(20000) skus!: string;
}

export class CreateItemLocationDto {
  @IsString() @MaxLength(160) sku!: string;
  @IsOptional() @IsString() @MaxLength(160) parentSku?: string;
  @IsOptional() @IsString() @MaxLength(500) title?: string;
  @IsUUID() warehouseId!: string;
  @IsOptional() @IsUUID() locationId?: string | null;
  @IsOptional() @IsString() @MaxLength(80) batchNo?: string | null;
  /** Pieces. With it Omni follows the item: reserved when sold, out when sent. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  quantity?: number;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class UpdateItemLocationDto {
  @IsOptional() @IsUUID() warehouseId?: string;
  /** null clears the bin (item stays in the warehouse, shelf unknown). */
  @IsOptional() @IsUUID() locationId?: string | null;
  @IsOptional() @IsString() @MaxLength(80) batchNo?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
  /** It is (back) in the warehouse: orders up to now no longer count against it. */
  @IsOptional() @IsBoolean() backInStock?: boolean;
}

/* ── Import ─────────────────────────────────────────────────────── */

export class ImportWarehouseDto {
  @IsString() @MaxLength(80) id!: string;
  @IsString() @MaxLength(40) warehouseCode!: string;
  @IsString() @MaxLength(120) warehouseName!: string;
  @IsOptional() @IsString() @MaxLength(500) warehouseAddress?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ImportRackDto {
  @Type(() => String) @IsString() @MaxLength(80) id!: string;
  @IsString() @MaxLength(20) rackCode!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @IsString() @MaxLength(80) warehouse_id!: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ImportShelfDto {
  @Type(() => String) @IsString() @MaxLength(80) id!: string;
  @IsString() @MaxLength(20) shelfCode!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @Type(() => String) @IsString() @MaxLength(80) rack_id!: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ImportBinDto {
  @Type(() => String) @IsString() @MaxLength(80) id!: string;
  @IsString() @MaxLength(20) binCode!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @Type(() => String) @IsString() @MaxLength(80) shelf_id!: string;
  @IsOptional() @Type(() => String) @IsString() @MaxLength(80) rack_id?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** The storage tree as exported from SellerPundit (`/warehouse`, `/racks`, `/shelves`, `/bins`). */
export class ImportStructureDto {
  @IsIn(LOCATION_IMPORT_SOURCES) source!: LocationImportSource;
  @IsOptional() @IsBoolean() dryRun?: boolean;
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportWarehouseDto)
  warehouses!: ImportWarehouseDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ImportRackDto)
  racks?: ImportRackDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20000)
  @ValidateNested({ each: true })
  @Type(() => ImportShelfDto)
  shelves?: ImportShelfDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50000)
  @ValidateNested({ each: true })
  @Type(() => ImportBinDto)
  bins?: ImportBinDto[];
}

/** One SKU → warehouse row of the location export (CSV columns, camel-cased). */
export class ImportLocationRowDto {
  @IsString() @MaxLength(160) parentSku!: string;
  @IsOptional() @IsString() @MaxLength(160) warehouseSku?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) title?: string | null;
  @IsOptional() @IsString() @MaxLength(80) mappingId?: string | null;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  quantity?: number | null;
  @IsOptional() @IsString() @MaxLength(80) warehouseId?: string | null;
  @IsOptional() @IsString() @MaxLength(40) warehouseCode?: string | null;
  @IsOptional() @IsString() @MaxLength(120) warehouseName?: string | null;
  @IsOptional() @IsString() @MaxLength(80) rackId?: string | null;
  @IsOptional() @IsString() @MaxLength(20) rackCode?: string | null;
  @IsOptional() @IsString() @MaxLength(80) shelfId?: string | null;
  @IsOptional() @IsString() @MaxLength(20) shelfCode?: string | null;
  @IsOptional() @IsString() @MaxLength(80) binId?: string | null;
  @IsOptional() @IsString() @MaxLength(20) binCode?: string | null;
  @IsOptional() @IsString() @MaxLength(80) batchNo?: string | null;
}

export class ImportLocationRowsDto {
  @IsIn(LOCATION_IMPORT_SOURCES) source!: LocationImportSource;
  @IsOptional() @IsBoolean() dryRun?: boolean;
  /** Replace locations a person changed in Omni Core since the last import. Default false. */
  @IsOptional() @IsBoolean() overwriteOmniEdits?: boolean;
  @IsArray()
  @ArrayMaxSize(MAX_IMPORT_ROWS)
  @ValidateNested({ each: true })
  @Type(() => ImportLocationRowDto)
  rows!: ImportLocationRowDto[];
}
