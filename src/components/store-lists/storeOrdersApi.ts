import { fetchWithAuth } from '../../lib/authApi';
import { sharedApi } from './storeWorkspace';

/** Orders and returns of one store: /api/store-lists/:storeId/orders and /returns. Rules: docs/product/store-workspace.md */

export type OrderView = 'to_ship' | 'cancel_requested' | 'unpaid' | 'shipped' | 'closed' | 'all';
export const ORDER_VIEWS: Array<[OrderView, string]> = [
  ['to_ship', 'To send'],
  ['cancel_requested', 'Cancellation asked'],
  ['unpaid', 'Not paid'],
  ['shipped', 'Sent'],
  ['closed', 'Cancelled or refunded'],
  ['all', 'All'],
];

export type Address = Record<'name' | 'address1' | 'address2' | 'city' | 'state' | 'zip' | 'country', string | null>;
export type OrderLine = {
  lineItemId: string | null;
  itemId: string | null;
  sku: string | null;
  title: string;
  quantity: number;
  price: number;
  imageUrl: string | null;
};
export type StoreOrder = {
  id: string;
  /** eBay's order number. */
  orderId: string;
  status: string | null;
  buyer: string | null;
  total: string;
  currency: string;
  orderedAt: string;
  shipBy: string | null;
  trackingNumber: string | null;
  carrier: string | null;
  address: Address;
  lines: OrderLine[];
};
export type OrdersPage = {
  items: StoreOrder[];
  counts: Record<OrderView | 'late', number>;
  total: number;
  pageSize: number;
  checkError: string | null;
};
export type LogEntry = { id: string; action: string; status: 'running' | 'done' | 'failed' | 'unknown'; result: string | null; createdAt: string; by: string | null };
export type StoreOrderDetails = StoreOrder & {
  log: LogEntry[];
  /** null when eBay could not be read. */
  live: null | {
    note: string | null;
    paidAt: string | null;
    currency: string;
    total: number;
    delivery: number;
    fee: number | null;
    earnings: number | null;
    refunded: number;
    refundable: number;
    unsentLines: string[];
    parcels: Array<{ id: string; carrier: string | null; trackingNumber: string | null; shippedAt: string | null; lineItemIds: string[] }>;
    cancelRequest: { id: string; reason: string | null; requestedAt: string | null } | null;
  };
};
export type Shipment = { carrier?: string; trackingNumber?: string; shippedDate?: string };

export type ReturnKind = 'return' | 'cancellation' | 'not_received' | 'case';
export type ReturnAction = 'approve' | 'decline' | 'partial_refund' | 'refund' | 'received' | 'message' | 'tracking';
type Amount = { value: number; currency: string };
export type StoreReturn = {
  kind: ReturnKind;
  id: string;
  orderId: string | null;
  itemId: string | null;
  title: string | null;
  sku: string | null;
  imageUrl: string | null;
  buyer: string | null;
  reason: string | null;
  comment: string | null;
  state: string | null;
  amount: Amount | null;
  createdAt: string | null;
  respondBy: string | null;
  open: boolean;
  needsReply: boolean;
};
export type ReturnsPage = {
  items: StoreReturn[];
  counts: { needsReply: number; open: number; all: number };
  problems: string[];
  readAt: string;
  daysBack: number;
};
export type RefundPart = { type: string; amount: number; currency: string; editable: boolean };
export type StoreReturnDetails = StoreReturn & {
  tracking: { carrier: string | null; number: string | null; state: string | null } | null;
  refund: RefundPart[];
  photoCount: number;
  actions: ReturnAction[];
  history: Array<{ at: string | null; by: string | null; what: string | null; note: string | null }>;
  log: LogEntry[];
};
export type ReturnAnswer = Shipment & {
  action: ReturnAction;
  message?: string;
  amount?: number;
  parts?: Array<{ type: string; amount: number }>;
};

const ORDER_STATUS: Record<string, [string, string]> = {
  awaiting_shipment: ['To send', 'amber'],
  partly_shipped: ['Partly sent', 'amber'],
  partly_refunded: ['Partly refunded, to send', 'amber'],
  cancel_requested: ['Cancellation asked', 'red'],
  awaiting_payment: ['Waiting for payment', 'slate'],
  payment_failed: ['Payment failed', 'red'],
  shipped: ['Sent', 'green'],
  cancelled: ['Cancelled', 'slate'],
  refunded: ['Refunded', 'slate'],
};
export const orderStatus = (s: string | null): [string, string] => ORDER_STATUS[s ?? ''] ?? ['Older order', 'slate'];

const PLAIN: Record<string, string> = {
  APPROVAL_PENDING: 'Waiting for us',
  WAITING_SELLER_RESPONSE: 'Waiting for us',
  WAITING_BUYER_RESPONSE: 'Waiting for the buyer',
  WAITING_CS: 'Waiting for eBay',
  CS_CLOSED: 'Closed by eBay',
  CLOSED_WITH_ESCALATION: 'Became a case',
  ITEM_READY_TO_SHIP: 'Buyer can send it back',
  ITEM_SHIPPED: 'On its way back',
  ITEM_DELIVERED: 'Came back',
  CANCEL_CLOSED_WITH_REFUND: 'Cancelled and refunded',
  CANCEL_CLOSED_FOR_COMMITMENT: 'Cancelled, was not paid',
  CANCEL_SUCCESS_NO_REFUND: 'Cancelled without refund',
  CANCEL_CLOSED_NO_REFUND: 'Cancelled without refund',
  CANCEL_REJECTED: 'We declined',
};
/** eBay's code in plain words: DEFECTIVE_ITEM → Defective item */
export const words = (code: string | null | undefined) => {
  if (code && PLAIN[code]) return PLAIN[code];
  const s = (code ?? '').replace(/_/g, ' ').trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : '—';
};
export const RETURN_KIND: Record<ReturnKind, string> = {
  return: 'Return',
  cancellation: 'Cancellation',
  not_received: 'Item not received',
  case: 'eBay case',
};

/** The ones these stores use come first; any other name can be typed. */
export const CARRIERS = ['Emirates Post', 'SpeedPAK', 'FedEx', 'USPS', 'UPS', 'DHL Express', 'DHL', 'Aramex', 'Royal Mail', 'Australia Post', 'DPD', 'Hermes'];

function query(organizationId: string, extra: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams({ organizationId });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') params.set(k, String(v));
  return params.toString();
}
const post = <T>(path: string, organizationId: string, body: object) =>
  fetchWithAuth<T>(`${sharedApi()}/${path}`, { method: 'POST', body: JSON.stringify({ organizationId, ...body }) });
type Done = { result: string };

export const storeOrdersApi = {
  list: (org: string, storeId: string, filters: { view: OrderView; q?: string; from?: string; to?: string; offset?: number }, signal?: AbortSignal) =>
    fetchWithAuth<OrdersPage>(`${sharedApi()}/${storeId}/orders?${query(org, filters)}`, { signal }),
  details: (org: string, storeId: string, id: string, signal?: AbortSignal) =>
    fetchWithAuth<StoreOrderDetails>(`${sharedApi()}/${storeId}/orders/${id}?${query(org)}`, { signal }),
  ship: (org: string, storeId: string, id: string, body: Shipment & { lineItemIds?: string[]; withoutTracking?: boolean }) =>
    post<Done>(`${storeId}/orders/${id}/ship`, org, body),
  cancel: (org: string, storeId: string, id: string, reason: string) =>
    post<Done>(`${storeId}/orders/${id}/cancel`, org, { reason }),
  refund: (org: string, storeId: string, id: string, body: { amount: number; reason: string; comment?: string; refundedSoFar: number }) =>
    post<Done>(`${storeId}/orders/${id}/refund`, org, body),
  returns: (org: string, storeId: string, refresh: boolean, signal?: AbortSignal) =>
    fetchWithAuth<ReturnsPage>(`${sharedApi()}/${storeId}/returns?${query(org, { refresh: refresh ? 'yes' : undefined })}`, { signal }),
  returnDetails: (org: string, storeId: string, kind: ReturnKind, id: string, signal?: AbortSignal) =>
    fetchWithAuth<StoreReturnDetails>(`${sharedApi()}/${storeId}/returns/${kind}/${id}?${query(org)}`, { signal }),
  returnPhotos: (org: string, storeId: string, id: string, signal?: AbortSignal) =>
    fetchWithAuth<{ photos: Array<{ id: string; by: string | null; image: string; url: string | null }> }>(`${sharedApi()}/${storeId}/returns/return/${id}/photos?${query(org)}`, { signal }),
  answer: (org: string, storeId: string, kind: ReturnKind, id: string, body: ReturnAnswer) =>
    post<Done>(`${storeId}/returns/${kind}/${id}`, org, body),
};

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** The chosen day; today means now, so the time is never in the future. */
export const sentDate = (day: string) => (!day || day === today() ? undefined : new Date(`${day}T12:00:00`).toISOString());
