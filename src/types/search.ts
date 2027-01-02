/* --- Search Types -----------------------------------------------------
 *  Types for the advanced search API.
 *  Separate from the legacy listings.ts types.
 * -------------------------------------------------------------------- */

/* -- Search Query ---------------------------------------------------- */

export interface SearchQuery {
  limit?: number;
  offset?: number;
  cursor?: string;
  vertical?: string;      // 'automotive' | 'fashion' | 'business_industrial'; omit for all
  q?: string;
  exactSku?: string;
  brands?: string;        // comma-separated
  categories?: string;    // comma-separated category IDs
  categoryNames?: string;
  conditions?: string;    // comma-separated
  types?: string;
  sourceFiles?: string;
  formats?: string;
  locations?: string;
  mpns?: string;
  makes?: string;         // comma-separated fitment make IDs
  models?: string;        // comma-separated fitment model IDs
  pipelineJobIds?: string; // comma-separated pipeline job UUIDs
  teamIds?: string;        // comma-separated team UUIDs
  marketplaces?: string;  // comma-separated marketplace codes
  minPrice?: number;
  maxPrice?: number;
  hasImage?: string;
  hasPrice?: string;
  catalogStatus?: string;
  stockLevel?: string;
  shippingProfiles?: string;
  importedFrom?: string;
  importedTo?: string;
  publishedFrom?: string;
  publishedTo?: string;
  studioFrom?: string;
  studioTo?: string;
  filterMode?: 'and' | 'or';
  /** '1' = server collapses marketplace/SKU siblings into one row per SKU. */
  groupBySku?: string;
  sort?: SortMode;
  /* Intake view (Phase 3 slice 3f): the Inventory workbench's filters. */
  origin?: 'add_part' | 'pipeline_import';
  missingPhotos?: '1';
  minWeight?: number;
  maxWeight?: number;
  /** Comma-separated EnrichmentStatus values. */
  enrichment?: string;
  /** 'intake' = each item carries `intake` (photo count, missing fields, enrichment, fitments). */
  include?: 'intake';
}

export type EnrichmentStatus =
  | 'idle'
  | 'ready'
  | 'enriching'
  | 'completed'
  | 'needs_review'
  | 'failed';

/** Per-row Intake columns, returned with `include=intake`. */
export interface IntakeFields {
  origin: string | null;
  weight: number | null;
  version: number | null;
  photoCount: number;
  missingFields: string[];
  enrichmentStatus: EnrichmentStatus;
  failureReason: string | null;
  fitmentCount: number;
  pipelineJobStatus: string | null;
}

export type CatalogListingStatus =
  | 'published'
  | 'ready_to_publish'
  | 'need_images'
  | 'needs_review';

export type StockLevelFilter = 'in_stock' | 'out_of_stock' | 'low_stock';

export type DateAddedPreset = 'all' | 'today' | 'yesterday' | 'last_7' | 'last_30' | 'last_90' | 'custom' | `last_${number}`;

export type SortMode =
  | 'relevance'
  | 'newest'
  | 'oldest'
  | 'price_asc'
  | 'price_desc'
  | 'title_asc'
  | 'title_desc'
  | 'sku_asc'
  | 'sku_desc'
  | 'team_asc'
  | 'team_desc'
  | 'condition_asc'
  | 'condition_desc'
  | 'stock_asc'
  | 'stock_desc'
  | 'status_asc'
  | 'status_desc'
  | 'ebay_asc'
  | 'ebay_desc'
  | 'image_asc'
  | 'image_desc'
  | 'location_asc'
  | 'location_desc'
  | 'validation_asc'
  | 'validation_desc'
  | 'enrichment_asc'
  | 'enrichment_desc'
  | 'fitments_asc'
  | 'fitments_desc';

/* -- Search Response ------------------------------------------------- */

export interface SearchResponse {
  total: number;
  limit: number;
  offset: number;
  nextCursor: string | null;
  queryTimeMs: number;
  items: SearchItem[];
}

export interface SearchItem {
  id: string;
  customLabelSku: string | null;
  title: string | null;
  cBrand: string | null;
  cType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  startPrice: string | null;
  quantity: string | null;
  conditionId: string | null;
  itemPhotoUrl: string | null;
  cManufacturerPartNumber: string | null;
  cOeOemPartNumber: string | null;
  location: string | null;
  format: string | null;
  sourceFileName: string | null;
  importedAt: string;
  description: string | null;
  cFeatures: string | null;
  pEpid: string | null;
  pUpc: string | null;
  relevanceScore: number | null;
  titleHighlight: string | null;
  fitmentCount: number | null;
  /** Marketplace this listing targets (US/AU/DE/GB etc) */
  marketplace?: string | null;
  pipelineJobId?: string | null;
  /** Aggregated marketplaces across all SKU siblings (populated by catalog dedup) */
  marketplaces?: string[];
  teamId?: string | null;
  teamName?: string | null;
  teamColor?: string | null;
  catalogStatus?: CatalogListingStatus;
  /** Linked catalog product is on manual review or a protected lifecycle hold. */
  publishBlocked?: boolean;
  shippingProfileName?: string | null;
  /** eBay item ID (set when listing is published to eBay) */
  ebayListingId?: string | null;
  /** Part weight in kg (nullable, optional) */
  weight?: number | null;
  /** Intake columns, only with `include=intake`. */
  intake?: IntakeFields | null;
}

/* -- Suggestions ----------------------------------------------------- */

export interface SuggestResponse {
  suggestions: Suggestion[];
  queryTimeMs: number;
}

export interface Suggestion {
  type: 'sku' | 'title' | 'brand' | 'category' | 'mpn';
  value: string;
  label: string;
  count?: number;
  score: number;
}

/* -- Dynamic Facets -------------------------------------------------- */

export interface DynamicFacets {
  brands: FacetBucket[];
  categories: CategoryFacetBucket[];
  conditions: FacetBucket[];
  types: FacetBucket[];
  sourceFiles: FacetBucket[];
  formats: FacetBucket[];
  locations: FacetBucket[];
  mpns: FacetBucket[];
  makes: FacetBucket[];
  models: FacetBucket[];
  pipelineJobs: FacetBucket[];
  marketplaces: FacetBucket[];
  teams: TeamFacetBucket[];
  shippingProfiles: FacetBucket[];
  priceRange: { min: number | null; max: number | null };
  totalFiltered: number;
  queryTimeMs: number;
}

export interface TeamFacetBucket extends FacetBucket {
  label: string;
  color?: string;
}

export interface FacetBucket {
  value: string;
  count: number;
  label?: string;  // display label (e.g. make/model name when value is an ID)
}

export interface CategoryFacetBucket extends FacetBucket {
  id: string;
}

/* -- Full Detail (from /listings/:id) -------------------------------- */

export interface ListingDetail {
  id: string;
  customLabelSku: string | null;
  title: string | null;
  cBrand: string | null;
  cType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  startPrice: string | null;
  quantity: string | null;
  conditionId: string | null;
  itemPhotoUrl: string | null;
  cManufacturerPartNumber: string | null;
  cOeOemPartNumber: string | null;
  location: string | null;
  weight?: number | null;
  format: string | null;
  sourceFileName: string | null;
  importedAt: string;
  description: string | null;
  cFeatures: string | null;
  pEpid: string | null;
  pUpc: string | null;
  action: string | null;
  relationship: string | null;
  relationshipDetails: string | null;
  scheduleTime: string | null;
  buyItNowPrice: string | null;
  bestOfferEnabled: string | null;
  bestOfferAutoAcceptPrice: string | null;
  minimumBestOfferPrice: string | null;
  immediatePayRequired: string | null;
  duration: string | null;
  shippingService1Option: string | null;
  shippingService1Cost: string | null;
  shippingService2Option: string | null;
  shippingService2Cost: string | null;
  maxDispatchTime: string | null;
  returnsAcceptedOption: string | null;
  refundOption: string | null;
  returnShippingCostPaidBy: string | null;
  shippingProfileName: string | null;
  returnProfileName: string | null;
  paymentProfileName: string | null;
  cItemHeight: string | null;
  cItemLength: string | null;
  cItemWidth: string | null;
  cItemDiameter: string | null;
  cOperatingMode: string | null;
  cFuelType: string | null;
  cDriveType: string | null;
  manufacturerName: string | null;
  sourceFilePath: string | null;
  sheetName: string | null;
  sourceRowNumber: number;
  version: number;
}

/* -- Active Filter State --------------------------------------------- */

export interface ActiveFilters {
  brands: string[];
  categories: string[];       // category IDs
  categoryNames: string[];    // for display
  conditions: string[];
  types: string[];
  sourceFiles: string[];
  formats: string[];
  locations: string[];
  mpns: string[];
  makes: string[];            // vehicle make names (extracted from title)
  makeNames: string[];        // same as makes (kept for compat)
  models: string[];           // vehicle model names (extracted from title)
  modelNames: string[];       // same as models (kept for compat)
  pipelineJobIds: string[];   // pipeline job UUIDs
  teamIds: string[];          // team UUIDs
  marketplaces: string[];     // marketplace codes
  minPrice: number | null;
  maxPrice: number | null;
  hasImage: boolean;
  hasPrice: boolean;
  stockLevels: StockLevelFilter[];
  shippingProfiles: string[];
  dateAddedPreset: DateAddedPreset;
  dateAddedFrom: string;    // YYYY-MM-DD, used when preset is 'custom'
  dateAddedTo: string;      // YYYY-MM-DD, used when preset is 'custom'
  datePublishedPreset: DateAddedPreset;
  datePublishedFrom: string; // YYYY-MM-DD, used when preset is 'custom'
  datePublishedTo: string;   // YYYY-MM-DD, used when preset is 'custom'
  studioDayPreset: DateAddedPreset;
  studioDayFrom: string;     // YYYY-MM-DD, used when preset is 'custom'
  studioDayTo: string;       // YYYY-MM-DD, used when preset is 'custom'
  catalogStatuses: CatalogListingStatus[];
}

export const EMPTY_FILTERS: ActiveFilters = {
  brands: [],
  categories: [],
  categoryNames: [],
  conditions: [],
  types: [],
  sourceFiles: [],
  formats: [],
  locations: [],
  mpns: [],
  makes: [],
  makeNames: [],
  models: [],
  modelNames: [],
  pipelineJobIds: [],
  teamIds: [],
  marketplaces: [],
  minPrice: null,
  maxPrice: null,
  hasImage: false,
  hasPrice: false,
  stockLevels: [],
  shippingProfiles: [],
  dateAddedPreset: 'all',
  dateAddedFrom: '',
  dateAddedTo: '',
  datePublishedPreset: 'all',
  datePublishedFrom: '',
  datePublishedTo: '',
  studioDayPreset: 'all',
  studioDayFrom: '',
  studioDayTo: '',
  catalogStatuses: [],
};

/** Return ISO-8601 UTC string for local midnight of the given Date. */
function localMidnight(d: Date): string {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
}

/** Return ISO-8601 UTC string for local midnight of the *next* day. */
function localMidnightNext(d: Date): string {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).toISOString();
}

function datePresetToRange(preset: DateAddedPreset): { from?: string; to?: string } {
  if (preset === 'all' || preset === 'custom') return {};

  const now = new Date();

  if (preset === 'today') {
    return { from: localMidnight(now), to: localMidnightNext(now) };
  }

  if (preset === 'yesterday') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    return { from: localMidnight(y), to: localMidnight(now) };
  }

  // last_N: today's local midnight is the exclusive upper bound,
  // so subtract N days for the inclusive lower bound → N full days.
  const days = Number(/^last_(\d+)$/.exec(preset)?.[1] ?? 90);
  const fromDate = new Date(now);
  fromDate.setDate(fromDate.getDate() - days);
  return { from: localMidnight(fromDate), to: localMidnightNext(now) };
}

/** Convert a YYYY-MM-DD date string (from <input type="date">, local TZ) to
 *  an ISO-8601 UTC timestamp at local midnight. */
function dateStrToIso(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}

/** Same as dateStrToIso but returns the *next* day's local midnight (exclusive
 *  upper bound for the "to" side). */
function dateStrToIsoEnd(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d + 1).toISOString();
}

export function datePresetToQuery(preset: DateAddedPreset): { importedFrom?: string; importedTo?: string } {
  const { from, to } = datePresetToRange(preset);
  return {
    importedFrom: from,
    importedTo: to,
  };
}

/** Turn a date filter (preset or custom YYYY-MM-DD pair) into ISO bounds. */
function dateFilterRange(
  preset: DateAddedPreset,
  customFrom: string,
  customTo: string,
): { from?: string; to?: string } {
  if (preset !== 'custom') return datePresetToRange(preset);
  return {
    from: customFrom ? dateStrToIso(customFrom) : undefined,
    to: customTo ? dateStrToIsoEnd(customTo) : undefined,
  };
}

export function filtersToQuery(f: ActiveFilters): Partial<SearchQuery> {
  const added = dateFilterRange(f.dateAddedPreset, f.dateAddedFrom, f.dateAddedTo);
  const published = dateFilterRange(f.datePublishedPreset, f.datePublishedFrom, f.datePublishedTo);
  const studio = dateFilterRange(f.studioDayPreset, f.studioDayFrom, f.studioDayTo);
  return {
    brands: f.brands.length ? f.brands.join(',') : undefined,
    categories: f.categories.length ? f.categories.join(',') : undefined,
    conditions: f.conditions.length ? f.conditions.join(',') : undefined,
    types: f.types.length ? f.types.join(',') : undefined,
    sourceFiles: f.sourceFiles.length ? f.sourceFiles.join(',') : undefined,
    formats: f.formats.length ? f.formats.join(',') : undefined,
    locations: f.locations.length ? f.locations.join(',') : undefined,
    mpns: f.mpns.length ? f.mpns.join(',') : undefined,
    makes: f.makes.length ? f.makes.join(',') : undefined,
    models: f.models.length ? f.models.join(',') : undefined,
    pipelineJobIds: f.pipelineJobIds.length ? f.pipelineJobIds.join(',') : undefined,
    teamIds: f.teamIds.length ? f.teamIds.join(',') : undefined,
    marketplaces: f.marketplaces.length ? f.marketplaces.join(',') : undefined,
    minPrice: f.minPrice ?? undefined,
    maxPrice: f.maxPrice ?? undefined,
    hasImage: f.hasImage ? '1' : undefined,
    hasPrice: f.hasPrice ? '1' : undefined,
    stockLevel: f.stockLevels.length ? f.stockLevels.join(',') : undefined,
    shippingProfiles: f.shippingProfiles.length ? f.shippingProfiles.join(',') : undefined,
    catalogStatus: f.catalogStatuses.length ? f.catalogStatuses.join(',') : undefined,
    importedFrom: added.from,
    importedTo: added.to,
    publishedFrom: published.from,
    publishedTo: published.to,
    studioFrom: studio.from,
    studioTo: studio.to,
  };
}

export function countActiveFilters(f: ActiveFilters): number {
  let count = 0;
  count += f.brands.length;
  count += f.categories.length;
  count += f.conditions.length;
  count += f.types.length;
  count += f.sourceFiles.length;
  count += f.formats.length;
  count += f.locations.length;
  count += f.mpns.length;
  count += f.makes.length;
  count += f.models.length;
  count += f.pipelineJobIds.length;
  count += f.teamIds.length;
  count += f.marketplaces.length;
  if (f.minPrice != null) count++;
  if (f.maxPrice != null) count++;
  if (f.hasImage) count++;
  if (f.hasPrice) count++;
  count += f.stockLevels.length;
  count += f.shippingProfiles.length;
  if (f.dateAddedPreset === 'custom' && (f.dateAddedFrom || f.dateAddedTo)) count++;
  else if (f.dateAddedPreset !== 'all' && f.dateAddedPreset !== 'custom') count++;
  if (f.datePublishedPreset === 'custom' && (f.datePublishedFrom || f.datePublishedTo)) count++;
  else if (f.datePublishedPreset !== 'all' && f.datePublishedPreset !== 'custom') count++;
  if (f.studioDayPreset === 'custom' && (f.studioDayFrom || f.studioDayTo)) count++;
  else if (f.studioDayPreset !== 'all' && f.studioDayPreset !== 'custom') count++;
  count += f.catalogStatuses.length;
  return count;
}

/* -- Condition labels ------------------------------------------------ */

export const CONDITION_MAP: Record<string, string> = {
  '1000': 'New',
  '1500': 'New (Other)',
  '2000': 'Certified Refurbished',
  '2500': 'Seller Refurbished',
  '3000': 'Used',
  '3000-Used': 'Used',
  '7000': 'For Parts',
};

export function conditionLabel(id: string | null): string {
  if (!id) return 'Unknown';
  return CONDITION_MAP[id] ?? id;
}
