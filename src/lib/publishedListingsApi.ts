import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchWithAuth } from './authApi';

const API = '/api';

export interface PublishedListingHealthFlag {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
}

export interface PublishedListing {
  id: string;
  organizationId: string;
  ebayAccountId: string;
  storeId: string;
  marketplaceId: string;
  /** eBay site the listing is on (US, GB, DE, …); null until the next store read. */
  listingSite?: string | null;
  ebayItemId: string | null;
  offerId: string | null;
  sku: string | null;
  title: string;
  description: string | null;
  categoryId: string | null;
  categoryName: string | null;
  price: string | null;
  currency: string;
  quantityAvailable: number;
  quantitySold: number;
  listingStatus: string;
  listingFormat: string;
  condition: string | null;
  listingUrl: string | null;
  imageUrls: string[];
  itemSpecifics: Record<string, string[]>;
  shippingDetails: Record<string, unknown> | null;
  listingPolicies: Record<string, unknown> | null;
  compatibility: Record<string, unknown> | null;
  performanceMetrics: Record<string, unknown>;
  healthFlags: PublishedListingHealthFlag[];
  location: Record<string, unknown> | null;
  rawEbayResponse: Record<string, unknown> | null;
  accountDisplayName: string | null;
  ebayStartTime: string | null;
  ebayEndTime: string | null;
  ebayLastModifiedAt: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishedListingsSummary {
  total: number;
  active: number;
  ended: number;
  outOfStock: number;
  withWarnings: number;
  activeUs?: number;
  activeOther?: number;
  lastSyncedAt: string | null;
}

export interface PublishedListingsQuery {
  organizationId?: string;
  ebayAccountId?: string;
  storeId?: string;
  /** eBay storefront slug(s), e.g. salvagea,blackline — or `all` for every store */
  storeSlug?: string;
  marketplaceId?: string;
  /** `us`, `other` or a country code: the listing's own eBay site. */
  site?: string;
  status?: string;
  format?: string;
  search?: string;
  /** Exact SKU: every listing of one part. */
  sku?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  priceMin?: number;
  priceMax?: number;
  quantityMin?: number;
  lowStock?: string;
  page?: number;
  limit?: number;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

export async function fetchPublishedListings(query: PublishedListingsQuery = {}, signal?: AbortSignal) {
  return fetchWithAuth<{
    items: PublishedListing[];
    total: number;
    page: number;
    limit: number;
  }>(`${API}/published-listings${buildQuery(query as Record<string, string | number | undefined>)}`, { signal });
}

export async function fetchPublishedListingSummary(organizationId?: string, ebayAccountId?: string, signal?: AbortSignal) {
  return fetchWithAuth<PublishedListingsSummary>(
    `${API}/published-listings/summary${buildQuery({ organizationId, ebayAccountId })}`,
    { signal },
  );
}

export async function fetchPublishedListing(id: string, organizationId?: string) {
  return fetchWithAuth<PublishedListing>(
    `${API}/published-listings/${id}${buildQuery({ organizationId })}`,
  );
}

export async function syncPublishedListings(body: {
  organizationId?: string;
  ebayAccountId?: string;
  marketplaceId?: string;
}) {
  return fetchWithAuth<{ jobIds: string[]; syncLogIds: string[] }>(
    `${API}/published-listings/sync`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
}

export async function revisePublishedListing(
  id: string,
  body: {
    title?: string;
    description?: string;
    price?: number;
    quantity?: number;
    imageUrls?: string[];
    itemSpecifics?: Record<string, string[]>;
  },
  organizationId?: string,
) {
  return fetchWithAuth<PublishedListing>(
    `${API}/published-listings/${id}${buildQuery({ organizationId })}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
}

export async function endPublishedListing(id: string, organizationId?: string) {
  return fetchWithAuth<PublishedListing>(
    `${API}/published-listings/${id}/end${buildQuery({ organizationId })}`,
    { method: 'POST' },
  );
}

export async function refreshPublishedListing(id: string, organizationId?: string) {
  return fetchWithAuth<PublishedListing>(
    `${API}/published-listings/${id}/refresh${buildQuery({ organizationId })}`,
    { method: 'POST' },
  );
}

export async function bulkPublishedListingsAction(body: {
  organizationId?: string;
  listingIds: string[];
  action: string;
  payload?: Record<string, unknown>;
}) {
  return fetchWithAuth<{ jobId: string; status: string; totalItems: number }>(
    `${API}/published-listings/bulk`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
}

/** One edited row: only the changed values, and what the table showed. */
export interface TableEditRequest {
  listingId: string;
  title?: string;
  price?: number;
  quantity?: number;
  shown: { title?: string; price?: number; quantity?: number };
  confirmLow?: boolean;
}

export interface TableEditProgressRow {
  listingId: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  result: string | null;
  title: string | null;
  price: string | null;
  quantity: number | null;
  listingStatus: string | null;
}

type EditedValues = { title?: string | null; price?: number | null; quantity?: number | null };
export interface TableEditHistoryItem {
  id: string;
  listingId: string;
  itemId: string;
  sku: string | null;
  title: string | null;
  store: string;
  status: TableEditProgressRow['status'];
  result: string | null;
  createdAt: string;
  currency: string | null;
  by: string | null;
  wanted: EditedValues;
  before: EditedValues;
}

export async function saveTableEdits(organizationId: string, edits: TableEditRequest[]) {
  return fetchWithAuth<{ batchId: string; queued: string[]; refused: Array<{ listingId: string; reason: string }> }>(
    `${API}/published-listings/table-edits`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ organizationId, edits }) },
  );
}

export async function fetchTableEditProgress(batchId: string, organizationId: string, signal?: AbortSignal) {
  return fetchWithAuth<{ rows: TableEditProgressRow[]; open: number }>(
    `${API}/published-listings/table-edits/batches/${batchId}${buildQuery({ organizationId })}`,
    { signal },
  );
}

export async function fetchTableEditHistory(organizationId: string, signal?: AbortSignal) {
  return fetchWithAuth<{ items: TableEditHistoryItem[] }>(
    `${API}/published-listings/table-edits/history${buildQuery({ organizationId })}`,
    { signal },
  );
}

export async function refreshCompetitorPricing(
  id: string,
  organizationId?: string,
) {
  return fetchWithAuth<PublishedListing>(
    `${API}/published-listings/${id}/competitor-pricing${buildQuery({ organizationId })}`,
    { method: 'POST' },
  );
}

export async function refreshAllCompetitorPricing(body: {
  organizationId?: string;
  ebayAccountId?: string;
}) {
  return fetchWithAuth<{ processed?: number; updated: number; skipped: number; accounts?: number }>(
    `${API}/published-listings/competitor-pricing/refresh`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
}

// These endpoints are heavy on large organisations. A focus or retry refetch would
// repeat the full query, so both hooks refetch only when their key changes.
export function usePublishedListings(query: PublishedListingsQuery, enabled = true) {
  return useQuery({
    queryKey: ['published-listings', query],
    queryFn: ({ signal }) => fetchPublishedListings(query, signal),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function usePublishedListingSummary(organizationId?: string, ebayAccountId?: string, enabled = true) {
  return useQuery({
    queryKey: ['published-listings-summary', organizationId, ebayAccountId],
    queryFn: ({ signal }) => fetchPublishedListingSummary(organizationId, ebayAccountId, signal),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function usePublishedListing(id: string, organizationId?: string) {
  return useQuery({
    queryKey: ['published-listing', id, organizationId],
    queryFn: () => fetchPublishedListing(id, organizationId),
    enabled: Boolean(id),
  });
}

export function useSyncPublishedListings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: syncPublishedListings,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['published-listings'] });
      qc.invalidateQueries({ queryKey: ['published-listings-summary'] });
    },
  });
}

export function useBulkPublishedListings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: bulkPublishedListingsAction,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['published-listings'] });
    },
  });
}

export async function downloadPublishedListingsCsv(
  query: PublishedListingsQuery = {},
): Promise<void> {
  const token = localStorage.getItem('mk_auth_token');
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(
    `${API}/published-listings/export${buildQuery(query as Record<string, string | number | undefined>)}`,
    { headers },
  );

  if (res.status === 401) {
    localStorage.removeItem('mk_auth_token');
    localStorage.removeItem('mk_auth_user');
    if (!window.location.pathname.startsWith('/login')) {
      window.location.href = '/login';
    }
    throw new Error('Session expired. Please log in again.');
  }

  if (!res.ok) {
    throw new Error(`Export failed: ${res.status} ${res.statusText}`);
  }

  const blob = await res.blob();
  const dateStr = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `published-listings-export-${dateStr}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
