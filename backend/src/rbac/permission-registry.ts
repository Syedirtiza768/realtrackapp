/**
 * Central permission registry — single source of truth for RBAC keys.
 * Run RbacSeedService.syncFromRegistry() to upsert into the database.
 */

export type PermissionDefinition = {
  key: string;
  label: string;
  module: string;
  description?: string;
  defaultRoles?: string[];
};

export const ROLE_SLUGS = {
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  MANAGER: 'manager',
  STAFF: 'staff',
  VIEWER: 'viewer',
  CATALOG_MANAGER: 'catalog_manager',
  LISTING_MANAGER: 'listing_manager',
  OPS_USER: 'ops_user',
  LISTING_USER: 'listing_user',
  SUPERVISOR: 'supervisor',
  FASHION_ADMIN: 'fashion_admin',
  FASHION_MANAGER: 'fashion_manager',
  FASHION_OPERATOR: 'fashion_operator',
  BUSINESS_INDUSTRIAL_ADMIN: 'business_industrial_admin',
  BUSINESS_INDUSTRIAL_MANAGER: 'business_industrial_manager',
  BUSINESS_INDUSTRIAL_OPERATOR: 'business_industrial_operator',
} as const;

export type RoleSlug = (typeof ROLE_SLUGS)[keyof typeof ROLE_SLUGS];

/** Publish permissions intentionally granted to every RBAC role. */
export const ALL_USERS_PUBLISH_PERMISSION_KEYS = [
  'listings.publish',
  'channels.publish',
  'ebay.publish',
] as const;

/** Maps legacy users.role column values to RBAC role slugs. */
export const LEGACY_USER_ROLE_TO_SLUG: Record<string, RoleSlug> = {
  admin: ROLE_SLUGS.ADMIN,
  manager: ROLE_SLUGS.MANAGER,
  user: ROLE_SLUGS.STAFF,
  viewer: ROLE_SLUGS.VIEWER,
  super_admin: ROLE_SLUGS.SUPER_ADMIN,
};

const ALL_OPERATIONAL: RoleSlug[] = [
  ROLE_SLUGS.SUPER_ADMIN,
  ROLE_SLUGS.ADMIN,
  ROLE_SLUGS.MANAGER,
  ROLE_SLUGS.STAFF,
  ROLE_SLUGS.CATALOG_MANAGER,
  ROLE_SLUGS.LISTING_MANAGER,
  ROLE_SLUGS.OPS_USER,
];

const ADMIN_UP: RoleSlug[] = [
  ROLE_SLUGS.SUPER_ADMIN,
  ROLE_SLUGS.ADMIN,
  ROLE_SLUGS.MANAGER,
];

const MANAGER_UP: RoleSlug[] = [
  ROLE_SLUGS.SUPER_ADMIN,
  ROLE_SLUGS.ADMIN,
  ROLE_SLUGS.MANAGER,
];

const READ_WRITE: RoleSlug[] = [
  ROLE_SLUGS.SUPER_ADMIN,
  ROLE_SLUGS.ADMIN,
  ROLE_SLUGS.MANAGER,
  ROLE_SLUGS.STAFF,
  ROLE_SLUGS.CATALOG_MANAGER,
  ROLE_SLUGS.LISTING_MANAGER,
  ROLE_SLUGS.OPS_USER,
];

const READ_ONLY: RoleSlug[] = [
  ...READ_WRITE,
  ROLE_SLUGS.VIEWER,
  ROLE_SLUGS.LISTING_USER,
  ROLE_SLUGS.SUPERVISOR,
];

const SUPER_ADMIN_ONLY: RoleSlug[] = [ROLE_SLUGS.SUPER_ADMIN];

/** Admin + super_admin only. Super admin can reassign via Roles UI later. */
const SUPER_AND_ADMIN: RoleSlug[] = [ROLE_SLUGS.SUPER_ADMIN, ROLE_SLUGS.ADMIN];

const FASHION_ALL: RoleSlug[] = [
  ROLE_SLUGS.FASHION_ADMIN,
  ROLE_SLUGS.FASHION_MANAGER,
  ROLE_SLUGS.FASHION_OPERATOR,
];
const FASHION_MANAGER_UP: RoleSlug[] = [
  ROLE_SLUGS.FASHION_ADMIN,
  ROLE_SLUGS.FASHION_MANAGER,
];
const FASHION_ADMIN_ONLY: RoleSlug[] = [ROLE_SLUGS.FASHION_ADMIN];
const BUSINESS_INDUSTRIAL_ALL: RoleSlug[] = [
  ROLE_SLUGS.BUSINESS_INDUSTRIAL_ADMIN,
  ROLE_SLUGS.BUSINESS_INDUSTRIAL_MANAGER,
  ROLE_SLUGS.BUSINESS_INDUSTRIAL_OPERATOR,
];
const BUSINESS_INDUSTRIAL_MANAGER_UP: RoleSlug[] = [
  ROLE_SLUGS.BUSINESS_INDUSTRIAL_ADMIN,
  ROLE_SLUGS.BUSINESS_INDUSTRIAL_MANAGER,
];
const BUSINESS_INDUSTRIAL_ADMIN_ONLY: RoleSlug[] = [
  ROLE_SLUGS.BUSINESS_INDUSTRIAL_ADMIN,
];

/** Warehouse stock: shared by Auto Parts, Fashion and B&I roles. */
const STOCK_VIEW: RoleSlug[] = [
  ...READ_ONLY,
  ...FASHION_ALL,
  ...BUSINESS_INDUSTRIAL_ALL,
];
const STOCK_OPERATE: RoleSlug[] = [
  ...READ_WRITE,
  ...FASHION_ALL,
  ...BUSINESS_INDUSTRIAL_ALL,
];
const STOCK_MANAGE: RoleSlug[] = [
  ...MANAGER_UP,
  ...FASHION_MANAGER_UP,
  ...BUSINESS_INDUSTRIAL_MANAGER_UP,
];
const STOCK_ADMIN: RoleSlug[] = [
  ...ADMIN_UP,
  ...FASHION_ADMIN_ONLY,
  ...BUSINESS_INDUSTRIAL_ADMIN_ONLY,
];

function p(
  key: string,
  label: string,
  module: string,
  defaultRoles: RoleSlug[],
  description?: string,
): PermissionDefinition {
  return { key, label, module, defaultRoles, description };
}

export const PERMISSION_REGISTRY: PermissionDefinition[] = [
  // ── Auth / session ──
  p('auth.session', 'View own session', 'auth', READ_ONLY),

  // ── Users & RBAC admin ──
  p('users.view', 'View users', 'users', MANAGER_UP),
  p('users.create', 'Create users', 'users', ADMIN_UP),
  p('users.update', 'Update users', 'users', ADMIN_UP),
  p('users.deactivate', 'Deactivate users', 'users', ADMIN_UP),
  p('users.reset_password', 'Reset user passwords', 'users', ADMIN_UP),
  p('roles.view', 'View roles', 'roles', MANAGER_UP),
  p('roles.manage', 'Manage roles', 'roles', [ROLE_SLUGS.SUPER_ADMIN]),
  p('roles.assign_permissions', 'Assign role permissions', 'roles', [
    ROLE_SLUGS.SUPER_ADMIN,
  ]),
  p('roles.assign', 'Assign roles to users', 'roles', ADMIN_UP),
  p('roles.create', 'Create custom roles', 'roles', SUPER_ADMIN_ONLY),
  p('roles.update', 'Update role details', 'roles', SUPER_ADMIN_ONLY),
  p('roles.delete', 'Delete custom roles', 'roles', SUPER_ADMIN_ONLY),

  // ── Teams ──
  p('teams.view', 'View teams', 'teams', READ_ONLY),
  p('teams.manage', 'Manage teams and member assignments', 'teams', ADMIN_UP),

  // ── Client settings / white-label ──
  p(
    'client_settings.view',
    'View client settings',
    'client_settings',
    SUPER_ADMIN_ONLY,
  ),
  p(
    'client_settings.manage',
    'Manage client settings',
    'client_settings',
    SUPER_ADMIN_ONLY,
  ),
  p(
    'client_settings.branding',
    'Update branding assets',
    'client_settings',
    SUPER_ADMIN_ONLY,
  ),
  p(
    'client_settings.theme',
    'Update theme settings',
    'client_settings',
    SUPER_ADMIN_ONLY,
  ),
  p(
    'client_settings.whitelabel',
    'Update white-label options',
    'client_settings',
    SUPER_ADMIN_ONLY,
  ),

  // ── Dashboard ──
  p('dashboard.view', 'View dashboard', 'dashboard', READ_ONLY),

  // ── Listings ──
  p('listings.view', 'View listings', 'listings', READ_ONLY),
  p('listings.create', 'Create listings', 'listings', [
    ...READ_WRITE,
    ROLE_SLUGS.LISTING_USER,
    ROLE_SLUGS.SUPERVISOR,
  ]),
  p('listings.update', 'Update listings', 'listings', [
    ...READ_WRITE,
    ROLE_SLUGS.LISTING_USER,
    ROLE_SLUGS.SUPERVISOR,
  ]),
  p(
    'listings.delete',
    'Soft-delete listings (catalog / listings UI)',
    'listings',
    SUPER_AND_ADMIN,
    'Responsible soft-delete; restore via listings.update. Defaults to admin/super_admin; reassignable.',
  ),
  p('listings.publish', 'Publish listings to channels', 'listings', READ_ONLY),
  p(
    'listings.approve',
    'Approve listings for publication',
    'listings',
    READ_ONLY,
  ),
  p('listings.revise', 'Revise published listings', 'listings', READ_ONLY),
  p('listings.price_override', 'Change price on live listings', 'listings', [
    ROLE_SLUGS.SUPER_ADMIN,
    ROLE_SLUGS.ADMIN,
    ROLE_SLUGS.MANAGER,
  ]),
  p('listings.import', 'Import listings', 'listings', [
    ...MANAGER_UP,
    ROLE_SLUGS.LISTING_USER,
    ROLE_SLUGS.SUPERVISOR,
  ]),
  p('listings.export', 'Export listings', 'listings', READ_ONLY),
  p('listings.generate', 'AI-generate listings', 'listings', [
    ...READ_WRITE,
    ROLE_SLUGS.LISTING_USER,
    ROLE_SLUGS.SUPERVISOR,
  ]),

  // ── AI routing ──
  p('ai.routing.view', 'View AI routing stats and policy', 'ai', READ_ONLY),
  p('ai.routing.manage', 'Run AI routing optimizer', 'ai', ADMIN_UP),

  // ── Ingestion & pipeline ──
  p('pipeline.view', 'View pipeline jobs', 'pipeline', READ_ONLY),
  p('pipeline.run', 'Run pipeline jobs', 'pipeline', READ_ONLY),
  p('pipeline.manage', 'Manage pipeline jobs', 'pipeline', MANAGER_UP),
  p(
    'pipeline.review',
    'Approve/reject pipeline review',
    'pipeline',
    MANAGER_UP,
  ),
  p('pipeline.export', 'Download pipeline outputs', 'pipeline', READ_ONLY),

  // ── Catalog ──
  p('catalog.view', 'View catalog products', 'catalog', READ_ONLY),
  p(
    'pim.stock.lookup',
    'Look up PIM stock and inquiries',
    'catalog',
    READ_ONLY,
  ),
  p(
    'pim.review.approve',
    'Approve submitted PIM reviews',
    'catalog',
    SUPER_AND_ADMIN,
  ),
  p(
    'pim.inquiries.receive',
    'Receive stock inquiries from a connector',
    'catalog',
    [],
  ),
  // Store lists (docs/product/store-lists.md); the keys predate them (My Store)
  p(
    'pim.claim',
    'Pick parts from PIM into store lists',
    'catalog',
    [...READ_WRITE, ROLE_SLUGS.LISTING_USER, ROLE_SLUGS.SUPERVISOR],
    'Open the lists of the eBay stores you may use, and add or remove parts',
  ),
  p(
    'virtual_store.view_all',
    'See what each person did in the store lists',
    'catalog',
    [...MANAGER_UP, ROLE_SLUGS.SUPERVISOR],
    "The people part of the store lists overview. Without it, a person sees their own numbers and everyone else's together.",
  ),
  p('catalog.update', 'Update catalog products', 'catalog', READ_WRITE),
  p('catalog.import', 'Import catalog CSV', 'catalog', MANAGER_UP),
  p('catalog.clear', 'Clear catalog data', 'catalog', ADMIN_UP),
  p('catalog.export', 'Export catalog', 'catalog', READ_ONLY),
  p('catalog.compliance', 'Run compliance audits', 'catalog', MANAGER_UP),

  // ── Inventory ──
  p('inventory.view', 'View inventory', 'inventory', READ_ONLY),
  p(
    'inventory.enrich',
    'Fetch details and run enrichment on inventory parts',
    'inventory',
    [
      ROLE_SLUGS.SUPER_ADMIN,
      ROLE_SLUGS.ADMIN,
      ROLE_SLUGS.MANAGER,
      ROLE_SLUGS.LISTING_MANAGER,
      ROLE_SLUGS.OPS_USER,
    ],
  ),
  p(
    'inventory.delete',
    'Soft-delete inventory listings',
    'inventory',
    SUPER_AND_ADMIN,
    'Responsible soft-delete from inventory workbench. Defaults to admin/super_admin; reassignable.',
  ),
  p('inventory.adjust', 'Adjust inventory', 'inventory', MANAGER_UP),
  p('inventory.allocate', 'Allocate inventory', 'inventory', MANAGER_UP),
  p('inventory.reconcile', 'Reconcile inventory', 'inventory', ADMIN_UP),

  // ── Warehouse stock (/api/stock) ──
  p('stock.view', 'View warehouse stock', 'stock', STOCK_VIEW),
  p(
    'stock.receive',
    'Receive stock and edit SKU stock settings',
    'stock',
    STOCK_OPERATE,
  ),
  p(
    'stock.move',
    'Move stock between bins and warehouses',
    'stock',
    STOCK_OPERATE,
  ),
  p('stock.count', 'Perform cycle counts', 'stock', STOCK_OPERATE),
  p(
    'stock.fulfil',
    'Allocate, pick and link order stock',
    'stock',
    STOCK_OPERATE,
  ),
  p(
    'stock.adjust',
    'Adjust stock and mark damage',
    'stock',
    STOCK_MANAGE,
    'Adjustments above STOCK_ADJUST_APPROVAL_QTY units wait for stock.adjust.approve.',
  ),
  p(
    'stock.adjust.approve',
    'Approve large adjustments and count variances',
    'stock',
    STOCK_MANAGE,
  ),
  p(
    'stock.procure',
    'Manage suppliers, procurement and purchase orders',
    'stock',
    STOCK_MANAGE,
  ),
  p(
    'stock.valuation.view',
    'View stock cost and valuation',
    'stock',
    STOCK_MANAGE,
  ),
  p(
    'stock.serials.private',
    'View private serial numbers',
    'stock',
    STOCK_MANAGE,
  ),
  p(
    'stock.warehouses.manage',
    'Manage warehouses, bins, store links and stock setup',
    'stock',
    STOCK_ADMIN,
  ),
  p(
    'stock.channel_sync.manage',
    'Control channel quantity push',
    'stock',
    STOCK_ADMIN,
    'Enables pushing computed quantities to live stores. Also requires the stock_channel_push feature flag.',
  ),

  // ── Orders ──
  p('orders.view', 'View orders', 'orders', READ_ONLY),
  p('orders.update', 'Update order status', 'orders', READ_WRITE),
  p('orders.ship', 'Ship orders', 'orders', READ_WRITE),
  p('orders.refund', 'Refund orders', 'orders', ADMIN_UP),
  p('orders.import', 'Import orders', 'orders', MANAGER_UP),

  // ── Channels & stores ──
  p('channels.view', 'View channel connections', 'channels', READ_ONLY),
  p('channels.connect', 'Connect channels', 'channels', MANAGER_UP),
  p('channels.publish', 'Publish to channels', 'channels', READ_ONLY),
  p('channels.sync', 'Sync channel listings', 'channels', READ_WRITE),
  p('channels.manage', 'Manage channel connections', 'channels', MANAGER_UP),
  p('stores.view', 'View stores', 'stores', READ_ONLY),
  p('stores.manage', 'Manage stores', 'stores', MANAGER_UP),
  p('stores.assign', 'Assign users to stores', 'stores', MANAGER_UP),
  p(
    'stores.access_all_manage',
    'Toggle store access_all for users',
    'stores',
    ADMIN_UP,
  ),

  // ── eBay integrations ──
  p('ebay.view', 'View eBay accounts', 'ebay', READ_ONLY),
  p('ebay.connect', 'Connect eBay accounts', 'ebay', MANAGER_UP),
  p('ebay.sync', 'Sync eBay data', 'ebay', READ_WRITE),
  p('ebay.publish', 'Publish via eBay', 'ebay', READ_ONLY),
  p('ebay.manage', 'Manage eBay accounts', 'ebay', MANAGER_UP),
  p('ebay.audit', 'View eBay API audit logs', 'ebay', MANAGER_UP),
  p(
    'ebay.notifications.manage',
    'Manage eBay sale notifications',
    'ebay',
    SUPER_AND_ADMIN,
    'Subscribe or unsubscribe a connected eBay account to Platform Notifications for sales. Changes the seller settings on eBay; the delivery URL is shared by every seller on the eBay app.',
  ),

  // ── Published listings (live eBay mirror) ──
  p(
    'published_listings.view',
    'View published eBay listings',
    'published_listings',
    READ_ONLY,
  ),
  p(
    'published_listings.sync',
    'Sync published listings from eBay',
    'published_listings',
    READ_ONLY,
  ),
  p(
    'published_listings.manage',
    'Revise/end published listings',
    'published_listings',
    READ_ONLY,
  ),
  p(
    'published_listings.bulk',
    'Bulk actions on published listings',
    'published_listings',
    READ_ONLY,
  ),
  p(
    'published_listings.export',
    'Export published listings as CSV',
    'published_listings',
    READ_ONLY,
  ),
  p(
    'published_listings.external_feed',
    'Read the Primemotive external listing feed',
    'published_listings',
    [],
    'Dedicated access to the server-scoped Primemotive JSON listing feed.',
  ),
  p(
    'published_listings.sales.notify',
    'Report external sales for Primemotive listings',
    'published_listings',
    [],
    'Allows a service account to submit idempotent sale events for its organization’s Primemotive listings.',
  ),

  // ── Settings (tenant operational) ──
  p(
    'motoark.orders.notify',
    'Report MotoArk order lifecycle events',
    'motoark',
    ADMIN_UP,
    'Submit signed organization/store-scoped purchase, shipment, cancellation, return and refund facts.',
  ),
  p(
    'motoark.orders.view',
    'Read MotoArk event and quantity results',
    'motoark',
    ADMIN_UP,
    'Read authorized lifecycle processing and stock results.',
  ),
  p(
    'motoark.returns.receive',
    'Confirm physical MotoArk returns',
    'motoark',
    ADMIN_UP,
  ),
  p(
    'motoark.returns.restock',
    'Inspect and dispose MotoArk returns',
    'motoark',
    ADMIN_UP,
  ),
  p('settings.view', 'View settings', 'settings', READ_ONLY),
  p('settings.manage', 'Manage settings', 'settings', ADMIN_UP),

  // ── Notifications & audit ──
  p('notifications.view', 'View notifications', 'notifications', READ_ONLY),
  p(
    'notifications.manage',
    'Manage notifications',
    'notifications',
    READ_WRITE,
  ),
  p('audit.view', 'View audit trail', 'audit', MANAGER_UP),

  // ── AI assistant connector (MCP) ──
  p(
    'mcp.connect',
    'Connect AI assistants',
    'mcp',
    // Every built-in role: the assistant only ever reads what the user's own
    // permissions, workspaces and store assignments allow (2026-12-19).
    Object.values(ROLE_SLUGS),
    'Sign in from Claude, ChatGPT or another MCP client at /api/mcp. The assistant gets read-only tools that act with this user’s own permissions, workspaces and store access.',
  ),

  p(
    'mcp.write',
    'Let AI assistants make changes',
    'mcp',
    // Added at the user's request: fashion_admin 2026-12-19, manager and
    // listing_manager 2026-12-21. These roles are not customized, so the grant
    // must live here or the startup sync removes it.
    [
      ...SUPER_AND_ADMIN,
      ROLE_SLUGS.FASHION_ADMIN,
      ROLE_SLUGS.MANAGER,
      ROLE_SLUGS.LISTING_MANAGER,
    ],
    'Connections approved with "Also allow changes" get action tools: edit catalogue products, apply PIM suggestions and publish to eBay, within this user’s own permissions. Every change must be approved by the user in the Omni Core web app (/ai-approvals). Off unless MCP_ACTIONS_ENABLED=true.',
  ),

  // ── WhatsApp sales assistant (WATI) ──
  p(
    'whatsapp.view',
    'View WhatsApp assistant chats',
    'whatsapp',
    SUPER_AND_ADMIN,
    'See WATI WhatsApp conversations the assistant answered, lead stages and handoffs (/whatsapp).',
  ),
  p(
    'whatsapp.manage',
    'Manage WhatsApp assistant',
    'whatsapp',
    SUPER_AND_ADMIN,
    'Hand chats back to the assistant, take them over, and dry-run the assistant on sample messages (calls Claude).',
  ),

  // ── Product information management (PIM) ──
  p(
    'pim.view',
    'View product information (PIM)',
    'pim',
    MANAGER_UP,
    'Search the product master and read its eBay readiness, gaps, anomalies and enrichment suggestions.',
  ),
  p(
    'pim.manage',
    'Run PIM analysis and apply enrichment',
    'pim',
    SUPER_AND_ADMIN,
    'Re-run the analysis and apply or reject enrichment suggestions. Applying writes to the product master.',
  ),

  // ── Fitment ──
  p('fitment.view', 'View fitment', 'fitment', READ_ONLY),
  p('fitment.manage', 'Manage fitment', 'fitment', READ_WRITE),

  // ── Storage ──
  p('storage.view', 'View storage assets', 'storage', READ_ONLY),
  p('storage.upload', 'Upload storage assets', 'storage', READ_WRITE),
  p('storage.manage', 'Manage storage assets', 'storage', MANAGER_UP),

  // ── Image Drive ──
  p('image_drive.view', 'View Image Drive', 'image_drive', READ_ONLY),
  p('image_drive.upload', 'Upload to Image Drive', 'image_drive', READ_WRITE),
  p(
    'image_drive.manage',
    'Manage Image Drive assets',
    'image_drive',
    MANAGER_UP,
  ),

  // ── Pricing ──
  p('pricing.view', 'View pricing intelligence', 'pricing', READ_ONLY),
  p('pricing.manage', 'Manage pricing rules', 'pricing', MANAGER_UP),

  // ── Feature flags ──
  p('feature_flags.view', 'View feature flags', 'feature_flags', ADMIN_UP),
  p('feature_flags.manage', 'Manage feature flags', 'feature_flags', [
    ROLE_SLUGS.SUPER_ADMIN,
  ]),

  // ── Fashion vertical ──
  p('fashion.access', 'Access Fashion workspace', 'fashion', FASHION_ALL),
  p('fashion.dashboard.view', 'View Fashion dashboard', 'fashion', FASHION_ALL),
  p('fashion.listings.view', 'View Fashion listings', 'fashion', FASHION_ALL),
  p(
    'fashion.listings.create',
    'Create Fashion listings',
    'fashion',
    FASHION_ALL,
  ),
  p('fashion.listings.update', 'Edit Fashion drafts', 'fashion', FASHION_ALL),
  p('fashion.import', 'Import Fashion listings', 'fashion', FASHION_ALL),
  p('fashion.review', 'Review Fashion listings', 'fashion', FASHION_MANAGER_UP),
  p(
    'fashion.publish',
    'Publish Fashion listings',
    'fashion',
    FASHION_MANAGER_UP,
  ),
  p(
    'fashion.stores.view',
    'View authorized Fashion stores',
    'fashion',
    FASHION_ALL,
  ),
  p(
    'fashion.stores.manage',
    'Connect and manage Fashion stores',
    'fashion',
    FASHION_ADMIN_ONLY,
  ),
  p(
    'fashion.users.manage',
    'Manage Fashion users',
    'fashion',
    FASHION_ADMIN_ONLY,
  ),
  p(
    'fashion.roles.manage',
    'Assign Fashion roles',
    'fashion',
    FASHION_ADMIN_ONLY,
  ),
  p(
    'fashion.settings.manage',
    'Manage Fashion settings',
    'fashion',
    FASHION_ADMIN_ONLY,
  ),
  p(
    'fashion.publish.ai_auto',
    'Start Publish Studio runs that publish AI-checked Fashion listings without a human approval',
    'fashion',
    FASHION_ADMIN_ONLY,
  ),
  p(
    'fashion.authenticity.review',
    'Review Fashion authenticity evidence',
    'fashion',
    FASHION_MANAGER_UP,
  ),
  p(
    'fashion.incidents.manage',
    'Quarantine Fashion listings and incidents',
    'fashion',
    FASHION_MANAGER_UP,
  ),
  p(
    'fashion.catalog.export',
    'Export Fashion catalog records',
    'fashion',
    FASHION_ALL,
  ),
  p(
    'fashion.catalog.delete',
    'Delete Fashion catalog records',
    'fashion',
    FASHION_ADMIN_ONLY,
  ),
  p(
    'fashion.catalog.assign_team',
    'Assign Fashion catalog records to teams',
    'fashion',
    FASHION_MANAGER_UP,
  ),
  p(
    'fashion.catalog.manage_policies',
    'Manage Fashion catalog listing policies',
    'fashion',
    FASHION_MANAGER_UP,
  ),

  // ── Store workspace, every vertical (docs/product/store-workspace.md) ──
  // Auto Parts roles use `orders.*` for a store's orders; Fashion and B&I roles
  // never held those (they also open the unscoped /api/orders list).
  p(
    'store_workspace.orders.view',
    "See a store's orders, returns and buyer messages",
    'store_workspace',
    [...FASHION_ALL, ...BUSINESS_INDUSTRIAL_ALL],
    'Fashion and Business & Industrial: orders, returns, buyer questions, offers and feedback of the stores the user may open. Shows buyer names and addresses.',
  ),
  p(
    'store_workspace.orders.manage',
    "Send a store's orders and answer its buyers",
    'store_workspace',
    [...FASHION_ALL, ...BUSINESS_INDUSTRIAL_ALL],
    'Fashion and Business & Industrial: mark orders as sent, answer returns, questions, offers and feedback on eBay.',
  ),
  p(
    'store_workspace.orders.refund',
    'Give money back to a buyer',
    'store_workspace',
    [...FASHION_MANAGER_UP, ...BUSINESS_INDUSTRIAL_MANAGER_UP],
    'Fashion and Business & Industrial: refunds, cancellations and return refunds on eBay.',
  ),
  p(
    'store_workspace.promotions.manage',
    'Run sales, promoted listings and offers to buyers',
    'store_workspace',
    [...MANAGER_UP, ...FASHION_MANAGER_UP, ...BUSINESS_INDUSTRIAL_MANAGER_UP],
    'Every workspace: create and end sales, promoted-listing campaigns and offers to buyers who watch a listing. These lower prices or add ad fees on eBay.',
  ),
  p(
    'store_workspace.money.view',
    "See a store's payouts and fees",
    'store_workspace',
    [...ADMIN_UP, ...FASHION_MANAGER_UP, ...BUSINESS_INDUSTRIAL_MANAGER_UP],
    'Every workspace: eBay payouts, funds on hold, fees and refunds of the stores the user may open.',
  ),

  p(
    'store_workspace.messages.automate',
    'Set up automatic messages to buyers',
    'store_workspace',
    [...ADMIN_UP, ...FASHION_MANAGER_UP],
    'Fashion: write the messages buyers get after an order, and switch them and the reply drafts by Claude on or off for a store.',
  ),

  // ── Business & Industrial vertical ──
  p(
    'business_industrial.access',
    'Access Business & Industrial workspace',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.dashboard.view',
    'View Business & Industrial dashboard',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.listings.view',
    'View Business & Industrial listings',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.listings.create',
    'Create Business & Industrial listings',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.listings.update',
    'Edit Business & Industrial drafts',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.import',
    'Import Business & Industrial listings',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.review',
    'Review Business & Industrial listings',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.review.private',
    'View private Business & Industrial evidence',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.publish',
    'Publish Business & Industrial listings',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.stores.view',
    'View authorized Business & Industrial stores',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.stores.manage',
    'Connect and manage Business & Industrial stores',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ADMIN_ONLY,
  ),
  p(
    'business_industrial.users.manage',
    'Manage Business & Industrial users',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ADMIN_ONLY,
  ),
  p(
    'business_industrial.roles.manage',
    'Assign Business & Industrial roles',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ADMIN_ONLY,
  ),
  p(
    'business_industrial.incidents.view',
    'View Business & Industrial incidents',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.incidents.manage',
    'Quarantine Business & Industrial listings and incidents',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.incidents.release',
    'Release Business & Industrial incidents after documented review',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.catalog.export',
    'Export Business & Industrial catalog records',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ALL,
  ),
  p(
    'business_industrial.catalog.delete',
    'Delete Business & Industrial catalog records',
    'business_industrial',
    BUSINESS_INDUSTRIAL_ADMIN_ONLY,
  ),
  p(
    'business_industrial.catalog.assign_team',
    'Assign Business & Industrial catalog records to teams',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
  p(
    'business_industrial.catalog.manage_policies',
    'Manage Business & Industrial catalog listing policies',
    'business_industrial',
    BUSINESS_INDUSTRIAL_MANAGER_UP,
  ),
];

export const ROLE_DEFINITIONS: {
  slug: RoleSlug;
  name: string;
  description: string;
  isSystem: boolean;
}[] = [
  {
    slug: ROLE_SLUGS.SUPER_ADMIN,
    name: 'Super Admin',
    description: 'Full system access including client settings and white-label',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.ADMIN,
    name: 'Admin',
    description: 'Broad operational access without client branding controls',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.MANAGER,
    name: 'Manager',
    description: 'Operational management across listings, orders, and channels',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.STAFF,
    name: 'Staff',
    description: 'Day-to-day listing and catalog operations',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.VIEWER,
    name: 'Viewer',
    description: 'Read-only access',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.CATALOG_MANAGER,
    name: 'Catalog Manager',
    description: 'Catalog import and product management',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.LISTING_MANAGER,
    name: 'Listing Manager',
    description: 'Listing creation, publishing, and channel sync',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.OPS_USER,
    name: 'Operations User',
    description: 'Orders, inventory, and fulfillment operations',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.LISTING_USER,
    name: 'Listing User',
    description:
      'Upload sheets, verify data, edit draft listings, and publish to all stores.',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.SUPERVISOR,
    name: 'Supervisor',
    description:
      'Approve and publish listings, revise live listings. Cannot delete or change price on live listings without manager approval.',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.FASHION_ADMIN,
    name: 'Fashion Admin',
    description:
      'Administers the Fashion workspace, users, stores, roles, and settings without platform administration access',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.FASHION_MANAGER,
    name: 'Fashion Manager',
    description:
      'Reviews and publishes Fashion listings and handles compliance incidents',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.FASHION_OPERATOR,
    name: 'Fashion Operator',
    description: 'Creates and imports Fashion drafts within assigned stores',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.BUSINESS_INDUSTRIAL_ADMIN,
    name: 'Business & Industrial Admin',
    description:
      'Administers the Business & Industrial workspace, users, stores, and settings',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.BUSINESS_INDUSTRIAL_MANAGER,
    name: 'Business & Industrial Manager',
    description:
      'Reviews and publishes Business & Industrial listings and handles compliance incidents',
    isSystem: true,
  },
  {
    slug: ROLE_SLUGS.BUSINESS_INDUSTRIAL_OPERATOR,
    name: 'Business & Industrial Operator',
    description:
      'Creates and imports Business & Industrial drafts within assigned stores',
    isSystem: true,
  },
];

export function permissionsForRole(slug: RoleSlug): string[] {
  return PERMISSION_REGISTRY.filter((perm) =>
    perm.defaultRoles?.includes(slug),
  ).map((perm) => perm.key);
}

/** Map of sidebar module keys → the permission that gates them. Mirrors NAV_ITEMS in Shell.tsx. */
export const SIDEBAR_MODULE_PERMISSIONS: Record<string, string> = {
  '': 'dashboard.view',
  'listings/new': 'listings.create',
  fitment: 'fitment.view',
  'fitment/vin': 'fitment.view',
  catalog: 'catalog.view',
  'catalog/pim': 'catalog.view',
  'pim-stock': 'pim.stock.lookup',
  'store-lists': 'pim.claim',
  'catalog/import': 'catalog.import',
  'catalog/motors-filters': 'catalog.view',
  inventory: 'inventory.view',
  stock: 'stock.view',
  'published-listings': 'published_listings.view',
  pipeline: 'pipeline.view',
  preview: 'listings.view',
  orders: 'orders.view',
  'store-overview': 'dashboard.view',
  audit: 'audit.view',
  notifications: 'notifications.view',
  settings: 'settings.view',
  'settings/users': 'users.view',
  'settings/teams': 'teams.manage',
  'settings/permissions': 'roles.view',
  'settings/client': 'client_settings.view',
  'settings/integrations/ebay': 'ebay.view',
  'settings/ai-routing': 'ai.routing.view',
  'image-drive': 'image_drive.view',
  pim: 'pim.view',
  // Parts Search portal (/parts-search) — same gate as the Auto Parts workspace.
  'parts-search': 'dashboard.view',
  // WhatsApp sales assistant inbox (/whatsapp).
  whatsapp: 'whatsapp.view',
  // AI assistant (MCP) changes waiting for approval (/ai-approvals, 2026-12-19).
  'ai-approvals': 'mcp.write',
};
