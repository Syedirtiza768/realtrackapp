import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { StoreListScopeDto } from './store-lists.dto.js';

export const SHEET_MODES = ['off', 'test', 'on'] as const;
export type SheetMode = (typeof SHEET_MODES)[number];

export class CheckOrderSheetDto extends StoreListScopeDto {
  /** The link of the Google Sheet, or its id. */
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  link!: string;
}

export class SaveOrderSheetDto extends CheckOrderSheetDto {
  @IsUUID()
  warehouseId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  tab!: string;

  @IsIn(SHEET_MODES)
  mode!: SheetMode;

  /** Send tracking numbers to eBay without a person confirming each one. */
  @IsBoolean()
  autoTracking!: boolean;
}

export class ChooseWarehouseDto extends StoreListScopeDto {
  /** Leave out when a person takes care of this line outside the sheets. */
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
}

export class WarehouseLinesDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  lineIds!: string[];
}

export class ConfirmTrackingDto extends WarehouseLinesDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  carrier!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  trackingNumber!: string;
}
