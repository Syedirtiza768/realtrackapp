import { type Args, ToolArgumentError } from './mcp-args.js';
import { verticalsFor, type Vertical } from './mcp-access.js';
import {
  APPROVAL_TTL_SECONDS,
  type ActionPlan,
  type ActionRecord,
  type McpActionStore,
  type Selection,
} from './mcp-action-store.js';
import type { QueryValue } from './mcp-internal-api.js';
import {
  ImageStageError,
  type McpImageStager,
  type StagedImage,
} from './mcp-image-stager.js';
import { sanitize } from './mcp-output.js';
import {
  catalogSearchSchema,
  object,
  type ToolCallContext,
  type ToolDefinition,
} from './mcp-tool-kit.js';

/**
 * Selection and run-tracking tools shared by every MCP action (2026-12-19).
 *
 * The flow:
 *  1. select_catalog_items saves a filter (any size) or an id list.
 *  2. An action tool prepares a plan and returns a preview and an approval
 *     link. Nothing changes.
 *  3. The user opens the link in the Omni Core web app, signed in, and
 *     approves or rejects. The assistant cannot approve: the approval routes
 *     refuse the tokens it acts with, and it never holds an approval secret,
 *     so text injected into data it reads cannot make a change happen.
 *  4. The approved plan runs in the background exactly as previewed;
 *     get_action_status follows it, cancel_action stops it.
 */

export interface ActionHost {
  get(
    ctx: ToolCallContext,
    path: string,
    query?: Record<string, QueryValue>,
  ): Promise<unknown>;
  catalogRequest(
    args: Args,
    ctx: ToolCallContext,
  ): { vertical: Vertical; base: string; query: Record<string, QueryValue> };
  workspaceFor(args: Args, ctx: ToolCallContext): Promise<string>;
  /** A read-only POST (a check that changes nothing), as the user. */
  post(ctx: ToolCallContext, path: string, body: unknown): Promise<unknown>;
  store: McpActionStore;
  stager: McpImageStager;
  approvalUrl(id?: string): string;
  /** Throws a tool error when the action tools are switched off. */
  assertActionsEnabled(): void;
  cancelAction(ctx: ToolCallContext, id: string): Promise<ActionRecord>;
}

/** Largest selection an action will process in one run. */
export const MAX_SELECTION = 50_000;
/** Largest explicit id list accepted in one call. */
const MAX_IDS = 2_000;

/**
 * Saves a prepared plan for approval in the web app and returns what the
 * assistant shows the user. Nothing changes until the user approves it.
 */
export async function prepareAction(
  host: ActionHost,
  ctx: ToolCallContext,
  plan: ActionPlan,
): Promise<unknown> {
  host.assertActionsEnabled();
  const approval = await host.store.createApproval(
    ctx.user.id,
    plan,
    ctx.clientId,
  );
  return {
    nothingChangedYet: true,
    preview: plan.summary,
    approvalUrl: host.approvalUrl(approval.id),
    approvalId: approval.id,
    expiresInMinutes: APPROVAL_TTL_SECONDS / 60,
    instructions:
      'Nothing has changed. Tell the user in plain words what this will do (what, how many, where, any warnings) and give them the approvalUrl. They must open it in the Omni Core web app, signed in, and approve it there; you cannot approve it. After they approve, follow it with get_action_status (without actionId it lists their latest runs).',
  };
}

/** Loads a selection of this user, or throws a tool error. */
export async function loadSelection(
  host: ActionHost,
  ctx: ToolCallContext,
  id: string,
): Promise<Selection> {
  const selection = await host.store.getSelection(id, ctx.user.id);
  if (!selection) {
    throw new ToolArgumentError(
      'Unknown or expired selectionId (selections last 24 hours). Make a new one with select_catalog_items.',
    );
  }
  if (!verticalsFor(ctx.permissions).includes(selection.vertical)) {
    throw new ToolArgumentError(
      `You no longer have access to the ${selection.vertical} catalog`,
    );
  }
  return selection;
}

const txt = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;

function sampleOf(items: Record<string, unknown>[] | undefined) {
  return (items ?? []).slice(0, 5).map((item) => ({
    id: String(item.id),
    title: txt(item.title),
    sku: txt(item.customLabelSku ?? item.sku),
  }));
}

/** What a run report shows; long error lists are cut. */
export function actionView(record: ActionRecord) {
  return sanitize(
    {
      actionId: record.id,
      title: record.title,
      kind: record.kind,
      vertical: record.vertical,
      status: record.status,
      progress: {
        total: record.total,
        done: record.done,
        failed: record.failed,
      },
      publishJobIds: record.jobIds,
      notes: record.notes,
      errors: record.errors.slice(0, 25),
      moreErrors: Math.max(0, record.errors.length - 25),
      createdAt: record.createdAt,
      finishedAt: record.finishedAt,
    },
    { maxString: 500 },
  );
}

/** Counts of a list of rows by their `status` (or `state`) field. */
function countBy(rows: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const r = row as Record<string, unknown>;
    const raw = r.status ?? r.state;
    const key = typeof raw === 'string' ? raw : 'unknown';
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/** Status of one publish job a run created ("<vertical>:<id>" or "studio:<id>"). */
async function jobStatus(
  host: ActionHost,
  ctx: ToolCallContext,
  ref: string,
  workspaceId?: string,
): Promise<Record<string, unknown>> {
  const [kind, id] = ref.split(':');
  try {
    if (kind === 'studio') {
      const r = (await host.get(ctx, `/fashion/publish-studio/runs/${id}`, {
        organizationId: workspaceId,
      })) as { batch?: { status?: string }; totals?: unknown };
      return { ref, status: r.batch?.status, itemStates: r.totals };
    }
    if (kind === 'business_industrial') {
      const r = (await host.get(
        ctx,
        `/business-industrial/ebay/listing-jobs/${id}`,
        { organizationId: workspaceId },
      )) as { status?: string; targets?: unknown };
      return { ref, status: r.status, targets: countBy(r.targets) };
    }
    const [job, targets] = await Promise.all([
      host.get(ctx, `/ebay/listing-jobs/${id}`) as Promise<{
        status?: string;
      }>,
      host.get(ctx, `/ebay/listing-jobs/${id}/targets`),
    ]);
    return { ref, status: job.status, targets: countBy(targets) };
  } catch (err) {
    return { ref, error: (err as Error).message };
  }
}

export function selectionTools(host: ActionHost): ToolDefinition[] {
  return [
    {
      name: 'select_catalog_items',
      title: 'Select catalogue items',
      description:
        'Save a set of catalogue items to act on: either the same filters as search_catalog (any number of matches, up to 50,000; the ids are taken when the action runs) or an explicit list of item ids (up to 2,000). Returns a selectionId, the count and a sample. Nothing changes.',
      write: 'prepare',
      schema: (p) => {
        const base = catalogSearchSchema(p);
        // Selections take every item that matches, so no paging arguments.
        const filters = { ...base.properties };
        delete filters.limit;
        delete filters.offset;
        return object({
          ...filters,
          ids: {
            type: 'array',
            items: { type: 'string', format: 'uuid' },
            maxItems: MAX_IDS,
            description:
              'Explicit catalogue item ids (from search_catalog). When given, the filters are ignored except vertical and workspaceId.',
          },
          description: {
            type: 'string',
            maxLength: 200,
            description: 'What this set is, in the user’s words.',
          },
        });
      },
      available: (p) => verticalsFor(p).length > 0,
      run: async (args, ctx) => {
        const ids = args.ids as string[] | undefined;
        const { vertical, base, query } = host.catalogRequest(
          { ...args, limit: 5, offset: undefined, ids: undefined },
          ctx,
        );
        const workspaceId =
          vertical === 'automotive'
            ? undefined
            : await host.workspaceFor(args, ctx);
        const description =
          (args.description as string | undefined) ??
          (ids ? `${ids.length} chosen items` : 'Catalogue filter');
        if (ids?.length) {
          const selection = await host.store.saveSelection({
            userId: ctx.user.id,
            vertical,
            workspaceId,
            ids,
            total: ids.length,
            sample: ids.slice(0, 5).map((id) => ({ id })),
            description,
          });
          return {
            selectionId: selection.id,
            vertical,
            workspaceId,
            total: selection.total,
            note: 'Ids are checked against your access when an action runs.',
          };
        }
        const body = (await host.get(ctx, base, {
          ...query,
          organizationId: workspaceId,
        })) as { total?: number; items?: Record<string, unknown>[] };
        const total = Number(body.total ?? 0);
        if (total === 0) {
          throw new ToolArgumentError(
            'No catalogue items match these filters; nothing was saved.',
          );
        }
        const filter: Record<string, QueryValue> = {
          ...query,
          organizationId: workspaceId,
        };
        delete filter.limit;
        delete filter.offset;
        delete filter.sort;
        const selection = await host.store.saveSelection({
          userId: ctx.user.id,
          vertical,
          workspaceId,
          filter,
          total,
          sample: sampleOf(body.items),
          description,
        });
        return {
          selectionId: selection.id,
          vertical,
          workspaceId,
          total,
          sample: selection.sample,
          tooMany:
            total > MAX_SELECTION
              ? `Actions process at most ${MAX_SELECTION} items per run; narrow the filters.`
              : undefined,
          expiresIn: '24 hours',
        };
      },
    },
    {
      name: 'get_selection',
      title: 'Show a selection',
      description: 'The filters, count and sample of a saved selection.',
      write: 'prepare',
      schema: () =>
        object({ selectionId: { type: 'string', format: 'uuid' } }, [
          'selectionId',
        ]),
      available: (p) => verticalsFor(p).length > 0,
      run: async (args, ctx) => {
        const s = await loadSelection(host, ctx, args.selectionId as string);
        return sanitize({
          selectionId: s.id,
          description: s.description,
          vertical: s.vertical,
          workspaceId: s.workspaceId,
          total: s.total,
          filter: s.filter,
          idCount: s.ids?.length,
          sample: s.sample,
          createdAt: s.createdAt,
        });
      },
    },
    {
      name: 'get_action_status',
      title: 'Action progress',
      description:
        'Progress of a confirmed action (actionId from the confirmation): status, done / failed counts, eBay publish job ids, notes and errors. Without actionId, your 20 latest actions.',
      write: 'prepare',
      schema: () =>
        object({
          actionId: { type: 'string', format: 'uuid' },
          includeJobs: {
            type: 'boolean',
            description:
              'Also read the eBay publish jobs of the run (first 5): status and counts per target state.',
          },
        }),
      available: () => true,
      run: async (args, ctx) => {
        if (!args.actionId) {
          const [list, approvals] = await Promise.all([
            host.store.listActions(ctx.user.id),
            host.store.listApprovals(ctx.user.id, 10),
          ]);
          return {
            awaitingApproval: approvals
              .filter((a) => a.status === 'pending')
              .map((a) => ({
                approvalId: a.id,
                title: a.plan.title,
                approvalUrl: host.approvalUrl(a.id),
                expiresAt: a.expiresAt,
              })),
            actions: list.map(actionView),
          };
        }
        const record = await host.store.getAction(
          args.actionId as string,
          ctx.user.id,
        );
        if (!record) throw new ToolArgumentError('Unknown actionId');
        const view = actionView(record) as Record<string, unknown>;
        if (args.includeJobs) {
          view.jobs = await Promise.all(
            record.jobIds
              .slice(0, 5)
              .map((ref) => jobStatus(host, ctx, ref, record.workspaceId)),
          );
        }
        return view;
      },
    },
    {
      name: 'cancel_action',
      title: 'Stop an action',
      description:
        'Stops a queued or running action after the item it is working on. Changes already made, and eBay publish jobs already handed over, are not undone.',
      write: 'action',
      schema: () =>
        object({ actionId: { type: 'string', format: 'uuid' } }, ['actionId']),
      available: () => true,
      run: async (args, ctx) =>
        actionView(await host.cancelAction(ctx, args.actionId as string)),
    },
  ];
}

// ── Action tools ───────────────────────────────────────────────────────

const PUBLISH_PERMS: Record<Vertical, string[]> = {
  automotive: ['listings.view', 'ebay.publish'],
  fashion: ['fashion.access', 'fashion.listings.view', 'fashion.publish'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.listings.view',
    'business_industrial.publish',
  ],
};
const UPDATE_PERMS: Record<Vertical, string[]> = {
  automotive: ['listings.view', 'listings.update'],
  fashion: [
    'fashion.access',
    'fashion.listings.view',
    'fashion.listings.update',
  ],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.listings.view',
    'business_industrial.listings.update',
  ],
};
const TARGET_PERMS: Record<Vertical, string[]> = {
  automotive: ['stores.view'],
  fashion: ['fashion.access', 'fashion.stores.view'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.stores.view',
  ],
};
const PIM_MANAGE = ['pim.view', 'pim.manage'];

const hasAllPerms = (p: Set<string>, keys: string[]) =>
  keys.every((k) => p.has(k));
const verticalsWith = (map: Record<Vertical, string[]>, p: Set<string>) =>
  (Object.keys(map) as Vertical[]).filter((v) => hasAllPerms(p, map[v]));

/**
 * Fields an edit may set, per vertical, with the type each route takes.
 * Automotive edits go through PUT /listings/:id (strings; it checks
 * listings.revise and listings.price_override itself). Fashion and B&I go
 * through PATCH /{vertical}/catalog/products/:id.
 */
export const EDITABLE_FIELDS: Record<
  Vertical,
  Record<string, 'string' | 'number' | 'integer' | 'attributes'>
> = {
  automotive: {
    title: 'string',
    description: 'string',
    startPrice: 'string',
    quantity: 'string',
    cBrand: 'string',
    cManufacturerPartNumber: 'string',
    cOeOemPartNumber: 'string',
    cType: 'string',
    cFeatures: 'string',
    cOperatingMode: 'string',
    cFuelType: 'string',
    cDriveType: 'string',
    cItemHeight: 'string',
    cItemLength: 'string',
    cItemWidth: 'string',
    cItemDiameter: 'string',
    weight: 'string',
    manufacturerName: 'string',
    pUpc: 'string',
    pEpid: 'string',
    conditionId: 'string',
    categoryId: 'string',
    categoryName: 'string',
    location: 'string',
    shippingProfileName: 'string',
    returnProfileName: 'string',
    paymentProfileName: 'string',
  },
  fashion: {
    title: 'string',
    description: 'string',
    brand: 'string',
    price: 'number',
    quantity: 'integer',
    conditionId: 'string',
    categoryId: 'string',
    categoryName: 'string',
    verticalAttributes: 'attributes',
  },
  business_industrial: {
    title: 'string',
    description: 'string',
    brand: 'string',
    mpn: 'string',
    price: 'number',
    quantity: 'integer',
    conditionId: 'string',
    conditionLabel: 'string',
    categoryId: 'string',
    categoryName: 'string',
    verticalAttributes: 'attributes',
  },
};
/** The price field of each vertical, for the price-change guard. */
export const PRICE_FIELD: Record<Vertical, string> = {
  automotive: 'startPrice',
  fashion: 'price',
  business_industrial: 'price',
};
/** Item-by-item edits are paced under the API rate limits, so they are capped. */
export const MAX_UPDATE_ITEMS = 5_000;
const STUDIO_UPDATE_FIELDS = [
  'title',
  'description',
  'specifics',
  'photos',
  'price',
  'quantity',
  'policies',
] as const;

/**
 * Item specifics (fashion / Business & Industrial verticalAttributes) the
 * assistant sets: up to 40 keys, text or lists of text. Keys starting with
 * "_" are internal and cannot be set. Existing keys that are not named stay
 * as they are (the run merges).
 */
export function normalizeAttributes(
  value: unknown,
): Record<string, string | string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolArgumentError(
      'verticalAttributes must be an object of item specifics',
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length || entries.length > 40) {
    throw new ToolArgumentError('verticalAttributes needs 1 to 40 keys');
  }
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of entries) {
    if (!k.trim() || k.startsWith('_') || k.length > 60) {
      throw new ToolArgumentError(`Item specific "${k}" cannot be set`);
    }
    if (Array.isArray(v)) {
      if (
        v.length > 30 ||
        v.some((x) => typeof x !== 'string' || x.length > 500)
      ) {
        throw new ToolArgumentError(`Item specific "${k}": up to 30 texts`);
      }
      out[k] = v as string[];
    } else if (typeof v === 'string' || typeof v === 'number') {
      const text = String(v);
      if (text.length > 500) {
        throw new ToolArgumentError(`Item specific "${k}" is too long`);
      }
      out[k] = text;
    } else {
      throw new ToolArgumentError(`Item specific "${k}" must be text`);
    }
  }
  return out;
}

/** Checks and normalizes the requested field changes for a vertical. */
export function normalizeChanges(
  vertical: Vertical,
  raw: Record<string, unknown>,
): Record<string, string | number | Record<string, string | string[]>> {
  const allowed = EDITABLE_FIELDS[vertical];
  const out: Record<
    string,
    string | number | Record<string, string | string[]>
  > = {};
  const entries = Object.entries(raw);
  if (!entries.length) throw new ToolArgumentError('changes is empty');
  for (const [field, value] of entries) {
    const type = allowed[field];
    if (!type) {
      throw new ToolArgumentError(
        `${field} cannot be edited here. Editable ${vertical} fields: ${Object.keys(allowed).join(', ')}`,
      );
    }
    if (value === null || value === undefined || value === '') {
      throw new ToolArgumentError(
        `${field}: clearing fields is not supported; give a value`,
      );
    }
    if (type === 'attributes') {
      out[field] = normalizeAttributes(value) as never;
      continue;
    }
    if (type === 'string') {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new ToolArgumentError(`${field} must be text`);
      }
      out[field] = String(value);
    } else {
      const n = typeof value === 'string' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
        throw new ToolArgumentError(`${field} must be a number of 0 or more`);
      }
      if (type === 'integer' && !Number.isInteger(n)) {
        throw new ToolArgumentError(`${field} must be a whole number`);
      }
      out[field] = n;
    }
  }
  if (
    vertical === 'automotive' &&
    typeof out.startPrice === 'string' &&
    !/^\d+(\.\d{1,2})?$/.test(out.startPrice)
  ) {
    throw new ToolArgumentError('startPrice must look like 19.99');
  }
  if (
    vertical === 'automotive' &&
    typeof out.title === 'string' &&
    out.title.length > 80
  ) {
    throw new ToolArgumentError('eBay titles are at most 80 characters');
  }
  return out;
}

const selectionProp = {
  type: 'string' as const,
  format: 'uuid' as const,
  description: 'From select_catalog_items.',
};

/** The selection snapshot a plan carries, checked against a permission map. */
async function selectionFor(
  host: ActionHost,
  ctx: ToolCallContext,
  id: string,
  map: Record<Vertical, string[]>,
  verb: string,
) {
  const selection = await loadSelection(host, ctx, id);
  if (!hasAllPerms(ctx.permissions, map[selection.vertical])) {
    throw new ToolArgumentError(
      `Your role cannot ${verb} ${selection.vertical} items (needs ${map[selection.vertical].join(' + ')})`,
    );
  }
  if (selection.total > MAX_SELECTION) {
    throw new ToolArgumentError(
      `This selection has ${selection.total} items; one run handles at most ${MAX_SELECTION}. Narrow the filters.`,
    );
  }
  return selection;
}

const snapshot = (s: Selection) => ({
  vertical: s.vertical,
  workspaceId: s.workspaceId,
  filter: s.filter,
  ids: s.ids,
});

/** Items per propose_item_details call, and per approval. */
const MAX_PROPOSAL_BATCH = 100;
export const MAX_PROPOSAL_ITEMS = 1_000;
const MAX_PROPOSAL_BYTES = 4_000_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProposalItem {
  id: string;
  changes: Record<string, string | number | Record<string, string | string[]>>;
  note?: string;
}

/** Checks the items of a proposal call. */
export function proposalItems(
  vertical: Vertical,
  raw: Record<string, unknown>[],
): ProposalItem[] {
  return raw.map((item, i) => {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!UUID_RE.test(id)) {
      throw new ToolArgumentError(`items[${i}].id must be an item id (UUID)`);
    }
    const extra = Object.keys(item).filter(
      (k) => !['id', 'changes', 'note'].includes(k),
    );
    if (extra.length) {
      throw new ToolArgumentError(
        `items[${i}]: unknown key(s) ${extra.join(', ')}; use id, changes, note`,
      );
    }
    if (!item.changes || typeof item.changes !== 'object') {
      throw new ToolArgumentError(`items[${i}].changes is required`);
    }
    let changes: ProposalItem['changes'];
    try {
      changes = normalizeChanges(
        vertical,
        item.changes as Record<string, unknown>,
      );
    } catch (err) {
      throw new ToolArgumentError(
        `items[${i}] (${id}): ${(err as Error).message}`,
      );
    }
    const note =
      typeof item.note === 'string' ? item.note.slice(0, 300) : undefined;
    return { id, changes, ...(note ? { note } : {}) };
  });
}

/** Later proposals for the same item replace earlier ones. */
export function mergeProposals(
  existing: ProposalItem[],
  incoming: ProposalItem[],
): ProposalItem[] {
  const byId = new Map(existing.map((p) => [p.id, p]));
  for (const p of incoming) byId.set(p.id, p);
  return [...byId.values()];
}

const clip = (v: unknown) => {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
};

/** The plan of an item-details proposal, with what the approval page shows. */
export function enrichPlan(
  vertical: Vertical,
  workspaceId: string | undefined,
  items: ProposalItem[],
  description?: string,
): ActionPlan {
  if (items.length > MAX_PROPOSAL_ITEMS) {
    throw new ToolArgumentError(
      `One approval holds at most ${MAX_PROPOSAL_ITEMS} items; start a new proposal for the rest.`,
    );
  }
  if (JSON.stringify(items).length > MAX_PROPOSAL_BYTES) {
    throw new ToolArgumentError(
      'This proposal is too large; start a new one for the remaining items.',
    );
  }
  const fieldCounts: Record<string, number> = {};
  for (const item of items) {
    for (const field of Object.keys(item.changes)) {
      fieldCounts[field] = (fieldCounts[field] ?? 0) + 1;
    }
  }
  const warnings = [
    'Each item gets its own values, written by the AI assistant from the photos and data it read. Check the preview before approving.',
  ];
  if (vertical !== 'automotive') {
    warnings.push(
      'Edited fashion and Business & Industrial products go back to review: approve them again before the normal bulk publish accepts them.',
    );
  }
  if (fieldCounts[PRICE_FIELD[vertical]]) {
    warnings.push(
      'Price changes above the allowed percentage are skipped per item.',
    );
  }
  return {
    kind: 'enrich',
    title: `Apply assistant-written details to ${items.length} ${vertical} items`,
    vertical,
    workspaceId,
    previewTotal: items.length,
    params: { items: items as unknown as Record<string, unknown>[] },
    summary: {
      action: 'Apply item details written by the AI assistant',
      vertical,
      selection: description,
      items: items.length,
      fields: fieldCounts,
      itemChanges: items.slice(0, 30).map((item) => ({
        id: item.id,
        note: item.note,
        changes: Object.fromEntries(
          Object.entries(item.changes).map(([k, v]) => [k, clip(v)]),
        ),
      })),
      moreItems: Math.max(0, items.length - 30),
      warnings,
    },
  };
}

/** Items and new images per propose_item_images call. */
const MAX_IMAGE_ITEMS = 20;
const MAX_IMAGES_PER_CALL = 24;
/** Fashion and B&I products hold at most 24 photos. */
export const MAX_PHOTOS = 24;

export interface ImageProposal {
  id: string;
  position: 'start' | 'end';
  images: Pick<
    StagedImage,
    'key' | 'url' | 'previewPath' | 'width' | 'height' | 'source'
  >[];
  note?: string;
}

export function imagesPlan(
  vertical: Vertical,
  workspaceId: string | undefined,
  items: ImageProposal[],
  failures: { item: string; source: string; reason: string }[],
): ActionPlan {
  const total = items.reduce((n, i) => n + i.images.length, 0);
  return {
    kind: 'images',
    title: `Add ${total} photo(s) to ${items.length} ${vertical} item(s)`,
    vertical,
    workspaceId,
    previewTotal: items.length,
    params: { items: items as unknown as Record<string, unknown>[] },
    summary: {
      action: 'Add photos chosen by the AI assistant',
      vertical,
      items: items.length,
      photos: total,
      itemImages: items.map((i) => ({
        id: i.id,
        note: i.note,
        position: i.position,
        images: i.images.map((img) => ({
          preview: img.previewPath,
          size: `${img.width}×${img.height}`,
          source: img.source,
        })),
      })),
      notStaged: failures.length ? failures : undefined,
      warnings: [
        'The photos are already stored; on approval they are attached and get the standard WebP variants (thumb, small, medium, large) like any upload.',
        'Check that each photo shows this exact item and contains no other seller’s branding or watermark.',
      ],
    },
  };
}

// ── Fitment (auto parts vehicle compatibility, 2026-12-19) ─────────────

const FITMENT_PERMS = ['listings.view', 'catalog.update', 'fitment.view'];
const MAX_FITMENT_ITEMS = 50;
const MAX_FITMENT_ROWS_PER_ITEM = 1_000;
/** eBay accepts at most 3,000 compatibility rows per listing. */
export const MAX_COMPAT_ROWS = 3_000;
const MAX_YEAR_SPAN = 40;
const MVL_MARKETPLACES = ['US', 'GB', 'DE', 'AU'] as const;

export interface FitmentProposal {
  id: string;
  catalogProductId: string;
  title?: string;
  sku?: string;
  mode: 'merge' | 'replace';
  /** Rows the eBay MVL check accepted, tagged with their MvlStatus. */
  rows: Record<string, unknown>[];
  /** Live eBay listings (in stores the user operates) to revise afterwards. */
  liveListings?: number;
  counts: {
    proposed: number;
    valid: number;
    needsReview: number;
    rejected: number;
  };
  note?: string;
}

const str = (v: unknown, max = 120): string | undefined => {
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t.slice(0, max) : undefined;
};

/** Turns the assistant's vehicle rows into Make/Model/Year rows (ranges expanded). */
export function fitmentInputRows(
  raw: unknown,
  label: string,
): Record<string, string>[] {
  if (!Array.isArray(raw) || !raw.length) {
    throw new ToolArgumentError(`${label}.vehicles must be a non-empty list`);
  }
  const out: Record<string, string>[] = [];
  const thisYear = new Date().getUTCFullYear() + 1;
  raw.forEach((v, i) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      throw new ToolArgumentError(`${label}.vehicles[${i}] must be an object`);
    }
    const r = v as Record<string, unknown>;
    const make = str(r.make);
    const model = str(r.model);
    if (!make || !model) {
      throw new ToolArgumentError(
        `${label}.vehicles[${i}] needs make and model`,
      );
    }
    const one = Number(r.year);
    const from = Number(r.yearFrom ?? r.year);
    const to = Number(r.yearTo ?? r.year);
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      (r.year !== undefined && !Number.isInteger(one))
    ) {
      throw new ToolArgumentError(
        `${label}.vehicles[${i}] needs year, or yearFrom and yearTo`,
      );
    }
    if (
      from < 1900 ||
      to > thisYear ||
      from > to ||
      to - from > MAX_YEAR_SPAN
    ) {
      throw new ToolArgumentError(
        `${label}.vehicles[${i}] has an impossible year range ${from}-${to}`,
      );
    }
    for (let y = from; y <= to; y++) {
      const row: Record<string, string> = {
        Make: make,
        Model: model,
        Year: String(y),
      };
      const trim = str(r.trim);
      const engine = str(r.engine);
      const notes = str(r.notes, 300);
      if (trim) row.Trim = trim;
      if (engine) row.Engine = engine;
      if (notes) row.Notes = notes;
      out.push(row);
    }
  });
  if (out.length > MAX_FITMENT_ROWS_PER_ITEM) {
    throw new ToolArgumentError(
      `${label}: ${out.length} vehicle-years; at most ${MAX_FITMENT_ROWS_PER_ITEM} per item per proposal`,
    );
  }
  return out;
}

const norm = (v: unknown) =>
  (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Same vehicle (make, model, year, trim, engine), whatever the spelling style. */
export const fitmentKey = (r: Record<string, unknown>) =>
  [
    r.Make ?? r.make,
    r.Model ?? r.model,
    r.Year ?? r.year,
    r.Trim ?? r.trim,
    r.Engine ?? r.engine,
  ]
    .map(norm)
    .join('|');

/** Existing rows plus new ones; a new row replaces an existing row for the same vehicle. */
export function mergeFitment(
  current: Record<string, unknown>[],
  added: Record<string, unknown>[],
): Record<string, unknown>[] {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const r of current) byKey.set(fitmentKey(r), r);
  for (const r of added) byKey.set(fitmentKey(r), r);
  return [...byKey.values()];
}

const vehicleLabel = (r: Record<string, unknown>) =>
  [r.Year, r.Make, r.Model, r.Trim, r.Engine].filter(Boolean).join(' ');

/** Live listings of a catalogue product the user may revise. */
export async function liveTargets(
  host: ActionHost,
  ctx: ToolCallContext,
  catalogProductId: string,
  marketplace: string,
): Promise<{
  total: number;
  revisable: number;
  skipped: number;
  stores: string[];
  compatibilityRows: number;
}> {
  const res = (await host.get(
    ctx,
    `/ebay-fitment/products/${catalogProductId}/targets`,
    { marketplace },
  )) as {
    compatibilityRows?: number;
    targets?: {
      access?: boolean;
      revisable?: boolean;
      storeName?: string | null;
    }[];
  };
  const targets = res.targets ?? [];
  // Older servers had no `revisable`; treat it as access only.
  const revisable = targets.filter((t) => t.revisable ?? t.access);
  return {
    total: targets.length,
    revisable: revisable.length,
    skipped: targets.length - revisable.length,
    stores: [...new Set(revisable.map((t) => t.storeName ?? 'store'))],
    compatibilityRows: res.compatibilityRows ?? 0,
  };
}

/** Listings per revise approval (about 3 Trading calls each). */
export const MAX_REVISE_LISTINGS = 300;
const REVISE_PERMS = ['listings.view', 'catalog.view', 'listings.revise'];

export interface ReviseProposal {
  id: string;
  catalogProductId: string;
  sku?: string;
  title?: string;
  liveListings: number;
  /** Live listings that will NOT be revised (no access, or part number not in the title). */
  skippedListings?: number;
  stores: string[];
}

export function revisePlan(
  items: ReviseProposal[],
  marketplace: string,
  description?: string,
): ActionPlan {
  const listings = items.reduce((n, i) => n + i.liveListings, 0);
  if (listings > MAX_REVISE_LISTINGS) {
    throw new ToolArgumentError(
      `${listings} live listings; one approval revises at most ${MAX_REVISE_LISTINGS} (about 3 eBay Trading calls each). Split the items.`,
    );
  }
  return {
    kind: 'revise_fitment',
    title: `Revise vehicle compatibility on ${listings} live eBay listing(s) of ${items.length} item(s)`,
    vertical: 'automotive',
    previewTotal: items.length,
    params: {
      marketplace,
      items: items as unknown as Record<string, unknown>[],
    },
    summary: {
      action: 'Revise live eBay listings to the current fitment',
      vertical: 'automotive',
      selection: description,
      items: items.length,
      liveListings: listings,
      tradingCalls: `about ${listings * 3} of the shared daily eBay Trading allowance`,
      itemRevisions: items.slice(0, 40).map((i) => ({
        id: i.id,
        sku: i.sku,
        title: i.title,
        liveListings: i.liveListings,
        skippedListings: i.skippedListings,
        stores: i.stores,
      })),
      moreItems: Math.max(0, items.length - 40),
      warnings: [
        'Each live listing is revised in place (same item id, watchers and sales history) and checked afterwards with GetItem; nothing is re-created. A listing eBay does not update is reported, not retried another way.',
        'Listings Omni did not create are matched by SKU, so they are only revised when their title shows the product’s part number; the others are skipped and listed in the run report.',
        'The run stops if the shared eBay Trading allowance would drop below the reserve kept for order sync.',
      ],
    },
  };
}

export function fitmentPlan(
  items: FitmentProposal[],
  marketplace: string,
  description?: string,
  reviseLive = false,
): ActionPlan {
  if (items.length > MAX_PROPOSAL_ITEMS) {
    throw new ToolArgumentError(
      `One approval holds at most ${MAX_PROPOSAL_ITEMS} items; start a new proposal for the rest.`,
    );
  }
  if (JSON.stringify(items).length > MAX_PROPOSAL_BYTES) {
    throw new ToolArgumentError('This proposal is too large; start a new one.');
  }
  const totals = items.reduce(
    (t, i) => ({
      valid: t.valid + i.counts.valid,
      needsReview: t.needsReview + i.counts.needsReview,
      rejected: t.rejected + i.counts.rejected,
    }),
    { valid: 0, needsReview: 0, rejected: 0 },
  );
  return {
    kind: 'fitment',
    title: `Set vehicle fitment on ${items.length} auto-parts item(s)`,
    vertical: 'automotive',
    previewTotal: items.length,
    params: {
      marketplace,
      reviseLive,
      items: items as unknown as Record<string, unknown>[],
    },
    summary: {
      action: 'Apply vehicle fitment written by the AI assistant',
      vertical: 'automotive',
      selection: description,
      items: items.length,
      marketplaceMvl: marketplace,
      vehicleRows: totals,
      reviseLiveListings: reviseLive
        ? `${items.reduce((n, i) => n + (i.liveListings ?? 0), 0)} live eBay listing(s), about ${items.reduce((n, i) => n + (i.liveListings ?? 0), 0) * 3} Trading calls`
        : 'no (catalogue only)',
      itemFitment: items.slice(0, 30).map((i) => ({
        id: i.id,
        sku: i.sku,
        title: i.title,
        mode: i.mode,
        note: i.note,
        counts: i.counts,
        liveListingsToRevise: reviseLive ? (i.liveListings ?? 0) : undefined,
        vehicles: i.rows
          .slice(0, 12)
          .map(
            (r) =>
              `${vehicleLabel(r)}${(r.MvlStatus ?? r.mvlStatus) === 'needs_review' ? ' (needs review)' : ''}`,
          ),
        moreVehicles: Math.max(0, i.rows.length - 12),
      })),
      moreItems: Math.max(0, items.length - 30),
      warnings: [
        `Only vehicle rows the eBay ${marketplace} Master Vehicle List accepts are kept; rejected rows are dropped and rows needing review are stored but not sent to eBay.`,
        '"replace" removes the item’s current fitment; "merge" adds to it (same vehicle: the new row wins).',
        reviseLive
          ? 'After the fitment is saved, each live listing is revised in place and checked with GetItem; nothing is re-created. The run stops if the shared eBay Trading allowance gets low.'
          : 'Listings already live on eBay keep their old compatibility until they are revised (revise_live_fitment) or republished.',
      ],
    },
  };
}

export function actionTools(host: ActionHost): ToolDefinition[] {
  return [
    {
      name: 'list_publish_targets',
      title: 'Stores you can publish to',
      description:
        'eBay stores (automotive, Business & Industrial) or eBay accounts with marketplaces (fashion) that this account can publish to, with their ids for publish_catalog_items.',
      write: 'prepare',
      schema: (p) =>
        object(
          {
            vertical: {
              type: 'string',
              enum: verticalsWith(TARGET_PERMS, p),
            },
            workspaceId: { type: 'string', format: 'uuid' },
          },
          ['vertical'],
        ),
      available: (p) => verticalsWith(TARGET_PERMS, p).length > 0,
      run: async (args, ctx) => {
        const v = args.vertical as Vertical;
        if (!verticalsWith(TARGET_PERMS, ctx.permissions).includes(v)) {
          throw new ToolArgumentError(`No access to ${v} stores`);
        }
        const path =
          v === 'automotive'
            ? '/stores/by-channel/ebay'
            : v === 'fashion'
              ? '/fashion/ebay/accounts'
              : '/business-industrial/ebay/accounts';
        return sanitize(
          await host.get(ctx, path, {
            organizationId:
              v === 'automotive'
                ? undefined
                : await host.workspaceFor(args, ctx),
          }),
          { maxString: 300, dropKeys: ['policies', 'metricsCache', 'config'] },
        );
      },
    },
    {
      name: 'publish_catalog_items',
      title: 'Publish a selection to eBay',
      description:
        'Prepare publishing a saved selection to eBay. Automotive and Business & Industrial: storeIds (from list_publish_targets), through the bulk publish queue. Fashion: ebayAccountIds + marketplaceId through Publish Studio (AI fix, compliance checks, create or update), with dryRun=true to only check and enrich. Returns a preview and an approval link; the user approves in the Omni Core web app. eBay daily limits and every publish check still apply.',
      write: 'action',
      schema: () =>
        object(
          {
            selectionId: selectionProp,
            storeIds: {
              type: 'array',
              items: { type: 'string', format: 'uuid' },
              minItems: 1,
              maxItems: 10,
              description: 'Automotive and Business & Industrial stores.',
            },
            ebayAccountIds: {
              type: 'array',
              items: { type: 'string', format: 'uuid' },
              minItems: 1,
              maxItems: 20,
              description: 'Fashion eBay accounts.',
            },
            marketplaceId: {
              type: 'string',
              maxLength: 30,
              description: 'Fashion: e.g. EBAY_US.',
            },
            dryRun: {
              type: 'boolean',
              description:
                'Fashion: true checks and AI-enriches without publishing. Required for fashion.',
            },
            onExisting: {
              type: 'string',
              enum: ['skip', 'update'],
              default: 'skip',
              description: 'Fashion: what to do with items already live.',
            },
            updateFields: {
              type: 'array',
              items: { type: 'string', enum: STUDIO_UPDATE_FIELDS },
              maxItems: 7,
              description: 'Fashion, onExisting=update: which parts to update.',
            },
            authenticityChecked: {
              type: 'boolean',
              description:
                'Fashion, live runs: you looked at each item’s photos with get_item_images (labels, tags, logos) and found nothing that suggests a fake. The user confirms this again when approving.',
            },
            fulfillmentPolicyName: { type: 'string', maxLength: 200 },
            paymentPolicyName: { type: 'string', maxLength: 200 },
            returnPolicyName: {
              type: 'string',
              maxLength: 200,
              description:
                'Business & Industrial: policy names for every store.',
            },
          },
          ['selectionId'],
        ),
      available: (p) => verticalsWith(PUBLISH_PERMS, p).length > 0,
      run: async (args, ctx) => {
        const s = await selectionFor(
          host,
          ctx,
          args.selectionId as string,
          PUBLISH_PERMS,
          'publish',
        );
        const storeIds = args.storeIds as string[] | undefined;
        const accountIds = args.ebayAccountIds as string[] | undefined;
        const warnings: string[] = [];
        let params: ActionPlan['params'];
        let where: Record<string, unknown>;
        if (s.vertical === 'fashion') {
          if (!accountIds?.length || !args.marketplaceId) {
            throw new ToolArgumentError(
              'Fashion publishing needs ebayAccountIds and marketplaceId (see list_publish_targets)',
            );
          }
          if (typeof args.dryRun !== 'boolean') {
            throw new ToolArgumentError(
              'Fashion publishing needs dryRun: true to check only, false to publish',
            );
          }
          if (storeIds?.length) {
            throw new ToolArgumentError('storeIds is not used for fashion');
          }
          // The assistant does the enrichment, so Studio's own AI is skipped.
          // A live run without it needs an authenticity confirmation and the
          // review permissions (the Studio route checks them as well).
          if (!args.dryRun) {
            if (args.authenticityChecked !== true) {
              throw new ToolArgumentError(
                'Live fashion runs need authenticityChecked: true, after you looked at the photos of the items (get_item_images). Otherwise use dryRun=true.',
              );
            }
            for (const perm of [
              'fashion.review',
              'fashion.authenticity.review',
            ]) {
              if (!ctx.permissions.has(perm)) {
                throw new ToolArgumentError(
                  `Live fashion runs need the ${perm} permission; use dryRun=true`,
                );
              }
            }
          }
          if (
            args.onExisting === 'update' &&
            !(args.updateFields as string[] | undefined)?.length
          ) {
            throw new ToolArgumentError(
              'onExisting=update needs updateFields (what to change on live listings)',
            );
          }
          params = {
            ebayAccountIds: accountIds,
            marketplaceId: args.marketplaceId as string,
            dryRun: args.dryRun,
            onExisting: (args.onExisting as string) ?? 'skip',
            updateFields: (args.updateFields as string[] | undefined) ?? [],
            skipAi: true,
            confirmAuthenticity: args.dryRun ? false : true,
          };
          where = {
            ebayAccountIds: accountIds,
            marketplaceId: args.marketplaceId,
            mode: args.dryRun
              ? 'dry run: check and enrich, nothing goes live'
              : 'LIVE: creates eBay listings',
            itemsAlreadyLive:
              params.onExisting === 'update'
                ? `update ${(params.updateFields as string[]).join(', ')}`
                : 'skip',
            serverAi: 'not used: the item details come from the assistant',
          };
          warnings.push(
            'Runs through Fashion Publish Studio in chunks of 5,000 with its compliance checks; items in another active run or held for review are not picked.',
          );
          if (!args.dryRun) {
            warnings.push(
              'By approving you confirm these items are authentic: the assistant checked their photos, and you accept that check.',
            );
          }
        } else {
          if (!storeIds?.length) {
            throw new ToolArgumentError(
              'storeIds is required (see list_publish_targets)',
            );
          }
          if (
            accountIds?.length ||
            args.marketplaceId ||
            args.dryRun !== undefined
          ) {
            throw new ToolArgumentError(
              'ebayAccountIds, marketplaceId and dryRun are for fashion only',
            );
          }
          params = { storeIds };
          if (s.vertical === 'business_industrial') {
            for (const k of [
              'fulfillmentPolicyName',
              'paymentPolicyName',
              'returnPolicyName',
            ]) {
              if (args[k]) params[k] = args[k] as string;
            }
            warnings.push(
              'Business & Industrial items must be approved and not in manual review, or the publish call refuses them.',
            );
          } else if (
            args.fulfillmentPolicyName ||
            args.paymentPolicyName ||
            args.returnPolicyName
          ) {
            throw new ToolArgumentError(
              'Policy names apply to Business & Industrial only; automotive uses each store’s policies',
            );
          }
          where = { storeIds };
          warnings.push(
            `Creates ${s.total} × ${storeIds.length} publish targets in the eBay queue; the workspace limit is 20,000 targets per UTC day, and the queue refuses a chunk that would pass it.`,
          );
        }
        return prepareAction(host, ctx, {
          kind: 'publish',
          title: `Publish ${s.total} ${s.vertical} items${s.vertical === 'fashion' && args.dryRun ? ' (dry run)' : ''}`,
          vertical: s.vertical,
          workspaceId: s.workspaceId,
          selectionId: s.id,
          previewTotal: s.total,
          selection: snapshot(s),
          params,
          summary: {
            action: 'Publish to eBay',
            vertical: s.vertical,
            selection: s.description,
            items: s.total,
            sample: s.sample,
            where,
            warnings,
          },
        });
      },
    },
    {
      name: 'update_catalog_items',
      title: 'Edit fields of a selection',
      description:
        'Prepare setting the same field values on every item of a saved selection (up to 5,000 items). Automotive fields: title, description, startPrice, quantity, cBrand, cManufacturerPartNumber, cOeOemPartNumber, cType, cFeatures, manufacturerName, conditionId, categoryId, categoryName, location, shipping/return/payment profile names. Fashion: title, description, brand, price, quantity, conditionId, categoryId, categoryName. Business & Industrial: those plus mpn and conditionLabel. Price changes above the configured limit are refused per item. Returns a preview and an approval link.',
      write: 'action',
      schema: () =>
        object(
          {
            selectionId: selectionProp,
            changes: {
              type: 'object',
              maxProperties: 10,
              description: 'Field name → new value, e.g. {"cBrand": "Bosch"}.',
            },
          },
          ['selectionId', 'changes'],
        ),
      available: (p) => verticalsWith(UPDATE_PERMS, p).length > 0,
      run: async (args, ctx) => {
        const s = await selectionFor(
          host,
          ctx,
          args.selectionId as string,
          UPDATE_PERMS,
          'edit',
        );
        if (s.total > MAX_UPDATE_ITEMS) {
          throw new ToolArgumentError(
            `Edits are paced item by item, so one run handles at most ${MAX_UPDATE_ITEMS} items; this selection has ${s.total}.`,
          );
        }
        const changes = normalizeChanges(
          s.vertical,
          args.changes as Record<string, unknown>,
        );
        const warnings: string[] = [];
        if (s.vertical !== 'automotive') {
          warnings.push(
            'Editing a fashion or Business & Industrial product sends it back to review: it must be approved again before the normal bulk publish accepts it.',
          );
        } else {
          warnings.push(
            'Published listings need listings.revise, and price changes need listings.price_override; items you cannot change are reported as failed.',
          );
        }
        if (changes[PRICE_FIELD[s.vertical]] !== undefined) {
          warnings.push(
            'Items whose price would change by more than the allowed percentage are skipped.',
          );
        }
        const perItem =
          s.vertical === 'automotive' ||
          changes[PRICE_FIELD[s.vertical]] !== undefined
            ? 2
            : 1;
        const minutes = Math.ceil((s.total * perItem * 0.8) / 60);
        warnings.push(
          `Runs item by item; expect about ${minutes} minute(s) or more.`,
        );
        return prepareAction(host, ctx, {
          kind: 'update',
          title: `Edit ${Object.keys(changes).join(', ')} on ${s.total} ${s.vertical} items`,
          vertical: s.vertical,
          workspaceId: s.workspaceId,
          selectionId: s.id,
          previewTotal: s.total,
          selection: snapshot(s),
          params: { changes },
          summary: {
            action: 'Edit catalogue items',
            vertical: s.vertical,
            selection: s.description,
            items: s.total,
            sample: s.sample,
            changes,
            warnings,
          },
        });
      },
    },
    {
      name: 'propose_item_details',
      title: 'Propose item details',
      description:
        'Stage the details you worked out yourself (from get_item_images photos, the record and your own knowledge) for up to 100 items per call: titles, descriptions, brand, part numbers, type, condition, category, measurements, and for fashion / Business & Industrial item specifics (verticalAttributes, merged into the existing ones). Each item gets its own values. Pass appendTo with the approvalId from an earlier call to add more items to the same approval (up to 1,000). Nothing changes until the user approves in the Omni Core web app; prices are guarded per item.',
      write: 'action',
      schema: (p) =>
        object(
          {
            vertical: {
              type: 'string',
              enum: verticalsWith(UPDATE_PERMS, p),
            },
            workspaceId: { type: 'string', format: 'uuid' },
            items: {
              type: 'array',
              items: { type: 'object' },
              minItems: 1,
              maxItems: MAX_PROPOSAL_BATCH,
              description:
                'Each: {"id": "<item id>", "changes": {field: value, ...}, "note": "why, briefly"}. Fields as in update_catalog_items, plus verticalAttributes for fashion and Business & Industrial.',
            },
            appendTo: {
              type: 'string',
              format: 'uuid',
              description:
                'approvalId of a pending proposal of yours to add these items to.',
            },
            description: { type: 'string', maxLength: 200 },
          },
          ['vertical', 'items'],
        ),
      available: (p) => verticalsWith(UPDATE_PERMS, p).length > 0,
      run: async (args, ctx) => {
        const vertical = args.vertical as Vertical;
        if (!verticalsWith(UPDATE_PERMS, ctx.permissions).includes(vertical)) {
          throw new ToolArgumentError(
            `Your role cannot edit ${vertical} items`,
          );
        }
        const incoming = proposalItems(
          vertical,
          args.items as Record<string, unknown>[],
        );
        const workspaceId =
          vertical === 'automotive'
            ? undefined
            : await host.workspaceFor(args, ctx);
        const appendTo = args.appendTo as string | undefined;
        if (appendTo) {
          host.assertActionsEnabled();
          const updated = await host.store.updatePendingApproval(
            appendTo,
            ctx.user.id,
            (plan) => {
              if (
                plan.kind !== 'enrich' ||
                plan.vertical !== vertical ||
                plan.workspaceId !== workspaceId
              ) {
                throw new ToolArgumentError(
                  'appendTo must be a pending item-details proposal of the same vertical and workspace',
                );
              }
              const merged = mergeProposals(
                plan.params.items as unknown as ProposalItem[],
                incoming,
              );
              return enrichPlan(
                vertical,
                workspaceId,
                merged,
                plan.summary.selection as string | undefined,
              );
            },
          );
          return {
            nothingChangedYet: true,
            approvalId: updated.id,
            approvalUrl: host.approvalUrl(updated.id),
            items: updated.plan.previewTotal,
            instructions:
              'Added. When the user is ready, give them the approvalUrl to review and approve all items at once.',
          };
        }
        return prepareAction(
          host,
          ctx,
          enrichPlan(
            vertical,
            workspaceId,
            incoming,
            args.description as string | undefined,
          ),
        );
      },
    },
    {
      name: 'propose_item_images',
      title: 'Propose photos for items',
      description:
        'Stage photos to add to up to 20 items (24 photos per call): images already in Omni Core (for example another item’s photo URL) or public https image URLs you found. Each image is fetched now, checked (JPEG, PNG or WebP, at least 500 px, at most 15 MB) and stored; the approval page shows it. After the user approves in the Omni Core web app, the photos are attached (at the start or end) and get the same WebP variants as every upload. Look at candidates with get_item_images first where you can.',
      write: 'action',
      schema: (p) =>
        object(
          {
            vertical: { type: 'string', enum: verticalsWith(UPDATE_PERMS, p) },
            workspaceId: { type: 'string', format: 'uuid' },
            items: {
              type: 'array',
              items: { type: 'object' },
              minItems: 1,
              maxItems: MAX_IMAGE_ITEMS,
              description:
                'Each: {"id": "<item id>", "imageUrls": ["https://..."], "position": "end" | "start", "note": "why"}.',
            },
          },
          ['vertical', 'items'],
        ),
      available: (p) => verticalsWith(UPDATE_PERMS, p).length > 0,
      run: async (args, ctx) => {
        host.assertActionsEnabled();
        const vertical = args.vertical as Vertical;
        if (!verticalsWith(UPDATE_PERMS, ctx.permissions).includes(vertical)) {
          throw new ToolArgumentError(
            `Your role cannot edit ${vertical} items`,
          );
        }
        const workspaceId =
          vertical === 'automotive'
            ? undefined
            : await host.workspaceFor(args, ctx);
        const raw = args.items as Record<string, unknown>[];
        const requests = raw.map((item, i) => {
          const id = typeof item.id === 'string' ? item.id.trim() : '';
          if (!UUID_RE.test(id)) {
            throw new ToolArgumentError(`items[${i}].id must be an item id`);
          }
          const urls = Array.isArray(item.imageUrls)
            ? (item.imageUrls as unknown[]).filter(
                (u): u is string => typeof u === 'string' && u.length <= 2000,
              )
            : [];
          if (!urls.length) {
            throw new ToolArgumentError(`items[${i}].imageUrls is required`);
          }
          const position = item.position === 'start' ? 'start' : 'end';
          const note =
            typeof item.note === 'string' ? item.note.slice(0, 300) : undefined;
          return { id, urls: [...new Set(urls)], position, note } as const;
        });
        const count = requests.reduce((n, r) => n + r.urls.length, 0);
        if (count > MAX_IMAGES_PER_CALL) {
          throw new ToolArgumentError(
            `At most ${MAX_IMAGES_PER_CALL} photos per call; split the items over more calls.`,
          );
        }
        // The item must be one this user can open (read as the user).
        const base =
          vertical === 'automotive'
            ? '/listings'
            : vertical === 'fashion'
              ? '/fashion/catalog/products'
              : '/business-industrial/catalog/products';
        for (const r of requests) {
          await host.get(ctx, `${base}/${r.id}`, {
            organizationId: workspaceId,
          });
        }
        const failures: { item: string; source: string; reason: string }[] = [];
        const items: ImageProposal[] = [];
        for (const r of requests) {
          const staged: ImageProposal['images'] = [];
          for (const url of r.urls) {
            try {
              const img = await host.stager.stage(url, vertical, r.id);
              staged.push({
                key: img.key,
                url: img.url,
                previewPath: img.previewPath,
                width: img.width,
                height: img.height,
                source: img.source,
              });
            } catch (err) {
              if (!(err instanceof ImageStageError)) throw err;
              failures.push({ item: r.id, source: url, reason: err.message });
            }
          }
          if (staged.length) {
            items.push({
              id: r.id,
              position: r.position,
              images: staged,
              ...(r.note ? { note: r.note } : {}),
            });
          }
        }
        if (!items.length) {
          return { nothingStaged: true, failures };
        }
        const result = (await prepareAction(
          host,
          ctx,
          imagesPlan(vertical, workspaceId, items, failures),
        )) as Record<string, unknown>;
        return failures.length ? { ...result, notStaged: failures } : result;
      },
    },
    {
      name: 'propose_fitment',
      title: 'Propose vehicle fitment (auto parts)',
      description:
        'Stage the vehicles each auto part fits, worked out by you from the photos (part numbers, casting marks, labels), the title, OEM numbers and your own knowledge: for up to 50 items per call, give make, model and a year or yearFrom/yearTo (expanded per year), optionally trim, engine and notes. Every row is checked now against the eBay Master Vehicle List of the chosen marketplace; only accepted rows are staged, and you get the counts back so you can fix rejected ones. After the user approves in the Omni Core web app, the rows are merged into (or replace) the fitment of the item’s catalogue product, which becomes eBay compatibility when it is published. Only propose vehicles you have evidence for; never guess a fitment.',
      write: 'action',
      schema: () =>
        object(
          {
            marketplace: {
              type: 'string',
              enum: MVL_MARKETPLACES,
              default: 'US',
              description:
                'Which eBay vehicle list to check against (GB = eBay UK).',
            },
            items: {
              type: 'array',
              items: { type: 'object' },
              minItems: 1,
              maxItems: MAX_FITMENT_ITEMS,
              description:
                'Each: {"id": "<automotive item id from search_catalog>", "mode": "merge" | "replace", "vehicles": [{"make": "Toyota", "model": "Camry", "yearFrom": 2012, "yearTo": 2017, "trim": "LE", "engine": "2.5L L4", "notes": "Front"}], "note": "evidence"}.',
            },
            appendTo: {
              type: 'string',
              format: 'uuid',
              description:
                'approvalId of a pending fitment proposal of yours to add these items to.',
            },
            reviseLive: {
              type: 'boolean',
              description:
                'Also revise the items’ live eBay listings to the new fitment after it is saved (needs listings.revise; about 3 eBay Trading calls per listing).',
            },
            description: { type: 'string', maxLength: 200 },
          },
          ['items'],
        ),
      available: (p) => hasAllPerms(p, FITMENT_PERMS),
      run: async (args, ctx) => {
        host.assertActionsEnabled();
        const marketplace = (args.marketplace as string | undefined) ?? 'US';
        const reviseLive = args.reviseLive === true;
        if (reviseLive && !hasAllPerms(ctx.permissions, REVISE_PERMS)) {
          throw new ToolArgumentError(
            `reviseLive needs ${REVISE_PERMS.join(' + ')}`,
          );
        }
        const raw = args.items as Record<string, unknown>[];
        const proposals: FitmentProposal[] = [];
        const problems: { item: string; reason: string }[] = [];
        for (const [i, item] of raw.entries()) {
          const id = typeof item.id === 'string' ? item.id.trim() : '';
          if (!UUID_RE.test(id)) {
            throw new ToolArgumentError(`items[${i}].id must be an item id`);
          }
          const extra = Object.keys(item).filter(
            (k) => !['id', 'mode', 'vehicles', 'note'].includes(k),
          );
          if (extra.length) {
            throw new ToolArgumentError(
              `items[${i}]: unknown key(s) ${extra.join(', ')}; use id, mode, vehicles, note`,
            );
          }
          const mode = item.mode === 'replace' ? 'replace' : 'merge';
          const rows = fitmentInputRows(item.vehicles, `items[${i}]`);
          // Open the item as the user: access check and its catalogue product.
          const res = (await host.get(ctx, `/listings/${id}`)) as {
            listing?: { title?: string; customLabelSku?: string };
            catalogProduct?: { id?: string } | null;
          };
          const catalogProductId = res.catalogProduct?.id;
          if (!catalogProductId) {
            problems.push({
              item: id,
              reason:
                'no catalogue product is linked to this listing, so there is nowhere to store fitment',
            });
            continue;
          }
          const check = (await host.post(
            ctx,
            '/fitment/ebay-mvl/validate-batch',
            {
              marketplace,
              rows,
            },
          )) as {
            accepted?: Record<string, unknown>[];
            rejectedCount?: number;
            needsReviewCount?: number;
            validCount?: number;
            apiUnavailable?: boolean;
          };
          if (check.apiUnavailable) {
            throw new ToolArgumentError(
              'The eBay vehicle list check is unavailable right now; nothing was staged. Try again later.',
            );
          }
          const accepted = check.accepted ?? [];
          const acceptedKeys = new Set(
            accepted.map(
              (r) => `${norm(r.Model ?? r.model)}|${norm(r.Year ?? r.year)}`,
            ),
          );
          const likelyRejected = rows
            .filter(
              (r) => !acceptedKeys.has(`${norm(r.Model)}|${norm(r.Year)}`),
            )
            .slice(0, 10)
            .map(vehicleLabel);
          if (!accepted.length) {
            problems.push({
              item: id,
              reason: `no vehicle row passed the eBay ${marketplace} vehicle list (e.g. ${likelyRejected.slice(0, 3).join('; ')}); check make/model spelling as eBay lists them`,
            });
            continue;
          }
          const live = reviseLive
            ? await liveTargets(host, ctx, catalogProductId, marketplace)
            : undefined;
          proposals.push({
            ...(live ? { liveListings: live.revisable } : {}),
            id,
            catalogProductId,
            title: res.listing?.title,
            sku: res.listing?.customLabelSku,
            mode,
            rows: accepted,
            counts: {
              proposed: rows.length,
              valid: check.validCount ?? 0,
              needsReview: check.needsReviewCount ?? 0,
              rejected: check.rejectedCount ?? 0,
            },
            ...(typeof item.note === 'string'
              ? { note: item.note.slice(0, 300) }
              : {}),
          });
          if ((check.rejectedCount ?? 0) > 0) {
            problems.push({
              item: id,
              reason: `${check.rejectedCount} row(s) rejected by the eBay vehicle list, likely: ${likelyRejected.join('; ')}`,
            });
          }
        }
        if (!proposals.length) return { nothingStaged: true, problems };
        const appendTo = args.appendTo as string | undefined;
        if (appendTo) {
          const updated = await host.store.updatePendingApproval(
            appendTo,
            ctx.user.id,
            (plan) => {
              if (
                plan.kind !== 'fitment' ||
                plan.params.marketplace !== marketplace
              ) {
                throw new ToolArgumentError(
                  'appendTo must be a pending fitment proposal for the same marketplace',
                );
              }
              const byId = new Map(
                (plan.params.items as unknown as FitmentProposal[]).map((x) => [
                  x.id,
                  x,
                ]),
              );
              for (const p of proposals) byId.set(p.id, p);
              return fitmentPlan(
                [...byId.values()],
                marketplace,
                plan.summary.selection as string | undefined,
                plan.params.reviseLive === true || reviseLive,
              );
            },
          );
          return {
            nothingChangedYet: true,
            approvalId: updated.id,
            approvalUrl: host.approvalUrl(updated.id),
            items: updated.plan.previewTotal,
            problems: problems.length ? problems : undefined,
          };
        }
        const prepared = (await prepareAction(
          host,
          ctx,
          fitmentPlan(
            proposals,
            marketplace,
            args.description as string | undefined,
            reviseLive,
          ),
        )) as Record<string, unknown>;
        return problems.length ? { ...prepared, problems } : prepared;
      },
    },
    {
      name: 'revise_live_fitment',
      title: 'Revise live eBay listings to the current fitment',
      description:
        'Prepare revising the vehicle compatibility of auto parts already live on eBay to the fitment now stored in Omni Core (for example after an approved propose_fitment without reviseLive). Up to 100 items per call and 300 live listings per approval; each listing is revised in place and checked with GetItem, never re-created. Items with no validated fitment are skipped (revising would remove compatibility). Returns a preview and an approval link.',
      write: 'action',
      schema: () =>
        object(
          {
            marketplace: {
              type: 'string',
              enum: MVL_MARKETPLACES,
              default: 'US',
            },
            ids: {
              type: 'array',
              items: { type: 'string', format: 'uuid' },
              minItems: 1,
              maxItems: 100,
              description: 'Automotive item ids (from search_catalog).',
            },
            description: { type: 'string', maxLength: 200 },
          },
          ['ids'],
        ),
      available: (p) => hasAllPerms(p, REVISE_PERMS),
      run: async (args, ctx) => {
        host.assertActionsEnabled();
        const marketplace = (args.marketplace as string | undefined) ?? 'US';
        const items: ReviseProposal[] = [];
        const problems: { item: string; reason: string }[] = [];
        for (const id of args.ids as string[]) {
          const res = (await host.get(ctx, `/listings/${id}`)) as {
            listing?: { title?: string; customLabelSku?: string };
            catalogProduct?: { id?: string } | null;
          };
          const catalogProductId = res.catalogProduct?.id;
          if (!catalogProductId) {
            problems.push({ item: id, reason: 'no linked catalogue product' });
            continue;
          }
          const live = await liveTargets(
            host,
            ctx,
            catalogProductId,
            marketplace,
          );
          if (!live.compatibilityRows) {
            problems.push({
              item: id,
              reason:
                'no validated fitment rows; revising would remove compatibility',
            });
            continue;
          }
          if (!live.revisable) {
            problems.push({
              item: id,
              reason: live.total
                ? `${live.total} live listing(s), none revisable (no operate access, or synced listings whose title does not show the product’s part number)`
                : `no live listing on this eBay site`,
            });
            continue;
          }
          items.push({
            id,
            catalogProductId,
            sku: res.listing?.customLabelSku,
            title: res.listing?.title,
            liveListings: live.revisable,
            skippedListings: live.skipped,
            stores: live.stores,
          });
        }
        if (!items.length) return { nothingStaged: true, problems };
        const prepared = (await prepareAction(
          host,
          ctx,
          revisePlan(
            items,
            marketplace,
            args.description as string | undefined,
          ),
        )) as Record<string, unknown>;
        return problems.length ? { ...prepared, problems } : prepared;
      },
    },
    {
      name: 'apply_pim_suggestions',
      title: 'Apply or reject PIM suggestions',
      description:
        'Prepare applying (or rejecting) pending PIM enrichment suggestions, either all of one rule (with an optional minimum confidence) or chosen suggestion ids (from pim_suggestions). Applying writes the suggested values into the product master and re-runs the analysis. Returns a preview and an approval link.',
      write: 'action',
      schema: () =>
        object(
          {
            decision: { type: 'string', enum: ['apply', 'reject'] },
            rule: { type: 'string', maxLength: 40 },
            ids: {
              type: 'array',
              items: { type: 'string', maxLength: 18 },
              maxItems: 5_000,
            },
            minConfidence: { type: 'number', minimum: 0, maximum: 1 },
          },
          ['decision'],
        ),
      available: (p) => hasAllPerms(p, PIM_MANAGE),
      run: async (args, ctx) => {
        const rule = args.rule as string | undefined;
        const ids = args.ids as string[] | undefined;
        if (!rule === !ids?.length) {
          throw new ToolArgumentError('Give exactly one of rule or ids');
        }
        if (ids?.some((id) => !/^\d{1,18}$/.test(id))) {
          throw new ToolArgumentError('ids must be suggestion numbers');
        }
        const pending = (await host.get(ctx, '/pim/suggestions', {
          rule,
          status: 'pending',
          pageSize: 5,
        })) as Record<string, unknown>;
        const count = ids?.length ?? Number(pending.total ?? 0);
        if (!count) {
          throw new ToolArgumentError('No pending suggestions match');
        }
        const decision = args.decision as 'apply' | 'reject';
        return prepareAction(host, ctx, {
          kind: 'pim_suggestions',
          title: `${decision === 'apply' ? 'Apply' : 'Reject'} ${rule ? `PIM rule ${rule}` : `${count} PIM suggestions`}`,
          previewTotal: count,
          params: {
            decision,
            ...(rule ? { rule } : { ids: ids! }),
            ...(args.minConfidence !== undefined
              ? { minConfidence: args.minConfidence as number }
              : {}),
          },
          summary: {
            action: `${decision === 'apply' ? 'Apply' : 'Reject'} PIM suggestions`,
            rule,
            suggestions: count,
            minConfidence: args.minConfidence,
            sample: sanitize(pending, { maxString: 300 }),
            warnings:
              decision === 'apply'
                ? [
                    'Applied values overwrite the product master fields and a new analysis starts.',
                    args.minConfidence !== undefined
                      ? 'Only suggestions at or above minConfidence are applied; the count above includes all pending ones of the rule.'
                      : '',
                  ].filter(Boolean)
                : [],
          },
        });
      },
    },
  ];
}
