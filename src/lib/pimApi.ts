/**
 * pimApi.ts — typed client for Product Information Management (/api/pim).
 * Backend: backend/src/pim/pim.controller.ts.
 */
import { fetchWithAuth } from './authApi';

const base = '/api/pim';

export type PimEbayStatus = 'ready' | 'optimize' | 'blocked';
export type PimSeverity = 'critical' | 'warning' | 'info';

export interface PimRule {
  code: string;
  label: string;
  kind: 'gap' | 'anomaly' | 'ebay';
  severity: PimSeverity;
  ebay: 'blocker' | 'optimize' | null;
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
  quality: { average: number; bands: { A: number; B: number; C: number; D: number } };
  stock: { units: number; value: number; outOfStock: number };
  price: { min: number; p25: number; median: number; p75: number; max: number } | null;
  sources: Array<{ source: string; products: number; units: number; value: number; ready: number; blocked: number; avgQuality: number }>;
  coverage: Array<{ field: string; label: string; filled: number; pct: number }>;
  issues: Array<{ code: string; products: number }>;
  suggestions: Array<{ rule: string; pending: number; applied: number; rejected: number }>;
  brands: Array<{ brand: string; products: number; avgQuality: number; blocked: number; ready: number }>;
  categories: Array<{ categoryId: string; category: string; products: number; avgQuality: number; blocked: number; ready: number }>;
  locales: Array<{ locale: string; products: number }>;
  imageHosts: Array<{ host: string; products: number }>;
  descriptionTemplates: number;
}

export interface PimOverview {
  products: number;
  summary: PimSummary | null;
  analysis: { finishedAt: string | null; running: boolean; runningSince: string | null };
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
  rules: PimRule[];
  suggestionRules: PimSuggestionRule[];
  notInSource: string[];
}

export interface PimFilters {
  q?: string;
  brand?: string;
  categoryId?: string;
  source?: string;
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
  status: 'pending' | 'applied' | 'rejected';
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
  descriptionKind: 'html' | 'text' | 'empty';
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
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const pimApi = {
  overview: () => fetchWithAuth<PimOverview>(`${base}/overview`),
  search: (params: PimSearchParams, signal?: AbortSignal) =>
    fetchWithAuth<PimSearchResult>(`${base}/products${query(params)}`, { signal }),
  facets: (params: PimFilters, signal?: AbortSignal) =>
    fetchWithAuth<PimFacets>(`${base}/products/facets${query(params)}`, { signal }),
  detail: (id: string) => fetchWithAuth<PimProductDetail>(`${base}/products/${id}`),
  suggestions: (params: { rule?: string; status?: string; page?: number; pageSize?: number }) =>
    fetchWithAuth<{
      total: number;
      page: number;
      pageSize: number;
      items: PimSuggestion[];
      rules: PimSuggestionRule[];
    }>(`${base}/suggestions${query(params)}`),
  applySuggestions: (body: { ids?: string[]; rule?: string; minConfidence?: number }) =>
    fetchWithAuth<{ applied: number; analysisStarted: boolean }>(`${base}/suggestions/apply`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  rejectSuggestions: (body: { ids?: string[]; rule?: string }) =>
    fetchWithAuth<{ rejected: number }>(`${base}/suggestions/reject`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  runAnalysis: () =>
    fetchWithAuth<{ started: boolean; runId: string }>(`${base}/analysis/run`, { method: 'POST' }),
};

export const PIM_STATUS_LABEL: Record<PimEbayStatus, string> = {
  ready: 'Ready to list',
  optimize: 'Needs optimization',
  blocked: 'Blocked',
};

export const PIM_SORTS = [
  { value: 'relevance', label: 'Best match' },
  { value: 'issues_desc', label: 'Most problems first' },
  { value: 'quality_asc', label: 'Lowest quality first' },
  { value: 'quality_desc', label: 'Highest quality first' },
  { value: 'price_desc', label: 'Price: high to low' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'quantity_desc', label: 'Most stock first' },
  { value: 'updated_desc', label: 'Recently updated' },
  { value: 'title_asc', label: 'Title A-Z' },
  { value: 'sku_asc', label: 'SKU A-Z' },
] as const;
