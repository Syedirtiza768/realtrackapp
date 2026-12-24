import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_LIVE_CHANGES, StoreListScopeDto } from './store-lists.dto.js';

/** What the table showed when the person typed the change. */
class ShownValuesDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  title?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  price?: number;

  @IsOptional()
  @IsInt()
  quantity?: number;
}

/** One row: only the values that were changed. */
export class TableEditDto {
  @IsUUID()
  listingId!: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(80)
  title?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999999)
  price?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  quantity?: number;

  @IsDefined()
  @ValidateNested()
  @Type(() => ShownValuesDto)
  shown!: ShownValuesDto;

  /** Accept a price more than 30% under the current eBay price. */
  @IsOptional()
  @IsBoolean()
  confirmLow?: boolean;
}

export class TableEditsDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LIVE_CHANGES)
  @ArrayUnique((e: TableEditDto) => e?.listingId)
  @ValidateNested({ each: true })
  @Type(() => TableEditDto)
  edits!: TableEditDto[];
}
