import { fetchWithAuth } from '../../../lib/authApi';
import type { SearchQuery } from '../../../types/search';
import { editBody, type EditField, type ReviewRow, type ReviewStatus } from './reviewModel';

export interface ReviewList {
  total: number;
  limit: number;
  rows: ReviewRow[];
}

export function reviewQueryString(query: SearchQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    // The list is loaded whole, so paging does not apply.
    if (key === 'limit' || key === 'offset') continue;
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  return params.toString();
}

export const loadReviewRows = (queryString: string, signal: AbortSignal) =>
  fetchWithAuth<ReviewList>(`/api/listings/review?${queryString}`, { signal });

export async function saveCell(id: string, version: number, field: EditField, value: string): Promise<number> {
  const res = await fetchWithAuth<{ listing: { version: number } }>(`/api/listings/${id}/product`, {
    method: 'PATCH',
    body: JSON.stringify({ version, ...editBody(field, value) }),
  });
  return res.listing.version;
}

export interface BulkResult {
  id: string;
  ok: boolean;
  version?: number;
  error?: string;
  conflict?: boolean;
}

export const saveCells = (edits: Array<{ id: string; version: number; field: EditField; value: string }>) =>
  fetchWithAuth<{ results: BulkResult[] }>('/api/listings/review-save', {
    method: 'POST',
    body: JSON.stringify({
      edits: edits.map(({ id, version, field, value }) => ({ id, version, ...editBody(field, value) })),
    }),
  });

export const saveMarks = (ids: string[], status: ReviewStatus | null) =>
  fetchWithAuth<{ updated: number }>('/api/listings/review-marks', {
    method: 'PUT',
    body: JSON.stringify({ ids, status }),
  });

/** The part as it is now, for showing what someone else changed. */
export async function loadCurrent(id: string): Promise<Partial<ReviewRow> & { version: number }> {
  const { listing } = await fetchWithAuth<{ listing: Record<string, string | number | null> }>(`/api/listings/${id}`);
  const text = (key: string) => (listing[key] == null ? null : String(listing[key]));
  return {
    version: Number(listing.version),
    title: text('title'),
    price: text('startPrice'),
    quantity: text('quantity'),
    conditionId: text('conditionId'),
    brand: text('cBrand'),
    mpn: text('cManufacturerPartNumber'),
    oem: text('cOeOemPartNumber'),
    partType: text('cType'),
    categoryId: text('categoryId'),
    location: text('location'),
  };
}
