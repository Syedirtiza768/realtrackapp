import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchWithAuth } from './authApi';
import type { PipelineJob } from '../types/pipeline';
import { normalizePipelineJob } from './pipelineApi';

const API = '/api';

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  return fetchWithAuth<T>(`${API}${path}`, { signal });
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  return fetchWithAuth<T>(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export type EnrichmentStatus =
  | 'idle'
  | 'ready'
  | 'enriching'
  | 'completed'
  | 'needs_review'
  | 'failed';

/**
 * Bucket for why a listing needs attention: `code_bug` needs an engineering
 * fix, `needs_data` (e.g. missing required photos) can be self-served by ops,
 * `needs_review` means photos did not verify the entered part number, and
 * `system` is an API/auth/rate-limit issue.
 */
export type FailureUiClass = 'code_bug' | 'needs_data' | 'needs_review' | 'system';

export interface InventoryMarketplaceVariant {
  listingId: string;
  marketplace: string | null;
  status: string;
  ebayListingId?: string;
  pipelineJobId?: string;
}

export interface InventoryStoreListing {
  storeId: string;
  storeName: string;
  marketplaceId: string;
  offerId: string | null;
  ebayListingId: string | null;
  listingUrl: string | null;
  price: number | null;
  quantity: number | null;
  status: string;
  publishedAt: string | null;
  lastSyncedAt: string | null;
}

export interface InventoryRequeueWarning {
  listingId: string;
  sku: string;
  jobId: string;
  completedAt: string | null;
}

export interface PartLookupResult {
  partName?: string;
  brand?: string;
  model?: string;
  category?: string;
  note?: string;
  partNumber?: string;
  confidence?: 'high' | 'medium' | 'low';
  mvlMatched?: boolean;
  source: 'ebay_browse' | 'oem_text' | 'vision';
  aiModel: string;
  visionModel?: string;
  estimatedCostUsd: number;
  fallbackUsed: boolean;
}

export interface InventoryListingDetail {
  listing: Record<string, unknown>;
  donorVehicle: {
    vin: string | null;
    year: string | null;
    make: string | null;
    model: string | null;
  };
  fitments: Array<{
    id: string;
    make: string | null;
    model: string | null;
    submodel: string | null;
    engine: string | null;
    yearStart: number;
    yearEnd: number;
    source: string;
    confidence: number | null;
    verified: boolean;
    notes: string | null;
  }>;
  marketplaceVariants: Array<{
    listingId: string;
    marketplace: string | null;
    status: string;
    ebayListingId: string | null;
    pipelineJobId: string | null;
    title: string | null;
    importedAt: string;
  }>;
  pipelineJob: {
    id: string;
    status: string;
    originalFilename: string;
    completedAt: string | null;
    createdAt: string;
    totalParts: number;
    enrichedCount: number;
  } | null;
  enrichmentStatus: EnrichmentStatus;
  priorCompletedJobs: Array<{
    jobId: string;
    completedAt: string | null;
    listingId: string;
  }>;
  missingFields: string[];
  imageUrls: string[];
  storeListings: InventoryStoreListing[];
}

export function useInventoryDetail(listingId: string | null) {
  return useQuery({
    queryKey: ['inventory-detail', listingId],
    queryFn: ({ signal }) =>
      fetchJson<InventoryListingDetail>(`/inventory/listings/${listingId}/detail`, signal),
    enabled: Boolean(listingId),
  });
}

/**
 * Poll enrichment status for a single listing.
 * Returns { status, stage } — stage tracks inline enrichment progress.
 * Auto-polls every 3s when status is 'ready' or 'enriching', stops when 'completed' or 'failed'.
 */
export function useEnrichmentStatus(listingId: string | null) {
  return useQuery({
    queryKey: ['enrichment-status', listingId],
    queryFn: ({ signal }) =>
      fetchJson<{ status: EnrichmentStatus; stage: string | null }>(
        `/inventory/listings/${listingId}/enrichment-status`,
        signal,
      ),
    enabled: Boolean(listingId),
    refetchInterval: (query) => {
      const data = query.state.data?.status;
      if (data === 'ready' || data === 'enriching') return 3000;
      return false;
    },
  });
}

export function useInventoryPartLookup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (listingId: string) =>
      postJson<{ listing: unknown; lookup: PartLookupResult }>('/inventory/part-lookup', {
        listingId,
      }),
    onSuccess: (_data, listingId) => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail', listingId] });
    },
  });
}

export interface InlineEnrichEnqueueResult {
  listingId: string;
  queued: boolean;
  reason?: string;
}

export function useInlineEnrichListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: string | { listingId: string; force?: boolean }) => {
      const listingId = typeof args === 'string' ? args : args.listingId;
      const force = typeof args === 'string' ? undefined : args.force;
      return postJson<InlineEnrichEnqueueResult>('/inventory/inline-enrich', {
        listingId,
        force,
      });
    },
    onSuccess: (_data, args) => {
      const listingId = typeof args === 'string' ? args : args.listingId;
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail', listingId] });
      qc.invalidateQueries({ queryKey: ['inventory-enrichment-status', listingId] });
    },
  });
}

export function useRetryInventoryEnrichment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (listingId: string) =>
      postJson<InlineEnrichEnqueueResult>(
        `/inventory/listings/${listingId}/retry-enrichment`,
        {},
      ),
    onSuccess: (_data, listingId) => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail', listingId] });
      qc.invalidateQueries({ queryKey: ['inventory-enrichment-status', listingId] });
    },
  });
}

export function useInventoryBulkPartLookup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (listingIds: string[]) =>
      postJson<{
        results: Array<{
          listingId: string;
          success: boolean;
          lookup?: PartLookupResult;
          error?: string;
        }>;
      }>('/inventory/part-lookup/bulk', { listingIds }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail'] });
    },
  });
}

export function useSendToPipeline() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (listingIds: string[]) =>
      postJson<{ job: PipelineJob; warnings: InventoryRequeueWarning[] }>(
        '/inventory/send-to-pipeline',
        { listingIds },
      ).then((res) => ({
        job: normalizePipelineJob(res.job as Parameters<typeof normalizePipelineJob>[0]),
        warnings: res.warnings,
      })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['pipeline-jobs'] });
    },
  });
}

/** @deprecated Use useSendToPipeline */
export function useInventoryEnrich() {
  return useSendToPipeline();
}

export function useUpdateInventoryImages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      listingId: string;
      imageUrls: string[];
      uploadedAssetIds?: string[];
    }) =>
      fetchWithAuth<InventoryListingDetail>(
        `${API}/inventory/listings/${input.listingId}/images`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageUrls: input.imageUrls,
            uploadedAssetIds: input.uploadedAssetIds,
          }),
        },
      ),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail', vars.listingId] });
    },
  });
}

export function useReorderInventoryImages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { listingId: string; imageUrls: string[] }) =>
      fetchWithAuth<InventoryListingDetail>(
        `${API}/inventory/listings/${input.listingId}/images/reorder`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageUrls: input.imageUrls }),
        },
      ),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail', vars.listingId] });
    },
  });
}

export interface DonorVehicleInput {
  listingId: string;
  donorVin?: string;
  donorYear?: string;
  donorMake?: string;
  donorModel?: string;
}

export interface DonorVehicleResult {
  donorVin: string | null;
  donorYear: string | null;
  donorMake: string | null;
  donorModel: string | null;
}

/**
 * Saves the donor vehicle (VIN/Year/Make/Model) for a listing's catalog
 * product. The backend decodes the VIN (filling blank fields only, never
 * overwriting a value already present) and re-runs fitment discovery +
 * title optimization in the background — the response reflects the saved
 * values immediately, but the refreshed title/compatibility rows land a
 * few seconds later, so callers should re-fetch inventory-detail shortly
 * after (already handled by the query invalidation below plus normal
 * polling if the detail view has any).
 */
export function useUpdateDonorVehicle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DonorVehicleInput) =>
      fetchWithAuth<DonorVehicleResult>(
        `${API}/inventory/listings/${input.listingId}/donor-vehicle`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            donorVin: input.donorVin,
            donorYear: input.donorYear,
            donorMake: input.donorMake,
            donorModel: input.donorModel,
          }),
        },
      ),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['inventory-detail', vars.listingId] });
    },
  });
}

/* ─── Send to Catalog ─── */

export function useSendToCatalog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (listingIds: string[]) =>
      postJson<{
        results: Array<{
          listingId: string;
          sku: string;
          catalogProductId: string | null;
          success: boolean;
          error?: string;
        }>;
      }>('/inventory/send-to-catalog', { listingIds }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-listings'] });
      qc.invalidateQueries({ queryKey: ['catalog-products'] });
    },
  });
}
