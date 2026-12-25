import { useCallback, useEffect, useState } from 'react';
import { fetchWithAuth } from '../../lib/authApi';
import { deskApi } from './storeWorkspace';

/** Buyer messages, offers, feedback, sales, ads and money of one store. Rules: docs/product/store-workspace.md */

export type Amount = { value: number; currency: string };
type Read = { readAt: string };
export type Done = { result: string };

export type BuyerQuestion = {
  messageId: string; status: string; buyer: string; subject: string; body: string;
  itemId: string | null; itemTitle: string | null; questionType: string | null; askedAt: string | null;
  answers: string[]; pictures: string[];
};
export type QuestionsPage = Read & { items: BuyerQuestion[]; total: number; pages: number; page: number; days: number };
export type InboxMessage = {
  messageId: string; sender: string; subject: string; receivedAt: string | null; read: boolean; replied: boolean;
  flagged: boolean; itemId: string | null; itemTitle: string | null; type: string | null; canReply: boolean;
};
export type InboxPage = Read & { items: InboxMessage[]; unread: number; page: number; days: number; more: boolean };

export type BestOffer = {
  offerId: string; itemId: string; itemTitle: string | null; listPrice: Amount | null; offer: Amount | null; quantity: number;
  status: string; kind: string | null; buyer: string; buyerFeedback: number | null; buyerMessage: string | null;
  sellerMessage: string | null; expiresAt: string | null;
};
export type OffersPage = Read & { items: BestOffer[]; waiting: number };
export type DeskListing = { itemId: string; title: string | null; sku?: string | null; price?: string | number | null; currency?: string; quantity?: number; imageUrl?: string | null };
export type WatchersPage = Read & { items: DeskListing[]; total: number; page: number };
export type ManyResult = { results: Array<{ itemId: string; buyer?: string; ok: boolean; result: string }> };

export type FeedbackEntry = {
  feedbackId: string; from: string; fromScore: number | null; rating: string; text: string; at: string | null;
  itemId: string | null; itemTitle: string | null; price: Amount | null; transactionId: string | null;
  orderLineItemId: string | null; reply: string | null;
};
export type FeedbackPage = Read & {
  items: FeedbackEntry[]; total: number; pages: number; page: number;
  summary: { score: number | null; positive: number | null; neutral: number | null; negative: number | null; positivePercent: number | null };
};
export type AwaitingFeedback = { itemId: string; itemTitle: string | null; buyer: string; transactionId: string | null; orderLineItemId: string | null; endedAt: string | null };

export type Promotion = {
  id: string; name: string; type: string; status: string; startDate: string | null; endDate: string | null;
  couponCode: string | null; isSale: boolean; canEnd: boolean; canPause: boolean;
};
export type PromotionsPage = Read & {
  items: Promotion[]; total: number; offset: number;
  summary: { withoutPromotion: Amount | null; withPromotion: Amount | null; total: Amount | null; lift: string | null; updatedAt: string | null } | null;
};
export type SaleDetails = Read & {
  id: string; name: string; status: string; startDate: string; endDate: string; wholeStore: boolean;
  discounts: Array<{ percentOff: number | null; amountOff: Amount | null; listings: number }>;
  listings: DeskListing[]; listingCount: number;
};
export type DiscountKind = 'volume' | 'order' | 'coupon';
export type DiscountDraft = {
  kind: DiscountKind; name: string; endDate: string; itemIds?: string[]; wholeStore?: boolean; confirmLarge?: boolean;
  tiers?: Array<{ quantity: number; percentOff: number }>;
  percentOff?: number; amountOff?: number; minQuantity?: number; minAmount?: number; maxDiscount?: number;
  couponCode?: string; privateCoupon?: boolean;
};
export type DiscountDetails = Read & {
  id: string; name: string; type: string; status: string; startDate: string; endDate: string;
  couponCode: string | null; privateCoupon: boolean; sameItemOnly: boolean; wholeStore: boolean;
  rules: Array<{ minQuantity: number | null; minAmount: Amount | null; percentOff: number | null; amountOff: Amount | null; maxDiscount: Amount | null }>;
  listings: DeskListing[]; listingCount: number;
};
/** What waits in one store, counted from Omni's own data (no eBay call). */
export type StoreWaiting = {
  storeId: string; storeName: string; marketplaceId: string; canEdit: boolean; onEbay: number | null; toSend?: number;
  late?: number; dueToday?: number; cancelRequests?: number; failedChanges?: number; uncertain?: number; readAt?: string | null;
};
export type Campaign = {
  id: string; name: string; status: string; marketplaceId: string | null; startDate: string | null; endDate: string | null;
  kind: 'general' | 'priority'; ratePercent: number | null; rateCapPercent: number | null; byRule: boolean; canAddListings: boolean;
};
export type CampaignsPage = Read & { items: Campaign[]; total: number };

export type MoneyPage = Read & {
  funds: { total: Amount | null; available: Amount | null; onHold: Amount | null; processing: Amount | null } | null;
  payouts: Array<{ id: string; status: string; statusText: string | null; amount: Amount | null; date: string; transactions: number | null; to: string | null }>;
  total: number | null; offset: number;
};
export type MoneyEntry = {
  id: string; type: string; date: string; amount: Amount | null; fees: Amount | null; direction: 'in' | 'out';
  status: string | null; orderId: string | null; payoutId: string | null; note: string | null; buyer: string | null; itemId: string | null;
};
export type EntriesPage = Read & { items: MoneyEntry[]; total: number | null; offset: number };
export type SellingLimit = Read & { registered: boolean | null; amount: Amount | null; quantity: number | null; activeListings: number; activeValue: number | null };
export type HealthActionId = 'leave_feedback' | 'check_duplicates' | 'end_duplicates' | 'read_store' | 'sale_stale' | 'offer_watchers';
export type HealthFinding = {
  id: string; area: 'buyers' | 'listings' | 'selling' | 'account'; severity: 'act_now' | 'should' | 'could';
  title: string; why: string; count: number; points: number;
  examples: Array<{ itemId?: string; label: string; detail?: string }>;
  see?: { view: string; filters?: Record<string, string> };
  action?: { id: HealthActionId; label: string; confirm: string; allowed: boolean };
};
export type StoreHealth = { score: number; level: 'good' | 'fair' | 'poor'; findings: HealthFinding[]; unchecked: string[]; listings: number; checkedAt: string };
export type DeskLogRow = { id: string; subject: string; action: string; status: 'running' | 'done' | 'failed' | 'unknown'; result: string | null; createdAt: string; by: string | null };

type Extra = Record<string, string | number | undefined>;
function query(organizationId: string, extra: Extra = {}) {
  const params = new URLSearchParams({ organizationId });
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') params.set(k, String(v));
  return params.toString();
}
const get = <T>(storeId: string, path: string, org: string, extra?: Extra, signal?: AbortSignal) =>
  fetchWithAuth<T>(`${deskApi()}/${storeId}/${path}?${query(org, extra)}`, { signal });
const post = <T>(storeId: string, path: string, org: string, body: object = {}) =>
  fetchWithAuth<T>(`${deskApi()}/${storeId}/${path}`, { method: 'POST', body: JSON.stringify({ organizationId: org, ...body }) });
const again = (refresh?: boolean) => (refresh ? 'yes' : undefined);

/** Every store of the workspace in use, with what waits in each. */
export const storesWaiting = (org: string, signal?: AbortSignal) =>
  fetchWithAuth<{ stores: StoreWaiting[]; disconnected: Array<{ storeId: string; storeName: string }> }>(
    `${deskApi()}/attention?${query(org)}`, { signal });

export const storeDeskApi = {
  questions: (org: string, storeId: string, f: { status: string; days: number; page: number; refresh?: boolean }, signal?: AbortSignal) =>
    get<QuestionsPage>(storeId, 'questions', org, { status: f.status, days: f.days, page: f.page, refresh: again(f.refresh) }, signal),
  answerQuestion: (org: string, storeId: string, body: { messageId: string; buyer: string; itemId?: string; body: string; showOnListing?: boolean }) =>
    post<Done>(storeId, 'questions/answer', org, body),
  inbox: (org: string, storeId: string, f: { days: number; page: number; refresh?: boolean }, signal?: AbortSignal) =>
    get<InboxPage>(storeId, 'inbox', org, { days: f.days, page: f.page, refresh: again(f.refresh) }, signal),
  inboxMessage: (org: string, storeId: string, messageId: string, signal?: AbortSignal) =>
    get<Read & { messageId: string; text: string }>(storeId, `inbox/${messageId}`, org, undefined, signal),
  messageBuyer: (org: string, storeId: string, body: { itemId: string; buyer: string; subject: string; body: string; topic?: string }) =>
    post<Done>(storeId, 'messages', org, body),

  offers: (org: string, storeId: string, refresh?: boolean, signal?: AbortSignal) =>
    get<OffersPage>(storeId, 'offers', org, { refresh: again(refresh) }, signal),
  answerOffer: (org: string, storeId: string, body: { itemId: string; offerId: string; action: 'accept' | 'decline' | 'counter'; offered: number; price?: number; currency?: string; quantity?: number; message?: string }) =>
    post<Done>(storeId, 'offers/answer', org, body),
  watchers: (org: string, storeId: string, page: number, refresh?: boolean, signal?: AbortSignal) =>
    get<WatchersPage>(storeId, 'offers/watchers', org, { page, refresh: again(refresh) }, signal),
  offerToWatchers: (org: string, storeId: string, body: { itemIds: string[]; percentOff: number; message?: string; confirmLarge?: boolean }) =>
    post<ManyResult & { sent: number; refused: number }>(storeId, 'offers/watchers', org, body),

  feedback: (org: string, storeId: string, f: { rating?: string; page: number; refresh?: boolean }, signal?: AbortSignal) =>
    get<FeedbackPage>(storeId, 'feedback', org, { rating: f.rating, page: f.page, refresh: again(f.refresh) }, signal),
  awaitingFeedback: (org: string, storeId: string, refresh?: boolean, signal?: AbortSignal) =>
    get<Read & { items: AwaitingFeedback[]; pages: number; page: number }>(storeId, 'feedback/awaiting', org, { refresh: again(refresh) }, signal),
  replyToFeedback: (org: string, storeId: string, f: FeedbackEntry, text: string) =>
    post<Done>(storeId, 'feedback/reply', org, {
      feedbackId: f.feedbackId, buyer: f.from, text, itemId: f.itemId ?? undefined,
      transactionId: f.transactionId ?? undefined, orderLineItemId: f.orderLineItemId ?? undefined,
    }),
  leaveFeedback: (org: string, storeId: string, sales: AwaitingFeedback[], text: string) =>
    post<ManyResult & { left: number; refused: number }>(storeId, 'feedback/leave', org, {
      text,
      sales: sales.map((s) => ({ itemId: s.itemId, buyer: s.buyer, transactionId: s.transactionId ?? undefined, orderLineItemId: s.orderLineItemId ?? undefined })),
    }),

  promotions: (org: string, storeId: string, f: { status?: string; offset: number; refresh?: boolean }, signal?: AbortSignal) =>
    get<PromotionsPage>(storeId, 'promotions', org, { status: f.status, offset: f.offset, refresh: again(f.refresh) }, signal),
  sale: (org: string, storeId: string, id: string, signal?: AbortSignal) =>
    get<SaleDetails>(storeId, `promotions/sales/${encodeURIComponent(id)}`, org, undefined, signal),
  createSale: (org: string, storeId: string, body: { name: string; percentOff: number; startDate?: string; endDate: string; itemIds?: string[]; wholeStore?: boolean; confirmLarge?: boolean }) =>
    post<Done & { id: string | null }>(storeId, 'promotions/sales', org, body),
  endSale: (org: string, storeId: string, id: string) => post<Done>(storeId, `promotions/sales/${encodeURIComponent(id)}/end`, org),
  createDiscount: (org: string, storeId: string, body: DiscountDraft) =>
    post<Done & { id: string | null; leftOut: string[] }>(storeId, 'promotions/discounts', org, body),
  discount: (org: string, storeId: string, id: string, signal?: AbortSignal) =>
    get<DiscountDetails>(storeId, `promotions/discounts/${encodeURIComponent(id)}`, org, undefined, signal),
  endDiscount: (org: string, storeId: string, id: string) => post<Done>(storeId, `promotions/${encodeURIComponent(id)}/end`, org),
  pausePromotion: (org: string, storeId: string, id: string, to: 'pause' | 'resume') =>
    post<Done>(storeId, `promotions/${encodeURIComponent(id)}/${to}`, org),

  campaigns: (org: string, storeId: string, f: { status?: string; refresh?: boolean }, signal?: AbortSignal) =>
    get<CampaignsPage>(storeId, 'ads', org, { status: f.status, refresh: again(f.refresh) }, signal),
  createCampaign: (org: string, storeId: string, body: { name: string; ratePercent: number; confirmLarge?: boolean }) =>
    post<Done & { id: string | null }>(storeId, 'ads', org, body),
  campaignState: (org: string, storeId: string, id: string, to: 'pause' | 'resume' | 'end') => post<Done>(storeId, `ads/${id}/state`, org, { to }),
  campaignListings: (org: string, storeId: string, id: string, body: { action: 'add' | 'remove'; itemIds: string[]; ratePercent?: number; confirmLarge?: boolean }) =>
    post<Done & { refused: Array<{ itemId: string; reason: string }> }>(storeId, `ads/${id}/listings`, org, body),

  money: (org: string, storeId: string, offset: number, signal?: AbortSignal) => get<MoneyPage>(storeId, 'money', org, { offset }, signal),
  moneyEntries: (org: string, storeId: string, f: { payoutId?: string; type?: string; offset: number }, signal?: AbortSignal) =>
    get<EntriesPage>(storeId, 'money/entries', org, f, signal),
  limits: (org: string, storeId: string, signal?: AbortSignal) => get<SellingLimit>(storeId, 'limits', org, undefined, signal),
  health: (org: string, storeId: string, refresh?: boolean, signal?: AbortSignal) =>
    get<StoreHealth>(storeId, 'health', org, { refresh: again(refresh) }, signal),
  applyHealth: (org: string, storeId: string, action: HealthActionId) => post<Done>(storeId, 'health/apply', org, { action }),
  log: (org: string, storeId: string, kind: 'buyers' | 'promotions', signal?: AbortSignal) =>
    get<DeskLogRow[]>(storeId, 'desk-log', org, { kind }, signal),
};

/** eBay item numbers typed or pasted in any shape: one per line, commas, spaces, listing links. */
export function itemNumbers(text: string): string[] {
  return [...new Set((text.match(/\d{9,14}/g) ?? []))];
}

/** A discount or ad rate above these is asked about once more (the API asks too). */
export const LARGE_DISCOUNT = 30;
export const LARGE_AD_RATE = 15;

/**
 * Replies kept on this computer, per store, so a common answer is one click.
 * Nothing leaves the browser until a reply is sent.
 */
export function useSavedReplies(storeId: string, kind: 'message' | 'feedback') {
  const key = `mk_saved_replies:${kind}:${storeId}`;
  const read = useCallback((): string[] => {
    try {
      const found: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
      return Array.isArray(found) ? found.filter((x): x is string => typeof x === 'string').slice(0, 30) : [];
    } catch {
      return [];
    }
  }, [key]);
  const [replies, setReplies] = useState<string[]>(read);
  useEffect(() => { setReplies(read()); }, [read]);
  const store = (next: string[]) => {
    setReplies(next);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* A full or closed store only loses the shortcut. */ }
  };
  return {
    replies,
    save: (text: string) => { const t = text.trim(); if (t && !replies.includes(t)) store([t, ...replies].slice(0, 30)); },
    remove: (text: string) => store(replies.filter((r) => r !== text)),
  };
}
