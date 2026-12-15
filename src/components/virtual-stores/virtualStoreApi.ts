import { fetchWithAuth } from '../../lib/authApi';

/** Personal virtual stores: /api/virtual-stores. Rules: docs/product/virtual-stores.md */

export type ClaimStatus = 'active' | 'released' | 'expired' | 'sold_out';
export type ListingStatus = 'pending' | 'live' | 'ended' | 'failed' | 'sold_out';

export type Availability = {
  catalogProductId: string;
  quantity: number;
  held: number;
  mine: number;
  available: number;
  /** Why this stock cannot be picked (offline-only source, inspection pending…), or null. */
  blocked: string | null;
  holders: Array<{ userId: string; name: string; qty: number }>;
};

export type PublishableStore = {
  storeId: string;
  storeName: string;
  ebayAccountId: string;
  marketplaceId: string;
};

export type ClaimListing = {
  id: string;
  storeId: string;
  storeName: string;
  ebayAccountId: string;
  marketplaceId: string;
  qtyListed: number;
  status: ListingStatus;
  lastError: string | null;
  listingUrl: string | null;
  updatedAt: string;
};

export type Claim = {
  id: string;
  userId: string;
  userName: string;
  catalogProductId: string;
  qtyClaimed: number;
  qtySold: number;
  status: ClaimStatus;
  expiresAt: string | null;
  releaseReason: string | null;
  createdAt: string;
  updatedAt: string;
  sku: string | null;
  title: string;
  price: string | null;
  catalogQuantity: number | null;
  imageUrl: string | null;
  listings: ClaimListing[];
};

export type ClaimTotals = { claims: number; held: number; listed: number; sold: number; value: string };
export type ClaimPage = { items: Claim[]; total: number; totals: ClaimTotals; pageSize: number };

export type TeamRow = {
  userId: string;
  userName: string;
  openItems: number;
  held: number;
  listed: number;
  sold: number;
  expiringSoon: number;
  heldValue: string;
};

export type Person = { id: string; name: string; email: string; storeAccessAll: boolean };
export type HistoryEvent = { id: string; action: string; detail: Record<string, unknown>; createdAt: string; actor: string | null };

export type PublishTarget = { storeId: string; qty: number; price?: number };

const API = '/api/virtual-stores';

function query(organizationId: string, extra: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams({ organizationId });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') params.set(k, String(v));
  return params.toString();
}

function send<T>(path: string, method: 'POST' | 'PATCH', body: Record<string, unknown>) {
  return fetchWithAuth<T>(`${API}/${path}`, { method, body: JSON.stringify(body) });
}

export const virtualStoreApi = {
  stores: (org: string, signal?: AbortSignal) =>
    fetchWithAuth<PublishableStore[]>(`${API}/stores?${query(org)}`, { signal }),
  availability: (org: string, ids: string[], signal?: AbortSignal) =>
    fetchWithAuth<{ items: Availability[] }>(`${API}/availability?${query(org, { ids: ids.join(',') })}`, { signal }),
  claims: (
    org: string,
    filters: { scope?: 'mine' | 'all'; userId?: string; storeId?: string; status?: string; q?: string; offset?: number },
    signal?: AbortSignal,
  ) => fetchWithAuth<ClaimPage>(`${API}/claims?${query(org, filters)}`, { signal }),
  team: (org: string, signal?: AbortSignal) => fetchWithAuth<TeamRow[]>(`${API}/team?${query(org)}`, { signal }),
  people: (org: string, signal?: AbortSignal) => fetchWithAuth<Person[]>(`${API}/people?${query(org)}`, { signal }),
  history: (org: string, id: string, signal?: AbortSignal) =>
    fetchWithAuth<HistoryEvent[]>(`${API}/claims/${id}/history?${query(org)}`, { signal }),
  claim: (org: string, items: Array<{ catalogProductId: string; qty: number }>) =>
    send<{ claimed: number; results: Array<{ catalogProductId: string; ok: boolean; error?: string; qtyClaimed?: number }> }>(
      'claims', 'POST', { organizationId: org, items },
    ),
  setQuantity: (org: string, id: string, qty: number) => send(`claims/${id}`, 'PATCH', { organizationId: org, qty }),
  release: (org: string, id: string, endListings: boolean) =>
    send(`claims/${id}/release`, 'POST', { organizationId: org, endListings }),
  reassign: (org: string, id: string, toUserId: string) =>
    send<{ storesWithoutAccess: string[] }>(`claims/${id}/reassign`, 'POST', { organizationId: org, toUserId }),
  publish: (org: string, id: string, targets: PublishTarget[]) =>
    send<{ jobId: string; listings: Array<{ id: string; status: string; error: string | null }> }>(
      `claims/${id}/publish`, 'POST', { organizationId: org, targets },
    ),
  endListing: (org: string, listingId: string) => send(`listings/${listingId}/end`, 'POST', { organizationId: org }),
};

export const LISTING_LABEL: Record<ListingStatus, string> = {
  pending: 'Publishing',
  live: 'Live',
  ended: 'Ended',
  failed: 'Failed',
  sold_out: 'Sold out',
};
export const LISTING_TONE: Record<ListingStatus, string> = {
  pending: 'amber',
  live: 'green',
  ended: 'slate',
  failed: 'red',
  sold_out: 'blue',
};
export const CLAIM_LABEL: Record<ClaimStatus, string> = {
  active: 'In store',
  released: 'Released',
  expired: 'Expired',
  sold_out: 'Sold out',
};
