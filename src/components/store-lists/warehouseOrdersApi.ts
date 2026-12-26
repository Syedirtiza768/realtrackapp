import { fetchWithAuth } from '../../lib/authApi';
import { deskApi, type StoreMay } from './storeWorkspace';

/** New Fashion orders on the warehouses' Google Sheets, tracking back to eBay. Rules: docs/product/warehouse-orders.md */

export type LineStatus = 'choose' | 'test' | 'queued' | 'writing' | 'on_sheet' | 'problem' | 'to_confirm' | 'stop' | 'sent' | 'closed';
export type SheetMode = 'off' | 'test' | 'on';
export type WarehouseLine = {
  id: string; storeId: string; storeName: string; orderId: string; orderNumber: string; warehouseId: string | null; status: LineStatus;
  sku: string | null; title: string; quantity: number; itemId: string | null; box: string | null; sheetRow: number | null; linesInOrder: number;
  trackingNumber: string | null; carrier: string | null; reason: string | null; channelStatus: string | null;
  addedBy: 'omni' | 'hand' | null; addedAt: string | null; toldAt: string | null; sentAt: string | null; sentBy: string | null;
  orderedAt: string | null; shipBy: string | null; updatedAt: string;
  /** What Omni would write, while the warehouse does not have the order. */
  preview: { label?: string; order?: string; item?: string; sku?: string; box?: string; address?: string } | null;
};
export type OrderSheet = {
  warehouseId: string; code: string; name: string; mode: SheetMode; spreadsheetId: string; title: string | null; tab: string;
  autoTracking: boolean; startedAt: string | null; readAt: string | null; error: string | null; updatedByName: string | null;
};
export type WarehouseOrders = {
  lines: WarehouseLine[]; sheets: OrderSheet[]; warehouses: Array<{ id: string; code: string; name: string }>;
  /** Stores the person may send orders of. */
  canEdit: string[]; maySetUp: boolean; shareWith: string | null; may: StoreMay;
};
export type CheckedSheet = { id: string; title: string; canEdit: boolean; tabs: Array<{ title: string; missing: string[] | null }> };

const path = (rest = '') => `${deskApi()}/warehouse-orders${rest}`;
const post = <T>(rest: string, org: string, body: object) =>
  fetchWithAuth<T>(path(rest), { method: 'POST', body: JSON.stringify({ organizationId: org, ...body }) });

export const warehouseOrdersApi = {
  page: (org: string, signal?: AbortSignal) => fetchWithAuth<WarehouseOrders>(`${path()}?${new URLSearchParams({ organizationId: org })}`, { signal }),
  check: (org: string, link: string) => post<CheckedSheet>('/sheets/check', org, { link }),
  save: (org: string, sheet: { warehouseId: string; link: string; tab: string; mode: SheetMode; autoTracking: boolean }) => post<{ mode: SheetMode }>('/sheets', org, sheet),
  /** Without a warehouse: a person takes care of it outside the sheets. */
  choose: (org: string, lineId: string, warehouseId?: string) => post<{ status: LineStatus }>(`/lines/${lineId}/warehouse`, org, warehouseId ? { warehouseId } : {}),
  told: (org: string, lineIds: string[]) => post<{ told: number }>('/told', org, { lineIds }),
  confirm: (org: string, parcel: { lineIds: string[]; carrier: string; trackingNumber: string }) => post<{ result: string }>('/tracking', org, parcel),
};

/** Lines of one order that carry the same tracking number: one parcel. */
export function parcels(lines: WarehouseLine[]): WarehouseLine[][] {
  const by = new Map<string, WarehouseLine[]>();
  for (const l of lines) {
    const key = `${l.orderId}:${l.trackingNumber}`;
    by.set(key, [...(by.get(key) ?? []), l]);
  }
  return [...by.values()];
}

/**
 * A message for the warehouse to paste into its chat: order numbers, SKUs and
 * boxes only. Names and addresses stay on the sheet.
 */
export function warehouseText(sheet: Pick<OrderSheet, 'spreadsheetId' | 'tab'>, fresh: WarehouseLine[], stop: WarehouseLine[]): string {
  const row = (l: WarehouseLine) => [l.orderNumber, l.sku, l.box?.replace(/^BOX-/, 'Box '), l.quantity > 1 ? `${l.quantity} PIECES` : '', l.sheetRow ? `row ${l.sheetRow}` : ''].filter(Boolean).join(', ');
  return [
    ...(fresh.length ? [`${fresh.length} new item${fresh.length === 1 ? '' : 's'} to send, on the sheet "${sheet.tab}":`, ...fresh.map((l) => `- ${row(l)}`), ''] : []),
    ...(stop.length ? ['Please do NOT send:', ...stop.map((l) => `- ${row(l)}`), ''] : []),
    `https://docs.google.com/spreadsheets/d/${sheet.spreadsheetId}`,
  ].join('\n');
}
