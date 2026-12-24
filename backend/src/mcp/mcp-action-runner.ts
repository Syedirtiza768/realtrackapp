import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job, Queue } from 'bullmq';
import type Redis from 'ioredis';
import { Repository } from 'typeorm';
import { AuthAuditService } from '../auth/auth-audit.service.js';
import { User } from '../auth/entities/user.entity.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { RbacService } from '../rbac/rbac.service.js';
import type { Vertical } from './mcp-access.js';
import {
  ApprovalStateError,
  McpActionStore,
  type ActionPlan,
  type ActionRecord,
} from './mcp-action-store.js';
import {
  MAX_COMPAT_ROWS,
  mergeFitment,
  type FitmentProposal,
  type ReviseProposal,
  MAX_PHOTOS,
  MAX_SELECTION,
  PRICE_FIELD,
  type ImageProposal,
  type ProposalItem,
} from './mcp-action-tools.js';
import { McpImageStager } from './mcp-image-stager.js';
import { STORE_PUBLISH_CHUNK } from './mcp-store-list-tools.js';
import {
  InternalApiError,
  McpInternalApi,
  type QueryValue,
} from './mcp-internal-api.js';
import {
  MCP_CONNECT_PERMISSION,
  MCP_WRITE_PERMISSION,
  McpConfig,
} from './mcp.config.js';

export const MCP_ACTIONS_QUEUE = 'mcp-actions';

const SEARCH_BASE: Record<Vertical, string> = {
  automotive: '/listings/search',
  fashion: '/fashion/catalog/search',
  business_industrial: '/business-industrial/catalog/search',
};
const CATALOG_BASE: Record<Exclude<Vertical, 'automotive'>, string> = {
  fashion: '/fashion/catalog/products',
  business_industrial: '/business-industrial/catalog/products',
};
const PAGE = 500;
const PUBLISH_CHUNK = 500;
const STUDIO_CHUNK = 5_000;
/** Spacing of the run's own API calls: about 75 a minute. */
const MIN_INTERVAL_MS = 800;
const RATE_LIMIT_WAIT_MS = 60_000;
const MAX_RATE_LIMIT_WAITS = 90;
const SAVE_EVERY = 25;
const IDS = 'mcp:act:ids:';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class RunStopped extends Error {}
/** Stops the whole run (allowance low, access lost), not just one item. */
class RunHalt extends RunStopped {}

/**
 * Runs approved MCP actions in the background, one at a time, as the user
 * who approved them. Every change is a call to the regular API with that
 * user's own permissions, store access and validation. Calls are spaced and
 * use their own rate-limit bucket (X-Forwarded-For "mcp-run:<user>"), so a
 * long run cannot exhaust the limits of the user's web session; on HTTP 429
 * the run waits and retries.
 *
 * Restart-safe: the item ids are saved before the first change and
 * progress is saved as it goes, so a restarted job resumes where it
 * stopped. Publish chunks carry idempotency keys.
 */
@Injectable()
export class McpActionRunner {
  private readonly logger = new Logger(McpActionRunner.name);

  constructor(
    private readonly store: McpActionStore,
    private readonly api: McpInternalApi,
    private readonly rbac: RbacService,
    private readonly cfg: McpConfig,
    private readonly audit: AuthAuditService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @Inject(APP_REDIS) private readonly redis: Redis,
    @InjectQueue(MCP_ACTIONS_QUEUE) private readonly queue: Queue,
    private readonly stager: McpImageStager,
  ) {}

  /** Creates the run of an approved plan and queues it. */
  async start(userId: string, plan: ActionPlan): Promise<string> {
    if (!this.cfg.actionsEnabled) {
      throw new ApprovalStateError(
        'AI assistant actions are switched off on this server (MCP_ACTIONS_ENABLED)',
        503,
      );
    }
    const active = await this.store.activeAction(userId);
    if (active) {
      throw new ApprovalStateError(
        `Another action is still running (${active.title}). Wait for it or cancel it first.`,
      );
    }
    const record = await this.store.createAction(userId, plan);
    await this.queue.add(
      'run',
      { actionId: record.id },
      {
        jobId: record.id,
        attempts: 1,
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    );
    return record.id;
  }

  async cancel(userId: string, actionId: string): Promise<ActionRecord> {
    const record = await this.store.getAction(actionId, userId);
    if (!record) throw new ApprovalStateError('Unknown action', 404);
    if (['done', 'failed', 'cancelled'].includes(record.status)) return record;
    await this.store.requestCancel(actionId);
    if (record.status === 'queued') {
      record.status = 'cancelled';
      record.finishedAt = new Date().toISOString();
      await this.store.saveAction(record);
    } else {
      record.notes.push('Stop requested; it stops after the current item.');
    }
    return record;
  }

  async run(actionId: string): Promise<void> {
    const record = await this.store.getAction(actionId);
    if (!record || ['done', 'failed', 'cancelled'].includes(record.status)) {
      return;
    }
    let lastCall = 0;
    let user: User | null = null;
    try {
      user = await this.users.findOne({
        where: { id: record.userId, active: true },
      });
      if (!user || user.passwordChangeRequired) {
        throw new RunStopped('The user is inactive or must change password');
      }
      const perms = await this.rbac.getPermissionKeysForUser(user.id);
      if (
        !perms.has(MCP_CONNECT_PERMISSION) ||
        !perms.has(MCP_WRITE_PERMISSION)
      ) {
        throw new RunStopped(
          'The user no longer has permission to let AI assistants make changes',
        );
      }
      if (!this.cfg.actionsEnabled) {
        throw new RunStopped('AI assistant actions are switched off');
      }
      const runUser = user;
      const call = async (
        method: 'GET' | 'POST' | 'PATCH' | 'PUT',
        path: string,
        opts: { query?: Record<string, QueryValue>; body?: unknown } = {},
      ): Promise<unknown> => {
        for (let waits = 0; ; waits++) {
          const gap = lastCall + MIN_INTERVAL_MS - Date.now();
          if (gap > 0) await sleep(gap);
          lastCall = Date.now();
          try {
            return await this.api.request(runUser, method, path, {
              ...opts,
              forwardedFor: `mcp-run:${runUser.id}`,
            });
          } catch (err) {
            if (
              err instanceof InternalApiError &&
              err.status === 429 &&
              waits < MAX_RATE_LIMIT_WAITS
            ) {
              await sleep(RATE_LIMIT_WAIT_MS);
              continue;
            }
            throw err;
          }
        }
      };

      if (record.kind === 'pim_suggestions') {
        await this.runPim(record, call);
      } else if (record.kind === 'store_desk') {
        record.status = 'running';
        await this.store.saveAction(record);
        await this.runStoreDesk(record, call);
      } else if (record.kind.startsWith('store_')) {
        record.status = 'running';
        await this.store.saveAction(record);
        await this.runStoreList(record, call);
      } else {
        record.status = 'selecting';
        await this.store.saveAction(record);
        const ids = await this.itemIds(record, call);
        record.status = 'running';
        record.total = ids.length;
        await this.store.saveAction(record);
        if (record.kind === 'publish') {
          await this.runPublish(record, ids, call);
        } else if (record.kind === 'fitment') {
          await this.runFitment(record, ids, call);
        } else if (record.kind === 'revise_fitment') {
          await this.runReviseFitment(record, ids, call);
        } else if (record.kind === 'images') {
          await this.runImages(record, ids, call);
        } else if (record.kind === 'enrich') {
          const byId = new Map(
            (record.params.items as unknown as ProposalItem[]).map((item) => [
              item.id,
              item.changes,
            ]),
          );
          await this.runUpdate(record, ids, call, (id) => byId.get(id) ?? {});
        } else {
          const same = record.params.changes as unknown as Changes;
          await this.runUpdate(record, ids, call, () => same);
        }
      }
      if (await this.store.cancelRequested(record.id)) {
        record.status = 'cancelled';
      } else {
        record.status =
          record.total > 0 && record.failed >= record.total ? 'failed' : 'done';
      }
    } catch (err) {
      const message =
        err instanceof RunStopped || err instanceof InternalApiError
          ? err.message
          : 'Internal error';
      if (!(err instanceof RunStopped || err instanceof InternalApiError)) {
        this.logger.error(
          `MCP action ${record.id} failed: ${(err as Error).message}`,
          (err as Error).stack,
        );
      }
      record.status = (await this.store.cancelRequested(record.id))
        ? 'cancelled'
        : 'failed';
      record.errors.unshift({ message });
    }
    record.finishedAt = new Date().toISOString();
    await this.store.saveAction(record);
    await this.audit.log('mcp.action_finished', {
      actorId: record.userId,
      entityType: 'mcp_action',
      entityId: record.id,
      metadata: {
        kind: record.kind,
        vertical: record.vertical,
        status: record.status,
        total: record.total,
        done: record.done,
        failed: record.failed,
        jobIds: record.jobIds.slice(0, 50),
      },
    });
    this.logger.log(
      `MCP action ${record.id} ${record.kind} user=${record.userId} ${record.status} done=${record.done} failed=${record.failed}`,
    );
  }

  // ── Selection snapshot ──────────────────────────────────────────────

  /** The item ids, taken once before the first change and kept for resume. */
  private async itemIds(record: ActionRecord, call: Caller): Promise<string[]> {
    const saved = await this.redis.get(IDS + record.id);
    if (saved) return JSON.parse(saved) as string[];
    if (
      record.kind === 'enrich' ||
      record.kind === 'images' ||
      record.kind === 'fitment' ||
      record.kind === 'revise_fitment'
    ) {
      return (record.params.items as unknown as { id: string }[]).map(
        (i) => i.id,
      );
    }
    const sel = record.selection;
    if (!sel) throw new RunStopped('The action has no selection');
    let ids: string[];
    if (sel.ids?.length) {
      ids = sel.ids;
    } else {
      const seen = new Set<string>();
      const limit = Math.ceil(record.previewTotal * 1.1) + 50;
      for (let offset = 0; ; offset += PAGE) {
        await this.stopIfCancelled(record);
        const body = (await call('GET', SEARCH_BASE[sel.vertical], {
          query: { ...sel.filter, limit: PAGE, offset, sort: 'sku_asc' },
        })) as { items?: { id?: unknown }[] };
        const items = body.items ?? [];
        for (const item of items) {
          if (typeof item.id === 'string') seen.add(item.id);
        }
        if (seen.size > limit || seen.size > MAX_SELECTION) {
          throw new RunStopped(
            `The selection grew from ${record.previewTotal} to more than ${seen.size} items since it was approved; nothing was changed. Prepare it again.`,
          );
        }
        if (items.length < PAGE) break;
      }
      ids = [...seen];
    }
    await this.redis.set(
      IDS + record.id,
      JSON.stringify(ids),
      'EX',
      14 * 24 * 3600,
    );
    return ids;
  }

  private async stopIfCancelled(record: ActionRecord) {
    if (await this.store.cancelRequested(record.id)) {
      throw new RunStopped('Stopped by the user');
    }
  }

  // ── Publish ─────────────────────────────────────────────────────────

  private async runPublish(
    record: ActionRecord,
    ids: string[],
    call: Caller,
  ): Promise<void> {
    const p = record.params;
    const vertical = record.vertical!;
    const chunk = vertical === 'fashion' ? STUDIO_CHUNK : PUBLISH_CHUNK;
    const start = record.done + record.failed;
    for (let i = start; i < ids.length; i += chunk) {
      if (await this.store.cancelRequested(record.id)) return;
      const part = ids.slice(i, i + chunk);
      const key = `mcp-${record.id}-${i}`;
      try {
        if (vertical === 'fashion') {
          const res = (await call('POST', '/fashion/publish-studio/runs', {
            body: {
              organizationId: record.workspaceId,
              catalogProductIds: part,
              dryRun: p.dryRun === true,
              targets: (p.ebayAccountIds as string[]).map((ebayAccountId) => ({
                ebayAccountId,
                marketplaceId: p.marketplaceId,
              })),
              onExisting: p.onExisting ?? 'skip',
              ...(p.onExisting === 'update' &&
              (p.updateFields as string[]).length
                ? { updateFields: p.updateFields }
                : {}),
              // The assistant wrote the details; Studio's own AI is not used.
              skipAi: true,
              confirmAuthenticity: p.confirmAuthenticity === true,
            },
          })) as {
            runs?: { batchId?: string }[];
            picked?: number;
            notPicked?: string[];
          };
          for (const run of res.runs ?? []) {
            if (run.batchId) record.jobIds.push(`studio:${run.batchId}`);
          }
          const notPicked = res.notPicked ?? [];
          record.failed += notPicked.length;
          record.done += part.length - notPicked.length;
          if (notPicked.length) {
            record.notes.push(
              `${notPicked.length} items were not picked (in another active run, held for review, or not eligible).`,
            );
            for (const id of notPicked.slice(0, 20)) {
              record.errors.push({ item: id, message: 'not picked' });
            }
          }
        } else {
          const path =
            vertical === 'automotive'
              ? '/ebay/listings/publish-bulk'
              : '/business-industrial/ebay/listings/publish-bulk';
          const body: Record<string, unknown> = {
            listingIds: part,
            storeIds: p.storeIds,
            idempotencyKey: key,
          };
          if (record.workspaceId) body.organizationId = record.workspaceId;
          if (vertical === 'business_industrial') {
            if (p.fulfillmentPolicyName)
              body.requestedFulfillmentPolicyName = p.fulfillmentPolicyName;
            if (p.paymentPolicyName)
              body.requestedPaymentPolicyName = p.paymentPolicyName;
            if (p.returnPolicyName)
              body.requestedReturnPolicyName = p.returnPolicyName;
          }
          const res = (await call('POST', path, { body })) as {
            jobId?: string;
            skipped?: { listingId?: string; reason?: string }[];
          };
          if (res.jobId) record.jobIds.push(`${vertical}:${res.jobId}`);
          const skipped = new Set(
            (res.skipped ?? []).map((s) => s.listingId).filter(Boolean),
          );
          record.failed += skipped.size;
          record.done += part.length - skipped.size;
          for (const s of (res.skipped ?? []).slice(0, 20)) {
            record.errors.push({
              item: s.listingId,
              message: s.reason ?? 'skipped',
            });
          }
        }
      } catch (err) {
        if (!(err instanceof InternalApiError)) throw err;
        // A refusal (limit reached, no access, not approved) applies to
        // every later chunk as well: stop instead of repeating it.
        record.failed += part.length;
        record.errors.push({ message: err.message });
        if (err.status < 500) {
          record.notes.push(
            `Stopped after ${i} of ${ids.length} items: the publish route refused the request.`,
          );
          throw new RunStopped(err.message);
        }
      }
      await this.store.saveAction(record);
    }
    record.notes.push(
      'Handed to the eBay publish queue; listings go live as the queue works through them. Check them with get_action_status includeJobs=true.',
    );
  }

  // ── Field edits ─────────────────────────────────────────────────────

  private async runUpdate(
    record: ActionRecord,
    ids: string[],
    call: Caller,
    changesFor: (id: string) => Changes,
  ): Promise<void> {
    const vertical = record.vertical!;
    const priceField = PRICE_FIELD[vertical];
    const maxPct = this.cfg.maxPriceChangePct;
    const start = record.done + record.failed;
    for (let i = start; i < ids.length; i++) {
      if (await this.store.cancelRequested(record.id)) return;
      const id = ids[i];
      const changes = changesFor(id);
      const newPrice =
        changes[priceField] !== undefined ? Number(changes[priceField]) : null;
      try {
        if (!Object.keys(changes).length) {
          throw new RunStopped('No changes for this item');
        }
        if (vertical === 'automotive') {
          await this.updateListing(id, changes, newPrice, maxPct, call);
        } else {
          const base = `${CATALOG_BASE[vertical]}/${id}`;
          const query = { organizationId: record.workspaceId };
          const body: Changes = { ...changes };
          const attrs = changes.verticalAttributes;
          if (newPrice !== null || attrs) {
            const item = (await call('GET', base, { query })) as {
              price?: number | null;
              verticalAttributes?: Record<string, unknown> | null;
            };
            if (newPrice !== null) {
              assertPriceStep(item.price ?? null, newPrice, maxPct);
            }
            // The fashion route replaces item specifics as a whole: keep
            // every existing key and only set the ones proposed.
            if (attrs && typeof attrs === 'object') {
              body.verticalAttributes = {
                ...(item.verticalAttributes ?? {}),
                ...attrs,
              } as Record<string, string | string[]>;
            }
          }
          await call('PATCH', base, { query, body });
        }
        record.done++;
      } catch (err) {
        if (!(err instanceof InternalApiError || err instanceof RunStopped)) {
          throw err;
        }
        record.failed++;
        record.errors.push({ item: id, message: err.message });
        // The same 401/403 would repeat for every item.
        if (
          err instanceof InternalApiError &&
          [401, 403].includes(err.status)
        ) {
          throw new RunStopped(err.message);
        }
      }
      if ((i + 1) % SAVE_EVERY === 0) await this.store.saveAction(record);
    }
  }

  private async updateListing(
    id: string,
    changes: Changes,
    newPrice: number | null,
    maxPct: number,
    call: Caller,
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = (await call('GET', `/listings/${id}`)) as {
        listing?: { version?: number; startPrice?: string | null };
      };
      const listing = res.listing;
      if (!listing?.version) throw new RunStopped('Listing not found');
      if (newPrice !== null) {
        assertPriceStep(
          listing.startPrice != null ? Number(listing.startPrice) : null,
          newPrice,
          maxPct,
        );
      }
      try {
        await call('PUT', `/listings/${id}`, {
          body: { ...changes, version: listing.version },
        });
        return;
      } catch (err) {
        // Someone else saved it in between: read the new version once.
        if (err instanceof InternalApiError && err.status === 409 && !attempt) {
          continue;
        }
        throw err;
      }
    }
  }

  // ── Fitment ─────────────────────────────────────────────────────────

  /**
   * Writes the MVL-accepted vehicle rows into the catalogue product's
   * fitmentData (merged with or replacing the current rows), through the
   * regular catalogue product route as the user.
   */
  private async runFitment(
    record: ActionRecord,
    ids: string[],
    call: Caller,
  ): Promise<void> {
    const byId = new Map(
      (record.params.items as unknown as FitmentProposal[]).map((i) => [
        i.id,
        i,
      ]),
    );
    const start = record.done + record.failed;
    for (let i = start; i < ids.length; i++) {
      if (await this.store.cancelRequested(record.id)) return;
      const proposal = byId.get(ids[i]);
      if (!proposal) continue;
      let saved = false;
      try {
        const path = `/catalog-products/${proposal.catalogProductId}`;
        const product = (await call('GET', path)) as {
          fitmentData?: Record<string, unknown>[] | null;
          fitmentRows?: Record<string, unknown>[] | null;
        };
        // Publishing prefers MVL-valid fitmentRows over fitmentData, so both
        // columns get the same list; otherwise products that already had
        // valid fitmentRows would ignore the new vehicles.
        const next =
          proposal.mode === 'replace'
            ? proposal.rows
            : mergeFitment(
                mergeFitment(
                  product.fitmentData ?? [],
                  product.fitmentRows ?? [],
                ),
                proposal.rows,
              );
        const publishable = next.filter(
          (r) =>
            (typeof (r.MvlStatus ?? r.mvlStatus) === 'string'
              ? String(r.MvlStatus ?? r.mvlStatus)
              : ''
            ).toLowerCase() !== 'rejected',
        ).length;
        if (publishable > MAX_COMPAT_ROWS) {
          throw new RunStopped(
            `would have ${publishable} vehicle rows; eBay allows ${MAX_COMPAT_ROWS}`,
          );
        }
        await call('PATCH', path, {
          body: { fitmentData: next, fitmentRows: next },
        });
        record.done++;
        saved = true;
      } catch (err) {
        if (!(err instanceof InternalApiError || err instanceof RunStopped)) {
          throw err;
        }
        record.failed++;
        record.errors.push({ item: proposal.id, message: err.message });
        if (
          err instanceof InternalApiError &&
          [401, 403].includes(err.status)
        ) {
          throw new RunStopped(err.message);
        }
      }
      // The fitment is saved; now its live listings (a RunHalt ends the run).
      if (saved && record.params.reviseLive === true) {
        await this.reviseProduct(
          record,
          proposal.id,
          proposal.catalogProductId,
          call,
        );
      }
      if ((i + 1) % SAVE_EVERY === 0) await this.store.saveAction(record);
    }
  }

  // ── Live listing revisions ──────────────────────────────────────────

  /** Revises each live listing of a product, one per call (resumable). */
  private async reviseProduct(
    record: ActionRecord,
    itemId: string,
    catalogProductId: string,
    call: Caller,
  ): Promise<void> {
    const marketplace =
      typeof record.params.marketplace === 'string'
        ? record.params.marketplace
        : 'US';
    const base = `/ebay-fitment/products/${catalogProductId}`;
    const res = (await call('GET', `${base}/targets`, {
      query: { marketplace },
    })) as {
      targets?: {
        itemId: string;
        access?: boolean;
        revisable?: boolean;
        skipReason?: string;
      }[];
    };
    const counts = (record.params.liveCounts ?? {
      revised: 0,
      failed: 0,
      ended: 0,
    }) as Record<string, number>;
    const all = res.targets ?? [];
    for (const t of all) {
      if ((t.revisable ?? t.access) || !t.access) continue;
      counts.skipped = (counts.skipped ?? 0) + 1;
      record.errors.push({
        item: `${itemId} / eBay ${t.itemId}`,
        message: `not revised: ${t.skipReason ?? 'not confirmed as the same part'}`,
      });
    }
    for (const target of all.filter((t) => t.revisable ?? t.access)) {
      if (await this.store.cancelRequested(record.id)) return;
      try {
        const out = (await call('POST', `${base}/revise`, {
          body: { marketplace, itemIds: [target.itemId] },
        })) as { results?: { status: string; message?: string }[] };
        const r = out.results?.[0];
        if (r?.status === 'revised') counts.revised++;
        else {
          if (r?.status === 'ended') counts.ended++;
          else counts.failed++;
          record.errors.push({
            item: `${itemId} / eBay ${target.itemId}`,
            message: r?.message ?? r?.status ?? 'not revised',
          });
        }
      } catch (err) {
        if (!(err instanceof InternalApiError)) throw err;
        // Allowance low (503) or no access (401/403): stop the whole run.
        if ([401, 403, 503].includes(err.status)) {
          record.params.liveCounts = counts;
          throw new RunHalt(err.message);
        }
        counts.failed++;
        record.errors.push({
          item: `${itemId} / eBay ${target.itemId}`,
          message: err.message,
        });
      }
    }
    record.params.liveCounts = counts;
    record.notes = record.notes.filter(
      (n) => !n.startsWith('Live eBay listings:'),
    );
    record.notes.push(
      `Live eBay listings: ${counts.revised} revised, ${counts.failed} failed, ${counts.ended} ended, ${counts.skipped ?? 0} skipped (part number not in title).`,
    );
  }

  private async runReviseFitment(
    record: ActionRecord,
    ids: string[],
    call: Caller,
  ): Promise<void> {
    const byId = new Map(
      (record.params.items as unknown as ReviseProposal[]).map((i) => [
        i.id,
        i,
      ]),
    );
    const start = record.done + record.failed;
    for (let i = start; i < ids.length; i++) {
      if (await this.store.cancelRequested(record.id)) return;
      const item = byId.get(ids[i]);
      if (!item) continue;
      try {
        await this.reviseProduct(record, item.id, item.catalogProductId, call);
        record.done++;
      } catch (err) {
        if (!(err instanceof InternalApiError || err instanceof RunStopped)) {
          throw err;
        }
        if (err instanceof RunHalt) throw err;
        record.failed++;
        record.errors.push({ item: item.id, message: err.message });
      }
      await this.store.saveAction(record);
    }
  }

  // ── Photos ──────────────────────────────────────────────────────────

  /**
   * Attaches staged photos. Each stored image first gets the standard WebP
   * variant job (the same queue catalogue imports and uploads use), then
   * the item's photo list is updated through the vertical's own route.
   */
  private async runImages(
    record: ActionRecord,
    ids: string[],
    call: Caller,
  ): Promise<void> {
    const vertical = record.vertical!;
    const byId = new Map(
      (record.params.items as unknown as ImageProposal[]).map((i) => [i.id, i]),
    );
    const start = record.done + record.failed;
    for (let i = start; i < ids.length; i++) {
      if (await this.store.cancelRequested(record.id)) return;
      const proposal = byId.get(ids[i]);
      if (!proposal) continue;
      try {
        await this.stager.queueVariants(proposal.images.map((img) => img.key));
        const added = proposal.images.map((img) => img.url);
        if (vertical === 'automotive') {
          await call('PATCH', `/inventory/listings/${proposal.id}/images`, {
            body: { imageUrls: added },
          });
          if (proposal.position === 'start') {
            const res = (await call('GET', `/listings/${proposal.id}`)) as {
              listing?: { itemPhotoUrl?: string | null };
            };
            const current = (res.listing?.itemPhotoUrl ?? '')
              .split('|')
              .map((u) => u.trim())
              .filter(Boolean);
            const front = current.filter((u) => added.includes(u));
            const rest = current.filter((u) => !added.includes(u));
            if (front.length) {
              await call(
                'PATCH',
                `/inventory/listings/${proposal.id}/images/reorder`,
                {
                  body: { imageUrls: [...front, ...rest] },
                },
              );
            }
          }
        } else {
          const base = `${CATALOG_BASE[vertical]}/${proposal.id}`;
          const query = { organizationId: record.workspaceId };
          const item = (await call('GET', base, { query })) as {
            imageUrls?: string[];
          };
          const current = item.imageUrls ?? [];
          const fresh = added.filter((u) => !current.includes(u));
          const next =
            proposal.position === 'start'
              ? [...fresh, ...current]
              : [...current, ...fresh];
          if (next.length > MAX_PHOTOS) {
            throw new RunStopped(
              `would have ${next.length} photos; ${vertical} items hold at most ${MAX_PHOTOS}`,
            );
          }
          if (fresh.length) {
            await call('PATCH', base, { query, body: { imageUrls: next } });
          }
        }
        record.done++;
      } catch (err) {
        if (!(err instanceof InternalApiError || err instanceof RunStopped)) {
          throw err;
        }
        record.failed++;
        record.errors.push({ item: proposal.id, message: err.message });
        if (
          err instanceof InternalApiError &&
          [401, 403].includes(err.status)
        ) {
          throw new RunStopped(err.message);
        }
      }
      await this.store.saveAction(record);
    }
  }

  // ── Store workspace, every vertical ─────────────────────────────────

  /**
   * Sends what a store desk tool prepared: one call per step, through the
   * routes the store's page uses, so rights, the price floor and the log are
   * the page's own. A step is never sent twice: one that was under way when
   * the process stopped is reported as not certain instead.
   */
  private async runStoreDesk(
    record: ActionRecord,
    call: Caller,
  ): Promise<void> {
    const steps = (record.params.calls ?? []) as unknown as Array<{
      path: string;
      body: Record<string, unknown>;
      what: string;
    }>;
    record.total = steps.length;
    const started = Number(record.params.started ?? 0);
    if (started > record.done + record.failed) {
      record.failed += 1;
      record.errors.push({
        item: steps[started - 1]?.what,
        message:
          'Interrupted while it was being sent. Check on eBay whether it went through before trying again.',
      });
    }
    for (let i = record.done + record.failed; i < steps.length; i++) {
      if (await this.store.cancelRequested(record.id)) return;
      const step = steps[i];
      if (!STORE_DESK_PATH.test(step.path))
        throw new RunStopped('This action names an address it may not call');
      record.params.started = i + 1;
      await this.store.saveAction(record);
      try {
        const res = (await call('POST', step.path, {
          body: { ...step.body, organizationId: record.workspaceId },
        })) as { result?: string; queued?: number; skipped?: number } | null;
        record.done += 1;
        if (res?.result) record.notes.push(`${step.what}: ${res.result}`);
        else if (res?.queued != null)
          record.notes.push(
            `${step.what}: ${res.queued} being sent to eBay${res.skipped ? `, ${res.skipped} skipped (a change was already waiting)` : ''}. The result of each is under Changes in the store.`,
          );
      } catch (err) {
        record.failed += 1;
        record.errors.push({
          item: step.what,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      await this.store.saveAction(record);
    }
  }

  // ── Store lists ─────────────────────────────────────────────────────

  /** One store's list, through the routes its page uses. */
  private async runStoreList(
    record: ActionRecord,
    call: Caller,
  ): Promise<void> {
    const p = record.params;
    const base = `/store-lists/${p.storeId as string}`;
    const organizationId = record.workspaceId;
    const ids = (p.ids ?? []) as string[];

    if (record.kind === 'store_add') {
      const res = (await call('POST', `${base}/items`, {
        body: { organizationId, catalogProductIds: ids },
      })) as {
        added: number;
        alreadyInList: number;
        /** Missing until "one part number once per store" (#167) is live. */
        samePart?: { sku: string | null; sameAs: string | null }[];
        blocked: { sku: string | null; reason: string }[];
      };
      record.done = res.added + res.alreadyInList;
      record.failed = record.total - record.done;
      for (const s of res.samePart ?? [])
        record.errors.push({
          item: s.sku ?? undefined,
          message: `left out: the same part as ${s.sameAs ?? 'another SKU'} in this list`,
        });
      for (const b of res.blocked)
        record.errors.push({ item: b.sku ?? undefined, message: b.reason });
      return;
    }

    if (record.kind === 'store_content') {
      const path = `${base}/imports/${p.importId as string}`;
      type Import = { status: string; counts: { applied: number } };
      let saved: Import;
      try {
        saved = (await call('POST', `${path}/apply`, {
          body: { organizationId, confirmLow: p.allowLowPrices === true },
        })) as Import;
      } catch (err) {
        // 409: already saved, by this run before a restart.
        if (!(err instanceof InternalApiError) || err.status !== 409) throw err;
        saved = (
          (await call('GET', path, { query: { organizationId } })) as {
            import: Import;
          }
        ).import;
        if (saved.status !== 'applied') throw err;
      }
      record.done = saved.counts.applied;
      record.failed = Math.max(0, record.total - record.done);
      if (record.failed)
        record.notes.push(
          `${record.failed} not saved: changed or taken off the list since the proposal.`,
        );
      record.notes.push(
        'To undo: Store lists, the store, Import, Earlier imports. Listings already on eBay were not changed.',
      );
      return;
    }

    for (let i = record.done + record.failed; i < ids.length; ) {
      if (await this.store.cancelRequested(record.id)) return;
      const part = ids.slice(i, i + STORE_PUBLISH_CHUNK);
      try {
        const res = (await call('POST', `${base}/publish`, {
          body: { organizationId, catalogProductIds: part },
        })) as {
          queued: number;
          jobId: string | null;
          held: { sku: string | null; reasons: string[] }[];
          alreadyLive: number;
          publishing: number;
        };
        if (res.jobId) record.jobIds.push(`automotive:${res.jobId}`);
        const done = Math.min(
          part.length,
          res.queued + res.alreadyLive + res.publishing,
        );
        record.done += done;
        record.failed += part.length - done;
        for (const h of res.held)
          record.errors.push({
            item: h.sku ?? undefined,
            message: h.reasons.join('; '),
          });
      } catch (err) {
        if (!(err instanceof InternalApiError)) throw err;
        record.failed += part.length;
        // A refusal (no access, login expired) would repeat for every part.
        if (err.status < 500) throw err;
        record.errors.push({
          message: `${err.message}. ${part.length} parts may still have been sent; look at their stage in the store list.`,
        });
      }
      i += part.length;
      await this.store.saveAction(record);
    }
    record.notes.push(
      'Sent to the eBay publish queue. The store list shows each part as Live or Failed as eBay answers; get_action_status with includeJobs=true counts them.',
    );
  }

  // ── PIM suggestions ─────────────────────────────────────────────────

  private async runPim(record: ActionRecord, call: Caller): Promise<void> {
    const p = record.params;
    record.status = 'running';
    await this.store.saveAction(record);
    const body: Record<string, unknown> = p.rule
      ? { rule: p.rule }
      : { ids: p.ids };
    if (p.minConfidence !== undefined) body.minConfidence = p.minConfidence;
    const res = (await call(
      'POST',
      `/pim/suggestions/${p.decision === 'reject' ? 'reject' : 'apply'}`,
      { body },
    )) as { applied?: number; rejected?: number; analysisStarted?: boolean };
    record.done = Number(res.applied ?? res.rejected ?? 0);
    record.total = Math.max(record.total, record.done);
    if (res.analysisStarted) {
      record.notes.push('A new PIM analysis started.');
    }
  }
}

type Changes = Record<
  string,
  string | number | Record<string, string | string[]>
>;

/** Only a store's own workspace routes; anything else in a plan is refused. */
export const STORE_DESK_PATH =
  /^\/store-workspace\/(auto-parts|fashion|business-industrial)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[a-z/-]+$/;

type Caller = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  opts?: { query?: Record<string, QueryValue>; body?: unknown },
) => Promise<unknown>;

/** Refuses a price change larger than maxPct of the current price. */
export function assertPriceStep(
  current: number | null,
  next: number,
  maxPct: number,
): void {
  if (current === null || !Number.isFinite(current) || current <= 0) {
    throw new RunStopped('No current price to compare with; price not changed');
  }
  const pct = (Math.abs(next - current) / current) * 100;
  if (pct > maxPct) {
    throw new RunStopped(
      `Price change ${current} → ${next} is ${pct.toFixed(0)}%, above the ${maxPct}% limit`,
    );
  }
}

/** BullMQ worker for MCP actions: one run at a time across the server. */
@Processor(MCP_ACTIONS_QUEUE, { concurrency: 1 })
export class McpActionProcessor extends WorkerHost {
  constructor(private readonly runner: McpActionRunner) {
    super();
  }

  async process(job: Job<{ actionId: string }>): Promise<void> {
    await this.runner.run(job.data.actionId);
  }
}
