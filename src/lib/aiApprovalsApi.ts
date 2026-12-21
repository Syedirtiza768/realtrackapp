/**
 * aiApprovalsApi.ts: client for /api/mcp/approvals, where the signed-in user
 * approves or rejects changes an AI assistant prepared through the MCP
 * connector. Backend: backend/src/mcp/mcp-approvals.controller.ts.
 */
import { authPost, fetchWithAuth } from './authApi';

const base = '/api/mcp/approvals';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type ActionStatus =
  | 'queued'
  | 'selecting'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface AiApproval {
  id: string;
  status: ApprovalStatus;
  title: string;
  kind: string;
  vertical?: string;
  items: number;
  summary: Record<string, unknown>;
  client?: string;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  actionId?: string;
}

export interface AiAction {
  actionId: string;
  title: string;
  kind: string;
  vertical?: string;
  status: ActionStatus;
  progress: { total: number; done: number; failed: number };
  publishJobIds: string[];
  notes: string[];
  errors: { item?: string; message: string }[];
  moreErrors: number;
  createdAt: string;
  finishedAt?: string;
}

export function listAiApprovals() {
  return fetchWithAuth<{
    enabled: boolean;
    approvals: AiApproval[];
    actions: AiAction[];
  }>(base);
}

export function getAiApproval(id: string) {
  return fetchWithAuth<{
    enabled: boolean;
    approval: AiApproval;
    action: AiAction | null;
  }>(`${base}/${encodeURIComponent(id)}`);
}

/** `seenExpiresAt`: expiresAt as shown; refused when the assistant added more since. */
export function approveAiAction(id: string, seenExpiresAt: string) {
  return authPost<AiApproval>(`${base}/${encodeURIComponent(id)}/approve`, { seenExpiresAt });
}

export function rejectAiAction(id: string) {
  return authPost<AiApproval>(`${base}/${encodeURIComponent(id)}/reject`);
}

export function cancelAiAction(actionId: string) {
  return authPost<AiAction>(
    `${base}/actions/${encodeURIComponent(actionId)}/cancel`,
  );
}
