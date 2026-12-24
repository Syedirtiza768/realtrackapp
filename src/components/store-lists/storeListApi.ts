import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { fetchWithAuth } from '../../lib/authApi';
import { sharedApi, type StoreMay } from './storeWorkspace';

/** The parts each eBay store's team picked from PIM: /api/store-lists. Rules: docs/product/store-lists.md */

export type StoreListStage = 'picked' | 'needs_work' | 'ready' | 'publishing' | 'live' | 'failed' | 'ended' | 'sold_out' | 'not_added';

export type StoreListStore = {
  storeId: string;
  storeName: string;
  marketplaceId: string;
  /** Only connected stores are listed; it can still expire while the page is open. */
  connected: boolean;
  canEdit: boolean;
  teams: Array<{ id: string; name: string; color: string }>;
  counts: Partial<Record<StoreListStage, number>>;
  /** All active listings on eBay, also those not in our catalogue; null while being counted. */
  onEbay: number | null;
  /** Orders waiting to be sent, as of the last order poll. */
  toSend?: number;
};

export type OverviewMetric = 'added' | 'improved' | 'priced' | 'published' | 'failed' | 'changed' | 'ended' | 'orders' | 'sold';
export type OverviewRow = {
  storeId: string;
  who: 'person' | 'others' | 'unknown';
  userId: string | null;
  name: string | null;
  email: string | null;
} & Partial<Record<OverviewMetric, number>>;

export type StoreListItem = {
  /** null when the part is not in this store's list ("Not live yet" view). */
  id: string | null;
  catalogProductId: string;
  source: 'picked' | 'existing' | null;
  stage: StoreListStage;
  sku: string | null;
  title: string;
  mpn: string | null;
  brand: string | null;
  category: string | null;
  basePrice: string | null;
  quantity: number;
  imageUrl: string | null;
  photoCount: number;
  /** This part's own design: a template id or 'none'; null follows the store. */
  photoTemplate: string | null;
  ebayItemId: string | null;
  livePrice: string | null;
  liveCurrency: string | null;
  /** PIM price in the store's currency; null without a price or an exchange rate. */
  pimPrice: number | null;
  /** What this store asks: its typed price, else its rule, else the PIM price. */
  storePrice: number | null;
  priceSource: 'typed' | 'rule' | 'pim';
  /** The PIM price changed after this store typed its own. */
  pimPriceMoved: boolean;
  /** This store's own title; null when it uses the PIM title. */
  ownTitle: string | null;
  /** Fields, other than the price, this store has its own value for. */
  ownFields: string[];
  checkErrors: string[] | null;
  publishError: string | null;
  priceSendStatus: 'none' | 'queued' | 'failed';
  priceSendError: string | null;
  addedAt: string | null;
  addedBy: string | null;
  otherStores: Array<{ storeName: string; live: boolean }>;
};

export type StoreListPage = {
  store: { storeId: string; storeName: string; marketplaceId: string };
  items: StoreListItem[];
  counts: Partial<Record<StoreListStage, number>>;
  total: number;
  pageSize: number;
};

export type ProductStoreLists = {
  catalogProductId: string;
  quantity: number;
  /** Why this part cannot be picked (offline-only stock, inspection pending…), or null. */
  blocked: string | null;
  stores: Array<{ storeId: string; storeName: string; live: boolean }>;
};

/** What to add: chosen products, chosen Catalog rows, or everything a PIM filter matches. */
export type StoreListPick =
  | { kind: 'products'; ids: string[] }
  | { kind: 'listings'; ids: string[] }
  | { kind: 'filter'; filter: Record<string, string>; total: number };

export type AddResult = {
  storeName: string;
  added: number;
  alreadyInList: number;
  /** Skipped because the store already lists a part with this part number. */
  samePartCount: number;
  samePart: Array<{ sku: string | null; sameAs: string | null }>;
  blockedCount: number;
  blocked: Array<{ sku: string | null; reason: string }>;
  notFound: number;
};

export type PriceRounding = 'none' | '0.99' | '0.95' | 'whole';
export type PriceRule = { percent: number; amount: number; rounding: PriceRounding; minimum: number | null };
export type PriceAction = 'set' | 'percent' | 'amount' | 'reset';
export type SetPricesResult = {
  changed: number;
  withoutPimPrice: number;
  needsConfirmation: boolean;
  lowCount: number;
  low: Array<{ sku: string | null; pimPrice: number; price: number }>;
};
export type PublishResult = {
  ready?: number;
  queued?: number;
  held: Array<{ catalogProductId: string; sku: string | null; reasons: string[] }>;
  alreadyLive: number;
  publishing: number;
  soldOut: number;
};

export type ExportRow = {
  sku: string;
  version: string;
  live: boolean;
  brand: string | null;
  mpn: string | null;
  oemPartNumber: string | null;
  partType: string | null;
  placement: string | null;
  condition: string | null;
  categoryName: string | null;
  quantity: number;
  photos: string[];
  pimPrice: number | null;
  /** These are what the store would publish now. */
  title: string;
  description: string;
  specifics: string;
  category: string;
  conditionNote: string;
  price: number | null;
  vehicles: ImportVehicle[];
  requiredSpecifics: string[];
  recommendedSpecifics: string[];
};
export type ImportVehicle = { year: string; make: string; model: string; trim?: string; engine?: string; notes?: string };
/** One filled-in part. Missing fields mean "no change". */
export type ImportRow = {
  row: number;
  sku: string;
  version?: string;
  title?: string;
  description?: string;
  specifics?: string;
  category?: string;
  conditionNote?: string;
  price?: string;
  vehicles?: ImportVehicle[];
  clearVehicles?: boolean;
};
export type ImportStatus = 'ok' | 'conflict' | 'refused' | 'unchanged';
export type ImportSummary = {
  id: string;
  fileName: string;
  status: 'preview' | 'applied' | 'undone';
  createdAt: string;
  createdBy: string | null;
  appliedAt: string | null;
  undoneAt: string | null;
  counts: Record<ImportStatus | 'total' | 'lowPrice' | 'lowConflict' | 'applied' | 'skipped' | 'undone' | 'kept', number>;
};
export type ImportCheckedRow = {
  id: string;
  row: number;
  sku: string;
  title: string | null;
  status: ImportStatus;
  lowPrice: boolean;
  messages: string[];
  /** `after` is null when the part goes back to the PIM value. */
  changes: Record<string, { before: string; after: string | null }>;
  outcome: 'applied' | 'skipped' | 'undone' | 'kept' | null;
};

export type DesignBlockType = 'header' | 'title' | 'photos' | 'description' | 'condition' | 'specifics' | 'vehicles' | 'shipping' | 'returns' | 'text' | 'html';
export type DesignBlock = {
  type: DesignBlockType;
  heading?: string;
  text?: string;
  imageUrl?: string;
  imageStyle?: 'logo' | 'banner';
  count?: number;
};
export type DesignDraft = { name: string; look: { accent: string; font: string }; blocks: DesignBlock[]; categoryIds: string[] };
export type StoreDesign = DesignDraft & { id: string; isDefault: boolean; version: number; updatedAt: string };
export type DesignSetup = { designs: StoreDesign[]; starters: Array<Omit<DesignDraft, 'categoryIds'>> };

export const FIELD_LABEL: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  specifics: 'Item specifics',
  category: 'Category',
  conditionNote: 'Condition note',
  price: 'Price',
  vehicles: 'Vehicles',
};

/** Everything the store has on eBay, whether or not the part is in our catalogue. */
export type LiveListing = {
  id: string;
  itemId: string;
  sku: string | null;
  title: string;
  brand: string | null;
  price: string | null;
  currency: string;
  quantity: number;
  sold: number | null;
  imageUrl: string | null;
  catalogImage: string | null;
  photoCount: number;
  category: string | null;
  listedAt: string | null;
  status: string;
  syncedAt: string | null;
  catalogProductId: string | null;
  lastChange: { action: LiveAction; status: LiveChangeStatus; result: string | null } | null;
};
export type LivePage = {
  items: LiveListing[];
  total: number;
  pageSize: number;
  /** When the whole store was last read from eBay. */
  syncedAt: string | null;
  /** Changes still being carried out. */
  changing: number;
};
export type LiveAction = 'edit' | 'price' | 'quantity' | 'policies' | 'photos' | 'restore_photos' | 'refresh' | 'end' | 'relist';
export type LiveChangeStatus = 'queued' | 'running' | 'done' | 'failed';
export type LiveDetails = {
  itemId: string;
  currency: string;
  active: boolean;
  sku: string | null;
  title: string | null;
  description: string | null;
  price: number | null;
  quantity: number;
  sold: number;
  categoryId: string | null;
  imageUrls: string[];
  itemSpecifics: Record<string, string[]>;
  shippingPolicyId: string | null;
  returnPolicyId: string | null;
  paymentPolicyId: string | null;
  fitmentCount: number;
  hasEarlierPhotos: boolean;
  catalogProductId: string | null;
};
export type LiveFields = Partial<{
  title: string;
  description: string;
  price: number;
  quantity: number;
  categoryId: string;
  imageUrls: string[];
  itemSpecifics: Record<string, string[]>;
  shippingPolicyId: string;
  returnPolicyId: string;
  paymentPolicyId: string;
}>;
export type LiveChangeRequest = {
  itemIds: string[];
  action: LiveAction;
  fields?: LiveFields;
  mode?: 'set' | 'percent' | 'amount';
  value?: number;
  template?: string;
  confirmLow?: boolean;
};
export type LiveChange = {
  id: string;
  batchId: string;
  itemId: string;
  sku: string | null;
  title: string | null;
  action: LiveAction;
  status: LiveChangeStatus;
  result: string | null;
  createdAt: string;
  by: string | null;
};
export type LiveChanges = { items: LiveChange[]; open: number; done: number; failed: number };
export type Policy = { id: string; name: string; isDefault: boolean };
export type Policies = { shipping: Policy[]; return: Policy[]; payment: Policy[] };

export type PhotoArea = { x: number; y: number; w: number; h: number };
export type PhotoTemplate = {
  id: string;
  name: string;
  imageUrl: string;
  width: number;
  height: number;
  area: PhotoArea;
  /** under: the photo shows through the design's clear window. over: it is placed on top. */
  layer: 'under' | 'over';
  fit: 'contain' | 'cover';
  positions: number[];
};
export type PhotoTemplateDraft = Omit<PhotoTemplate, 'id' | 'width' | 'height'>;
export type ClosingImage = { url: string; name: string };
export type PhotoSetup = {
  templates: PhotoTemplate[];
  defaultTemplateId: string | null;
  closingImages: ClosingImage[];
  partsWithOwnChoice: Record<string, number>;
};
export type UploadedSample = { url: string; width: number; height: number; area: PhotoArea; layer: 'under' | 'over'; found: boolean };
export type PhotoPreview = {
  sku: string | null;
  title: string;
  pictures: Array<{ position: number; kind: 'photo' | 'designed' | 'closing'; image: string | null }>;
  warnings: string[];
};
export type Facet = { value: string; n: number };
export type Facets = { brand: Facet[]; category: Facet[]; partType: Facet[]; make: Facet[] };

export const LIVE_ACTION_LABEL: Record<LiveAction, string> = {
  edit: 'Edit',
  price: 'Price',
  quantity: 'Quantity',
  policies: 'Policies',
  photos: 'Photo template',
  restore_photos: 'Undo photo template',
  refresh: 'Read from eBay',
  end: 'End listing',
  relist: 'Relist',
};
/** The API changes at most this many live listings per request. */
export const MAX_LIVE_CHANGES = 200;

/** Stages of a list; `not_added` exists only in the "Not live yet" view. */
export const STAGES: StoreListStage[] = ['not_added', 'picked', 'needs_work', 'ready', 'publishing', 'live', 'failed', 'ended', 'sold_out'];
export const STAGE_LABEL: Record<StoreListStage, string> = {
  not_added: 'Not added',
  picked: 'Picked',
  needs_work: 'Needs work',
  ready: 'Ready',
  publishing: 'Publishing',
  failed: 'Failed',
  live: 'Live',
  ended: 'Ended',
  sold_out: 'Sold out',
};
export const STAGE_TONE: Record<StoreListStage, string> = {
  not_added: 'slate',
  picked: 'blue',
  needs_work: 'amber',
  ready: 'violet',
  publishing: 'blue',
  failed: 'red',
  live: 'green',
  ended: 'slate',
  sold_out: 'amber',
};

const MARKETPLACES: Record<string, { label: string; site: string; currency: string }> = {
  EBAY_AU: { label: 'Australia', site: 'www.ebay.com.au', currency: 'AUD' },
  EBAY_GB: { label: 'United Kingdom', site: 'www.ebay.co.uk', currency: 'GBP' },
  EBAY_DE: { label: 'Germany', site: 'www.ebay.de', currency: 'EUR' },
};
export const marketplace = (id: string) =>
  MARKETPLACES[id] ?? { label: 'United States', site: 'www.ebay.com', currency: 'USD' };

const API = '/api/store-lists';
/** The API takes at most this many ids per call. */
const CHUNK = 1000;

function query(organizationId: string, extra: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams({ organizationId });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') params.set(k, String(v));
  return params.toString();
}

const post = <T>(path: string, body: Record<string, unknown>, method: 'POST' | 'PUT' = 'POST') =>
  fetchWithAuth<T>(`${API}/${path}`, { method, body: JSON.stringify(body) });
/** For the routes every workspace has: live listings and their changes. */
const send = <T>(path: string, body: Record<string, unknown>) =>
  fetchWithAuth<T>(`${sharedApi()}/${path}`, { method: 'POST', body: JSON.stringify(body) });

async function add(org: string, storeId: string, pick: StoreListPick): Promise<AddResult> {
  const send = (body: Record<string, unknown>) => post<AddResult>(`${storeId}/items`, { organizationId: org, ...body });
  if (pick.kind === 'filter') {
    const { minPrice, maxPrice, ...text } = Object.fromEntries(Object.entries(pick.filter).filter(([, v]) => v));
    return send({
      filter: {
        organizationId: org,
        ...text,
        ...(minPrice ? { minPrice: Number(minPrice) } : {}),
        ...(maxPrice ? { maxPrice: Number(maxPrice) } : {}),
      },
    });
  }
  const key = pick.kind === 'products' ? 'catalogProductIds' : 'listingIds';
  let sum: AddResult | null = null;
  for (let i = 0; i < pick.ids.length; i += CHUNK) {
    const part = await send({ [key]: pick.ids.slice(i, i + CHUNK) });
    sum = sum
      ? {
          ...part,
          added: sum.added + part.added,
          alreadyInList: sum.alreadyInList + part.alreadyInList,
          samePartCount: sum.samePartCount + part.samePartCount,
          samePart: [...sum.samePart, ...part.samePart].slice(0, 20),
          blockedCount: sum.blockedCount + part.blockedCount,
          blocked: [...sum.blocked, ...part.blocked].slice(0, 20),
          notFound: sum.notFound + part.notFound,
        }
      : part;
  }
  return sum!;
}

export const storeListApi = {
  stores: (org: string, signal?: AbortSignal) =>
    fetchWithAuth<{ stores: StoreListStore[] }>(`${sharedApi()}/stores?${query(org)}`, { signal }).then((r) => r.stores),
  /** Connected stores, plus the names of those whose eBay login has expired. */
  storesWithExpired: (org: string, signal?: AbortSignal) =>
    fetchWithAuth<{ stores: StoreListStore[]; disconnected: Array<{ storeId: string; storeName: string }>; may?: StoreMay }>(`${sharedApi()}/stores?${query(org)}`, { signal }),
  overview: (org: string, days: number, signal?: AbortSignal) =>
    fetchWithAuth<{ days: number; seesEveryone: boolean; rows: OverviewRow[] }>(`${API}/overview?${query(org, { days })}`, { signal }),
  facets: (org: string, storeId: string, view: 'list' | 'not_live', signal?: AbortSignal) =>
    fetchWithAuth<Facets>(`${API}/${storeId}/facets?${query(org, { view })}`, { signal }),
  live: (org: string, storeId: string, filters: Record<string, string | number | undefined>, signal?: AbortSignal) =>
    fetchWithAuth<LivePage>(`${sharedApi()}/${storeId}/live?${query(org, filters)}`, { signal }),
  liveDetails: (org: string, storeId: string, itemId: string, signal?: AbortSignal) =>
    fetchWithAuth<LiveDetails>(`${sharedApi()}/${storeId}/live/${itemId}?${query(org)}`, { signal }),
  changeLive: (org: string, storeId: string, change: LiveChangeRequest) =>
    send<{ batchId: string; queued: number; skipped: number }>(`${storeId}/live/changes`, { organizationId: org, ...change }),
  liveChanges: (org: string, storeId: string, batchId?: string, signal?: AbortSignal) =>
    fetchWithAuth<LiveChanges>(`${sharedApi()}/${storeId}/live/changes?${query(org, { batchId })}`, { signal }),
  refreshLive: (org: string, storeId: string) =>
    send<{ started: boolean; calls: number }>(`${storeId}/live/refresh`, { organizationId: org }),
  policies: (org: string, storeId: string, signal?: AbortSignal) =>
    fetchWithAuth<Policies>(`${sharedApi()}/${storeId}/policies?${query(org)}`, { signal }),
  photoSetup: (org: string, storeId: string, signal?: AbortSignal) =>
    fetchWithAuth<PhotoSetup>(`${API}/${storeId}/photo-templates?${query(org)}`, { signal }),
  uploadSample: (org: string, storeId: string, file: File, kind: 'template' | 'closing') => {
    const body = new FormData();
    body.append('file', file);
    return fetchWithAuth<UploadedSample>(`${API}/${storeId}/photo-templates/upload?${query(org, { kind })}`, { method: 'POST', body });
  },
  saveTemplate: (org: string, storeId: string, t: PhotoTemplateDraft, id?: string) =>
    post<PhotoTemplate>(`${storeId}/photo-templates${id ? `/${id}` : ''}`, { organizationId: org, ...t }, id ? 'PUT' : 'POST'),
  removeTemplate: (org: string, storeId: string, id: string) =>
    fetchWithAuth<{ removed: boolean }>(`${API}/${storeId}/photo-templates/${id}?${query(org)}`, { method: 'DELETE' }),
  savePhotoSettings: (org: string, storeId: string, settings: { defaultTemplateId: string | null; closingImages: ClosingImage[] }) =>
    post<PhotoSetup>(`${storeId}/photo-templates/settings`, { organizationId: org, ...settings }, 'PUT'),
  previewPhotos: (org: string, storeId: string, catalogProductId: string, template: string) =>
    post<PhotoPreview>(`${storeId}/photo-templates/preview`, { organizationId: org, catalogProductId, template }),
  chooseTemplate: (org: string, storeId: string, catalogProductIds: string[], template: string) =>
    post<{ changed: number }>(`${storeId}/items/photo-template`, { organizationId: org, catalogProductIds, template }, 'PUT'),
  designs: (org: string, storeId: string, signal?: AbortSignal) =>
    fetchWithAuth<DesignSetup>(`${API}/${storeId}/designs?${query(org)}`, { signal }),
  saveDesign: (org: string, storeId: string, d: DesignDraft, id?: string) =>
    post<StoreDesign>(`${storeId}/designs${id ? `/${id}` : ''}`, { organizationId: org, ...d }, id ? 'PUT' : 'POST'),
  defaultDesign: (org: string, storeId: string, id: string | null) =>
    post<DesignSetup>(`${storeId}/designs/default`, { organizationId: org, id }, 'PUT'),
  removeDesign: (org: string, storeId: string, id: string) =>
    fetchWithAuth<{ removed: boolean }>(`${API}/${storeId}/designs/${id}?${query(org)}`, { method: 'DELETE' }),
  copyDesign: (org: string, storeId: string, id: string, targetStoreId: string) =>
    post<{ storeName: string; withoutPictures: boolean }>(`${storeId}/designs/${id}/copy`, { organizationId: org, targetStoreId }),
  previewDesign: (org: string, storeId: string, d: Pick<DesignDraft, 'look' | 'blocks'> & { search?: string }) =>
    post<{ sku: string; title: string; html: string }>(`${storeId}/designs/preview`, { organizationId: org, ...d }),
  uploadDesignImage: (org: string, storeId: string, file: File) => {
    const body = new FormData();
    body.append('file', file);
    return fetchWithAuth<{ url: string }>(`${API}/${storeId}/designs/upload?${query(org)}`, { method: 'POST', body });
  },
  products: (org: string, ids: string[], signal?: AbortSignal) =>
    fetchWithAuth<{ items: ProductStoreLists[] }>(`${API}/products?${query(org, { ids: ids.join(',') })}`, { signal }),
  items: (org: string, storeId: string, filters: Record<string, string | number | undefined>, signal?: AbortSignal) =>
    fetchWithAuth<StoreListPage>(`${API}/${storeId}/items?${query(org, filters)}`, { signal }),
  add,
  remove: (org: string, storeId: string, catalogProductIds: string[]) =>
    post<{ removed: number; stillLive: number }>(`${storeId}/items/remove`, { organizationId: org, catalogProductIds }),
  rule: (org: string, storeId: string, signal?: AbortSignal) =>
    fetchWithAuth<{ rule: PriceRule | null }>(`${API}/${storeId}/price-rule?${query(org)}`, { signal }),
  setRule: (org: string, storeId: string, rule: PriceRule | null): Promise<{ rule: PriceRule | null }> =>
    rule
      ? post<{ rule: PriceRule }>(`${storeId}/price-rule`, { organizationId: org, ...rule, minimum: rule.minimum ?? undefined }, 'PUT')
      : fetchWithAuth<{ rule: null }>(`${API}/${storeId}/price-rule?${query(org)}`, { method: 'DELETE' }),
  setPrices: (org: string, storeId: string, catalogProductIds: string[], action: PriceAction, value?: number, confirmLow?: boolean) =>
    post<SetPricesResult>(`${storeId}/prices`, { organizationId: org, catalogProductIds, action, value, confirmLow }),
  sendPrices: (org: string, storeId: string, items: Array<{ catalogProductId: string; price: number }>) =>
    post<{ queued: number; skipped: number }>(`${storeId}/prices/send`, { organizationId: org, items }),
  check: (org: string, storeId: string, catalogProductIds: string[]) =>
    post<PublishResult>(`${storeId}/check`, { organizationId: org, catalogProductIds }),
  publish: (org: string, storeId: string, catalogProductIds: string[]) =>
    post<PublishResult>(`${storeId}/publish`, { organizationId: org, catalogProductIds }),
  /** Chosen parts (at most 200), or 200 parts from `offset` of what the filters match. */
  exportParts: (org: string, storeId: string, what: { catalogProductIds: string[] } | { filter: Record<string, string>; offset: number }) =>
    post<{ total: number; pageSize: number; specificsWaiting?: number; rows: ExportRow[] }>(`${storeId}/export`, { organizationId: org, ...('filter' in what ? { ...what.filter, offset: what.offset } : what) }),
  imports: (org: string, storeId: string, signal?: AbortSignal) =>
    fetchWithAuth<{ imports: ImportSummary[] }>(`${API}/${storeId}/imports?${query(org)}`, { signal }),
  previewImport: (org: string, storeId: string, body: { importId?: string; fileName: string; rows: ImportRow[] }) =>
    post<ImportSummary>(`${storeId}/imports`, { organizationId: org, ...body }),
  importRows: (org: string, storeId: string, importId: string, filters: { status?: ImportStatus; offset?: number }, signal?: AbortSignal) =>
    fetchWithAuth<{ import: ImportSummary; rows: ImportCheckedRow[]; total: number; pageSize: number }>(
      `${API}/${storeId}/imports/${importId}?${query(org, filters)}`, { signal }),
  applyImport: (org: string, storeId: string, importId: string, body: { includeConflicts: boolean; confirmLow: boolean; leaveOut: string[] }) =>
    post<ImportSummary>(`${storeId}/imports/${importId}/apply`, { organizationId: org, ...body }),
  undoImport: (org: string, storeId: string, importId: string) =>
    post<ImportSummary>(`${storeId}/imports/${importId}/undo`, { organizationId: org }),
  sync: (org: string, storeId: string) => post<{ started: boolean }>(`${storeId}/sync`, { organizationId: org }),
};

/**
 * The workspace that holds the auto parts catalogue: the active one when it
 * has catalogue records, otherwise the first of the user's workspaces that
 * does. `undefined` while loading, `null` when there is none.
 */
export function useAutoPartsWorkspace(): string | null | undefined {
  const { activeOrganizationId, organizations } = useAuth();
  const [withRecords, setWithRecords] = useState<string[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchWithAuth<{ organizationIds: string[] }>('/api/pim-operations/workspaces', { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) setWithRecords(r.organizationIds); })
      .catch(() => { if (!controller.signal.aborted) setWithRecords([]); });
    return () => controller.abort();
  }, []);
  if (withRecords === null) return undefined;
  if (activeOrganizationId && withRecords.includes(activeOrganizationId)) return activeOrganizationId;
  return organizations.find((o) => withRecords.includes(o.organizationId))?.organizationId
    ?? activeOrganizationId ?? organizations[0]?.organizationId ?? null;
}
