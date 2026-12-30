import { fetchDownloadResponse, fetchWithAuth } from './authApi';

const API = '/api/photo-listings';

export type PhotoOutcome = 'review' | 'created' | 'existing' | 'dismissed';

export interface PhotoListingsSummary {
  jobs: Partial<Record<'queued' | 'claimed' | 'done' | 'failed', number>>;
  items: Partial<Record<PhotoOutcome, number>>;
  unqueued: number;
  /** Rows of sheets uploaded in the pipeline, by what happened to them. */
  sheet?: Partial<Record<'waiting' | 'queued' | 'done' | 'review', number>>;
  worker: { host: string; at: string; problem?: string | null; aiCallsToday?: number } | null;
}

export interface PhotoListingItem {
  id: string;
  sku: string | null;
  partNumber: string | null;
  brand: string | null;
  partName: string | null;
  title: string | null;
  outcome: PhotoOutcome;
  reasons: string[];
  catalogProductId: string | null;
  updatedAt: string;
  folderId: string;
  folderName: string;
  thumbnails: string[];
}

export interface PhotoListingPage {
  items: PhotoListingItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface FailedFolder {
  id: string;
  folderName: string;
  error: string | null;
  updatedAt: string;
}

export interface ResolveInput {
  action: 'create' | 'dismiss' | 'retry';
  sku?: string;
  partNumber?: string;
  brand?: string;
  partName?: string;
}

const post = <T>(path: string, body?: unknown) =>
  fetchWithAuth<T>(`${API}${path}`, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const getPhotoListingsSummary = () =>
  fetchWithAuth<PhotoListingsSummary>(`${API}/summary`);
export const getPhotoListings = (outcome: PhotoOutcome, page: number) =>
  fetchWithAuth<PhotoListingPage>(`${API}/items?outcome=${outcome}&page=${page}`);
export const getFailedFolders = () => fetchWithAuth<FailedFolder[]>(`${API}/failed`);
export const retryFailedFolders = () => post<{ queued: number }>('/failed/retry');
export const resolvePhotoListing = (id: string, input: ResolveInput) =>
  post<{ outcome: PhotoOutcome; reasons: string[] }>(`/items/${id}/resolve`, input);

/** What the sheet is made of: photos synced in one or two days, and the search on the page. */
export interface SheetFilter {
  q?: string;
  from: string;
  to: string;
}

export interface SheetProgress {
  folders: number;
  /** Folders still to be read or looked up on eBay. */
  waiting: number;
  failed: number;
  /** False when today's eBay searches are used up. */
  searching: boolean;
  minutes: number;
  /** Claude, in US dollars. */
  cost: number;
  problem: string | null;
}

const sheetQuery = (filter: SheetFilter) =>
  new URLSearchParams(
    Object.entries(filter).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );

export const getSheetProgress = (filter: SheetFilter) =>
  fetchWithAuth<SheetProgress>(`${API}/pipeline-sheet/progress?${sheetQuery(filter)}`);
/** Has the server read these folders before others. */
export const prepareSheet = (filter: SheetFilter) =>
  post<SheetProgress>('/pipeline-sheet/prepare', filter);

/** The pipeline upload sheet for the folders the Image Drive page is showing. */
export async function downloadPipelineSheet(filter: SheetFilter): Promise<void> {
  const query = sheetQuery(filter);
  const res = await fetchDownloadResponse(`${API}/pipeline-sheet?${query}`);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'image-drive-pipeline.xlsx';
  link.click();
  URL.revokeObjectURL(url);
}
