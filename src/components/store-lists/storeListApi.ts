import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { fetchWithAuth } from '../../lib/authApi';

/** The parts each eBay store's team picked from PIM: /api/store-lists. Rules: docs/product/store-lists.md */

export type StoreListStage = 'picked' | 'needs_work' | 'ready' | 'publishing' | 'live' | 'failed' | 'ended' | 'sold_out';

export type StoreListStore = {
  storeId: string;
  storeName: string;
  marketplaceId: string;
  /** false when the store's eBay login has expired, so stock changes cannot reach it. */
  connected: boolean;
  canEdit: boolean;
  teams: Array<{ id: string; name: string; color: string }>;
  counts: Partial<Record<StoreListStage, number>>;
};

export type StoreListItem = {
  id: string;
  catalogProductId: string;
  source: 'picked' | 'existing';
  stage: StoreListStage;
  sku: string | null;
  title: string;
  mpn: string | null;
  basePrice: string | null;
  quantity: number;
  imageUrl: string | null;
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
  checkErrors: string[] | null;
  publishError: string | null;
  priceSendStatus: 'none' | 'queued' | 'failed';
  priceSendError: string | null;
  addedAt: string;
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

export const STAGES: StoreListStage[] = ['picked', 'needs_work', 'ready', 'publishing', 'live', 'failed', 'ended', 'sold_out'];
export const STAGE_LABEL: Record<StoreListStage, string> = {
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
    fetchWithAuth<{ stores: StoreListStore[] }>(`${API}/stores?${query(org)}`, { signal }).then((r) => r.stores),
  products: (org: string, ids: string[], signal?: AbortSignal) =>
    fetchWithAuth<{ items: ProductStoreLists[] }>(`${API}/products?${query(org, { ids: ids.join(',') })}`, { signal }),
  items: (org: string, storeId: string, filters: { stage?: string; q?: string; offset?: number }, signal?: AbortSignal) =>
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
