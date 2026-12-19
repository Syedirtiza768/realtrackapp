import {
  ArrayMaxSize,
  IsIn,
  IsNumber,
  Max,
  Min,
  ArrayMinSize,
  IsArray,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CreateListingDto } from './create-listing.dto';

/** Percentage price change applied to each listing's own current price. */
export class BulkPriceAdjustDto {
  @IsIn(['markup', 'markdown'])
  mode: 'markup' | 'markdown';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(500)
  percentage: number;
}

export class BulkUpdateDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  ids: string[];

  @IsObject()
  @ValidateNested()
  @Type(() => CreateListingDto)
  changes: Partial<CreateListingDto>;

  /** Per-listing version for optimistic locking (required for each id when provided). */
  @IsOptional()
  @IsObject()
  versions?: Record<string, number>;

  /** Optional % markup / markdown, applied per listing after `changes` (2026-12-19). */
  @IsOptional()
  @ValidateNested()
  @Type(() => BulkPriceAdjustDto)
  priceAdjust?: BulkPriceAdjustDto;
}
