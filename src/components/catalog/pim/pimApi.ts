import { fetchWithAuth } from '../../../lib/authApi';

export const SOURCES = {
  blackline: 'Blackline · Owned used',
  owned_new: 'AK · Owned new',
  donor_600: '600-car inventory',
  new_vendor: 'New vendor',
  used_vendor: 'Used vendor',
};
export const PRODUCTION = { studio: 'Studio Listing', catalog: 'Catalog Listing' };
export const PART_CLASSES = { engine: 'Engines', bumper: 'Bumpers', other: 'Other parts' };
export const REVIEW = { pending: 'Pending inspection', submitted: 'Awaiting owner review', approved: 'Approved' };
export const ENGINE_CONDITIONS = { 'ENG OK': 'ENG OK · Usable', 'ENG WD': 'ENG WD · Water damage', 'ENG PO': 'ENG PO · Parts only' };
export type StockSource = keyof typeof SOURCES;

export type PimMetadata = {
  pimStockSource: StockSource | null;
  pimProductionType: keyof typeof PRODUCTION | null;
  pimProducedOn: string | null;
  pimStockedOn: string | null;
  pimPartClass: keyof typeof PART_CLASSES | null;
  pimEngineCondition: keyof typeof ENGINE_CONDITIONS | null;
  pimBinReference: string | null;
};

export type PimProduct = PimMetadata & {
  id: string;
  sku: string | null;
  title: string;
  mpn: string | null;
  partType: string | null;
  sourceFile: string | null;
  price: number | string | null;
  pimReviewState: keyof typeof REVIEW;
  pimReviewEvidence: { note?: string; submittedAt?: string; approvedAt?: string; submittedBy?: string };
};

export type ProductionCount = {
  day: string;
  source: StockSource | null;
  production: keyof typeof PRODUCTION;
  count: number;
};

export type PimVehicle = { make: string; model: string; year: string };
export type PimInquiry = { eventId: string; partNumber: string; vehicle: PimVehicle | null; createdAt: string };
export type LookupResult = {
  vehicle: PimVehicle | null;
  truncated: boolean;
  matches: Array<{
    id: string;
    sku: string | null;
    title: string;
    pimStockSource: StockSource;
    vendorReportedQuantity: number | null;
    bins: Array<{ itemId: string; warehouse: string; bin: string | null; available: number }>;
    /** Where the part sits (item locations: SellerPundit / SalvageOS import or set in Omni Core). */
    locations?: Array<{ sku: string; parentSku: string | null; warehouse: string; warehouseName: string; bin: string | null; batchNo: string | null; sourceQuantity: number | null }>;
  }>;
};

export function pimRead<T>(path: string, organizationId: string, filters: Record<string, string> = {}, signal?: AbortSignal) {
  const params = new URLSearchParams({ organizationId });
  for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
  return fetchWithAuth<T>(`/api/pim-operations/${path}?${params}`, { signal });
}

export function pimWrite<T>(path: string, organizationId: string, method: 'PATCH' | 'POST', body: unknown) {
  return fetchWithAuth<T>(`/api/pim-operations/${path}?${new URLSearchParams({ organizationId })}`, {
    method, body: JSON.stringify(body),
  });
}
