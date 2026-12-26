import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** One sheet is one request: 20,000 rows stay well below the body limit. */
export const MAX_SHEET_ROWS = 20_000;

export class SheetRowDto {
  @IsString() @MaxLength(160) sku!: string;
  /** As written on the sheet: "Box# 31", "21", "K". */
  @IsOptional() @IsString() @MaxLength(40) box?: string | null;
  /** Pieces. Every row is one piece when the sheet doesn't say. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  quantity?: number | null;
}

export class NewSheetWarehouseDto {
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/, {
    message: 'The short code may have letters, digits, "-", "_" and "."',
  })
  code!: string;
  @IsString() @MaxLength(120) name!: string;
}

/** A warehouse's stock sheet: what is there now, and in which box. */
export class ImportWarehouseSheetDto {
  /** The warehouse the sheet is about, or `newWarehouse` to add one. */
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => NewSheetWarehouseDto)
  newWarehouse?: NewSheetWarehouseDto;
  /** Default true: work everything out and save nothing. */
  @IsOptional() @IsBoolean() dryRun?: boolean;
  /**
   * Set when sold items are taken off the sheet: only orders from this day on
   * count against it. Without it every order counts, which fits sheets that keep
   * listing what was sold.
   */
  @IsOptional() @IsISO8601() salesFrom?: string;
  /** Take items out of the warehouse that this sheet no longer lists. */
  @IsOptional() @IsBoolean() removeMissing?: boolean;
  /** Replace boxes people changed in Omni Core since the last import. */
  @IsOptional() @IsBoolean() overwriteOmniEdits?: boolean;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SHEET_ROWS)
  @ValidateNested({ each: true })
  @Type(() => SheetRowDto)
  rows!: SheetRowDto[];
}
