import { Injectable } from '@nestjs/common';
import { User } from '../auth/entities/user.entity.js';
import { RbacService } from '../rbac/rbac.service.js';
import {
  type Args,
  type ObjectSchema,
  type PropSchema,
  ToolArgumentError,
  validateArgs,
} from './mcp-args.js';
import {
  InternalApiError,
  McpInternalApi,
  type QueryValue,
} from './mcp-internal-api.js';
import { sanitize, toJsonText } from './mcp-output.js';
import { McpConfig } from './mcp.config.js';

type Vertical = 'automotive' | 'fashion' | 'business_industrial';

/** Which permissions open each catalog vertical (all keys required). */
const VERTICAL_PERMISSIONS: Record<Vertical, string[]> = {
  automotive: ['listings.view'],
  fashion: ['fashion.access', 'fashion.listings.view'],
  business_industrial: [
    'business_industrial.access',
    'business_industrial.listings.view',
  ],
};

const VERTICAL_PATH: Record<Exclude<Vertical, 'automotive'>, string> = {
  fashion: '/fashion/catalog',
  business_industrial: '/business-industrial/catalog',
};

export interface ToolCallContext {
  user: User;
  permissions: Set<string>;
  forwardedFor?: string;
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  /** Built per user so enums only list what that user can open. */
  schema: (perms: Set<string>) => ObjectSchema;
  available: (perms: Set<string>) => boolean;
  run: (args: Args, ctx: ToolCallContext) => Promise<unknown>;
}

const hasAll = (perms: Set<string>, keys: string[]) =>
  keys.every((k) => perms.has(k));

const verticalsFor = (perms: Set<string>): Vertical[] =>
  (Object.keys(VERTICAL_PERMISSIONS) as Vertical[]).filter((v) =>
    hasAll(perms, VERTICAL_PERMISSIONS[v]),
  );

const object = (
  properties: Record<string, PropSchema>,
  required: string[] = [],
): ObjectSchema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

const workspaceProp: PropSchema = {
  type: 'string',
  format: 'uuid',
  description:
    'Workspace (organization) id from whoami. Defaults to your first workspace.',
};
const limitProp = (max: number, dflt: number): PropSchema => ({
  type: 'integer',
  minimum: 1,
  maximum: max,
  default: dflt,
  description: `Results per page (1-${max}, default ${dflt}).`,
});
const offsetProp: PropSchema = {
  type: 'integer',
  minimum: 0,
  description: 'Number of results to skip, for paging.',
};
/** Filters shared by the PIM tools; they mirror PimFilterDto. */
const pimFilterProps: Record<string, PropSchema> = {
  q: {
    type: 'string',
    maxLength: 200,
    description: 'Words, a SKU, or a part number in any notation.',
  },
  brand: { type: 'string', maxLength: 200, description: 'Exact brand.' },
  categoryId: {
    type: 'string',
    maxLength: 20,
    description: 'eBay category id.',
  },
  source: {
    type: 'string',
    maxLength: 32,
    description: 'Export source, e.g. csku or vendor.',
  },
  make: {
    type: 'string',
    maxLength: 60,
    description: 'Vehicle make read from the title.',
  },
  partType: { type: 'string', maxLength: 200 },
  condition: {
    type: 'string',
    enum: ['new', 'used', 'remanufactured', 'unknown'],
  },
  ebayStatus: { type: 'string', enum: ['ready', 'optimize', 'blocked'] },
  issue: {
    type: 'string',
    maxLength: 400,
    description:
      'Finding code(s) from pim_overview, comma-separated; products must have all of them.',
  },
  locale: { type: 'string', maxLength: 8 },
  minScore: { type: 'integer', minimum: 0, maximum: 100 },
  maxScore: { type: 'integer', minimum: 0, maximum: 100 },
  priceMin: { type: 'number', minimum: 0 },
  priceMax: { type: 'number', minimum: 0 },
  year: {
    type: 'integer',
    minimum: 1900,
    maximum: 2100,
    description: 'Model year the part fits.',
  },
  inStock: { type: 'boolean' },
  hasImages: { type: 'boolean' },
};

const dateProp = (what: string): PropSchema => ({
  type: 'string',
  format: 'date',
  description: `${what} (YYYY-MM-DD or ISO 8601).`,
});

const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
  'completed',
  'refund_requested',
  'cancelled',
  'refunded',
  'disputed',
] as const;

/**
 * Read-only MCP tools. Every tool calls an existing GET endpoint through
 * McpInternalApi as the signed-in user, so the result is exactly what that
 * user could see in the web app. tools/list only offers a tool when the user
 * holds its permissions.
 */
@Injectable()
export class McpToolsService {
  private readonly tools: ToolDefinition[];

  constructor(
    private readonly api: McpInternalApi,
    private readonly rbac: RbacService,
    private readonly cfg: McpConfig,
  ) {
    this.tools = this.define();
  }

  async permissionsFor(user: User): Promise<Set<string>> {
    return this.rbac.getPermissionKeysForUser(user.id);
  }

  list(perms: Set<string>) {
    return this.tools
      .filter((t) => t.available(perms))
      .map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.schema(perms),
        annotations: {
          title: t.title,
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      }));
  }

  /** Returns null when the tool does not exist for this user. */
  async call(
    name: string,
    rawArgs: unknown,
    ctx: ToolCallContext,
  ): Promise<ToolResult | null> {
    const tool = this.tools.find((t) => t.name === name);
    if (!tool || !tool.available(ctx.permissions)) return null;
    try {
      const args = validateArgs(tool.schema(ctx.permissions), rawArgs);
      const result = await tool.run(args, ctx);
      return { content: [{ type: 'text', text: toJsonText(result) }] };
    } catch (err) {
      if (err instanceof ToolArgumentError || err instanceof InternalApiError) {
        return {
          content: [{ type: 'text', text: err.message }],
          isError: true,
        };
      }
      throw err;
    }
  }

  private get(
    ctx: ToolCallContext,
    path: string,
    query: Record<string, QueryValue> = {},
  ) {
    return this.api.get(ctx.user, path, query, ctx.forwardedFor);
  }

  private appUrl(path: string): string {
    return `${this.cfg.baseUrl}${path}`;
  }

  // ── Catalog helpers shared by search_catalog and search/fetch ─────────

  private async searchCatalog(
    args: Args,
    ctx: ToolCallContext,
    maxString = 500,
  ) {
    const allowed = verticalsFor(ctx.permissions);
    const vertical = (args.vertical as Vertical | undefined) ?? allowed[0];
    if (!vertical || !allowed.includes(vertical)) {
      throw new ToolArgumentError(
        `vertical must be one of: ${allowed.join(', ') || '(none available)'}`,
      );
    }
    const sort = args.sort as string | undefined;
    if (vertical === 'automotive') {
      if (args.workspaceId) {
        throw new ToolArgumentError(
          'workspaceId does not apply to automotive; it searches every workspace you belong to',
        );
      }
      const body = (await this.get(ctx, '/listings/search', {
        vertical: 'automotive',
        q: args.query as string,
        exactSku: args.sku as string,
        brands: args.brands as string,
        catalogStatus: args.catalogStatus as string,
        stockLevel: args.stockLevel as string,
        minPrice: args.minPrice as number,
        maxPrice: args.maxPrice as number,
        hasImage: args.hasImage === true ? '1' : undefined,
        sort,
        limit: args.limit as number,
        offset: args.offset as number,
      })) as Record<string, unknown>;
      return { vertical, ...(sanitize(body, { maxString }) as object) };
    }
    const body = (await this.get(ctx, `${VERTICAL_PATH[vertical]}/search`, {
      organizationId: args.workspaceId as string,
      q: (args.query as string) ?? (args.sku as string),
      brands: args.brands as string,
      catalogStatus: args.catalogStatus as string,
      stockLevel: args.stockLevel as string,
      minPrice: args.minPrice as number,
      maxPrice: args.maxPrice as number,
      hasImage:
        args.hasImage === undefined ? undefined : args.hasImage ? '1' : '0',
      sort,
      limit: args.limit as number,
      offset: args.offset as number,
    })) as Record<string, unknown>;
    return sanitize(body, { maxString }) as Record<string, unknown>;
  }

  private async getCatalogItem(
    vertical: Vertical,
    id: string,
    ctx: ToolCallContext,
    workspaceId?: string,
  ) {
    if (!verticalsFor(ctx.permissions).includes(vertical)) {
      throw new ToolArgumentError(
        `You do not have access to the ${vertical} catalog`,
      );
    }
    if (vertical === 'automotive') {
      return sanitize(await this.get(ctx, `/listings/${id}`));
    }
    return sanitize(
      await this.get(ctx, `${VERTICAL_PATH[vertical]}/products/${id}`, {
        organizationId: workspaceId,
      }),
    );
  }

  // ── Tool definitions ──────────────────────────────────────────────────

  private define(): ToolDefinition[] {
    const catalogSchema = (perms: Set<string>) =>
      object({
        vertical: {
          type: 'string',
          enum: verticalsFor(perms),
          description: `Catalog to search. Defaults to ${verticalsFor(perms)[0] ?? 'automotive'}.`,
        },
        query: {
          type: 'string',
          maxLength: 200,
          description: 'Free text: title, SKU, brand, part number…',
        },
        sku: {
          type: 'string',
          maxLength: 160,
          description: 'Exact SKU (custom label).',
        },
        brands: {
          type: 'string',
          maxLength: 160,
          description: 'Comma-separated brand names.',
        },
        catalogStatus: {
          type: 'string',
          maxLength: 160,
          description:
            'Comma-separated: published, ready_to_publish, needs_review, need_images.',
        },
        stockLevel: {
          type: 'string',
          enum: ['in_stock', 'out_of_stock', 'low_stock'],
        },
        minPrice: { type: 'number', minimum: 0 },
        maxPrice: { type: 'number', minimum: 0 },
        hasImage: {
          type: 'boolean',
          description: 'Only items with (true) or without (false) photos.',
        },
        sort: {
          type: 'string',
          enum: [
            'relevance',
            'newest',
            'title_asc',
            'title_desc',
            'sku_asc',
            'price_asc',
            'price_desc',
          ],
        },
        limit: limitProp(50, 10),
        offset: offsetProp,
        workspaceId: {
          ...workspaceProp,
          description:
            'Fashion and Business & Industrial only. ' +
            workspaceProp.description,
        },
      });

    return [
      {
        name: 'whoami',
        title: 'Who am I',
        description:
          'The signed-in Omni Core user: name, role, permissions and the workspaces (organizations) they belong to, with their ids. Call this first when a tool needs a workspaceId.',
        schema: () => object({}),
        available: () => true,
        run: async (_args, ctx) => sanitize(await this.get(ctx, '/auth/me')),
      },
      {
        name: 'get_dashboard',
        title: 'Dashboard overview',
        description:
          'Headline numbers for the whole business: listing counts, sales count, revenue, average price, per-channel breakdown, catalog size, published and sold counts, average days to sell.',
        schema: () =>
          object({
            storeId: {
              type: 'string',
              format: 'uuid',
              description: 'Limit the summary to one store.',
            },
          }),
        available: (p) => p.has('dashboard.view'),
        run: async (args, ctx) => {
          const [summary, kpis] = await Promise.all([
            this.get(ctx, '/dashboard/summary', {
              storeId: args.storeId as string,
            }),
            this.get(ctx, '/dashboard/kpis'),
          ]);
          return sanitize({ summary, kpis });
        },
      },
      {
        name: 'get_sales_report',
        title: 'Sales report',
        description:
          'Sales by day and by channel, plus the top-selling listings, for a date range (default: last 30 days).',
        schema: () =>
          object({
            since: dateProp('Start date'),
            until: dateProp('End date'),
            storeId: {
              type: 'string',
              format: 'uuid',
              description: 'Limit to one store.',
            },
            topN: {
              type: 'integer',
              minimum: 1,
              maximum: 50,
              description: 'How many top items (default 10).',
            },
          }),
        available: (p) => p.has('dashboard.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, '/dashboard/sales', {
              since: args.since as string,
              until: args.until as string,
              storeId: args.storeId as string,
              topN: args.topN as number,
            }),
          ),
      },
      {
        name: 'search_catalog',
        title: 'Search catalog',
        description:
          'Search the product catalog (SKUs, titles, brands, part numbers, prices, stock, publish status). Automotive searches auto-parts listings across all your workspaces; fashion and business_industrial search that workspace catalog. Returns {total, items}; page with offset.',
        schema: catalogSchema,
        available: (p) => verticalsFor(p).length > 0,
        run: (args, ctx) => this.searchCatalog(args, ctx),
      },
      {
        name: 'get_catalog_item',
        title: 'Get catalog item',
        description:
          'Full record of one catalog item by id (from search_catalog): description, item specifics, photos, fitment, publication status.',
        schema: (p) =>
          object(
            {
              vertical: { type: 'string', enum: verticalsFor(p) },
              id: { type: 'string', format: 'uuid' },
              workspaceId: workspaceProp,
            },
            ['vertical', 'id'],
          ),
        available: (p) => verticalsFor(p).length > 0,
        run: (args, ctx) =>
          this.getCatalogItem(
            args.vertical as Vertical,
            args.id as string,
            ctx,
            args.workspaceId as string | undefined,
          ),
      },
      {
        name: 'list_orders',
        title: 'List orders',
        description:
          'Orders from all sales channels, newest first, with buyer, totals, status and tracking. Filter by status, store, channel, date range or a search on buyer name, email or marketplace order id.',
        schema: () =>
          object({
            status: { type: 'string', enum: ORDER_STATUSES },
            query: {
              type: 'string',
              maxLength: 200,
              description: 'Buyer name, buyer email or external order id.',
            },
            storeId: { type: 'string', format: 'uuid' },
            channel: {
              type: 'string',
              maxLength: 40,
              description: 'e.g. ebay, shopify, manual.',
            },
            since: dateProp('Ordered on or after'),
            until: dateProp('Ordered on or before'),
            limit: limitProp(50, 20),
            offset: offsetProp,
          }),
        available: (p) => p.has('orders.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, '/orders', {
              status: args.status as string,
              search: args.query as string,
              storeId: args.storeId as string,
              channel: args.channel as string,
              since: args.since as string,
              until: args.until as string,
              limit: args.limit as number,
              offset: args.offset as number,
            }),
            { dropKeys: ['connection'], maxString: 1000 },
          ),
      },
      {
        name: 'get_order',
        title: 'Get order',
        description: 'One order by id (from list_orders) with its line items.',
        schema: () =>
          object({ id: { type: 'string', format: 'uuid' } }, ['id']),
        available: (p) => p.has('orders.view'),
        run: async (args, ctx) =>
          sanitize(await this.get(ctx, `/orders/${args.id as string}`), {
            dropKeys: ['connection'],
          }),
      },
      {
        name: 'get_order_stats',
        title: 'Order counts by status',
        description:
          'How many orders are in each status (pending, shipped, refunded…).',
        schema: () => object({}),
        available: (p) => p.has('orders.view'),
        run: async (_args, ctx) =>
          sanitize(await this.get(ctx, '/orders/stats')),
      },
      {
        name: 'search_ebay_listings',
        title: 'Search eBay listings',
        description:
          'Listings published on the connected eBay stores (synced mirror): title, SKU, eBay item id, price, quantity available and sold, status. Defaults to active listings on every store.',
        schema: () =>
          object({
            query: {
              type: 'string',
              maxLength: 200,
              description:
                'Title, SKU, eBay item id, category or item specifics.',
            },
            status: {
              type: 'string',
              enum: ['active', 'ended', 'out_of_stock', 'unknown', 'all'],
              default: 'active',
            },
            store: {
              type: 'string',
              maxLength: 200,
              default: 'all',
              description:
                'Store slug(s), comma-separated, or "all". See get_ebay_stores.',
            },
            stock: {
              type: 'string',
              enum: ['low', 'out'],
              description: 'Only low-stock or out-of-stock listings.',
            },
            priceMin: { type: 'number', minimum: 0 },
            priceMax: { type: 'number', minimum: 0 },
            listedFrom: dateProp('Listed on or after'),
            listedTo: dateProp('Listed on or before'),
            sortBy: {
              type: 'string',
              enum: [
                'updated',
                'created',
                'price',
                'sales',
                'quantity',
                'title',
                'synced',
              ],
            },
            sortDir: { type: 'string', enum: ['asc', 'desc'] },
            page: {
              type: 'integer',
              minimum: 1,
              description: 'Page number (default 1).',
            },
            limit: limitProp(50, 10),
            workspaceId: workspaceProp,
          }),
        available: (p) => p.has('published_listings.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, '/published-listings', {
              organizationId: args.workspaceId as string,
              search: args.query as string,
              status: args.status as string,
              storeSlug: args.store as string,
              lowStock:
                args.stock === 'low'
                  ? 'true'
                  : args.stock === 'out'
                    ? 'out'
                    : undefined,
              priceMin: args.priceMin as number,
              priceMax: args.priceMax as number,
              listedFrom: args.listedFrom as string,
              listedTo: args.listedTo as string,
              sortBy: args.sortBy as string,
              sortDir: args.sortDir as string,
              page: args.page as number,
              limit: args.limit as number,
            }),
            {
              maxString: 500,
              dropKeys: ['ebayAccount', 'organization', 'listingPolicies'],
            },
          ),
      },
      {
        name: 'get_ebay_listing',
        title: 'Get eBay listing',
        description:
          'One published eBay listing by id (from search_ebay_listings), with item specifics, photos and the linked catalog data.',
        schema: () =>
          object(
            {
              id: { type: 'string', format: 'uuid' },
              workspaceId: workspaceProp,
            },
            ['id'],
          ),
        available: (p) => p.has('published_listings.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, `/published-listings/${args.id as string}`, {
              organizationId: args.workspaceId as string,
              includeCatalogData: 'true',
            }),
            { dropKeys: ['ebayAccount', 'organization'] },
          ),
      },
      {
        name: 'get_ebay_stores',
        title: 'eBay stores',
        description:
          'The eBay stores in a workspace with active and ended listing counts, sync status and connection status, plus overall listing totals.',
        schema: () => object({ workspaceId: workspaceProp }),
        available: (p) => p.has('published_listings.view'),
        run: async (args, ctx) => {
          const organizationId = args.workspaceId as string | undefined;
          const [stores, summary] = await Promise.all([
            this.get(ctx, '/published-listings/stores', { organizationId }),
            this.get(ctx, '/published-listings/summary', { organizationId }),
          ]);
          return sanitize({ summary, stores });
        },
      },
      {
        name: 'get_stock_summary',
        title: 'Stock summary',
        description:
          'Warehouse stock totals: SKUs in stock, on hand, reserved, available, inbound, low stock, orders to pick, open purchase orders.',
        schema: () => object({ workspaceId: workspaceProp }),
        available: (p) => p.has('stock.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, '/stock/summary', {
              organizationId: args.workspaceId as string,
            }),
          ),
      },
      {
        name: 'search_stock',
        title: 'Search stock items',
        description:
          'Stock items with on-hand, reserved and available quantities per SKU.',
        schema: () =>
          object({
            query: {
              type: 'string',
              maxLength: 200,
              description: 'SKU, title or barcode.',
            },
            filter: {
              type: 'string',
              enum: [
                'in_stock',
                'out_of_stock',
                'low_stock',
                'reserved',
                'inbound',
                'sourceable',
                'unlinked',
              ],
            },
            status: {
              type: 'string',
              enum: ['active', 'discontinued', 'archived'],
            },
            sourcingMode: {
              type: 'string',
              enum: ['stocked', 'on_demand', 'hybrid'],
            },
            warehouseId: { type: 'string', format: 'uuid' },
            sort: {
              type: 'string',
              enum: ['sku', 'title', 'on_hand', 'available', 'updated'],
            },
            dir: { type: 'string', enum: ['asc', 'desc'] },
            limit: limitProp(50, 20),
            offset: offsetProp,
            workspaceId: workspaceProp,
          }),
        available: (p) => p.has('stock.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, '/stock/items', {
              organizationId: args.workspaceId as string,
              q: args.query as string,
              filter: args.filter as string,
              status: args.status as string,
              sourcingMode: args.sourcingMode as string,
              warehouseId: args.warehouseId as string,
              sort: args.sort as string,
              dir: args.dir as string,
              limit: args.limit as number,
              offset: args.offset as number,
            }),
            { maxString: 500 },
          ),
      },
      {
        name: 'get_stock_item',
        title: 'Get stock item',
        description:
          'One stock item by id (from search_stock): levels per warehouse location, reservations, procurement, channel links and recent movements.',
        schema: () =>
          object(
            {
              id: { type: 'string', format: 'uuid' },
              workspaceId: workspaceProp,
            },
            ['id'],
          ),
        available: (p) => p.has('stock.view'),
        run: async (args, ctx) =>
          sanitize(
            await this.get(ctx, `/stock/items/${args.id as string}`, {
              organizationId: args.workspaceId as string,
            }),
          ),
      },
      // ── Product information (PIM). Ordered cheapest first: the overview and
      // the aggregate answer most questions without reading a single product.
      {
        name: 'pim_overview',
        title: 'PIM overview',
        description:
          'Start here for any question about the product master (PIM). One precomputed digest: product count, eBay readiness (ready / optimize / blocked), quality bands, field coverage, every finding (gap, anomaly, eBay check) with its product count and fix, pending enrichment suggestions, top brands and categories, price and stock totals, and what the source data lacks.',
        schema: () => object({}),
        available: (p) => p.has('pim.view'),
        run: async (_args, ctx) =>
          sanitize(await this.get(ctx, '/pim/overview'), {
            dropKeys: ['suggestionRules'],
          }),
      },
      {
        name: 'pim_aggregate',
        title: 'PIM grouped numbers',
        description:
          'Group the product master by one dimension and get products, units, stock value, average and median price, average quality and ready/optimize/blocked counts per group, as columns and rows. Use this for analysis instead of paging through products. groupBy: brand, source, make, partType, condition, ebayStatus, locale, category, categoryRoot, country, descriptionTemplate, descriptionKind, year, qualityBand, priceBand, photos, specificsBand, titleLength, issue, imageHost, or specific:<item specific name> (for example specific:Placement on Vehicle). All pim_search filters apply.',
        schema: () =>
          object(
            {
              groupBy: { type: 'string', maxLength: 140 },
              sort: {
                type: 'string',
                enum: [
                  'products',
                  'units',
                  'stockValue',
                  'avgPrice',
                  'medianPrice',
                  'avgQuality',
                  'ready',
                  'optimize',
                  'blocked',
                  'key',
                ],
              },
              order: { type: 'string', enum: ['asc', 'desc'] },
              limit: limitProp(200, 25),
              ...pimFilterProps,
            },
            ['groupBy'],
          ),
        available: (p) => p.has('pim.view'),
        run: async (args, ctx) => this.get(ctx, '/pim/aggregate', args),
      },
      {
        name: 'pim_search',
        title: 'Search PIM products',
        description:
          'Search the product master by words, SKU, or a part number in any notation ("A 202 626 07 11" finds A2026260711), with filters. Returns {total, columns, rows}: only the fields you ask for. Fields: id, sku, title, brand, mpn, primaryPartNumber, carMake, price, currency, quantity, source, make, yearFrom, yearTo, partType, placement, condition, country, categoryId, category, categoryPath, imageCount, image, specificsCount, descriptionChars, locale, qualityScore, ebayStatus, issues.',
        schema: () =>
          object({
            fields: {
              type: 'string',
              maxLength: 300,
              description:
                'Comma-separated field names. Default: sku,title,brand,mpn,price,quantity,qualityScore,ebayStatus,issues.',
            },
            sort: {
              type: 'string',
              enum: [
                'relevance',
                'quality_asc',
                'quality_desc',
                'issues_desc',
                'price_asc',
                'price_desc',
                'quantity_desc',
                'title_asc',
                'sku_asc',
                'updated_desc',
              ],
            },
            page: { type: 'integer', minimum: 1 },
            pageSize: limitProp(100, 20),
            ...pimFilterProps,
          }),
        available: (p) => p.has('pim.view'),
        run: async (args, ctx) =>
          this.get(ctx, '/pim/products', { ...args, compact: true }),
      },
      {
        name: 'pim_get_product',
        title: 'Get PIM product',
        description:
          'Everything about one product by id (from pim_search with the id field): fields, item specifics, part numbers, the part-specific description text (store template removed), photos, each finding with what the rule found and how to fix it, enrichment suggestions, and other SKUs of the same part number.',
        schema: () => object({ id: { type: 'string', maxLength: 18 } }, ['id']),
        available: (p) => p.has('pim.view'),
        run: async (args, ctx) => {
          const id = String(args.id);
          if (!/^\d{1,18}$/.test(id))
            throw new ToolArgumentError('id must be a number');
          return sanitize(await this.get(ctx, `/pim/products/${id}`), {
            dropKeys: ['weight', 'imageHosts'],
          });
        },
      },
      // ChatGPT deep research and company knowledge look for exactly these two
      // tools: search(query) -> {results:[{id,title,url}]}, fetch(id) -> document.
      {
        name: 'search',
        title: 'Search Omni Core',
        description:
          'Search catalog items, eBay listings and orders at once. Returns result ids for fetch. Prefer the specific tools when you know what kind of record you need.',
        schema: () =>
          object(
            {
              query: {
                type: 'string',
                maxLength: 200,
                description: 'What to look for.',
              },
            },
            ['query'],
          ),
        available: (p) =>
          verticalsFor(p).length > 0 ||
          p.has('orders.view') ||
          p.has('published_listings.view'),
        run: (args, ctx) => this.federatedSearch(args.query as string, ctx),
      },
      {
        name: 'fetch',
        title: 'Fetch Omni Core record',
        description: 'Full record for an id returned by search.',
        schema: () =>
          object({ id: { type: 'string', maxLength: 200 } }, ['id']),
        available: (p) =>
          verticalsFor(p).length > 0 ||
          p.has('orders.view') ||
          p.has('published_listings.view'),
        run: (args, ctx) => this.fetchById(args.id as string, ctx),
      },
    ];
  }

  // ── search / fetch ────────────────────────────────────────────────────

  private async federatedSearch(query: string, ctx: ToolCallContext) {
    const results: { id: string; title: string; url: string; text?: string }[] =
      [];
    const tasks: Promise<void>[] = [];
    const quiet = async (work: () => Promise<void>) => {
      try {
        await work();
      } catch (err) {
        if (!(err instanceof InternalApiError)) throw err;
      }
    };

    for (const vertical of verticalsFor(ctx.permissions)) {
      tasks.push(
        quiet(async () => {
          const body = await this.searchCatalog(
            { vertical, query, limit: 8 },
            ctx,
            200,
          );
          for (const item of (body.items as
            | Record<string, unknown>[]
            | undefined) ?? []) {
            const sku = (item.customLabelSku ?? item.sku) as string | undefined;
            results.push({
              id: `catalog:${vertical}:${txt(item.id)}`,
              title: `${txt(item.title, 'Untitled')}${sku ? ` (SKU ${sku})` : ''}`,
              url: this.appUrl(
                vertical === 'automotive' ? `/listings/${txt(item.id)}` : '/',
              ),
            });
          }
        }),
      );
    }
    if (ctx.permissions.has('published_listings.view')) {
      tasks.push(
        quiet(async () => {
          const body = (await this.get(ctx, '/published-listings', {
            search: query,
            status: 'all',
            storeSlug: 'all',
            limit: 8,
          })) as { items?: Record<string, unknown>[] };
          for (const item of body.items ?? []) {
            results.push({
              id: `ebay:${txt(item.id)}`,
              title: `eBay: ${txt(item.title, 'Untitled')}${item.ebayItemId ? ` (item ${txt(item.ebayItemId)})` : ''}`,
              url:
                typeof item.listingUrl === 'string'
                  ? item.listingUrl
                  : this.appUrl(`/published-listings/${txt(item.id)}`),
            });
          }
        }),
      );
    }
    if (ctx.permissions.has('orders.view')) {
      tasks.push(
        quiet(async () => {
          const body = (await this.get(ctx, '/orders', {
            search: query,
            limit: 5,
          })) as {
            orders?: Record<string, unknown>[];
          };
          for (const order of body.orders ?? []) {
            results.push({
              id: `order:${txt(order.id)}`,
              title: `Order ${txt(order.externalOrderId ?? order.id)} · ${txt(order.buyerName ?? order.buyerUsername, 'buyer')} · ${txt(order.status)}`,
              url: this.appUrl('/orders'),
            });
          }
        }),
      );
    }
    await Promise.all(tasks);
    return { results };
  }

  private async fetchById(id: string, ctx: ToolCallContext) {
    const [kind, ...rest] = id.split(':');
    let record: unknown;
    let title = id;
    let url = this.cfg.baseUrl;
    if (kind === 'catalog' && rest.length === 2) {
      const vertical = rest[0] as Vertical;
      if (!(vertical in VERTICAL_PERMISSIONS))
        throw new ToolArgumentError(`Unknown id ${id}`);
      assertUuid(rest[1]);
      record = await this.getCatalogItem(vertical, rest[1], ctx);
      title = pickTitle(record) ?? title;
      if (vertical === 'automotive') url = this.appUrl(`/listings/${rest[1]}`);
    } else if (
      kind === 'ebay' &&
      rest.length === 1 &&
      ctx.permissions.has('published_listings.view')
    ) {
      assertUuid(rest[0]);
      record = sanitize(
        await this.get(ctx, `/published-listings/${rest[0]}`, {
          includeCatalogData: 'true',
        }),
        { dropKeys: ['ebayAccount', 'organization'] },
      );
      title = pickTitle(record) ?? title;
      url = this.appUrl(`/published-listings/${rest[0]}`);
    } else if (
      kind === 'order' &&
      rest.length === 1 &&
      ctx.permissions.has('orders.view')
    ) {
      assertUuid(rest[0]);
      record = sanitize(await this.get(ctx, `/orders/${rest[0]}`), {
        dropKeys: ['connection'],
      });
      title = `Order ${rest[0]}`;
      url = this.appUrl('/orders');
    } else {
      throw new ToolArgumentError(`Unknown or inaccessible id ${id}`);
    }
    return {
      id,
      title,
      text: toJsonText(record, 50_000),
      url,
      metadata: { source: kind },
    };
  }
}

/** Text for a scalar API field; anything else becomes the fallback. */
function txt(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : fallback;
}

function assertUuid(value: string | undefined): asserts value is string {
  if (!value || !/^[0-9a-f-]{36}$/i.test(value)) {
    throw new ToolArgumentError('Malformed id');
  }
}

function pickTitle(record: unknown): string | undefined {
  if (!record || typeof record !== 'object') return undefined;
  const r = record as Record<string, unknown>;
  const nested = (r.listing ?? r.item) as Record<string, unknown> | undefined;
  const title = r.title ?? nested?.title;
  return typeof title === 'string' ? title : undefined;
}
