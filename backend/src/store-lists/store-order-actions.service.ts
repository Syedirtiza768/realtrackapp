import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { formatEbayApiError } from '../channels/ebay/ebay-api-error.util.js';
import { RbacService } from '../rbac/rbac.service.js';
import { StoreListsService, type StoreRow } from './store-lists.service.js';
import {
  STORE_WORKSPACE_PERMISSIONS,
  storeVertical,
} from './store-vertical.scope.js';

/** An action still "running" after this lost its worker (a restart). */
const STUCK = `interval '10 minutes'`;
const UNCLEAR =
  'eBay did not answer, so it is not certain whether this went through. Check it on eBay before trying again.';

export type StoreOrderAction = {
  subject: string;
  externalOrderId: string | null;
  action: string;
  payload: object;
};

/** What eBay said, from any of the error shapes its order APIs use. */
export function ebayMessage(err: unknown): string {
  const data = (
    err as {
      response?: {
        data?: {
          errors?: unknown;
          error?: unknown;
          errorMessage?: { error?: unknown };
        };
      };
    }
  )?.response?.data;
  const rows = data?.errors ?? data?.errorMessage?.error ?? data?.error;
  if (Array.isArray(rows) && rows.length)
    return formatEbayApiError({ errors: rows as unknown[] });
  return formatEbayApiError(err, 'eBay refused the request');
}

/** The request may have reached eBay, but no usable answer came back. */
export function isUnclear(err: unknown): boolean {
  const e = err as {
    isAxiosError?: boolean;
    code?: string;
    response?: { status?: number };
  };
  if (!e?.isAxiosError) return false;
  // Never connected: nothing can have happened.
  if (['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'].includes(e.code ?? ''))
    return false;
  return !e.response || (e.response.status ?? 0) >= 500;
}

/** For reads that come before a change: when they fail, nothing was sent. */
export async function reading<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof HttpException) throw err;
    throw new BadRequestException(
      (err as { response?: unknown }).response && !isUnclear(err)
        ? ebayMessage(err)
        : 'eBay could not be reached, so nothing was changed. Try again in a minute.',
    );
  }
}

/**
 * Runs one order or return action at a time and keeps it in
 * store_order_actions: who asked, what was sent, what eBay said. A missing
 * answer is recorded as "unknown", never as a failure, because eBay may have
 * paid a refund all the same.
 */
@Injectable()
export class StoreOrderActionsService {
  private readonly logger = new Logger(StoreOrderActionsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly rbac: RbacService,
  ) {}

  /** The store, when the user may see it (or work in it) and eBay is connected. */
  async store(
    user: User,
    org: string,
    storeId: string,
    level: 'view' | 'operate',
  ): Promise<StoreRow> {
    const store = await this.lists.resolveStore(user, org, storeId, level);
    if (!store.connected)
      throw new BadRequestException(
        "This store's eBay login has expired. Reconnect it first.",
      );
    return store;
  }

  /** Anything that gives money back needs the refund permission. */
  async assertMayRefund(user: User): Promise<void> {
    // Auto Parts keeps `orders.refund`; the other verticals have their own key.
    const vertical = storeVertical();
    const needs =
      vertical === 'automotive'
        ? ['orders.refund']
        : STORE_WORKSPACE_PERMISSIONS[vertical].refund;
    for (const key of needs)
      if (!(await this.rbac.userHasPermission(user.id, key)))
        throw new ForbiddenException(
          'This gives money back to the buyer, which your account is not allowed to do. Ask a manager or admin.',
        );
  }

  async run(
    user: User,
    org: string,
    storeId: string,
    what: StoreOrderAction,
    work: () => Promise<string>,
  ): Promise<{ result: string }> {
    await this.db.query(
      `UPDATE store_order_actions SET status = 'unknown', finished_at = now(), result = $3
        WHERE store_id = $1 AND subject = $2 AND status = 'running' AND created_at < now() - ${STUCK}`,
      [storeId, what.subject, UNCLEAR],
    );
    const [row] = await this.db.query<Array<{ id: string }>>(
      `INSERT INTO store_order_actions (organization_id, store_id, subject, external_order_id, action, payload, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       ON CONFLICT (store_id, subject) WHERE status = 'running' DO NOTHING RETURNING id`,
      [
        org,
        storeId,
        what.subject,
        what.externalOrderId,
        what.action,
        JSON.stringify(what.payload),
        user.id,
      ],
    );
    if (!row)
      throw new BadRequestException(
        'Something is already being sent to eBay for this. Wait a moment and look again.',
      );
    const finish = (status: 'done' | 'failed' | 'unknown', result: string) =>
      this.db.query(
        `UPDATE store_order_actions SET status = $2, result = $3, finished_at = now() WHERE id = $1`,
        [row.id, status, result.slice(0, 1000)],
      );
    try {
      const result = await work();
      await finish('done', result);
      return { result };
    } catch (err) {
      const unclear = isUnclear(err);
      const text = unclear
        ? UNCLEAR
        : err instanceof HttpException
          ? err.message
          : ebayMessage(err);
      await finish(unclear ? 'unknown' : 'failed', text);
      this.logger.warn(
        `${what.action} ${what.subject} in store ${storeId}: ${text}`,
      );
      throw err instanceof HttpException ? err : new BadRequestException(text);
    }
  }

  /** Refuses when money was sent, or possibly sent, for this in the last minutes. */
  async assertNoRecentRefund(
    storeId: string,
    subject: string,
    externalOrderId: string | null,
  ): Promise<void> {
    const [row] = await this.db.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM store_order_actions
        WHERE store_id = $1 AND (subject = $2 OR external_order_id = $3)
          AND created_at > now() - interval '5 minutes'
          AND action IN ('refund','cancel','approve_cancellation','refund_return','partial_refund','refund_inquiry')
          AND status IN ('done','unknown')`,
      [storeId, subject, externalOrderId],
    );
    if (row.n)
      throw new BadRequestException(
        'Money was already sent back for this in the last 5 minutes. Look at it on eBay before refunding again.',
      );
  }

  async log(
    storeId: string,
    subject: string,
    externalOrderId: string | null = null,
  ) {
    return this.db.query<Array<Record<string, unknown>>>(
      `SELECT a.id, a.action, a.status, a.result, a.created_at AS "createdAt",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS "by"
         FROM store_order_actions a LEFT JOIN users u ON u.id = a.requested_by
        WHERE a.store_id = $1 AND (a.subject = $2 OR a.external_order_id = $3)
        ORDER BY a.created_at DESC LIMIT 50`,
      [storeId, subject, externalOrderId],
    );
  }
}
