import { type Args, scalarArgs, ToolArgumentError } from './mcp-args.js';
import { hasAll, type Vertical } from './mcp-access.js';
import type { QueryValue } from './mcp-internal-api.js';
import { sanitize } from './mcp-output.js';
import {
  catalogSearchSchema,
  limitProp,
  object,
  offsetProp,
  pimFilterProps,
  workspaceProp,
  type ToolCallContext,
  type ToolDefinition,
} from './mcp-tool-kit.js';

/**
 * Read-only MCP tools for the rest of the PIM and catalogue screens
 * (2026-12-19): PIM facets and suggestions, PIM operations (production,
 * stock inquiries, store drafts), the catalogue product master, imports and
 * their compliance audits, catalogue summaries, facets and suggestions,
 * listing revisions, and the fashion / Business & Industrial workspaces,
 * review queues and incidents.
 *
 * Every tool calls an existing GET route as the signed-in user, so the API
 * applies the same permissions and workspace scope as the web app. Writes
 * (edits, approvals, imports, publishing) are deliberately not here.
 */
export interface CatalogToolHost {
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
}

type WorkspaceVertical = Exclude<Vertical, 'automotive'>;

const WORKSPACE_BASE: Record<WorkspaceVertical, string> = {
  fashion: '/fashion',
  business_industrial: '/business-industrial',
};

/** Verticals of a per-vertical tool that this user may call (all keys required). */
function allowedOf<V extends string>(
  map: Partial<Record<V, string[]>>,
  perms: Set<string>,
): V[] {
  return (Object.keys(map) as V[]).filter((v) => hasAll(perms, map[v] ?? []));
}

function pickVertical<V extends string>(
  map: Partial<Record<V, string[]>>,
  args: Args,
  perms: Set<string>,
): V {
  const allowed = allowedOf(map, perms);
  const chosen = (args.vertical as V | undefined) ?? allowed[0];
  if (!chosen || !allowed.includes(chosen)) {
    throw new ToolArgumentError(
      `vertical must be one of: ${allowed.join(', ') || '(none available)'}`,
    );
  }
  return chosen;
}

const verticalProp = <V extends string>(
  map: Partial<Record<V, string[]>>,
  perms: Set<string>,
) => {
  const allowed = allowedOf(map, perms);
  return {
    type: 'string' as const,
    enum: allowed,
    description: `Defaults to ${allowed[0] ?? '(none)'}.`,
  };
};

const uuid = (description?: string) => ({
  type: 'string' as const,
  format: 'uuid' as const,
  ...(description ? { description } : {}),
});

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: unknown, name: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !YMD.test(value)) {
    throw new ToolArgumentError(`${name} must be YYYY-MM-DD`);
  }
  return value;
};

const bool = (value: unknown): string | undefined =>
  value === undefined ? undefined : value ? 'true' : 'false';

// ── Permission maps ────────────────────────────────────────────────────

const PIM_OPS = ['catalog.view'];
const DRAFTS = ['catalog.view', 'published_listings.view'];
const DRAFT_SALES = ['catalog.view', 'published_listings.view', 'orders.view'];
const STOCK_LOOKUP = ['pim.stock.lookup'];

/** catalog-import GETs check access per vertical in the service. */
const IMPORT_VERTICALS: Record<Vertical, string[]> = {
  automotive: ['catalog.view'],
  fashion: ['fashion.import'],
  business_industrial: ['business_industrial.access'],
};
const canImports = (p: Set<string>) =>
  allowedOf(IMPORT_VERTICALS, p).length > 0;
const canPreviewImport = (p: Set<string>) =>
  p.has('catalog.view') ||
  p.has('fashion.import') ||
  p.has('business_industrial.import');

const SUMMARY_VERTICALS: Record<Vertical, string[]> = {
  automotive: ['listings.view'],
  fashion: ['fashion.access', 'fashion.listings.view'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.listings.view',
  ],
};
const WORKSPACE_DASHBOARD: Record<WorkspaceVertical, string[]> = {
  fashion: ['fashion.access', 'fashion.dashboard.view'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.dashboard.view',
  ],
};
const WORKSPACE_LISTINGS: Record<WorkspaceVertical, string[]> = {
  fashion: ['fashion.access', 'fashion.listings.view'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.listings.view',
  ],
};
const PRIVATE_REVIEW: Record<WorkspaceVertical, string[]> = {
  fashion: ['fashion.access', 'fashion.authenticity.review'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.review.private',
  ],
};
const INCIDENTS: Record<WorkspaceVertical, string[]> = {
  fashion: ['fashion.access', 'fashion.incidents.manage'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.incidents.view',
  ],
};
const BI_REVIEW = ['business_industrial.access', 'business_industrial.review'];
const BI_CATEGORIES = [
  'business_industrial.access',
  'business_industrial.listings.view',
];

const LIST = { maxString: 1000 };

export function catalogTools(host: CatalogToolHost): ToolDefinition[] {
  const get = (
    ctx: ToolCallContext,
    path: string,
    query?: Record<string, QueryValue>,
  ) => host.get(ctx, path, query);
  const ws = (args: Args, ctx: ToolCallContext) => host.workspaceFor(args, ctx);

  return [
    // ── PIM (product master) ────────────────────────────────────────────
    {
      name: 'pim_facets',
      title: 'PIM filter counts',
      description:
        'Counts per filter value (brand, make, part type, condition, eBay status, issue, source, locale…) for the products matching the given PIM filters, as on the PIM screen sidebar.',
      schema: () => object({ ...pimFilterProps }),
      available: (p) => p.has('pim.view'),
      run: async (args, ctx) =>
        sanitize(await get(ctx, '/pim/products/facets', scalarArgs(args))),
    },
    {
      name: 'pim_suggestions',
      title: 'PIM enrichment suggestions',
      description:
        'Enrichment suggestions the PIM analysis proposed (field, current and suggested value, rule, confidence), filtered by rule and status. Applying or rejecting them is done in the web app.',
      schema: () =>
        object({
          rule: {
            type: 'string',
            maxLength: 40,
            description: 'Suggestion rule code, from pim_overview.',
          },
          status: {
            type: 'string',
            enum: ['pending', 'applied', 'rejected'],
            default: 'pending',
          },
          page: { type: 'integer', minimum: 1 },
          pageSize: limitProp(50, 20),
        }),
      available: (p) => p.has('pim.view'),
      run: async (args, ctx) =>
        sanitize(await get(ctx, '/pim/suggestions', scalarArgs(args)), LIST),
    },
    {
      name: 'pim_export_stores',
      title: 'PIM Seller Hub export stores',
      description:
        'eBay stores the PIM Seller Hub export can target, each with usable=false and a reason when it cannot be used (for example missing business policies or an expired login).',
      schema: () => object({}),
      available: (p) => p.has('pim.view'),
      run: async (_args, ctx) => sanitize(await get(ctx, '/pim/export/stores')),
    },

    // ── PIM operations (production, stock inquiries, store drafts) ─────
    {
      name: 'pim_ops_workspaces',
      title: 'PIM operations workspaces',
      description:
        'Workspaces available on the PIM operations screen, with their product counts.',
      schema: () => object({}),
      available: (p) => hasAll(p, PIM_OPS),
      run: async (_args, ctx) =>
        sanitize(await get(ctx, '/pim-operations/workspaces')),
    },
    {
      name: 'pim_ops_products',
      title: 'PIM operations products',
      description:
        'Auto-parts products on the PIM operations screen: stock source, production type, part class, engine condition, review state, price and stocked date. Pages of 100; page with offset.',
      schema: () =>
        object({
          workspaceId: workspaceProp,
          q: { type: 'string', maxLength: 120 },
          source: {
            type: 'string',
            enum: [
              'blackline',
              'owned_new',
              'donor_600',
              'new_vendor',
              'used_vendor',
              'unclassified',
            ],
          },
          production: { type: 'string', enum: ['studio', 'catalog'] },
          partClass: { type: 'string', enum: ['engine', 'bumper', 'other'] },
          engineCondition: {
            type: 'string',
            enum: ['ENG OK', 'ENG WD', 'ENG PO'],
          },
          review: {
            type: 'string',
            enum: ['pending', 'submitted', 'approved'],
          },
          make: { type: 'string', maxLength: 80 },
          minPrice: { type: 'number', minimum: 0 },
          maxPrice: { type: 'number', minimum: 0 },
          stockedFrom: {
            type: 'string',
            maxLength: 10,
            description: 'YYYY-MM-DD',
          },
          stockedTo: {
            type: 'string',
            maxLength: 10,
            description: 'YYYY-MM-DD',
          },
          offset: { ...offsetProp, maximum: 2_000_000 },
        }),
      available: (p) => hasAll(p, PIM_OPS),
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, '/pim-operations/products', {
            organizationId: await ws(args, ctx),
            q: args.q as string,
            source: args.source as string,
            production: args.production as string,
            partClass: args.partClass as string,
            engineCondition: args.engineCondition as string,
            review: args.review as string,
            make: args.make as string,
            minPrice: args.minPrice as number,
            maxPrice: args.maxPrice as number,
            stockedFrom: day(args.stockedFrom, 'stockedFrom'),
            stockedTo: day(args.stockedTo, 'stockedTo'),
            offset: args.offset as number,
          }),
          LIST,
        ),
    },
    {
      name: 'pim_ops_production',
      title: 'PIM production overview',
      description:
        'Production pipeline counts for a workspace: products per stock source, production type, part class and review state.',
      schema: () => object({ workspaceId: workspaceProp }),
      available: (p) => hasAll(p, PIM_OPS),
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, '/pim-operations/production', {
            organizationId: await ws(args, ctx),
          }),
        ),
    },
    {
      name: 'pim_stock_inquiries',
      title: 'PIM stock inquiries',
      description:
        'The latest 100 stock inquiries received for a workspace (part number, vehicle, when), newest first.',
      schema: () => object({ workspaceId: workspaceProp }),
      available: (p) => hasAll(p, STOCK_LOOKUP),
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, '/pim-operations/inquiries', {
            organizationId: await ws(args, ctx),
          }),
          LIST,
        ),
    },
    {
      name: 'pim_inquiry_matches',
      title: 'PIM stock inquiry matches',
      description:
        'Stock that matches one inquiry (by eventId from pim_stock_inquiries).',
      schema: () =>
        object(
          {
            eventId: { type: 'string', maxLength: 160 },
            workspaceId: workspaceProp,
          },
          ['eventId'],
        ),
      available: (p) => hasAll(p, STOCK_LOOKUP),
      run: async (args, ctx) => {
        const eventId =
          typeof args.eventId === 'string' ? args.eventId.trim() : '';
        if (!eventId) throw new ToolArgumentError('eventId is required');
        return sanitize(
          await get(
            ctx,
            `/pim-operations/inquiries/${encodeURIComponent(eventId)}/matches`,
            { organizationId: await ws(args, ctx) },
          ),
          LIST,
        );
      },
    },
    {
      name: 'pim_store_drafts',
      title: 'PIM store draft batches',
      description:
        'Draft batches staged for one eBay store (latest 50). With batchId, the rows of that batch (pending, reviewed or excluded) instead.',
      schema: () =>
        object(
          {
            storeId: uuid('Store id (see whoami or get_ebay_stores).'),
            batchId: uuid('Batch id from the batch list.'),
            disposition: {
              type: 'string',
              enum: ['pending', 'reviewed', 'excluded'],
              description: 'Only with batchId.',
            },
            offset: { ...offsetProp, maximum: 25_000 },
            workspaceId: workspaceProp,
          },
          ['storeId'],
        ),
      available: (p) => hasAll(p, DRAFTS),
      run: async (args, ctx) => {
        const organizationId = await ws(args, ctx);
        const storeId = args.storeId as string;
        if (!args.batchId) {
          if (args.disposition !== undefined || args.offset !== undefined) {
            throw new ToolArgumentError(
              'disposition and offset need a batchId',
            );
          }
          return sanitize(
            await get(ctx, `/pim-operations/stores/${storeId}/drafts`, {
              organizationId,
            }),
            LIST,
          );
        }
        return sanitize(
          await get(
            ctx,
            `/pim-operations/stores/${storeId}/drafts/${args.batchId as string}`,
            {
              organizationId,
              disposition: args.disposition as string,
              offset: args.offset as number,
            },
          ),
          LIST,
        );
      },
    },
    {
      name: 'pim_draft_sales',
      title: 'Sales history for a draft',
      description:
        "Past single-unit eBay sales of a draft's exact SKU at that store over 365 days: count, price range, median and latest order date per currency.",
      schema: () =>
        object(
          {
            storeId: uuid(),
            batchId: uuid(),
            productId: uuid(),
            workspaceId: workspaceProp,
          },
          ['storeId', 'batchId', 'productId'],
        ),
      available: (p) => hasAll(p, DRAFT_SALES),
      run: async (args, ctx) =>
        sanitize(
          await get(
            ctx,
            `/pim-operations/stores/${args.storeId as string}/drafts/${args.batchId as string}/${args.productId as string}/sales`,
            { organizationId: await ws(args, ctx) },
          ),
        ),
    },

    // ── Catalogue product master ────────────────────────────────────────
    {
      name: 'search_catalog_products',
      title: 'Search the catalogue product master',
      description:
        'The imported catalogue product master (SKU, title, price, quantity, brand, part type, category, condition, images, fitment, readiness). Filter by text, SKU, price, stock, readiness or missing data. Returns {total, items}; page with offset.',
      schema: () =>
        object({
          search: { type: 'string', maxLength: 200 },
          sku: { type: 'string', maxLength: 160 },
          readinessStatus: {
            type: 'string',
            enum: ['ready', 'needs_review', 'all'],
          },
          brands: {
            type: 'string',
            maxLength: 300,
            description: 'Comma-separated.',
          },
          partTypes: {
            type: 'string',
            maxLength: 300,
            description: 'Comma-separated.',
          },
          categoryIds: {
            type: 'string',
            maxLength: 300,
            description: 'Comma-separated eBay category ids.',
          },
          priceMin: { type: 'number', minimum: 0 },
          priceMax: { type: 'number', minimum: 0 },
          inStock: { type: 'boolean' },
          hasImages: { type: 'boolean' },
          missingImages: { type: 'boolean' },
          missingFitment: { type: 'boolean' },
          missingDescription: { type: 'boolean' },
          missingOem: { type: 'boolean' },
          importId: uuid('Only products from this import.'),
          limit: limitProp(50, 20),
          offset: offsetProp,
        }),
      available: (p) => p.has('catalog.view'),
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, '/catalog-products', {
            search: args.search as string,
            sku: args.sku as string,
            readinessStatus: args.readinessStatus as string,
            brands: args.brands as string,
            partTypes: args.partTypes as string,
            categoryIds: args.categoryIds as string,
            priceMin: args.priceMin as number,
            priceMax: args.priceMax as number,
            inStock: bool(args.inStock),
            hasImages: bool(args.hasImages),
            missingImages: bool(args.missingImages),
            missingFitment: bool(args.missingFitment),
            missingDescription: bool(args.missingDescription),
            missingOem: bool(args.missingOem),
            importId: args.importId as string,
            limit: (args.limit as number | undefined) ?? 20,
            offset: args.offset as number,
          }),
          { maxString: 500 },
        ),
    },
    {
      name: 'get_catalog_product',
      title: 'Get catalogue product',
      description:
        'One catalogue master product by id (from search_catalog_products), with every field, item specifics and photos.',
      schema: () => object({ id: uuid() }, ['id']),
      available: (p) => p.has('catalog.view'),
      run: async (args, ctx) =>
        sanitize(await get(ctx, `/catalog-products/${args.id as string}`)),
    },

    // ── Imports and compliance ──────────────────────────────────────────
    {
      name: 'list_catalog_imports',
      title: 'Catalogue imports',
      description:
        'Catalogue file imports you can see (yours, or everyone’s with users.view), newest first, with status and row counts, plus overall import stats.',
      schema: (p) =>
        object({
          vertical: verticalProp(IMPORT_VERTICALS, p),
          status: {
            type: 'string',
            maxLength: 40,
            description: 'e.g. pending, processing, completed, failed.',
          },
          limit: limitProp(50, 20),
          offset: offsetProp,
        }),
      available: canImports,
      run: async (args, ctx) => {
        const vertical = args.vertical
          ? pickVertical(IMPORT_VERTICALS, args, ctx.permissions)
          : undefined;
        const [imports, stats] = await Promise.all([
          get(ctx, '/catalog-import', {
            vertical,
            status: args.status as string,
            limit: (args.limit as number | undefined) ?? 20,
            offset: args.offset as number,
          }),
          get(ctx, '/catalog-import/stats', { vertical }),
        ]);
        return sanitize({ stats, imports }, LIST);
      },
    },
    {
      name: 'get_catalog_import',
      title: 'Get catalogue import',
      description:
        'One import by id: status, counts, errors and the verification summary. preview=true adds the first five source rows.',
      schema: () =>
        object({ id: uuid(), preview: { type: 'boolean' } }, ['id']),
      available: canImports,
      run: async (args, ctx) => {
        const id = args.id as string;
        if (args.preview && !canPreviewImport(ctx.permissions)) {
          throw new ToolArgumentError(
            'preview needs catalog.view, fashion.import or business_industrial.import',
          );
        }
        const [record, preview] = await Promise.all([
          get(ctx, `/catalog-import/${id}`),
          args.preview
            ? get(ctx, `/catalog-import/${id}/preview`)
            : Promise.resolve(undefined),
        ]);
        return sanitize(
          preview ? { ...(record as object), preview } : record,
          LIST,
        );
      },
    },
    {
      name: 'get_catalog_import_rows',
      title: 'Catalogue import rows',
      description:
        'Rows of one import with their status and error, filtered by row status (for example failed).',
      schema: () =>
        object(
          {
            id: uuid(),
            status: { type: 'string', maxLength: 40 },
            limit: limitProp(50, 20),
            offset: offsetProp,
          },
          ['id'],
        ),
      available: canImports,
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, `/catalog-import/${args.id as string}/rows`, {
            status: args.status as string,
            limit: (args.limit as number | undefined) ?? 20,
            offset: args.offset as number,
          }),
          LIST,
        ),
    },
    {
      name: 'get_compliance_audit',
      title: 'eBay compliance audit',
      description:
        'eBay compliance audit log of one import (with a summary) or of one catalogue product: what was checked, what failed and what was auto-fixed. Give importId or productId.',
      schema: () =>
        object({
          importId: uuid(),
          productId: uuid('Catalogue product id (needs catalog.view).'),
          limit: limitProp(200, 50),
        }),
      available: (p) => p.has('catalog.compliance'),
      run: async (args, ctx) => {
        const importId = args.importId as string | undefined;
        const productId = args.productId as string | undefined;
        if (!importId === !productId) {
          throw new ToolArgumentError(
            'Give exactly one of importId, productId',
          );
        }
        const limit = (args.limit as number | undefined) ?? 50;
        // The audit routes look rows up by id alone; open the import or the
        // product first so the user's own access decides what they may read.
        if (importId) {
          await get(ctx, `/catalog-import/${importId}`);
          return sanitize(
            await get(ctx, `/catalog-import/compliance/audit/${importId}`, {
              limit,
            }),
            LIST,
          );
        }
        if (!ctx.permissions.has('catalog.view')) {
          throw new ToolArgumentError('productId needs catalog.view');
        }
        await get(ctx, `/catalog-products/${productId}`);
        return sanitize(
          await get(
            ctx,
            `/catalog-import/compliance/audit/product/${productId}`,
            { limit },
          ),
          LIST,
        );
      },
    },

    // ── Catalogue summaries, facets, suggestions, revisions ─────────────
    {
      name: 'get_catalog_summary',
      title: 'Catalogue summary',
      description:
        'Headline counts of a catalogue vertical: products, published, ready, needing review or images, stock levels.',
      schema: (p) =>
        object({
          vertical: verticalProp(SUMMARY_VERTICALS, p),
          workspaceId: {
            ...workspaceProp,
            description:
              'Fashion and Business & Industrial only. ' +
              workspaceProp.description,
          },
        }),
      available: (p) => allowedOf(SUMMARY_VERTICALS, p).length > 0,
      run: async (args, ctx) => {
        const vertical = pickVertical(SUMMARY_VERTICALS, args, ctx.permissions);
        if (vertical === 'automotive') {
          if (args.workspaceId) {
            throw new ToolArgumentError(
              'workspaceId does not apply to automotive',
            );
          }
          return sanitize(
            await get(ctx, '/listings/summary', { vertical: 'automotive' }),
          );
        }
        return sanitize(
          await get(ctx, `${WORKSPACE_BASE[vertical]}/catalog/summary`, {
            organizationId: args.workspaceId as string,
          }),
        );
      },
    },
    {
      name: 'get_catalog_facets',
      title: 'Catalogue filter counts',
      description:
        'Counts per brand, category, condition, status and stock level for the catalogue items matching the same filters as search_catalog.',
      schema: catalogSearchSchema,
      available: (p) => allowedOf(SUMMARY_VERTICALS, p).length > 0,
      run: async (args, ctx) => {
        const { base, query } = host.catalogRequest(args, ctx);
        return sanitize(await get(ctx, `${base}/facets`, query));
      },
    },
    {
      name: 'suggest_catalog',
      title: 'Catalogue search suggestions',
      description:
        'Type-ahead suggestions (titles, SKUs, brands) for a partial search text. Useful to find the right spelling or SKU before search_catalog.',
      schema: (p) =>
        object(
          {
            vertical: verticalProp(SUMMARY_VERTICALS, p),
            query: { type: 'string', maxLength: 200 },
            limit: limitProp(20, 10),
            workspaceId: workspaceProp,
          },
          ['query'],
        ),
      available: (p) => allowedOf(SUMMARY_VERTICALS, p).length > 0,
      run: async (args, ctx) => {
        const vertical = pickVertical(SUMMARY_VERTICALS, args, ctx.permissions);
        const q = args.query as string;
        const limit = (args.limit as number | undefined) ?? 10;
        if (vertical === 'automotive') {
          return sanitize(
            await get(ctx, '/listings/search/suggest', { q, limit }),
          );
        }
        return sanitize(
          await get(ctx, `${WORKSPACE_BASE[vertical]}/catalog/search/suggest`, {
            q,
            limit,
            organizationId: args.workspaceId as string,
          }),
        );
      },
    },
    {
      name: 'get_listing_revisions',
      title: 'Listing revision history',
      description:
        'Change history of one automotive catalogue listing (id from search_catalog): who changed which fields and when.',
      schema: () =>
        object({ id: uuid(), limit: limitProp(50, 20), offset: offsetProp }, [
          'id',
        ]),
      available: (p) => p.has('listings.view'),
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, `/listings/${args.id as string}/revisions`, {
            limit: (args.limit as number | undefined) ?? 20,
            offset: args.offset as number,
          }),
          LIST,
        ),
    },
    {
      name: 'get_business_industrial_categories',
      title: 'Business & Industrial categories',
      description:
        'The Business & Industrial category families with their eBay categories and required item specifics.',
      schema: () => object({}),
      available: (p) => hasAll(p, BI_CATEGORIES),
      run: async (_args, ctx) =>
        sanitize(await get(ctx, '/business-industrial/catalog/categories')),
    },

    // ── Fashion and Business & Industrial workspaces ────────────────────
    {
      name: 'get_vertical_workspace',
      title: 'Fashion / B&I workspace overview',
      description:
        'The fashion or Business & Industrial workspace dashboard: product, listing, review and incident counts for a workspace.',
      schema: (p) =>
        object({
          vertical: verticalProp(WORKSPACE_DASHBOARD, p),
          workspaceId: workspaceProp,
        }),
      available: (p) => allowedOf(WORKSPACE_DASHBOARD, p).length > 0,
      run: async (args, ctx) => {
        const v = pickVertical(WORKSPACE_DASHBOARD, args, ctx.permissions);
        return sanitize(
          await get(ctx, `${WORKSPACE_BASE[v]}/workspace`, {
            organizationId: args.workspaceId as string,
          }),
        );
      },
    },
    {
      name: 'list_vertical_listings',
      title: 'Fashion / B&I recent listings',
      description:
        'The most recently updated fashion or Business & Industrial listings of a workspace, as the intake screens show them (status, review, photos).',
      schema: (p) =>
        object({
          vertical: verticalProp(WORKSPACE_LISTINGS, p),
          limit: limitProp(50, 20),
          workspaceId: workspaceProp,
        }),
      available: (p) => allowedOf(WORKSPACE_LISTINGS, p).length > 0,
      run: async (args, ctx) => {
        const v = pickVertical(WORKSPACE_LISTINGS, args, ctx.permissions);
        return sanitize(
          await get(ctx, `${WORKSPACE_BASE[v]}/listings`, {
            organizationId: args.workspaceId as string,
            limit: (args.limit as number | undefined) ?? 20,
          }),
          LIST,
        );
      },
    },
    {
      name: 'get_listing_review',
      title: 'Authenticity / private review',
      description:
        'The authenticity review (fashion) or private review (Business & Industrial) of one listing: reviewer notes, decision and evidence.',
      schema: (p) =>
        object(
          {
            vertical: verticalProp(PRIVATE_REVIEW, p),
            id: uuid('Listing id.'),
            workspaceId: workspaceProp,
          },
          ['id'],
        ),
      available: (p) => allowedOf(PRIVATE_REVIEW, p).length > 0,
      run: async (args, ctx) => {
        const v = pickVertical(PRIVATE_REVIEW, args, ctx.permissions);
        return sanitize(
          await get(
            ctx,
            `${WORKSPACE_BASE[v]}/listings/${args.id as string}/review`,
            { organizationId: args.workspaceId as string },
          ),
        );
      },
    },
    {
      name: 'list_business_industrial_review_queue',
      title: 'B&I review queue',
      description:
        'Business & Industrial listings waiting for review in a workspace.',
      schema: () => object({ workspaceId: workspaceProp }),
      available: (p) => hasAll(p, BI_REVIEW),
      run: async (args, ctx) =>
        sanitize(
          await get(ctx, '/business-industrial/review', {
            organizationId: args.workspaceId as string,
          }),
          LIST,
        ),
    },
    {
      name: 'list_incidents',
      title: 'Listing incidents',
      description:
        'Open and past incidents (quarantined listings, eBay enforcement, takedowns) in the fashion or Business & Industrial workspace.',
      schema: (p) =>
        object({
          vertical: verticalProp(INCIDENTS, p),
          workspaceId: workspaceProp,
        }),
      available: (p) => allowedOf(INCIDENTS, p).length > 0,
      run: async (args, ctx) => {
        const v = pickVertical(INCIDENTS, args, ctx.permissions);
        return sanitize(
          await get(ctx, `${WORKSPACE_BASE[v]}/incidents`, {
            organizationId: args.workspaceId as string,
          }),
          LIST,
        );
      },
    },
  ];
}
