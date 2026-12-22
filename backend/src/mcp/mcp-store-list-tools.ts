import { type Args, type PropSchema, ToolArgumentError } from './mcp-args.js';
import type { ActionPlan } from './mcp-action-store.js';
import { prepareAction, type ActionHost } from './mcp-action-tools.js';
import type { QueryValue } from './mcp-internal-api.js';
import { sanitize } from './mcp-output.js';
import { listingSite, writingRules } from '../common/marketplaces/listing-locale.js';
import {
  object,
  offsetProp,
  workspaceProp,
  type ToolCallContext,
  type ToolDefinition,
} from './mcp-tool-kit.js';

/**
 * Store lists for AI assistants (release 5 of docs/product/store-lists.md):
 * read a store's parts, add parts, propose the store's own text and prices,
 * and publish ready parts. Every tool goes through /api/store-lists as the
 * user, so store access, checks, preview and undo are the web page's own.
 */

const VIEW = ['pim.claim'];
const ADD = ['pim.claim', 'catalog.view'];
const SELL = ['pim.claim', 'ebay.publish'];
const has = (keys: string[]) => (p: Set<string>) => keys.every((k) => p.has(k));

/** Parts read in full per call; each can carry a long description. */
const MAX_FULL_PARTS = 20;
/** Under the connector's 60,000 characters per answer. */
const MAX_PARTS_CHARS = 50_000;
const MAX_ADD = 1000;
const MAX_PROPOSED = 50;
const MAX_PUBLISH = 100;
/** Parts checked or published per API call, to stay inside its time limit. */
export const STORE_PUBLISH_CHUNK = 25;

const storeProp: PropSchema = {
  type: 'string',
  format: 'uuid',
  description: 'From list_store_lists.',
};
const idsProp = (max: number, what: string): PropSchema => ({
  type: 'array',
  items: { type: 'string', format: 'uuid' },
  minItems: 1,
  maxItems: max,
  description: `${what} (catalogProductId from search_store_list), at most ${max}.`,
});

const STAGES = [
  'picked',
  'needs_work',
  'ready',
  'publishing',
  'live',
  'failed',
  'ended',
  'sold_out',
  'not_added',
] as const;

/** The list page's filters worth offering; the names are the API's own. */
const filterProps: Record<string, PropSchema> = {
  view: {
    type: 'string',
    enum: ['list', 'not_live'],
    default: 'list',
    description:
      'list: the parts in this store’s list. not_live: every auto part that has no active listing in this store, in its list or not; use it to find parts to add.',
  },
  stage: {
    type: 'string',
    enum: STAGES,
    description:
      'picked: not checked yet. needs_work: the check found problems (see checkErrors). ready: can be published. failed: eBay refused it (see publishError). not_added: only in view not_live.',
  },
  q: {
    type: 'string',
    maxLength: 120,
    description: 'Words, SKU or part number.',
  },
  sku: { type: 'string', maxLength: 120, description: 'Part of a SKU.' },
  mpn: {
    type: 'string',
    maxLength: 120,
    description: 'Part of a part number.',
  },
  brand: { type: 'string', maxLength: 120, description: 'Exact brand.' },
  make: { type: 'string', maxLength: 80, description: 'Donor vehicle make.' },
  category: {
    type: 'string',
    maxLength: 160,
    description: 'Category name or eBay category number.',
  },
  condition: {
    type: 'string',
    enum: ['new', 'used', 'refurbished', 'parts', 'none'],
  },
  stock: { type: 'string', enum: ['in_stock', 'low_stock', 'out_of_stock'] },
  photos: { type: 'string', enum: ['yes', 'no', 'one'] },
  fitment: {
    type: 'string',
    enum: ['yes', 'no'],
    description: 'Has vehicles in the PIM.',
  },
  elsewhere: {
    type: 'string',
    enum: ['yes', 'no'],
    description: 'Live in another of our stores.',
  },
  minPrice: { type: 'number', minimum: 0, description: 'PIM price.' },
  maxPrice: { type: 'number', minimum: 0, description: 'PIM price.' },
  sort: {
    type: 'string',
    enum: [
      'added',
      'oldest',
      'sku',
      'title',
      'price_asc',
      'price_desc',
      'stock_asc',
      'stock_desc',
    ],
  },
};
const filtersOf = (args: Args): Record<string, QueryValue> =>
  Object.fromEntries(
    Object.keys(filterProps).flatMap((k) =>
      args[k] === undefined ? [] : [[k, args[k] as QueryValue]],
    ),
  );

const CURRENCY: Record<string, string> = {
  EBAY_AU: 'AUD',
  EBAY_DE: 'EUR',
  EBAY_GB: 'GBP',
};

interface StoreInfo {
  storeId: string;
  storeName: string;
  marketplaceId: string;
  canEdit: boolean;
}

/** The store, when the user can open it; `edit` also needs operate access. */
async function openStore(
  host: ActionHost,
  ctx: ToolCallContext,
  args: Args,
  edit: boolean,
): Promise<{ org: string; store: StoreInfo }> {
  const org = await host.workspaceFor(args, ctx);
  const body = (await host.get(ctx, '/store-lists/stores', {
    organizationId: org,
  })) as {
    stores?: StoreInfo[];
    disconnected?: { storeId: string; storeName: string }[];
  };
  const store = body.stores?.find((s) => s.storeId === args.storeId);
  if (!store) {
    const off = body.disconnected?.find((s) => s.storeId === args.storeId);
    throw new ToolArgumentError(
      off
        ? `${off.storeName}: its eBay login has expired. Reconnect it in Omni Core first.`
        : 'You have no access to this store, or it is in another workspace (see list_store_lists).',
    );
  }
  if (edit && !store.canEdit) {
    throw new ToolArgumentError(
      `This account can only view ${store.storeName}, not change it.`,
    );
  }
  return { org, store };
}

// ─── Proposed content ───

const ITEM_KEYS = [
  'sku',
  'version',
  'title',
  'description',
  'specifics',
  'category',
  'conditionNote',
  'price',
  'vehicles',
  'usePimVehicles',
];
const VEHICLE_KEYS = ['year', 'make', 'model', 'trim', 'engine', 'notes'];

const isText = (v: unknown): v is string | number =>
  typeof v === 'string' || typeof v === 'number';
const present = (v: unknown) => v !== undefined && v !== null && v !== '';

/** Item specifics as the import reads them: one "Name: value" per line. */
function specificsText(value: unknown, label: string): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolArgumentError(
      `${label}.specifics must be an object such as {"Color": "Black"}`,
    );
  }
  return Object.entries(value as Record<string, unknown>)
    .flatMap(([name, v]) =>
      (Array.isArray(v) ? (v as unknown[]) : [v]).map((x) => {
        if (!isText(x)) {
          throw new ToolArgumentError(
            `${label}.specifics "${name}" must be text or a list of texts`,
          );
        }
        // A line break or " | " would start another specific.
        return `${name}: ${String(x).replace(/\s*[\r\n|]+\s*/g, ', ')}`;
      }),
    )
    .join('\n');
}

function vehicleRows(value: unknown, label: string): Record<string, string>[] {
  if (!Array.isArray(value) || !value.length) {
    throw new ToolArgumentError(`${label}.vehicles must be a non-empty list`);
  }
  return value.map((raw: unknown, i) => {
    const at = `${label}.vehicles[${i}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ToolArgumentError(`${at} must be an object`);
    }
    const v = raw as Record<string, unknown>;
    const extra = Object.keys(v).filter((k) => !VEHICLE_KEYS.includes(k));
    if (extra.length) {
      throw new ToolArgumentError(
        `${at}: unknown key(s) ${extra.join(', ')}; use ${VEHICLE_KEYS.join(', ')}`,
      );
    }
    const row: Record<string, string> = {};
    for (const k of VEHICLE_KEYS) {
      if (!present(v[k])) continue;
      if (!isText(v[k])) throw new ToolArgumentError(`${at}.${k} must be text`);
      row[k] = String(v[k]);
    }
    if (!row.year || !row.make || !row.model) {
      throw new ToolArgumentError(
        `${at} needs year (2010 or 2010-2015), make and model`,
      );
    }
    return row;
  });
}

/** The assistant's items as rows of the store list import. */
export function importRows(
  raw: Record<string, unknown>[],
  firstRow: number,
): Record<string, unknown>[] {
  const seen = new Set<string>();
  return raw.map((item, i) => {
    const label = `items[${i}]`;
    const extra = Object.keys(item).filter((k) => !ITEM_KEYS.includes(k));
    if (extra.length) {
      throw new ToolArgumentError(
        `${label}: unknown key(s) ${extra.join(', ')}; use ${ITEM_KEYS.join(', ')}`,
      );
    }
    const sku = isText(item.sku) ? String(item.sku).trim() : '';
    if (!sku) throw new ToolArgumentError(`${label}.sku is required`);
    if (seen.has(sku)) {
      throw new ToolArgumentError(`${label}: SKU ${sku} is in this call twice`);
    }
    seen.add(sku);
    const row: Record<string, unknown> = { row: firstRow + i, sku };
    for (const k of [
      'version',
      'title',
      'description',
      'category',
      'conditionNote',
      'price',
    ]) {
      if (!present(item[k])) continue;
      if (!isText(item[k])) {
        throw new ToolArgumentError(`${label}.${k} must be text`);
      }
      row[k] = String(item[k]);
    }
    if (present(item.specifics)) {
      row.specifics = specificsText(item.specifics, label);
    }
    if (item.usePimVehicles === true) row.clearVehicles = true;
    else if (present(item.vehicles)) {
      row.vehicles = vehicleRows(item.vehicles, label);
    }
    if (Object.keys(row).every((k) => ['row', 'sku', 'version'].includes(k))) {
      throw new ToolArgumentError(`${label} (${sku}) proposes nothing`);
    }
    return row;
  });
}

type ImportCounts = Record<
  | 'total'
  | 'ok'
  | 'conflict'
  | 'lowPrice'
  | 'lowConflict'
  | 'unchanged'
  | 'refused',
  number
>;
interface CheckedRow {
  sku: string;
  status: string;
  lowPrice: boolean;
  messages: string[];
  changes: Record<string, unknown>;
}

export function contentPlan(
  org: string,
  store: Pick<StoreInfo, 'storeId' | 'storeName' | 'marketplaceId'>,
  importId: string,
  counts: ImportCounts,
  allowLowPrices: boolean,
  description?: string,
): ActionPlan {
  const low = counts.lowPrice - counts.lowConflict;
  const saves = counts.ok - (allowLowPrices ? 0 : low);
  if (saves < 1) {
    throw new ToolArgumentError(
      'None of the proposed values can be saved; see the results per part. Nothing was prepared.',
    );
  }
  const n = (count: number) => `${count} part${count === 1 ? '' : 's'}`;
  const warnings = [
    'The AI assistant wrote these values. Look through every old and new value before approving.',
    `They are saved for ${store.storeName} only. The PIM and other stores do not change, and listings already on eBay keep their text and price.`,
  ];
  if (low > 0) {
    warnings.push(
      allowLowPrices
        ? `${n(low)} would get a price more than 30% under the PIM price.`
        : `${n(low)} will not be saved, because the price is more than 30% under the PIM price.`,
    );
  }
  if (counts.conflict) {
    warnings.push(
      `${n(counts.conflict)} will not be saved, because someone changed them after the assistant read them.`,
    );
  }
  if (counts.refused) {
    warnings.push(`${n(counts.refused)} refused; the list says why.`);
  }
  return {
    kind: 'store_content',
    title: `Save text and prices for ${n(saves)} in ${store.storeName}`,
    vertical: 'automotive',
    workspaceId: org,
    previewTotal: saves,
    params: { storeId: store.storeId, importId, allowLowPrices },
    summary: {
      action: 'Save a store’s own listing content',
      store: store.storeName,
      about: description,
      currency: CURRENCY[store.marketplaceId] ?? 'USD',
      storeImport: {
        organizationId: org,
        storeId: store.storeId,
        importId,
        allowLowPrices,
      },
      warnings,
    },
  };
}

// ─── Tools ───

export function storeListTools(host: ActionHost): ToolDefinition[] {
  return [
    {
      name: 'list_store_lists',
      title: 'Store lists',
      description:
        'The eBay stores of this account that sell auto parts, with their teams and how many parts of each store’s list are in each stage (picked, needs_work, ready, live, failed…). Gives the storeId for the other store list tools. canEdit=false means view only.',
      schema: () => object({ workspaceId: workspaceProp }),
      available: has(VIEW),
      run: async (args, ctx) =>
        sanitize(
          await host.get(ctx, '/store-lists/stores', {
            organizationId: await host.workspaceFor(args, ctx),
          }),
        ),
    },
    {
      name: 'search_store_list',
      title: 'Parts of a store list',
      description:
        'Parts of one store’s list with their stage, price in this store, PIM price, stock, photo count, problems found, eBay item id and the other stores that have them; 50 per page (use offset). view=not_live finds parts the store does not sell yet. The counts per stage cover everything that matches.',
      schema: () =>
        object(
          {
            storeId: storeProp,
            ...filterProps,
            offset: offsetProp,
            workspaceId: workspaceProp,
          },
          ['storeId'],
        ),
      available: has(VIEW),
      run: async (args, ctx) => {
        const org = await host.workspaceFor(args, ctx);
        const page = (await host.get(
          ctx,
          `/store-lists/${args.storeId as string}/items`,
          {
            organizationId: org,
            ...filtersOf(args),
            offset: args.offset as number,
          },
        )) as {
          store: { storeName: string; currency: string };
          items: Record<string, unknown>[];
          counts: unknown;
          total: number;
          pageSize: number;
        };
        return sanitize(
          {
            store: page.store.storeName,
            currency: page.store.currency,
            total: page.total,
            counts: page.counts,
            pageSize: page.pageSize,
            items: page.items.map((i) => ({
              catalogProductId: i.catalogProductId,
              sku: i.sku,
              title: i.ownTitle ?? i.title,
              mpn: i.mpn,
              brand: i.brand,
              category: i.category,
              stage: i.stage,
              stock: i.quantity,
              storePrice: i.storePrice,
              pimPrice: i.pimPrice,
              priceSource: i.priceSource,
              photoCount: i.photoCount,
              storeOwnFields: i.ownFields,
              checkErrors: i.checkErrors,
              publishError: i.publishError,
              ebayItemId: i.ebayItemId,
              livePrice: i.livePrice,
              otherStores: i.otherStores,
            })),
          },
          { maxString: 400 },
        );
      },
    },
    {
      name: 'get_store_parts',
      title: 'Parts in full, as a store lists them',
      description: `Everything needed to improve parts of one store: title, description, item specifics, category, condition note, price and vehicles exactly as this store would publish them now, plus part numbers, photo links (look at them with get_item_images), and the specifics eBay requires and recommends for the category. Up to ${MAX_FULL_PARTS} parts. Keep each part’s version and send it back with propose_store_content, so changes made meanwhile are noticed.`,
      schema: () =>
        object(
          {
            storeId: storeProp,
            catalogProductIds: idsProp(MAX_FULL_PARTS, 'Parts in the list'),
            workspaceId: workspaceProp,
          },
          ['storeId', 'catalogProductIds'],
        ),
      available: has(VIEW),
      run: async (args, ctx) => {
        const ids = args.catalogProductIds as string[];
        const body = (await host.post(
          ctx,
          `/store-lists/${args.storeId as string}/export`,
          {
            organizationId: await host.workspaceFor(args, ctx),
            catalogProductIds: ids,
          },
        )) as { rows: Record<string, unknown>[]; specificsWaiting: unknown };
        // A cut description would come back cut, so whole parts or none.
        const parts: unknown[] = [];
        let size = 0;
        for (const row of body.rows) {
          const part = sanitize(row, { maxString: 40_000 });
          size += JSON.stringify(part).length;
          if (parts.length && size > MAX_PARTS_CHARS) break;
          parts.push(part);
        }
        const { store } = await openStore(host, ctx, args, false);
        const site = listingSite(store.marketplaceId);
        return {
          parts,
          howToWrite: site ? writingRules(site) : undefined,
          askAgainFor:
            parts.length < body.rows.length
              ? body.rows.slice(parts.length).map((r) => r.catalogProductId)
              : undefined,
          notInList:
            body.rows.length < ids.length
              ? `${ids.length - body.rows.length} of these parts are not in this store’s list; add them first with add_to_store_list.`
              : undefined,
          specificsWaiting: body.specificsWaiting,
        };
      },
    },
    {
      name: 'add_to_store_list',
      title: 'Add parts to a store list',
      description:
        'Prepare adding auto parts to a store’s list, so its team can price and publish them. Find them with search_store_list view=not_live. The same part may be in several stores; stock is shared. Nothing goes to eBay. The user approves in the Omni Core web app.',
      write: 'action',
      schema: () =>
        object(
          {
            storeId: storeProp,
            catalogProductIds: idsProp(MAX_ADD, 'Parts to add'),
            workspaceId: workspaceProp,
          },
          ['storeId', 'catalogProductIds'],
        ),
      available: has(ADD),
      run: async (args, ctx) => {
        const { org, store } = await openStore(host, ctx, args, true);
        const ids = args.catalogProductIds as string[];
        const found: {
          catalogProductId: string;
          sku: string | null;
          title: string | null;
          quantity: number;
          blocked: string | null;
          stores: { storeId: string; storeName: string; live: boolean }[];
        }[] = [];
        for (let i = 0; i < ids.length; i += 200) {
          const page = (await host.get(ctx, '/store-lists/products', {
            organizationId: org,
            ids: ids.slice(i, i + 200).join(','),
          })) as { items: typeof found };
          found.push(...page.items);
        }
        const already = found.filter((p) =>
          p.stores.some((s) => s.storeId === store.storeId),
        );
        const blocked = found.filter((p) => p.blocked && !already.includes(p));
        const add = found.filter((p) => !p.blocked && !already.includes(p));
        const result = {
          alreadyInList: already.length,
          notFound: ids.length - found.length,
          cannotBeSold: blocked
            .slice(0, 20)
            .map((p) => ({ sku: p.sku, reason: p.blocked })),
          cannotBeSoldCount: blocked.length,
        };
        if (!add.length) {
          throw new ToolArgumentError(
            `Nothing to add: ${JSON.stringify(result)}`,
          );
        }
        const prepared = await prepareAction(host, ctx, {
          kind: 'store_add',
          title: `Add ${add.length} part${add.length === 1 ? '' : 's'} to the ${store.storeName} list`,
          vertical: 'automotive',
          workspaceId: org,
          previewTotal: add.length,
          params: {
            storeId: store.storeId,
            ids: add.map((p) => p.catalogProductId),
          },
          summary: {
            action: 'Add parts to a store list',
            store: store.storeName,
            storeParts: add.map((p) => ({
              sku: p.sku,
              title: p.title,
              note: p.stores.length
                ? `also in ${p.stores.map((s) => s.storeName).join(', ')}`
                : undefined,
            })),
            warnings: ['Nothing is published by this.'],
          },
        });
        return withoutLongLists({ ...(prepared as object), ...result });
      },
    },
    {
      name: 'propose_store_content',
      title: 'Propose text and prices for a store',
      description: `Stage the title, description, item specifics, category, condition note, price and vehicles you worked out for parts of ONE store’s list, up to ${MAX_PROPOSED} per call. Read them first with get_store_parts and pass each part’s version. Write all text in the language and spelling of the store’s eBay site (see howToWrite from get_store_parts): German for eBay Germany, British or Australian English for those sites. Text copied from the PIM in another language must be rewritten. Only that store’s version changes, never the PIM, other stores or live listings. Every value is checked at once (80-character titles, eBay category, vehicles against eBay’s list) and the result per part comes back, so you can fix and propose again. The user approves in the Omni Core web app, where they see every old and new value and can undo it later.`,
      write: 'action',
      schema: () =>
        object(
          {
            storeId: storeProp,
            items: {
              type: 'array',
              items: { type: 'object' },
              minItems: 1,
              maxItems: MAX_PROPOSED,
              description:
                'Each: {"sku", "version", and only what should change: "title", "description" (HTML allowed), "specifics": {"Color": "Black", "Material": ["Steel", "Rubber"]} (added to or replacing the same names), "category": "33640", "conditionNote", "price": 149.99 (in the store’s currency), "vehicles": [{"year": "2010-2015", "make", "model", "trim", "engine"}] (the full list, replaces the vehicles), "usePimVehicles": true (back to the PIM’s vehicles)}. The text CLEAR as a value goes back to the PIM’s value. Brand and MPN are corrected in the PIM, not here.',
            },
            allowLowPrices: {
              type: 'boolean',
              description:
                'Set to true only when the user asked for prices more than 30% under the PIM price; otherwise those parts are not saved.',
            },
            appendTo: {
              type: 'string',
              format: 'uuid',
              description:
                'approvalId of a pending proposal of yours for the same store, to add these parts to it (up to 2,000). A part can be in one proposal once.',
            },
            description: { type: 'string', maxLength: 200 },
            workspaceId: workspaceProp,
          },
          ['storeId', 'items'],
        ),
      available: has(SELL),
      run: async (args, ctx) => {
        host.assertActionsEnabled();
        const { org, store } = await openStore(host, ctx, args, true);
        const base = `/store-lists/${store.storeId}/imports`;
        const appendTo = args.appendTo as string | undefined;
        let importId: string | undefined;
        let before = 0;
        let allowLow = args.allowLowPrices === true;
        let description = args.description as string | undefined;
        if (appendTo) {
          const open = await host.store.getApproval(appendTo, ctx.user.id);
          if (
            open?.status !== 'pending' ||
            open.plan.kind !== 'store_content' ||
            open.plan.params.storeId !== store.storeId
          ) {
            throw new ToolArgumentError(
              'appendTo must be a pending store content proposal of yours for the same store',
            );
          }
          importId = open.plan.params.importId as string;
          allowLow = args.allowLowPrices
            ? true
            : open.plan.params.allowLowPrices === true;
          description ??= open.plan.summary.about as string | undefined;
          const now = (await host.get(ctx, `${base}/${importId}`, {
            organizationId: org,
          })) as { total: number };
          before = now.total;
        }
        const rows = importRows(
          args.items as Record<string, unknown>[],
          before + 1,
        );
        const checked = (await host.post(ctx, base, {
          organizationId: org,
          ...(importId ? { importId } : {}),
          fileName: `AI assistant${description ? `: ${description}` : ''}`,
          rows,
        })) as { id: string; counts: ImportCounts };
        const page = (await host.get(ctx, `${base}/${checked.id}`, {
          organizationId: org,
          offset: before,
        })) as { rows: CheckedRow[] };
        const results = page.rows.map((r) => ({
          sku: r.sku,
          result:
            r.status === 'ok' && r.lowPrice && !allowLow
              ? 'not saved: low price'
              : ({
                  ok: 'will be saved',
                  conflict:
                    'not saved: changed in Omni Core since you read it; read it again and propose the new values in a new proposal',
                  unchanged: 'no change',
                  refused: 'refused',
                }[r.status] ?? r.status),
          fields: Object.keys(r.changes),
          messages: r.messages.length ? r.messages : undefined,
        }));
        let plan: ActionPlan;
        try {
          plan = contentPlan(
            org,
            store,
            checked.id,
            checked.counts,
            allowLow,
            description,
          );
        } catch (err) {
          if (!(err instanceof ToolArgumentError)) throw err;
          throw new ToolArgumentError(
            `${err.message} ${JSON.stringify(results)}`,
          );
        }
        if (!appendTo) {
          return {
            ...((await prepareAction(host, ctx, plan)) as object),
            results,
          };
        }
        const updated = await host.store.updatePendingApproval(
          appendTo,
          ctx.user.id,
          () => plan,
        );
        return {
          nothingChangedYet: true,
          approvalId: updated.id,
          approvalUrl: host.approvalUrl(updated.id),
          partsToSave: plan.previewTotal,
          warnings: plan.summary.warnings,
          results,
        };
      },
    },
    {
      name: 'publish_store_parts',
      title: 'Publish parts of a store list',
      description: `Check up to ${MAX_PUBLISH} parts of one store’s list and prepare publishing the ready ones to that store on eBay, at the store’s price and with its own text, design and policies. Parts with problems are left out and reported with the reason. The user approves in the Omni Core web app; follow it with get_action_status.`,
      write: 'action',
      schema: () =>
        object(
          {
            storeId: storeProp,
            catalogProductIds: idsProp(MAX_PUBLISH, 'Parts to publish'),
            workspaceId: workspaceProp,
          },
          ['storeId', 'catalogProductIds'],
        ),
      available: has(SELL),
      run: async (args, ctx) => {
        host.assertActionsEnabled();
        const { org, store } = await openStore(host, ctx, args, true);
        const base = `/store-lists/${store.storeId}`;
        const ids = args.catalogProductIds as string[];
        const held: { id: string; sku: string | null; reasons: string[] }[] =
          [];
        for (let i = 0; i < ids.length; i += STORE_PUBLISH_CHUNK) {
          const res = (await host.post(ctx, `${base}/check`, {
            organizationId: org,
            catalogProductIds: ids.slice(i, i + STORE_PUBLISH_CHUNK),
          })) as {
            held: {
              catalogProductId: string;
              sku: string | null;
              reasons: string[];
            }[];
          };
          held.push(
            ...res.held.map((h) => ({
              id: h.catalogProductId,
              sku: h.sku,
              reasons: h.reasons,
            })),
          );
        }
        // Read after the check, which also brings the live state up to date.
        const { rows } = (await host.post(ctx, `${base}/export`, {
          organizationId: org,
          catalogProductIds: ids,
        })) as {
          rows: {
            catalogProductId: string;
            sku: string;
            title: string;
            price: number | null;
            quantity: number;
            live: boolean;
          }[];
        };
        const isHeld = new Set(held.map((h) => h.id));
        const ready = rows.filter(
          (r) => !r.live && r.quantity > 0 && !isHeld.has(r.catalogProductId),
        );
        const result = {
          leftOut: held.map(({ sku, reasons }) => ({ sku, reasons })),
          alreadyLive: rows.filter((r) => r.live).map((r) => r.sku),
          soldOut: rows
            .filter((r) => !r.live && r.quantity <= 0)
            .map((r) => r.sku),
          notInList: ids.length - rows.length,
        };
        if (!ready.length) {
          throw new ToolArgumentError(
            `None of these parts can be published now: ${JSON.stringify(result)}`,
          );
        }
        const n = `${ready.length} part${ready.length === 1 ? '' : 's'}`;
        const prepared = await prepareAction(host, ctx, {
          kind: 'store_publish',
          title: `Publish ${n} to ${store.storeName} on eBay`,
          vertical: 'automotive',
          workspaceId: org,
          previewTotal: ready.length,
          params: {
            storeId: store.storeId,
            ids: ready.map((r) => r.catalogProductId),
          },
          summary: {
            action: 'Publish from a store list',
            store: store.storeName,
            currency: CURRENCY[store.marketplaceId] ?? 'USD',
            storeParts: ready.map((r) => ({
              sku: r.sku,
              title: r.title,
              price: r.price,
            })),
            leftOut: held.length ? held.length : undefined,
            warnings: [
              'These go live on eBay for buyers. Each part is checked once more before it is sent.',
            ],
          },
        });
        return withoutLongLists({ ...(prepared as object), ...result });
      },
    },
  ];
}

/** The approval page shows every part; the assistant gets the first few. */
function withoutLongLists(out: Record<string, unknown>) {
  const preview = out.preview as { storeParts?: unknown[] } | undefined;
  const parts = preview?.storeParts;
  if (!parts || parts.length <= 20) return out;
  return {
    ...out,
    preview: {
      ...preview,
      storeParts: parts.slice(0, 20),
      moreParts: parts.length - 20,
    },
  };
}
