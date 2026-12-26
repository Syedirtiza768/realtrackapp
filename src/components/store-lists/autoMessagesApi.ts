import { fetchWithAuth } from '../../lib/authApi';
import { deskApi } from './storeWorkspace';

/** Automatic messages of one Fashion store. Rules: docs/product/auto-messages.md */

export type MessageMode = 'off' | 'test' | 'on';
export type MessageTrigger = 'sold' | 'shipped' | 'delivered';
export type MessageRule = {
  id: string; name: string; trigger: MessageTrigger; delayMinutes: number; subject: string; body: string; enabled: boolean; sent: number;
};
export type RuleDraft = Omit<MessageRule, 'id' | 'sent'> & { id?: string };
export type MessageStatus = 'queued' | 'waiting' | 'sending' | 'sent' | 'failed' | 'unknown' | 'skipped' | 'test';
export type AutoMessages = {
  mode: MessageMode; startedAt: string | null; connected: boolean; rules: MessageRule[];
  counts: Partial<Record<MessageStatus | 'measurements', number>>;
  upcoming: Array<{ orderNumber: string; buyer: string; message: string; dueAt: string }>;
};
export type SentMessage = {
  id: string; status: MessageStatus; test: boolean; reason: string | null; subject: string | null; body: string | null;
  dueAt: string; sentAt: string | null; message: string; orderNumber: string; buyer: string; title: string | null;
};
export type MessageView = 'all' | 'open' | 'sent' | 'problems' | 'skipped' | 'test';
export type MessagesPage = { items: SentMessage[]; total: number; page: number; pages: number };
export type MissingItem = {
  itemId: string | null; sku: string | null; title: string; inCatalogue: boolean; state: 'unit' | 'missing'; size: string | null;
  values: Array<{ label: string; value: number }>;
};
export type MissingOrder = { id: string; orderNumber: string; buyer: string; orderedAt: string; test: boolean; items: MissingItem[] };
export type Preview = { problems: string[]; subject?: string; body?: string; orderNumber?: string | null };
type Done = { result: string };

const base = (storeId: string) => `${deskApi()}/${storeId}/auto-messages`;
const get = <T>(storeId: string, path: string, org: string, extra: Record<string, string> = {}, signal?: AbortSignal) =>
  fetchWithAuth<T>(`${base(storeId)}${path}?${new URLSearchParams({ organizationId: org, ...extra })}`, { signal });
const post = <T>(storeId: string, path: string, org: string, body: object = {}) =>
  fetchWithAuth<T>(`${base(storeId)}${path}`, { method: 'POST', body: JSON.stringify({ organizationId: org, ...body }) });

export const autoMessagesApi = {
  overview: (org: string, storeId: string, signal?: AbortSignal) => get<AutoMessages>(storeId, '', org, {}, signal),
  list: (org: string, storeId: string, view: MessageView, page: number, signal?: AbortSignal) =>
    get<MessagesPage>(storeId, '/list', org, { view, page: String(page) }, signal),
  setMode: (org: string, storeId: string, mode: MessageMode) => post<AutoMessages>(storeId, '/mode', org, { mode }),
  saveRule: (org: string, storeId: string, { id, name, trigger, delayMinutes, subject, body, enabled }: RuleDraft) =>
    post<AutoMessages>(storeId, '/rules', org, { id, name, trigger, delayMinutes, subject, body, enabled }),
  removeRule: (org: string, storeId: string, id: string) => post<AutoMessages>(storeId, `/rules/${id}/remove`, org),
  addSuggested: (org: string, storeId: string) => post<AutoMessages>(storeId, '/rules/suggested', org),
  copyable: (org: string, storeId: string, signal?: AbortSignal) =>
    get<Array<{ storeId: string; storeName: string }>>(storeId, '/rules/copyable', org, {}, signal),
  copy: (org: string, storeId: string, fromStoreId: string) => post<AutoMessages>(storeId, '/rules/copy', org, { fromStoreId }),
  preview: (org: string, storeId: string, { trigger, subject, body }: Pick<RuleDraft, 'trigger' | 'subject' | 'body'>) =>
    post<Preview>(storeId, '/preview', org, { trigger, subject, body }),
  missing: (org: string, storeId: string, signal?: AbortSignal) =>
    get<{ items: MissingOrder[] }>(storeId, '/measurements', org, {}, signal),
  saveMeasurements: (org: string, storeId: string, body: { messageId: string; sku: string; unit: 'in' | 'cm'; templateId?: string; values?: Record<string, number> }) =>
    post<Done>(storeId, '/measurements', org, body),
  skip: (org: string, storeId: string, id: string) => post<Done>(storeId, `/${id}/skip`, org),
  retry: (org: string, storeId: string, id: string) => post<Done>(storeId, `/${id}/retry`, org),
};
