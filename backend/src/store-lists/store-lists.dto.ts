import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PimCatalogQueryDto } from '../catalog-import/pim/pim.dto.js';
import {
  DESIGN_BLOCKS,
  DESIGN_FONTS,
  type DesignBlockType,
  type DesignFont,
} from '../channels/ebay/store-design.util.js';
import {
  STORE_PRICE_ROUNDINGS,
  type StorePriceRounding,
} from '../listings/utils/store-price.js';

export const STORE_LIST_STAGES = [
  'picked',
  'needs_work',
  'ready',
  'publishing',
  'live',
  'failed',
  'ended',
  'sold_out',
  // Only in the "not live yet" view: the part is not in the store's list.
  'not_added',
] as const;
export type StoreListStage = (typeof STORE_LIST_STAGES)[number];

export class StoreListScopeDto {
  @IsUUID()
  organizationId!: string;
}

export class StoreListOverviewQueryDto extends StoreListScopeDto {
  /** How many days back the activity is counted. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

/** ids: comma-separated catalog product UUIDs (at most 200 are used). */
export class StoreListProductsQueryDto extends StoreListScopeDto {
  @IsString()
  @MaxLength(8000)
  ids!: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The PIM page's filters (PimCatalogQueryDto) plus the Catalog's and the
 * store's own. `view`: `list` = the store's list; `not_live` = every auto part
 * that is not live in this store, in the list or not.
 */
export class StoreListItemsQueryDto extends PimCatalogQueryDto {
  @IsOptional()
  @IsIn(['list', 'not_live'])
  view?: 'list' | 'not_live';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  sku?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  mpn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  brand?: string;

  /** Category name or eBay category number. */
  @IsOptional()
  @IsString()
  @MaxLength(160)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  partType?: string;

  @IsOptional()
  @IsIn(['new', 'used', 'refurbished', 'parts', 'none'])
  condition?: 'new' | 'used' | 'refurbished' | 'parts' | 'none';

  @IsOptional()
  @IsIn(['in_stock', 'low_stock', 'out_of_stock'])
  stock?: 'in_stock' | 'low_stock' | 'out_of_stock';

  @IsOptional()
  @IsIn(['yes', 'no', 'one'])
  photos?: 'yes' | 'no' | 'one';

  @IsOptional()
  @IsIn(['yes', 'no'])
  fitment?: 'yes' | 'no';

  /** Live in another store / in no store at all. */
  @IsOptional()
  @IsIn(['yes', 'no'])
  elsewhere?: 'yes' | 'no';

  /** PIM's readiness for eBay (pim_products.ebay_status). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  ebayStatus?: string;

  /** Live here at a price other than the store's own typed price. */
  @IsOptional()
  @IsIn(['yes'])
  priceDiffers?: 'yes';

  @IsOptional()
  @IsIn([
    'added',
    'sku',
    'title',
    'price_asc',
    'price_desc',
    'stock_asc',
    'stock_desc',
    'oldest',
  ])
  sort?: StoreListSort;

  @IsOptional()
  @IsIn(STORE_LIST_STAGES)
  stage?: StoreListStage;

  /** How the part got into the list (`source` is PIM's stock source). */
  @IsOptional()
  @IsIn(['picked', 'existing'])
  addedAs?: 'picked' | 'existing';
}
export type StoreListSort =
  | 'added'
  | 'sku'
  | 'title'
  | 'price_asc'
  | 'price_desc'
  | 'stock_asc'
  | 'stock_desc'
  | 'oldest';

export class StoreListFacetsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['list', 'not_live'])
  view?: 'list' | 'not_live';
}

/** Everything the store has on eBay, from the synced copy. */
export class LiveListingsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['active', 'out_of_stock', 'ended'])
  status?: 'active' | 'out_of_stock' | 'ended';

  /** Title, SKU or exact eBay item number. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  sku?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  brand?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  category?: string;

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
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000)
  minQuantity?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000)
  maxQuantity?: number;

  @IsOptional()
  @IsIn(['yes', 'no'])
  hasSales?: 'yes' | 'no';

  /** Whether the SKU is an auto part in our catalogue. */
  @IsOptional()
  @IsIn(['yes', 'no'])
  inCatalog?: 'yes' | 'no';

  @IsOptional()
  @Matches(DAY)
  listedFrom?: string;

  @IsOptional()
  @Matches(DAY)
  listedTo?: string;

  @IsOptional()
  @IsIn(['sku', 'newest', 'oldest', 'price_desc', 'price_asc', 'sold', 'title'])
  sort?:
    | 'sku'
    | 'newest'
    | 'oldest'
    | 'price_desc'
    | 'price_asc'
    | 'sold'
    | 'title';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export const LIVE_CHANGE_ACTIONS = [
  'edit',
  'price',
  'quantity',
  'policies',
  'photos',
  'restore_photos',
  'refresh',
  'end',
  'relist',
] as const;
export type LiveChangeAction = (typeof LIVE_CHANGE_ACTIONS)[number];
/** Most listings one request may change (3 eBay calls each). */
export const MAX_LIVE_CHANGES = 200;

class LiveFieldsDto {
  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(80)
  title?: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(500_000)
  description?: string;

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

  @IsOptional()
  @Matches(/^\d{1,12}$/)
  categoryId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(24)
  @Matches(/^https:\/\/\S+$/, { each: true })
  imageUrls?: string[];

  /** Name to values; checked in StoreLiveService.checkRequest. */
  @IsOptional()
  @IsObject()
  itemSpecifics?: Record<string, string[]>;

  @IsOptional()
  @Matches(/^\d{1,20}$/)
  shippingPolicyId?: string;

  @IsOptional()
  @Matches(/^\d{1,20}$/)
  returnPolicyId?: string;

  @IsOptional()
  @Matches(/^\d{1,20}$/)
  paymentPolicyId?: string;
}

/** One change for each of the given eBay item numbers. */
export class LiveChangesDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LIVE_CHANGES)
  @Matches(/^\d{9,20}$/, { each: true })
  itemIds!: string[];

  @IsIn(LIVE_CHANGE_ACTIONS)
  action!: LiveChangeAction;

  @IsOptional()
  @ValidateNested()
  @Type(() => LiveFieldsDto)
  fields?: LiveFieldsDto;

  /** For price: set it, or change today's eBay price by a percent or amount. */
  @IsOptional()
  @IsIn(['set', 'percent', 'amount'])
  mode?: 'set' | 'percent' | 'amount';

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-999999)
  @Max(999999)
  value?: number;

  /** For photos: a template id, `default` or `none` (closing photos only). */
  @IsOptional()
  @Matches(/^(default|none|[0-9a-f-]{36})$/i)
  template?: string;

  /** Accept prices more than 30% under the current eBay price. */
  @IsOptional()
  @IsBoolean()
  confirmLow?: boolean;
}

export class LiveChangesQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsUUID()
  batchId?: string;
}

// ─── Photo templates ───

class PhotoAreaDto {
  @IsNumber()
  @Min(0)
  @Max(0.98)
  x!: number;

  @IsNumber()
  @Min(0)
  @Max(0.98)
  y!: number;

  @IsNumber()
  @Min(0.02)
  @Max(1)
  w!: number;

  @IsNumber()
  @Min(0.02)
  @Max(1)
  h!: number;
}

/** A template sample, or a photo added at the end of every listing. */
export class UploadPhotoQueryDto extends StoreListScopeDto {
  @IsIn(['template', 'closing'])
  kind!: 'template' | 'closing';
}

export class SavePhotoTemplateDto extends StoreListScopeDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(80)
  name!: string;

  /** The address returned by the sample upload. */
  @IsString()
  @MaxLength(1000)
  imageUrl!: string;

  @ValidateNested()
  @Type(() => PhotoAreaDto)
  area!: PhotoAreaDto;

  @IsIn(['under', 'over'])
  layer!: 'under' | 'over';

  @IsIn(['contain', 'cover'])
  fit!: 'contain' | 'cover';

  /** Which photos carry the design, counted from 1. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(24)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(24, { each: true })
  positions!: number[];
}

class ClosingImageDto {
  @IsString()
  @MaxLength(1000)
  url!: string;

  @IsString()
  @MaxLength(200)
  name!: string;
}

export class PhotoSettingsDto extends StoreListScopeDto {
  @IsOptional()
  @IsUUID()
  defaultTemplateId?: string | null;

  /** Photos added after every listing's own photos, in this order. */
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => ClosingImageDto)
  closingImages!: ClosingImageDto[];
}

export class ChoosePhotoTemplateDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];

  /** `default` follows the store, `none` sends plain photos. */
  @Matches(/^(default|none|[0-9a-f-]{36})$/i)
  template!: string;
}

export class PreviewPhotosDto extends StoreListScopeDto {
  @IsUUID()
  catalogProductId!: string;

  @Matches(/^(default|none|[0-9a-f-]{36})$/i)
  template!: string;
}

/** Exactly one of catalogProductIds, listingIds or filter. */
export class AddStoreListItemsDto extends StoreListScopeDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds?: string[];

  /** Catalog page rows (listing_records); matched to the product by SKU. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  listingIds?: string[];

  /** Everything that matches this PIM page filter (at most MAX_FILTER_ADD). */
  @IsOptional()
  @ValidateNested()
  @Type(() => PimCatalogQueryDto)
  filter?: PimCatalogQueryDto;
}

export class RemoveStoreListItemsDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];
}

/** Parts to check or publish. */
export class StoreListPartsDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];
}

/**
 * set: this exact price. percent / amount: the PIM price changed by that much.
 * reset: back to the rule or the PIM price.
 */
export class SetPricesDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  catalogProductIds!: string[];

  @IsIn(['set', 'percent', 'amount', 'reset'])
  action!: 'set' | 'percent' | 'amount' | 'reset';

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-999999)
  @Max(999999)
  value?: number;

  /** Accept prices more than 30% under the PIM price. */
  @IsOptional()
  @IsBoolean()
  confirmLow?: boolean;
}

class SendPriceItemDto {
  @IsUUID()
  catalogProductId!: string;

  /** The price the user confirmed. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  price!: number;
}

export class SendPricesDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SendPriceItemDto)
  items!: SendPriceItemDto[];
}

export class PriceRuleDto extends StoreListScopeDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-90)
  @Max(1000)
  percent!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-99999)
  @Max(99999)
  amount!: number;

  @IsIn(STORE_PRICE_ROUNDINGS)
  rounding!: StorePriceRounding;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999999)
  minimum?: number;
}

// ─── Export and import (release 3) ───

/** Chosen parts, or the parts all the page's filters match; 200 per call. */
export class ExportPartsDto extends StoreListItemsQueryDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  catalogProductIds?: string[];
}

class ImportVehicleDto {
  /** One year, or a range such as 2010-2015. */
  @IsString()
  @MaxLength(200)
  year!: string;

  @IsString()
  @MaxLength(120)
  make!: string;

  @IsString()
  @MaxLength(120)
  model!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  trim?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  engine?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

/** One part of a filled-in file. An empty or missing value means "no change". */
export class ImportRowDto {
  /** Row number in the file, for messages. */
  @IsInt()
  @Min(1)
  row!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  sku!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40_000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  specifics?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  conditionNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  price?: string;

  /** The full list of vehicles; replaces the part's vehicles for this store. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3000)
  @ValidateNested({ each: true })
  @Type(() => ImportVehicleDto)
  vehicles?: ImportVehicleDto[];

  /** Back to the PIM's vehicles. */
  @IsOptional()
  @IsBoolean()
  clearVehicles?: boolean;
}

export class PreviewImportDto extends StoreListScopeDto {
  /** Set from the second call on, when a file is sent in parts. */
  @IsOptional()
  @IsUUID()
  importId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ImportRowDto)
  rows!: ImportRowDto[];
}

export class ImportRowsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['ok', 'conflict', 'unchanged', 'refused'])
  status?: 'ok' | 'conflict' | 'unchanged' | 'refused';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ApplyImportDto extends StoreListScopeDto {
  /** Also save rows that were edited in Omni Core after the export. */
  @IsOptional()
  @IsBoolean()
  includeConflicts?: boolean;

  /** Accept prices more than 30% under the PIM price. */
  @IsOptional()
  @IsBoolean()
  confirmLow?: boolean;

  /** Import row ids the person unticked. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @IsUUID(undefined, { each: true })
  leaveOut?: string[];
}

// ─── Listing designs (release 4) ───

class DesignLookDto {
  @Matches(/^#[0-9a-f]{6}$/i)
  accent!: string;

  @IsIn(DESIGN_FONTS)
  font!: DesignFont;
}

class DesignBlockDto {
  @IsIn(DESIGN_BLOCKS)
  type!: DesignBlockType;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  heading?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60_000)
  text?: string;

  /** The address returned by the picture upload. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  imageUrl?: string;

  @IsOptional()
  @IsIn(['logo', 'banner'])
  imageStyle?: 'logo' | 'banner';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  count?: number;
}

class DesignDto extends StoreListScopeDto {
  @ValidateNested()
  @Type(() => DesignLookDto)
  look!: DesignLookDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => DesignBlockDto)
  blocks!: DesignBlockDto[];
}

export class SaveDesignDto extends DesignDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @Matches(/^\d{1,10}$/, { each: true })
  categoryIds?: string[];
}

export class PreviewDesignDto extends DesignDto {
  /** SKU, title or part number; empty takes a part with photos. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class DefaultDesignDto extends StoreListScopeDto {
  @IsOptional()
  @IsUUID()
  id?: string | null;
}

export class CopyDesignDto extends StoreListScopeDto {
  @IsUUID()
  targetStoreId!: string;
}
