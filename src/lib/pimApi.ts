/**
 * pimApi.ts — typed client for Product Information Management (/api/pim).
 * Backend: backend/src/pim/pim.controller.ts.
 */
import { fetchWithAuth, TOKEN_KEY } from "./authApi";

const base = "/api/pim";

/**
 * Downloads the CSV at `url` with the sign-in token and saves it under the
 * file name the server sent.
 */
export async function downloadPimCsv(url: string): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) throw new Error("Session expired. Please log in again.");
  if (!res.ok) throw new Error(`Export failed (${res.status}).`);
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1];
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = name ?? (url.includes(".zip") ? "pim-export.zip" : "pim-products.csv");
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export type PimEbayStatus = "ready" | "optimize" | "blocked";

/** A connected eBay store for the Seller Hub export; `reason` says why it cannot be used. */
export interface PimSellerHubStore {
  id: string;
  name: string;
  marketplaceId: string | null;
  accountName: string | null;
  usable: boolean;
  reason: string | null;
}
export type PimSeverity = "critical" | "warning" | "info";

export interface PimRule {
  code: string;
  label: string;
  kind: "gap" | "anomaly" | "ebay";
  severity: PimSeverity;
  ebay: "blocker" | "optimize" | null;
  weight: number;
  fix: string;
}

export interface PimSuggestionRule {
  rule: string;
  label: string;
  field: string;
  basis: string;
  pending?: number;
  applied?: number;
  rejected?: number;
  confidence?: number | null;
}

export interface PimSummary {
  generatedAt: string;
  products: number;
  ebay: Record<PimEbayStatus, number>;
  quality: {
    average: number;
    bands: { A: number; B: number; C: number; D: number };
  };
  stock: { units: number; value: number; outOfStock: number };
  price: {
    min: number;
    p25: number;
    median: number;
    p75: number;
    max: number;
  } | null;
  sources: Array<{
    source: string;
    products: number;
    units: number;
    value: number;
    ready: number;
    blocked: number;
    avgQuality: number;
  }>;
  coverage: Array<{
    field: string;
    label: string;
    filled: number;
    pct: number;
  }>;
  issues: Array<{ code: string; products: number }>;
  suggestions: Array<{
    rule: string;
    pending: number;
    applied: number;
    rejected: number;
  }>;
  brands: Array<{
    brand: string;
    products: number;
    avgQuality: number;
    blocked: number;
    ready: number;
  }>;
  categories: Array<{
    categoryId: string;
    category: string;
    products: number;
    avgQuality: number;
    blocked: number;
    ready: number;
  }>;
  locales: Array<{ locale: string; products: number }>;
  imageHosts: Array<{ host: string; products: number }>;
  descriptionTemplates: number;
}

export interface PimOverview {
  products: number;
  summary: PimSummary | null;
  analysis: {
    finishedAt: string | null;
    running: boolean;
    runningSince: string | null;
  };
  lastImport: {
    fileName: string;
    fileSize: number | null;
    status: string;
    rowsRead: number;
    rowsUpserted: number;
    rowsSkipped: number;
    startedAt: string;
    finishedAt: string | null;
  } | null;
  /** The latest catalogue → PIM sync (daily, and part of every manual analysis run). */
  catalogSync: { finishedAt: string; added: number; updated: number } | null;
  rules: PimRule[];
  suggestionRules: PimSuggestionRule[];
  notInSource: string[];
}

export interface PimFilters {
  q?: string;
  brand?: string;
  categoryId?: string;
  source?: string;
  /** Source picker bucket; "(none)" = not yet assigned. */
  stockSource?: string;
  /** Vendor under the chosen source; "(none)" = source set, vendor not. */
  stockVendor?: string;
  make?: string;
  partType?: string;
  condition?: string;
  ebayStatus?: string;
  issue?: string;
  locale?: string;
  minScore?: number;
  maxScore?: number;
  priceMin?: number;
  priceMax?: number;
  year?: number;
  inStock?: boolean;
  hasImages?: boolean;
  /** Exact SKU, case-sensitive. */
  sku?: string;
  /** Exact manufacturer part number, case-sensitive. */
  mpn?: string;
  /** Every word must appear in the title. */
  title?: string;
  /** Brand contains this text. */
  brandText?: string;
  /** Category name or leaf contains this text. */
  categoryText?: string;
  quantityMin?: number;
  quantityMax?: number;
  /** Imported on or after this day (YYYY-MM-DD). */
  createdFrom?: string;
  /** Imported on or before this day (YYYY-MM-DD). */
  createdTo?: string;
  /** true: no eBay account has a live listing of the product. */
  notListed?: boolean;
}

export interface PimSearchParams extends PimFilters {
  sort?: string;
  page?: number;
  pageSize?: number;
}

export interface PimListItem {
  id: string;
  sku: string;
  title: string;
  brand: string | null;
  mpn: string | null;
  price: number | null;
  currency: string | null;
  quantity: number;
  source: string | null;
  /** Business bucket, or null when not yet assigned. */
  stockSource?: string | null;
  /** Vendor under the source, or null. */
  stockVendor?: string | null;
  make: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  partType: string | null;
  condition: string | null;
  categoryId: string | null;
  category: string | null;
  imageCount: number;
  image: string | null;
  specificsCount: number;
  qualityScore: number | null;
  ebayStatus: PimEbayStatus | null;
  issues: string[];
  issueDetail?: Record<string, unknown> | null;
  /** Live listings across eBay accounts (0 = not listed). */
  liveListings?: number | null;
  /** When the product entered PIM. */
  importedAt?: string | null;
  /** When the source last changed the product. */
  sourceUpdatedAt?: string | null;
}

export interface PimSearchResult {
  total: number;
  page: number;
  pageSize: number;
  items: PimListItem[];
  /** True when nothing matched as typed and close matches are shown instead. */
  fuzzy?: boolean;
}

export interface PimFacetBucket {
  value: string;
  label?: string;
  count: number;
}
export type PimFacets = Record<string, PimFacetBucket[]>;

export interface PimStockVendor {
  id: number;
  name: string;
  products: number;
}
/** A stock source with its vendors; `locked` sources are built in (no rename or delete). */
export interface PimStockSource {
  id: number;
  name: string;
  locked: boolean;
  products: number;
  /** Products of this source that have no vendor yet. */
  noVendor: number;
  vendors: PimStockVendor[];
}
/** Which products to set: the ticked ids, or everything matching the filters (count must match). */
export type PimAssignScope =
  | { ids: string[] }
  | { filters: PimFilters; expectedCount: number };

export interface PimSuggestion {
  id: string;
  productId?: string;
  sku?: string;
  title?: string;
  field: string;
  rule: string;
  label?: string;
  basis?: string | null;
  currentValue: string | null;
  suggestedValue: string;
  confidence: number;
  status: "pending" | "applied" | "rejected";
}

export interface PimProductDetail {
  id: string;
  sku: string;
  title: string;
  brand: string | null;
  mpn: string | null;
  carMake: string | null;
  categoryId: string | null;
  categoryPath: string | null;
  category: string | null;
  price: number | null;
  currency: string | null;
  quantity: number;
  images: string[];
  imageCount: number;
  specifics: Record<string, string[]>;
  specificsCount: number;
  source: string | null;
  enrichmentSource: string | null;
  sourceCreatedAt: string | null;
  sourceUpdatedAt: string | null;
  descriptionText: string | null;
  descriptionKind: "html" | "text" | "empty";
  descriptionTemplate: string | null;
  descriptionLength: number;
  descriptionSpecificLength: number;
  descriptionFlags: string[];
  partType: string | null;
  partTypeBasis: string | null;
  placement: string | null;
  country: string | null;
  condition: string | null;
  conditionBasis: string | null;
  make: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  vin: string | null;
  donorId: string | null;
  locale: string;
  primaryPartNumber: string | null;
  qualityScore: number | null;
  ebayStatus: PimEbayStatus | null;
  enriched: Record<string, string>;
  issues: Array<PimRule & { detail: Record<string, unknown> | null }>;
  suggestions: PimSuggestion[];
  partNumbers: Array<{ number: string; kind: string; raw: string }>;
  fitmentCount: number;
  fitmentYearFrom: number | null;
  fitmentYearTo: number | null;
  liveListings: number;
  fitments: Array<{
    yearFrom: number;
    yearTo: number;
    make: string;
    model: string;
    trim: string;
    engine: string;
    source: string;
  }>;
  sources: Array<{
    source: "catalog" | "listing" | "record";
    ref: string | null;
    marketplace: string | null;
    listings: number;
    liveListings: number;
    condition: string | null;
    conditionRaw: string | null;
    imageCount: number;
    specificsCount: number;
    fitmentCount: number;
    categoryId: string | null;
    categoryName: string | null;
    syncedAt: string;
  }>;
  samePartOtherSkus: Array<{
    id: string;
    sku: string;
    title: string;
    brand: string | null;
    price: number | null;
    quantity: number;
    source: string | null;
    ebayStatus: PimEbayStatus | null;
    qualityScore: number | null;
  }>;
}

function query(params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const pimApi = {
  overview: () => fetchWithAuth<PimOverview>(`${base}/overview`),
  search: (params: PimSearchParams, signal?: AbortSignal) =>
    fetchWithAuth<PimSearchResult>(`${base}/products${query(params)}`, {
      signal,
    }),
  /** URL of the CSV export for these filters (download with downloadPimCsv). */
  exportUrl: (params: object) => `${base}/products/export.csv${query(params)}`,
  /** URL of the eBay Seller Hub upload zip for these filters or ids (download with downloadPimCsv). */
  sellerHubUrl: (params: object) => `${base}/products/export-ebay.zip${query(params)}`,
  sellerHubStores: () => fetchWithAuth<PimSellerHubStore[]>(`${base}/export/stores`),
  facets: (params: PimFilters, signal?: AbortSignal) =>
    fetchWithAuth<PimFacets>(`${base}/products/facets${query(params)}`, {
      signal,
    }),
  detail: (id: string) =>
    fetchWithAuth<PimProductDetail>(`${base}/products/${id}`),
  stockSources: () => fetchWithAuth<PimStockSource[]>(`${base}/stock-sources`),
  createStockSource: (name: string) =>
    fetchWithAuth<{ id: number; name: string }>(`${base}/stock-sources`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  renameStockSource: (id: number, name: string) =>
    fetchWithAuth<{ id: number; name: string; products: number }>(`${base}/stock-sources/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  deleteStockSource: (id: number) =>
    fetchWithAuth<{ deleted: boolean }>(`${base}/stock-sources/${id}`, { method: "DELETE" }),
  createStockVendor: (sourceId: number, name: string) =>
    fetchWithAuth<{ id: number; name: string }>(`${base}/stock-sources/${sourceId}/vendors`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  renameStockVendor: (id: number, name: string) =>
    fetchWithAuth<{ id: number; name: string }>(`${base}/stock-vendors/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  deleteStockVendor: (id: number) =>
    fetchWithAuth<{ deleted: boolean }>(`${base}/stock-vendors/${id}`, { method: "DELETE" }),
  /** Set the source and vendor of products; `source: null` clears both; a new vendor name is created. */
  assignStock: (scope: PimAssignScope, source: string | null, vendor: string | null) =>
    fetchWithAuth<{ updated: number; source: string | null; vendor: string | null }>(
      `${base}/products/stock-source`,
      { method: "POST", body: JSON.stringify({ ...scope, source, vendor }) },
    ),
  suggestions: (params: {
    rule?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) =>
    fetchWithAuth<{
      total: number;
      page: number;
      pageSize: number;
      items: PimSuggestion[];
      rules: PimSuggestionRule[];
    }>(`${base}/suggestions${query(params)}`),
  applySuggestions: (body: {
    ids?: string[];
    rule?: string;
    minConfidence?: number;
  }) =>
    fetchWithAuth<{
      applied: number;
      analysisStarted: boolean;
      analysisQueued?: boolean;
    }>(`${base}/suggestions/apply`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  rejectSuggestions: (body: { ids?: string[]; rule?: string }) =>
    fetchWithAuth<{ rejected: number }>(`${base}/suggestions/reject`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  runAnalysis: () =>
    fetchWithAuth<{ started: boolean; runId: string }>(`${base}/analysis/run`, {
      method: "POST",
    }),
};

export const PIM_STATUS_LABEL: Record<PimEbayStatus, string> = {
  ready: "Ready to list",
  optimize: "Needs optimization",
  blocked: "Blocked",
};

export const PIM_SORTS = [
  { value: "relevance", label: "Best match" },
  { value: "issues_desc", label: "Most problems first" },
  { value: "quality_asc", label: "Lowest quality first" },
  { value: "quality_desc", label: "Highest quality first" },
  { value: "price_desc", label: "Price: high to low" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "quantity_desc", label: "Most stock first" },
  { value: "quantity_asc", label: "Least stock first" },
  { value: "updated_desc", label: "Recently updated" },
  { value: "updated_asc", label: "Least recently updated" },
  { value: "created_desc", label: "Newest imported first" },
  { value: "created_asc", label: "Oldest imported first" },
  { value: "title_asc", label: "Title A-Z" },
  { value: "title_desc", label: "Title Z-A" },
  { value: "sku_asc", label: "SKU A-Z" },
  { value: "sku_desc", label: "SKU Z-A" },
] as const;

/** Human name of a suggestion's target field. */
export function pimFieldLabel(field: string): string {
  if (field === "specifics.*") return "item specifics";
  if (field.startsWith("specifics."))
    return `Item specific "${field.slice("specifics.".length)}"`;
  return (
    (
      {
        brand: "Brand",
        mpn: "Part number",
        car_make: "Vehicle make",
        category_id: "Category id",
        category_name: "Category path",
        item_condition: "Condition",
        images: "Photos",
        description_text: "Description",
        title: "Title",
      } as Record<string, string>
    )[field] ?? field
  );
}

/** Short text for a suggested value: photo lists and descriptions are long. */
export function pimValuePreview(field: string, value: string | null): string {
  if (value === null) return "";
  if (field === "images") {
    try {
      const list = JSON.parse(value) as unknown;
      if (Array.isArray(list))
        return `${list.length} photo${list.length === 1 ? "" : "s"}`;
    } catch {
      /* not JSON: show as text */
    }
  }
  return value.length > 160 ? `${value.slice(0, 160)}…` : value;
}

export const PIM_SOURCE_LABEL: Record<string, string> = {
  catalog: "Catalogue",
  listing: "eBay listings",
  record: "Listing record",
  same_part: "Same part number",
};
