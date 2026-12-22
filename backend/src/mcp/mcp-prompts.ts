import { verticalsFor } from './mcp-access.js';

/**
 * MCP prompt templates (prompts/list, prompts/get): ready-made reviews the
 * user can pick in Claude or another client. Each is offered only when the
 * user holds the permissions it needs, and its steps only name tools this
 * user can call.
 */

export interface PromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

interface PromptDefinition {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  available: (perms: Set<string>) => boolean;
  build: (
    args: Record<string, string>,
    perms: Set<string>,
    canWrite: boolean,
  ) => string;
}

export class PromptArgumentError extends Error {}

const has = (perms: Set<string>, key: string) => perms.has(key);
const canCatalog = (p: Set<string>) => verticalsFor(p).length > 0;

function intArg(
  args: Record<string, string>,
  name: string,
  dflt: number,
  min: number,
  max: number,
): number {
  const raw = args[name];
  if (raw === undefined || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new PromptArgumentError(
      `${name} must be a whole number from ${min} to ${max}`,
    );
  }
  return n;
}

function textArg(
  args: Record<string, string>,
  name: string,
  max = 200,
): string | undefined {
  const raw = args[name]?.trim();
  if (!raw) return undefined;
  if (raw.length > max) {
    throw new PromptArgumentError(`${name} must be at most ${max} characters`);
  }
  return raw;
}

const isoDay = (daysAgo: number, now = new Date()) =>
  new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);

const steps = (items: (string | false | undefined)[]) =>
  items
    .filter((s): s is string => Boolean(s))
    .map((s, i) => `${i + 1}. ${s}`)
    .join('\n');

const READ_ONLY_NOTE =
  'Use only the Omni Core tools; they are read-only. Do not suggest that you changed anything. Where something needs fixing, say what and where in the Omni Core web app.';

const PROMPTS: PromptDefinition[] = [
  {
    name: 'business_briefing',
    title: 'Business briefing',
    description:
      'A short briefing on sales, orders, eBay listings and stock for a recent period, limited to what your account can see.',
    arguments: [
      {
        name: 'days',
        description: 'How many days back to cover (1-90, default 7).',
      },
    ],
    available: (p) =>
      has(p, 'dashboard.view') ||
      has(p, 'orders.view') ||
      has(p, 'published_listings.view') ||
      has(p, 'stock.view'),
    build: (args, p) => {
      const days = intArg(args, 'days', 7, 1, 90);
      const since = isoDay(days);
      return [
        `Give me a briefing on my Omni Core business for the last ${days} days (since ${since}).`,
        '',
        steps([
          has(p, 'dashboard.view') &&
            `Call get_dashboard, then get_sales_report with since=${since}: revenue, number of sales, the best and worst days, sales by channel, and the top items.`,
          has(p, 'orders.view') &&
            `Call get_order_stats, then list_orders with since=${since} to count new orders and spot any refund_requested or disputed ones.`,
          has(p, 'published_listings.view') &&
            'Call get_ebay_stores: active listings per store, and any store whose sync or connection needs attention.',
          has(p, 'stock.view') &&
            'Call get_stock_summary: low stock, orders to pick and open purchase orders.',
          'Finish with at most five bullet points of what needs my attention first, most urgent first.',
        ]),
        '',
        'Keep it under 300 words. State which stores the numbers cover. ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'orders_needing_attention',
    title: 'Orders needing attention',
    description:
      'Orders that are waiting too long to ship, or have a refund request or dispute.',
    arguments: [
      {
        name: 'olderThanDays',
        description:
          'Flag unshipped orders older than this many days (1-60, default 2).',
      },
    ],
    available: (p) => has(p, 'orders.view'),
    build: (args) => {
      const days = intArg(args, 'olderThanDays', 2, 1, 60);
      const before = isoDay(days);
      return [
        'Find the orders that need action.',
        '',
        steps([
          'Call get_order_stats for the overall picture.',
          `Call list_orders once for each status (pending, confirmed, processing) with until=${before}: these have waited more than ${days} days. Page through all of them.`,
          'Call list_orders for status refund_requested and for status disputed.',
          'Open an order with get_order only when its line items matter.',
        ]),
        '',
        'Answer with a table per group: marketplace order id, store, order date, days waiting, total and status. Leave out buyer emails and addresses unless I ask for them. ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'find_product',
    title: 'Find a product everywhere',
    description:
      'Everything Omni Core knows about a product: catalog record, live eBay listings, stock and recent orders.',
    arguments: [
      {
        name: 'query',
        description: 'SKU, part number, eBay item id or a few title words.',
        required: true,
      },
    ],
    available: (p) =>
      canCatalog(p) ||
      has(p, 'published_listings.view') ||
      has(p, 'stock.view') ||
      has(p, 'pim.view'),
    build: (args, p) => {
      const query = textArg(args, 'query');
      if (!query) throw new PromptArgumentError('query is required');
      return [
        `Find everything about "${query}" in Omni Core.`,
        '',
        steps([
          canCatalog(p) &&
            'Call search_catalog (try sku first if it looks like a SKU, else query) in each vertical I have, then get_catalog_item for the best match.',
          has(p, 'pim.view') &&
            'Call pim_search with q set to it and fields id,sku,title,brand,mpn,price,quantity,qualityScore,ebayStatus,issues.',
          has(p, 'catalog.view') &&
            'Call search_catalog_products with search (or sku) to see the catalogue master record, readiness and missing data.',
          has(p, 'published_listings.view') &&
            'Call search_ebay_listings with status=all to see where it is listed, at what price and how many sold.',
          has(p, 'stock.view') &&
            'Call search_stock for on-hand, reserved and available quantities.',
          has(p, 'orders.view') &&
            'Call search with the same text to find recent orders for it.',
        ]),
        '',
        'Summarize: what the product is, where it is listed and at what price, how much stock there is, and anything inconsistent between those (price or quantity mismatches, listed but out of stock, in stock but not listed). ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'ebay_listing_health',
    title: 'eBay listing health',
    description:
      'Out-of-stock and low-stock live listings, ended listings and store sync problems.',
    arguments: [
      {
        name: 'store',
        description:
          'Store slug(s), comma-separated, from get_ebay_stores. Default: all of your stores.',
      },
    ],
    available: (p) => has(p, 'published_listings.view'),
    build: (args, p) => {
      const store = textArg(args, 'store') ?? 'all';
      return [
        `Check the health of my eBay listings (stores: ${store}).`,
        '',
        steps([
          'Call get_ebay_stores: listing counts, last sync and connection status per store. Flag stores that need reconnecting or have not synced recently.',
          `Call search_ebay_listings with store=${store}, status=active and stock=out, then with stock=low. Report the counts and the 10 best sellers among them (sortBy=sales).`,
          `Call search_ebay_listings with store=${store}, status=ended and sortBy=updated to see what ended recently.`,
          has(p, 'stock.view') &&
            'For the out-of-stock best sellers, check search_stock to see if stock exists in the warehouse but is not reaching eBay.',
        ]),
        '',
        'Finish with a short list of fixes in order of lost sales. ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'stock_reorder_check',
    title: 'Stock reorder check',
    description:
      'SKUs that are low or out of stock, with inbound purchase orders and recent demand.',
    arguments: [
      {
        name: 'workspaceId',
        description: 'Workspace id from whoami. Default: your first workspace.',
      },
    ],
    available: (p) => has(p, 'stock.view'),
    build: (args, p) => {
      const ws = textArg(args, 'workspaceId', 60);
      const wsArg = ws ? ` with workspaceId=${ws}` : '';
      return [
        'Tell me what to reorder.',
        '',
        steps([
          `Call get_stock_summary${wsArg}.`,
          `Call search_stock${wsArg} with filter=out_of_stock and then filter=low_stock (status=active). Page through them.`,
          `Call search_stock${wsArg} with filter=inbound to see what is already on order.`,
          has(p, 'dashboard.view') &&
            'Call get_sales_report for the last 30 days and use topItems to rank the SKUs by demand.',
        ]),
        '',
        'Answer with a table: SKU, title, available, reserved, inbound, and a reorder suggestion. Put SKUs with demand and no inbound stock first. ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'enrich_items',
    title: 'Enrich items with Claude',
    description:
      'Look at the photos and data of a set of catalogue items and work out better titles, item specifics, part numbers and descriptions yourself (no server AI). With "Also allow changes" the results are staged for your approval in Omni Core; otherwise you get a report.',
    arguments: [
      {
        name: 'what',
        description:
          'Which items, in your words or as filters (for example: "fashion items missing size", "brake parts without part numbers").',
        required: true,
      },
      {
        name: 'limit',
        description:
          'How many items to work on in this pass (1-100, default 20).',
      },
    ],
    available: canCatalog,
    build: (args, p, canWrite) => {
      const what = textArg(args, 'what', 300);
      if (!what) throw new PromptArgumentError('what is required');
      const limit = intArg(args, 'limit', 20, 1, 100);
      return [
        `Enrich these catalogue items: ${what}. Work on up to ${limit} items in this pass.`,
        '',
        steps([
          'Find them with search_catalog (and get_catalog_facets to choose good filters). Tell me how many match before you start.',
          'For each item: read it with get_catalog_item, then look at its photos with get_item_images (use size=large to read labels, tags and part numbers).',
          'Work out only what the photos and data support: a clear eBay title (80 characters for auto parts), brand, part numbers, type, condition, size and other item specifics, measurements, and a short factual description. Never invent a part number, size or brand; leave it out and list it as unknown.',
          'Flag items whose photos do not match the record, show another seller’s branding, or look like a fake.',
          canWrite &&
            'Stage the details with propose_item_details (one call per 100 items; use appendTo to keep one approval), and photo additions with propose_item_images. For auto parts, also stage the vehicles each part fits with propose_fitment (from OEM numbers, casting marks and labels; only with evidence). Then give me the approval link(s).',
          !canWrite &&
            'This connection cannot make changes: give me a table per item (id, SKU, field, current value, proposed value, why) that I can apply in Omni Core.',
        ]),
        '',
        'Finish with counts: items done, fields proposed, items flagged and why. ' +
          (canWrite
            ? 'Nothing changes until I approve it in Omni Core.'
            : READ_ONLY_NOTE),
      ].join('\n');
    },
  },
  {
    name: 'enrich_store_parts',
    title: 'Improve and publish a store’s parts',
    description:
      'Work through the auto parts of one eBay store’s list: better titles, item specifics, text and vehicles for that store only, then publish what is ready. Every change waits for your approval in Omni Core.',
    arguments: [
      { name: 'store', description: 'The store, by name.', required: true },
      {
        name: 'what',
        description:
          'Which parts (for example: "not checked yet", "BMW door handles", "failed on eBay"). Default: parts not live yet.',
      },
      { name: 'limit', description: 'How many parts (1-100, default 20).' },
    ],
    available: (p) => has(p, 'pim.claim'),
    build: (args, _p, canWrite) => {
      const store = textArg(args, 'store', 120);
      if (!store) throw new PromptArgumentError('store is required');
      const what = textArg(args, 'what', 300) ?? 'parts that are not live yet';
      const limit = intArg(args, 'limit', 20, 1, 100);
      return [
        `Improve parts of the ${store} store list: ${what}. Work on up to ${limit} parts.`,
        '',
        steps([
          'Find the store with list_store_lists and the parts with search_store_list. Tell me how many match before you start.',
          'Read them with get_store_parts (up to 20 at a time) and look at their photos with get_item_images (vertical automotive, id = catalogProductId).',
          'Write in the language and spelling of the store’s eBay site, following howToWrite from get_store_parts: rewrite text that is in another language, never copy it.',
          'Work out only what the record and photos support: a clear title of at most 80 characters, the specifics eBay requires or recommends for the category, and a short factual description without shipping or return terms (the listing design adds those). Never invent a part number, size or vehicle; list what is missing instead.',
          'Flag parts whose photos do not match the title.',
          canWrite &&
            'Stage the values with propose_store_content, passing each part’s version, and fix anything it refuses. Then give me the approval link.',
          canWrite &&
            'After I approve and the run is done, offer to publish the ready ones with publish_store_parts. That needs its own approval.',
          !canWrite &&
            'This connection cannot make changes: give me a table per part (SKU, field, current value, proposed value, why).',
        ]),
        '',
        canWrite
          ? 'Nothing changes until I approve it in Omni Core.'
          : READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'publish_items',
    title: 'Publish a set of items to eBay',
    description:
      'Select any number of catalogue items, check they are ready, and prepare publishing them to chosen eBay stores for your approval.',
    arguments: [
      {
        name: 'what',
        description: 'Which items, in your words or as filters.',
        required: true,
      },
      { name: 'stores', description: 'Which stores or accounts, by name.' },
    ],
    available: (p) =>
      (has(p, 'listings.view') && has(p, 'ebay.publish')) ||
      (has(p, 'fashion.access') && has(p, 'fashion.publish')) ||
      (has(p, 'business_industrial.access') &&
        has(p, 'business_industrial.publish')),
    build: (args, _p, canWrite) => {
      const what = textArg(args, 'what', 300);
      if (!what) throw new PromptArgumentError('what is required');
      const stores = textArg(args, 'stores', 200);
      if (!canWrite) {
        return [
          `I want to publish: ${what}${stores ? ` to ${stores}` : ''}.`,
          '',
          'This connection cannot make changes. Use search_catalog and get_catalog_summary to tell me how many items match, which look ready (photos, item specifics, price) and which do not, so I can publish them from Omni Core.',
        ].join('\n');
      }
      return [
        `Publish these items to eBay: ${what}${stores ? `, to ${stores}` : ''}.`,
        '',
        steps([
          'Build the set with select_catalog_items and tell me the count and a sample.',
          'Check readiness on a sample with get_catalog_item and get_item_images (photos, item specifics, price, condition). For fashion, a dry run (publish_catalog_items with dryRun=true) checks the whole set.',
          'Find the store or account ids with list_publish_targets.',
          'Prepare publish_catalog_items and give me the approval link with a plain summary: how many items, which stores, anything that will be refused (daily limit, unapproved items).',
          'After I approve, follow it with get_action_status includeJobs=true and report what went live and what failed.',
        ]),
      ].join('\n');
    },
  },
  {
    name: 'catalog_import_review',
    title: 'Catalogue import review',
    description:
      'Recent catalogue imports: which failed or are stuck, which rows failed and why, and what eBay compliance found.',
    arguments: [
      {
        name: 'limit',
        description: 'How many recent imports to look at (1-50, default 10).',
      },
    ],
    available: (p) =>
      has(p, 'catalog.view') ||
      has(p, 'fashion.import') ||
      has(p, 'business_industrial.access'),
    build: (args, p) => {
      const limit = intArg(args, 'limit', 10, 1, 50);
      return [
        'Review my recent catalogue imports.',
        '',
        steps([
          `Call list_catalog_imports with limit=${limit}: overall stats and the latest imports with their status and row counts.`,
          'For each failed, cancelled or long-running import, call get_catalog_import, then get_catalog_import_rows with status=failed to group the row errors by cause.',
          has(p, 'catalog.compliance') &&
            'For completed imports, call get_compliance_audit with importId to see what eBay compliance failed or auto-fixed.',
          has(p, 'catalog.view') &&
            'Where useful, check the resulting products with search_catalog_products (importId filter) for readiness and missing data.',
        ]),
        '',
        'Finish with what to re-import or fix, by import and cause, with row counts. ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
  {
    name: 'pim_quality_review',
    title: 'PIM quality review',
    description:
      'What blocks products from eBay, which fixes unblock the most products, and the worst brands or categories.',
    arguments: [
      { name: 'brand', description: 'Limit the review to one brand.' },
    ],
    available: (p) => has(p, 'pim.view'),
    build: (args) => {
      const brand = textArg(args, 'brand');
      const filter = brand ? ` with brand="${brand}"` : '';
      return [
        `Review product data quality in the PIM${brand ? ` for ${brand}` : ''}.`,
        '',
        steps([
          'Call pim_overview: readiness (ready / optimize / blocked), quality bands and every finding with its product count and fix.',
          `Call pim_aggregate with groupBy=issue${filter}, sorted by blocked, to rank the findings by how many products they block.`,
          `Call pim_aggregate with groupBy=${brand ? 'categoryRoot' : 'brand'}${filter} to find where quality is worst.`,
          'Open two or three typical products with pim_search (fields id,sku,title,issues) and pim_get_product to show concrete examples.',
          'Call pim_suggestions with status=pending to see which fixes the analysis already proposes, and how many.',
        ]),
        '',
        'Finish with the five fixes that would unblock the most products, each with the product count. ' +
          READ_ONLY_NOTE,
      ].join('\n');
    },
  },
];

export function listPrompts(perms: Set<string>) {
  return PROMPTS.filter((p) => p.available(perms)).map((p) => ({
    name: p.name,
    title: p.title,
    description: p.description,
    arguments: p.arguments.map((a) => ({
      name: a.name,
      description: a.description,
      required: a.required ?? false,
    })),
  }));
}

/** Returns null when the prompt does not exist for this user. */
export function getPrompt(
  name: string,
  rawArgs: unknown,
  perms: Set<string>,
  canWrite = false,
) {
  const prompt = PROMPTS.find((p) => p.name === name);
  if (!prompt || !prompt.available(perms)) return null;
  const args: Record<string, string> = {};
  if (rawArgs !== undefined && rawArgs !== null) {
    if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
      throw new PromptArgumentError('arguments must be an object');
    }
    const known = new Set(prompt.arguments.map((a) => a.name));
    for (const [key, value] of Object.entries(rawArgs)) {
      if (!known.has(key)) {
        throw new PromptArgumentError(`Unknown argument: ${key}`);
      }
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new PromptArgumentError(`${key} must be a string`);
      }
      args[key] = String(value);
    }
  }
  for (const a of prompt.arguments) {
    if (a.required && !args[a.name]?.trim()) {
      throw new PromptArgumentError(`${a.name} is required`);
    }
  }
  return {
    description: prompt.description,
    messages: [
      {
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: prompt.build(args, perms, canWrite),
        },
      },
    ],
  };
}
