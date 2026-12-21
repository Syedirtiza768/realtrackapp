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
  IsUUID,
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
  'quantity_asc',
  'quantity_desc',
  'title_asc',
  'title_desc',
  'sku_asc',
  'sku_desc',
  'created_asc',
  'created_desc',
  'updated_asc',
  'updated_desc',
] as const;
export type PimSort = (typeof PIM_SORTS)[number];

export const PIM_EBAY_STATUSES = ['ready', 'optimize', 'blocked'] as const;

/**
 * Business buckets of `pim_products.stock_source`, the Source picker's values.
 * `(none)` = not yet assigned (no condition and no FEBEST, NAPA or superior batch match).
 */
export const PIM_STOCK_SOURCES = [
  'New vendor',
  'AKAA Own Stock',
  'Blackline Owned Used',
  '600-car inventory',
  '(none)',
] as const;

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

  /** Business bucket (see PIM_STOCK_SOURCES); `(none)` = not yet assigned. */
  @IsOptional()
  @IsIn(PIM_STOCK_SOURCES)
  stockSource?: string;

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

  /** Exact SKU, case-sensitive (SellerPundit parity). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  sku?: string;

  /** Exact manufacturer part number, case-sensitive. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  mpn?: string;

  /** Every word must appear in the title, in any order, case-insensitive. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  /** Brand contains this text, case-insensitive. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  brandText?: string;

  /** Category name or leaf contains this text, case-insensitive. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  categoryText?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  quantityMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  quantityMax?: number;

  /** Imported into PIM on or after this day (YYYY-MM-DD). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  createdFrom?: string;

  /** Imported into PIM on or before this day (YYYY-MM-DD). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  createdTo?: string;

  /** Photographed by the studio on or after this day: its Google Drive day folder (YYYY-MM-DD). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  driveFrom?: string;

  /** Photographed by the studio on or before this day (YYYY-MM-DD). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  driveTo?: string;

  /** true: no eBay account has a live listing of this product; false: at least one has. */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  notListed?: boolean;
}

/** Seller Hub upload files: the PIM filters plus the listing settings. */
export class PimEbayExportDto extends PimFilterDto {
  /** Comma-separated product ids (the selected rows); at most 1,000. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,18}(,\d{1,18}){0,999}$/)
  ids?: string;

  /**
   * The connected eBay store to export for (Stores → eBay). Its shipping,
   * return and payment policies come from each listing's stored data; the
   * shipping/return/payment name fields below are then ignored.
   */
  @IsOptional()
  @IsUUID()
  storeId?: string;

  /** With a store: use the store's default policy for a listing that has none stored. */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  policyFallback?: boolean;

  /** Item location country (ISO 3166 alpha-2). */
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(45)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  shippingProfile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  returnProfile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  paymentProfile?: string;

  /** Leave out products Seller Hub would reject (default on). */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  skipProblems?: boolean;

  /** Write vehicle compatibility rows (default on). */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  fitment?: boolean;

  /** List products with no stock as quantity 1 (default off). */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  zeroQtyAsOne?: boolean;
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
