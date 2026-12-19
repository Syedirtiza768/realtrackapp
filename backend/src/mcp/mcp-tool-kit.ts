import { User } from '../auth/entities/user.entity.js';
import type { Args, ObjectSchema, PropSchema } from './mcp-args.js';
import { verticalsFor } from './mcp-access.js';

/**
 * Types and JSON Schema helpers shared by the MCP tool modules
 * (mcp-tools.service.ts and mcp-catalog-tools.ts).
 */

export interface ToolCallContext {
  user: User;
  permissions: Set<string>;
  /** The connection was granted omni.write ("Also allow changes"). */
  canWrite?: boolean;
  /** OAuth client id of the connection, for the approval page. */
  clientId?: string;
  forwardedFor?: string;
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  [key: string]: unknown;
  content: ToolContent[];
  isError?: boolean;
}

/** A tool result with images (MCP image content) after its JSON text. */
export class RichToolResult {
  constructor(
    readonly data: unknown,
    readonly images: { data: string; mimeType: string }[],
  ) {}
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  /** Built per user so enums only list what that user can open. */
  schema: (perms: Set<string>) => ObjectSchema;
  available: (perms: Set<string>) => boolean;
  run: (args: Args, ctx: ToolCallContext) => Promise<unknown>;
  /**
   * Listed only on connections granted omni.write. "action" tools change
   * data (annotated destructive, every change previewed and confirmed);
   * "prepare" tools only read, for building and following actions.
   */
  write?: 'prepare' | 'action';
}

export const object = (
  properties: Record<string, PropSchema>,
  required: string[] = [],
): ObjectSchema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

export const workspaceProp: PropSchema = {
  type: 'string',
  format: 'uuid',
  description:
    'Workspace (organization) id from whoami. Defaults to your first workspace.',
};
export const limitProp = (max: number, dflt: number): PropSchema => ({
  type: 'integer',
  minimum: 1,
  maximum: max,
  default: dflt,
  description: `Results per page (1-${max}, default ${dflt}).`,
});
export const offsetProp: PropSchema = {
  type: 'integer',
  minimum: 0,
  description: 'Number of results to skip, for paging.',
};
/** Filters shared by the PIM tools; they mirror PimFilterDto. */
export const pimFilterProps: Record<string, PropSchema> = {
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

export const dateProp = (what: string): PropSchema => ({
  type: 'string',
  format: 'date',
  description: `${what} (YYYY-MM-DD or ISO 8601).`,
});

/** Arguments of search_catalog, also used by get_catalog_facets. */
export const catalogSearchSchema = (perms: Set<string>) =>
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
        'Fashion and Business & Industrial only. ' + workspaceProp.description,
    },
  });
