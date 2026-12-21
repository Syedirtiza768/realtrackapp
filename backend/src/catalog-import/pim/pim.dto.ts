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
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  PIM_ENGINE_CONDITIONS,
  PIM_PART_CLASSES,
  PIM_PRODUCTION_TYPES,
  PIM_REVIEW_STATES,
  PIM_STOCK_SOURCES,
  type PimEngineCondition,
  type PimPartClass,
  type PimProductionType,
  type PimReviewState,
  type PimStockSource,
} from './pim-fields.js';

export class PimScopeDto {
  @IsUUID()
  organizationId!: string;
}

export class PimCatalogQueryDto extends PimScopeDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn([...PIM_STOCK_SOURCES, 'unclassified'])
  source?: PimStockSource | 'unclassified';

  @IsOptional()
  @IsIn(PIM_PRODUCTION_TYPES)
  production?: PimProductionType;

  @IsOptional()
  @IsIn(PIM_PART_CLASSES)
  partClass?: PimPartClass;

  @IsOptional()
  @IsIn(PIM_ENGINE_CONDITIONS)
  engineCondition?: PimEngineCondition;

  @IsOptional()
  @IsIn(PIM_REVIEW_STATES)
  review?: PimReviewState;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  make?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(0)
  @Max(9999999999)
  minPrice?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(0)
  @Max(9999999999)
  maxPrice?: number;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  stockedFrom?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  stockedTo?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateAddedFrom?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateAddedTo?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2000000)
  offset?: number;
}

export class PimProductPatchDto {
  @IsOptional()
  @IsIn(PIM_STOCK_SOURCES)
  pimStockSource?: PimStockSource | null;

  @IsOptional()
  @IsIn(PIM_PRODUCTION_TYPES)
  pimProductionType?: PimProductionType | null;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  pimProducedOn?: string | null;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  pimStockedOn?: string | null;

  @IsOptional()
  @IsIn(PIM_PART_CLASSES)
  pimPartClass?: PimPartClass | null;

  @IsOptional()
  @IsIn(PIM_ENGINE_CONDITIONS)
  pimEngineCondition?: PimEngineCondition | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  pimBinReference?: string | null;
}

export class PimReviewDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(1200)
  note!: string;
}

export class PimLookupDto extends PimScopeDto {
  @IsString()
  @Matches(/[a-z0-9]/i)
  @MaxLength(120)
  partNumber!: string;

  @IsOptional()
  @Matches(/^[a-hj-npr-z0-9]{17}$/i)
  vin?: string;
}

export class PimInquiryDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(160)
  eventId!: string;

  @IsString()
  @Matches(/[a-z0-9]/i)
  @MaxLength(120)
  partNumber!: string;

  @IsOptional()
  @Matches(/^[a-hj-npr-z0-9]{17}$/i)
  vin?: string;
}

export class PimDraftSkusDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25000)
  @IsString({ each: true })
  @MaxLength(160, { each: true })
  @Matches(/\S/, { each: true })
  skus!: string[];
}

export class PimDraftQueryDto extends PimScopeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(25000)
  offset?: number;

  @IsOptional()
  @IsIn(['pending', 'reviewed', 'excluded'])
  disposition?: string;
}

export class PimDraftReviewDto extends PimReviewDto {
  @IsIn(['reviewed', 'excluded'])
  disposition!: 'reviewed' | 'excluded';

  @Matches(/^[0-9a-f]{32}$/)
  version!: string;
}
