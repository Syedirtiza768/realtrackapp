import { fetchWithAuth } from '../../lib/authApi';
import type { BuyerQuestion } from './storeDeskApi';
import { deskApi, type StoreMay } from './storeWorkspace';

/** One inbox for every Fashion store, with reply drafts by Claude. Rules: docs/product/store-inbox.md */

export type InboxQuestion = BuyerQuestion & {
  storeId: string;
  /** Still unanswered in eBay's question list, but eBay's own inbox shows a reply. */
  repliedOnEbay: boolean;
  order: { number: string; status: string | null; sameItem: boolean } | null;
};
export type InboxStore = {
  storeId: string; storeName: string; marketplaceId: string; canEdit: boolean; waiting: number;
  /** eBay had more questions than were read. */
  more: boolean; error: string | null;
  drafts: { on: boolean; sent: number; asIs: number };
};
export type StoreInbox = {
  items: InboxQuestion[]; waiting: number; stores: InboxStore[]; disconnected: Array<{ storeId: string; storeName: string }>;
  draftsReady: boolean; days: number; readAt: string | null; may: StoreMay;
};
export type ReplyDraft = {
  id: string; topic: string; needsPerson: boolean; reason: string | null; missing: string | null; body: string | null;
  translation: string | null; checkNumbers: string[]; createdAt: string;
};
export type ConversationPart = { from: 'us' | 'buyer'; text: string };

const get = <T>(path: string, org: string, extra: Record<string, string>, signal?: AbortSignal) =>
  fetchWithAuth<T>(`${deskApi()}/${path}?${new URLSearchParams({ organizationId: org, ...extra })}`, { signal });
const post = <T>(path: string, org: string, body: object, signal?: AbortSignal) =>
  fetchWithAuth<T>(`${deskApi()}/${path}`, { method: 'POST', body: JSON.stringify({ organizationId: org, ...body }), signal });

export const inboxApi = {
  list: (org: string, f: { status: 'waiting' | 'all'; days: number; refresh: boolean }, signal?: AbortSignal) =>
    get<StoreInbox>('inbox', org, { status: f.status, days: String(f.days), ...(f.refresh ? { refresh: 'yes' } : {}) }, signal),
  conversation: (org: string, storeId: string, messageId: string, days: number, signal?: AbortSignal) =>
    get<{ items: ConversationPart[] }>(`${storeId}/conversation`, org, { messageId, days: String(days) }, signal),
  draft: (org: string, storeId: string, messageId: string, days: number, again = false) =>
    post<ReplyDraft>(`${storeId}/questions/draft`, org, { messageId, days, again }),
  setDrafts: (org: string, storeId: string, enabled: boolean) =>
    post<{ enabled: boolean }>(`${storeId}/reply-drafts`, org, { enabled }),
};
