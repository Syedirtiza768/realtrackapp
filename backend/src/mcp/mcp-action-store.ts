import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import type { Vertical } from './mcp-access.js';
import type { FlatValue } from './mcp-args.js';

/**
 * Redis state of the MCP action tools (2026-12-19):
 * - selections: a saved filter or id list over a catalogue, owned by a user;
 * - approvals: a prepared action waiting for the user to approve it in the
 *   Omni Core web app (never through the assistant);
 * - action records: progress and results of an approved run.
 */

export interface Selection {
  id: string;
  userId: string;
  vertical: Vertical;
  workspaceId?: string;
  /** Catalogue search query (without paging), when built from a filter. */
  filter?: Record<string, string | number | boolean | null | undefined>;
  /** Explicit catalogue item ids, when built from a list. */
  ids?: string[];
  total: number;
  sample: { id: string; title?: string; sku?: string }[];
  description: string;
  createdAt: string;
}

export type ActionKind =
  | 'publish'
  | 'update'
  | 'enrich'
  | 'images'
  | 'fitment'
  | 'revise_fitment'
  | 'pim_suggestions'
  | 'store_add'
  | 'store_content'
  | 'store_publish'
  | 'store_desk';
export type ActionStatus =
  | 'queued'
  | 'selecting'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled';

/** What a confirmed action does; stored at preview time and run unchanged. */
export interface ActionPlan {
  kind: ActionKind;
  title: string;
  vertical?: Vertical;
  workspaceId?: string;
  selectionId?: string;
  /** Items the preview counted; a run that finds far more stops. */
  previewTotal: number;
  /** The selection as it was when the action was prepared. */
  selection?: Pick<Selection, 'vertical' | 'workspaceId' | 'filter' | 'ids'>;
  params: Record<
    string,
    FlatValue | string[] | Record<string, unknown> | Record<string, unknown>[]
  >;
  /** What the approval page shows: counts, targets, changes, warnings. */
  summary: Record<string, unknown>;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface ApprovalRecord {
  id: string;
  userId: string;
  /** The assistant (OAuth client) that prepared it. */
  clientName?: string;
  status: ApprovalStatus;
  plan: ActionPlan;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  actionId?: string;
}

export interface ActionRecord extends ActionPlan {
  id: string;
  userId: string;
  status: ActionStatus;
  total: number;
  done: number;
  failed: number;
  /** Publish job ids created by the run, per vertical route. */
  jobIds: string[];
  errors: { item?: string; message: string }[];
  notes: string[];
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

const SELECTION_TTL = 24 * 3600;
/** How long a prepared action can be approved. */
export const APPROVAL_TTL_SECONDS = 30 * 60;
const ACTION_TTL = 14 * 24 * 3600;
const MAX_ERRORS = 100;

const SEL = 'mcp:sel:';
const APPROVAL = 'mcp:appr:';
const USER_APPROVALS = 'mcp:apprs:';
const LOCK = 'mcp:appr:lock:';
const CANCEL = 'mcp:act:cancel:';
const ACTION = 'mcp:act:';
const USER_ACTIONS = 'mcp:acts:';

@Injectable()
export class McpActionStore {
  constructor(@Inject(APP_REDIS) private readonly redis: Redis) {}

  // ── Selections ──────────────────────────────────────────────────────

  async saveSelection(
    input: Omit<Selection, 'id' | 'createdAt'>,
  ): Promise<Selection> {
    const selection: Selection = {
      ...input,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    await this.redis.set(
      SEL + selection.id,
      JSON.stringify(selection),
      'EX',
      SELECTION_TTL,
    );
    return selection;
  }

  /** Null when missing, expired or owned by someone else. */
  async getSelection(id: string, userId: string): Promise<Selection | null> {
    const raw = await this.redis.get(SEL + id);
    if (!raw) return null;
    const selection = JSON.parse(raw) as Selection;
    return selection.userId === userId ? selection : null;
  }

  // ── Approvals ───────────────────────────────────────────────────────

  async createApproval(
    userId: string,
    plan: ActionPlan,
    clientName?: string,
  ): Promise<ApprovalRecord> {
    const now = Date.now();
    const record: ApprovalRecord = {
      id: randomUUID(),
      userId,
      clientName,
      status: 'pending',
      plan,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + APPROVAL_TTL_SECONDS * 1000).toISOString(),
    };
    await this.redis
      .multi()
      .set(APPROVAL + record.id, JSON.stringify(record), 'EX', ACTION_TTL)
      .lpush(USER_APPROVALS + userId, record.id)
      .ltrim(USER_APPROVALS + userId, 0, 49)
      .expire(USER_APPROVALS + userId, ACTION_TTL)
      .exec();
    return record;
  }

  /** The user's own approval; pending ones past their deadline read as expired. */
  async getApproval(
    id: string,
    userId: string,
  ): Promise<ApprovalRecord | null> {
    const raw = await this.redis.get(APPROVAL + id);
    if (!raw) return null;
    const record = JSON.parse(raw) as ApprovalRecord;
    if (record.userId !== userId) return null;
    if (
      record.status === 'pending' &&
      Date.parse(record.expiresAt) <= Date.now()
    ) {
      record.status = 'expired';
    }
    return record;
  }

  /**
   * Changes a pending approval (more items proposed before the user
   * decides). The deadline restarts, since the user has more to review.
   */
  async updatePendingApproval(
    id: string,
    userId: string,
    mutate: (plan: ActionPlan) => ActionPlan,
  ): Promise<ApprovalRecord> {
    const lock = await this.redis.set(LOCK + id, '1', 'EX', 60, 'NX');
    if (lock !== 'OK') throw new ApprovalStateError('Already being decided');
    try {
      const record = await this.getApproval(id, userId);
      if (!record) throw new ApprovalStateError('Unknown approval', 404);
      if (record.status !== 'pending') {
        throw new ApprovalStateError(
          `That approval is ${record.status}; start a new one`,
        );
      }
      record.plan = mutate(record.plan);
      record.expiresAt = new Date(
        Date.now() + APPROVAL_TTL_SECONDS * 1000,
      ).toISOString();
      await this.redis.set(
        APPROVAL + id,
        JSON.stringify(record),
        'EX',
        ACTION_TTL,
      );
      return record;
    } finally {
      await this.redis.del(LOCK + id);
    }
  }

  async listApprovals(userId: string, limit = 20): Promise<ApprovalRecord[]> {
    const ids = await this.redis.lrange(USER_APPROVALS + userId, 0, limit - 1);
    const out: ApprovalRecord[] = [];
    for (const id of ids) {
      const record = await this.getApproval(id, userId);
      if (record) out.push(record);
    }
    return out;
  }

  /**
   * Decides a pending approval once. A short lock stops two clicks (or two
   * tabs) from both approving. `onApprove` creates and queues the run; when
   * it throws, the approval stays pending.
   */
  async decideApproval(
    id: string,
    userId: string,
    decision: 'approved' | 'rejected',
    onApprove?: (record: ApprovalRecord) => Promise<string>,
    /** expiresAt of the version the user looked at; it moves when items are added. */
    seenExpiresAt?: string,
  ): Promise<ApprovalRecord> {
    const lock = await this.redis.set(LOCK + id, '1', 'EX', 60, 'NX');
    if (lock !== 'OK') throw new ApprovalStateError('Already being decided');
    try {
      const record = await this.getApproval(id, userId);
      if (!record) throw new ApprovalStateError('Unknown approval', 404);
      if (record.status !== 'pending') {
        throw new ApprovalStateError(`This action is ${record.status}`);
      }
      if (seenExpiresAt && seenExpiresAt !== record.expiresAt) {
        throw new ApprovalStateError(
          'Your assistant added more to this since you opened it. Reload the page and look again.',
        );
      }
      if (decision === 'approved' && onApprove) {
        record.actionId = await onApprove(record);
      }
      record.status = decision;
      record.decidedAt = new Date().toISOString();
      await this.redis.set(
        APPROVAL + id,
        JSON.stringify(record),
        'EX',
        ACTION_TTL,
      );
      return record;
    } finally {
      await this.redis.del(LOCK + id);
    }
  }

  // ── Action records ──────────────────────────────────────────────────

  async createAction(userId: string, plan: ActionPlan): Promise<ActionRecord> {
    const now = new Date().toISOString();
    const record: ActionRecord = {
      ...plan,
      id: randomUUID(),
      userId,
      status: 'queued',
      total: plan.previewTotal,
      done: 0,
      failed: 0,
      jobIds: [],
      errors: [],
      notes: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.saveAction(record);
    await this.redis
      .multi()
      .lpush(USER_ACTIONS + userId, record.id)
      .ltrim(USER_ACTIONS + userId, 0, 49)
      .expire(USER_ACTIONS + userId, ACTION_TTL)
      .exec();
    return record;
  }

  async saveAction(record: ActionRecord): Promise<void> {
    record.updatedAt = new Date().toISOString();
    if (record.errors.length > MAX_ERRORS) {
      record.errors = record.errors.slice(0, MAX_ERRORS);
    }
    await this.redis.set(
      ACTION + record.id,
      JSON.stringify(record),
      'EX',
      ACTION_TTL,
    );
  }

  /** Any user's action (the worker); pass userId to require ownership. */
  async getAction(id: string, userId?: string): Promise<ActionRecord | null> {
    const raw = await this.redis.get(ACTION + id);
    if (!raw) return null;
    const record = JSON.parse(raw) as ActionRecord;
    if (userId && record.userId !== userId) return null;
    return record;
  }

  /** Asks a run to stop; the worker checks this between steps. */
  async requestCancel(id: string): Promise<void> {
    await this.redis.set(CANCEL + id, '1', 'EX', ACTION_TTL);
  }

  async cancelRequested(id: string): Promise<boolean> {
    return (await this.redis.get(CANCEL + id)) === '1';
  }

  /** The user's queued or running action, if any (one at a time). */
  async activeAction(userId: string): Promise<ActionRecord | null> {
    for (const record of await this.listActions(userId, 10)) {
      if (['queued', 'selecting', 'running'].includes(record.status)) {
        return record;
      }
    }
    return null;
  }

  async listActions(userId: string, limit = 20): Promise<ActionRecord[]> {
    const ids = await this.redis.lrange(USER_ACTIONS + userId, 0, limit - 1);
    const out: ActionRecord[] = [];
    for (const id of ids) {
      const record = await this.getAction(id, userId);
      if (record) out.push(record);
    }
    return out;
  }
}

export class ApprovalStateError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
