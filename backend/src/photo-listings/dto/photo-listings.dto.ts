import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { PhotoItem, PhotoVehicle } from '../photo-listings.rules.js';

const MAX_YEAR = new Date().getFullYear() + 2;

export class ClaimDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  limit?: number;
}

export class HeartbeatDto {
  @IsString()
  @MaxLength(80)
  host!: string;

  /** Something the owner has to fix on the PC, or null. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  problem?: string | null;

  @IsOptional()
  @IsInt()
  aiCallsToday?: number;
}

export class ClaimedDto {
  @IsUUID()
  claimToken!: string;
}

export class LookupDto extends ClaimedDto {
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  skus!: string[];

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  partNumbers!: string[];

  /** Also search eBay (used only before enrichment, to spare the quota). */
  @IsOptional()
  market?: boolean;
}

/** SKUs seen on the stickers in these photos; none is an answer too. */
export class StickersReadDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  photoIds!: string[];

  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  skus!: string[];
}

export class FailDto extends ClaimedDto {
  @IsString()
  @MaxLength(1000)
  error!: string;

  /** Give the job back without counting the attempt (signed out, daily limit). */
  @IsOptional()
  release?: boolean;
}

export class PhotoVehicleDto implements PhotoVehicle {
  @IsString()
  @MaxLength(60)
  make!: string;

  @IsString()
  @MaxLength(80)
  model!: string;

  @IsInt()
  @Min(1950)
  @Max(MAX_YEAR)
  yearFrom!: number;

  @IsInt()
  @Min(1950)
  @Max(MAX_YEAR)
  yearTo!: number;
}

export class PhotoItemDto implements PhotoItem {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  sku!: string | null;

  @IsIn(['code', 'sticker', 'none'])
  skuSource!: PhotoItem['skuSource'];

  @IsOptional()
  @IsString()
  @MaxLength(80)
  partNumber!: string | null;

  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  otherPartNumbers!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(80)
  brand!: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  partName!: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  position!: string | null;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PhotoVehicleDto)
  vehicles!: PhotoVehicleDto[];

  @IsIn(['used', 'new', 'for_parts'])
  condition!: PhotoItem['condition'];

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description!: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  color!: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  material!: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  countryOfOrigin!: string | null;

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  features!: string[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(500)
  packedWeightKg!: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(12)
  categoryId!: string | null;

  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  comparableIds!: string[];

  @IsArray()
  @ArrayMaxSize(60)
  @IsUUID(undefined, { each: true })
  photoIds!: string[];

  @IsIn(['high', 'medium', 'low'])
  confidence!: PhotoItem['confidence'];

  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  problems!: string[];
}

export class ResultDto extends ClaimedDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PhotoItemDto)
  items!: PhotoItemDto[];
}

export class FoundVehicleDto extends PhotoVehicleDto {
  /** page or listing, the same number with another suffix, or its car code. */
  @IsIn(['page', 'sibling', 'number'])
  evidence!: 'page' | 'sibling' | 'number';
}

export class VehicleResultDto {
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => FoundVehicleDto)
  vehicles!: FoundVehicleDto[];

  /** Claude would let a buyer rely on it. */
  @IsBoolean()
  sure!: boolean;

  @IsString()
  @MaxLength(1000)
  reason!: string;
}

export class ListPhotoItemsDto {
  @IsOptional()
  @IsIn(['review', 'created', 'existing', 'dismissed'])
  outcome?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  page?: number;
}

export class ResolveDto {
  @IsIn(['create', 'dismiss', 'retry'])
  action!: 'create' | 'dismiss' | 'retry';

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sku?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  partNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  brand?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  partName?: string;
}

/** What the Image Drive page is showing: its search and its sync dates. */
export const ONE_OR_TWO_DAYS = 'Choose one or two sync dates for the pipeline sheet.';

export class PipelineSheetQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** One or two sync days, the end not included. */
  @IsISO8601({}, { message: ONE_OR_TWO_DAYS })
  from!: string;

  @IsISO8601({}, { message: ONE_OR_TWO_DAYS })
  to!: string;
}
