/**
 * watiApi.ts — WhatsApp sales assistant inbox (/api/wati). Backend:
 * backend/src/wati-assistant (docs/architecture/WATI_ASSISTANT.md).
 */
import { fetchWithAuth } from './authApi';

const base = '/api/wati';

export type WatiLeadStage = 'new' | 'browsing' | 'interested' | 'ready_to_buy';

export type WatiMode = 'off' | 'test' | 'all';

/** A connected WATI workspace. The API token is write-only and never returned. */
export interface WatiAccount {
  id: string;
  name: string;
  apiEndpoint: string;
  mode: WatiMode;
  isActive: boolean;
  testNumbers: string[];
  handoffEmails: string[];
  botOperatorEmail: string | null;
  businessName: string;
  partLinkTemplate: string | null;
  maxSilenceSeconds: number;
  humanHoldHours: number;
  maxAiTurnsPerDay: number;
  /** Keep answering chats WATI auto-assigns, until an agent actually replies. */
  answerAssignedChats: boolean;
  lastWebhookAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastError: string | null;
  createdAt: string;
}

export type WatiAccountInput = Partial<
  Pick<
    WatiAccount,
    | 'name'
    | 'apiEndpoint'
    | 'mode'
    | 'isActive'
    | 'testNumbers'
    | 'handoffEmails'
    | 'botOperatorEmail'
    | 'businessName'
    | 'partLinkTemplate'
    | 'maxSilenceSeconds'
    | 'humanHoldHours'
    | 'maxAiTurnsPerDay'
    | 'answerAssignedChats'
  >
> & { apiToken?: string };

export interface WatiStatus {
  anthropicConfigured: boolean;
  counts: Array<{ accountId: string; status: 'bot' | 'human'; stage: WatiLeadStage; count: number }>;
  unanswered: Array<{ accountId: string; count: number }>;
}

export interface WatiConversation {
  id: string;
  accountId: string;
  waId: string;
  senderName: string | null;
  status: 'bot' | 'human';
  leadStage: WatiLeadStage;
  customerDetails: Record<string, string>;
  handoffReason: string | null;
  handoffSummary: string | null;
  handedOffAt: string | null;
  handoffAssignee: string | null;
  handoffError: string | null;
  lastInboundAt: string | null;
  lastReplyAt: string | null;
  aiTurns: number;
}

export interface WatiMessage {
  id: string;
  direction: 'in' | 'out' | 'note';
  kind: string;
  text: string;
  meta: Record<string, unknown> | null;
  repliedAt: string | null;
  createdAt: string;
}

export interface WatiSimulation {
  reply: string;
  handoff: { reason: string; summary: string } | null;
  details: Record<string, string>;
  leadStage: WatiLeadStage | null;
  toolCalls: Array<{ name: string; input: unknown; ok: boolean; ms: number }>;
  usage: { input: number; output: number; cacheRead: number };
}

export const getWatiStatus = () => fetchWithAuth<WatiStatus>(`${base}/status`);

export const listWatiAccounts = () => fetchWithAuth<WatiAccount[]>(`${base}/accounts`);

export const createWatiAccount = (input: WatiAccountInput) =>
  fetchWithAuth<{ account: WatiAccount; webhookSecret: string }>(`${base}/accounts`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updateWatiAccount = (id: string, input: WatiAccountInput) =>
  fetchWithAuth<WatiAccount>(`${base}/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(input) });

export const testWatiAccount = (id: string) =>
  fetchWithAuth<{ ok: boolean; error?: string }>(`${base}/accounts/${id}/test`, { method: 'POST' });

export const getWatiWebhook = (id: string) => fetchWithAuth<{ path: string }>(`${base}/accounts/${id}/webhook`);

export const rotateWatiWebhook = (id: string) =>
  fetchWithAuth<{ path: string }>(`${base}/accounts/${id}/rotate-webhook`, { method: 'POST' });

/** The full URL to paste into WATI > Webhooks. */
export const webhookUrl = (path: string) => `${window.location.origin}${path}`;

export function listWatiConversations(params: { accountId?: string; status?: string; stage?: string; page?: number }) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) qs.set(key, String(value));
  return fetchWithAuth<{ items: WatiConversation[]; total: number; page: number; pageSize: number }>(
    `${base}/conversations?${qs}`,
  );
}

export const getWatiConversation = (id: string) =>
  fetchWithAuth<{ conversation: WatiConversation; messages: WatiMessage[] }>(`${base}/conversations/${id}`);

export const returnWatiToBot = (id: string) =>
  fetchWithAuth<WatiConversation>(`${base}/conversations/${id}/return-to-bot`, { method: 'POST' });

export const takeOverWati = (id: string) =>
  fetchWithAuth<WatiConversation>(`${base}/conversations/${id}/take-over`, { method: 'POST' });

export const simulateWati = (messages: string[], accountId?: string) =>
  fetchWithAuth<WatiSimulation>(`${base}/simulate`, {
    method: 'POST',
    body: JSON.stringify({ messages, ...(accountId ? { accountId } : {}) }),
  });
