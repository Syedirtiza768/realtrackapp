import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const PIM_SORTS = [
  'relevance',
  'quality_asc',
  'quality_desc',
  'issues_desc',
  'price_asc',
  'price_desc',
  'quantity_desc',
  'title_asc',
  'sku_asc',
  'updated_desc',
] as const;
export type PimSort = (typeof PIM_SORTS)[number];

export const PIM_EBAY_STATUSES = ['ready', 'optimize', 'blocked'] as const;

const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1'
    ? true
    : value === false || value === 'false' || value === '0'
      ? false
      : value;

/** Filters shared by search, facets and aggregates. */
export class PimFilterDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  brand?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  categoryId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  source?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  make?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  partType?: string;

  @IsOptional()
  @IsIn(['new', 'used', 'remanufactured', 'unknown'])
  condition?: string;

  @IsOptional()
  @IsIn(PIM_EBAY_STATUSES)
  ebayStatus?: string;

  /** Comma-separated finding codes; a product must have all of them. */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z_]+(,[a-z_]+){0,9}$/)
  issue?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  locale?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  minScore?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  maxScore?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  priceMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  priceMax?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(2100)
  year?: number;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  inStock?: boolean;

  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  hasImages?: boolean;
}

export class PimSearchDto extends PimFilterDto {
  @IsOptional()
  @IsIn(PIM_SORTS)
  sort?: PimSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;

  /**
   * `compact` returns `{columns, rows}` with only the requested fields: a
   * fraction of the size of full objects, meant for AI tools and exports.
   */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  compact?: boolean;

  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z_]+(,[a-zA-Z_]+){0,19}$/)
  fields?: string;
}

export class PimAggregateDto extends PimFilterDto {
  /** A dimension name, or `specific:<Item specific name>`. */
  @IsString()
  @MaxLength(140)
  groupBy!: string;

  @IsOptional()
  @IsIn([
    'products',
    'units',
    'stockValue',
    'avgPrice',
    'medianPrice',
    'avgQuality',
    'ready',
    'optimize',
    'blocked',
    'key',
  ])
  sort?: string;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class PimSuggestionQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  rule?: string;

  @IsOptional()
  @IsIn(['pending', 'applied', 'rejected'])
  status?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class PimSuggestionDecisionDto {
  /** Suggestion ids. Give these or `rule`, not neither. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @Matches(/^\d{1,18}$/, { each: true })
  ids?: string[];

  /** Every pending suggestion of this rule. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  rule?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  minConfidence?: number;
}
