# System Map

**Auto Parts PIM:** `backend/src/catalog-import/pim/` connects automotive catalog products, the warehouse ledger, the VIN decoder and a connector inbox. `src/components/catalog/pim/` contains the catalog and stock lookup screens. Store reconciliation runs in `PublishedListingsService`. See [the PIM workflow](../product/AUTOMOTIVE_PIM.md).


**Fashion capture additions (2026-10-13):** `src/components/fashion/FashionCamera.tsx`
owns the transient camera stream; `useFashionPhotoQueue.ts` owns local previews,
bounded uploads and retry state; `src/lib/fashionCaptureMedia.ts` contains image
preparation, media deadlines and SKU suffix composition. Both Quick Capture and
Add Item use the shared photo component. See
[Fashion Quick Capture](../architecture/FASHION_QUICK_CAPTURE.md).

**2026-11-03 deployed module:** `backend/src/integrations/motoark/` is the dedicated
consumer lifecycle adapter. It connects a PostgreSQL inbox and scoped order
balances to `stock` reservations/ledger, then the existing channel outbox and
Primemotive change feed. Registered by `MotoarkModule` in `app.module.ts`;
production has both migrations. See the
[contract and release record](../architecture/MOTOARK_ORDER_LIFECYCLE.md).
> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Source**: Moved from `docs/CODEMAP.md` (2026-05-29).
> This is the anchor reference for navigating the entire codebase.
> For architecture overview, see [/docs/architecture/ARCHITECTURE.md](../architecture/ARCHITECTURE.md).
> For API details, see [/docs/architecture/API_CONTRACTS.md](../architecture/API_CONTRACTS.md).
> For frontend-specific details, see [/docs/frontend/COMPONENT_MAP.md](../frontend/COMPONENT_MAP.md).
> For backend-specific details, see [/docs/backend/MODULE_MAP.md](../backend/MODULE_MAP.md).

---

## Repository Root Structure

```
F:\apps\realtrackapp\
├── src/                          # React frontend source
├── backend/                      # NestJS backend
│   └── src/                      # Backend source
├── docs/                         # Documentation
├── docker/                       # Docker configuration
├── scripts/                      # Utility scripts
├── uploads/                      # Runtime uploads (not in git)
├── output/                       # Runtime output (not in git)
├── dist/                         # Build output (not in git)
├── docker-compose.yml            # Full stack orchestration
├── Dockerfile                    # Frontend container
├── backend/Dockerfile            # Backend container
├── nginx.conf                    # Nginx configuration
├── ecosystem.config.cjs          # PM2 configuration
├── deploy.sh                     # Deployment script
├── listingpro.dump               # Postgres seed dump
├── package.json                  # Frontend dependencies
├── vite.config.ts                # Vite configuration
├── tailwind.config.js            # Tailwind CSS config
└── .env.example                  # Environment template
```

---

## Frontend (`src/`)

### Entry Points

| File | Purpose |
|------|---------|
| `main.tsx` | React entry point, renders `<App />` |
| `App.tsx` | Route table, provider wrapping |
| `index.css` | Global styles + Tailwind directives |

### Components Structure

```
src/components/
├── auth/               # Login, register, forgot password
├── layout/             # Auto Parts Shell, VerticalWorkspaceShell, page headers
├── ui/                 # Reusable UI (Card, Badge, Field, FeedbackPanel, ConfirmDialog)
├── dashboard/          # Dashboard, KPIs, charts
├── listings/           # Listing editor, revision history
├── catalog/            # Catalog manager, bulk actions, eBay publish
├── catalog-import/     # CSV import, motors filters
├── ingestion/          # Ingestion manager UI
├── pipeline/           # Pipeline wizard
├── motors/             # Motors dashboard, review queue, AI upload
├── fitment/            # Fitment manager, VIN listings
├── inventory/          # Inventory manager
├── orders/             # Orders page
├── settings/           # Settings pages (general, eBay, users, permissions)
├── templates/          # Template manager
├── automation/         # Automation rules
├── notifications/      # Notifications page
├── audit/              # Audit trail
├── sku/                # SKU detail page
├── preview/            # eBay listing preview
├── image-drive/        # Image Drive folder browser and recursive image upload
└── channels/           # eBay OAuth callback
```

### Library (`src/lib/`)

| File | Purpose |
|------|---------|
| `authApi.ts` | `fetchWithAuth` wrapper, JWT handling, 401 redirect |
| `queryProvider.tsx` | TanStack Query setup |
| `permissions.ts` | Frontend RBAC helpers |
| `listingsApi.ts` | Listings API client |
| `catalogImportApi.ts` | Catalog import API |
| `catalogProductsApi.ts` | Catalog products API |
| `motorsApi.ts` | Motors intelligence API |
| `ebayIntegrationsApi.ts` | eBay integration API |
| `multiStoreApi.ts` | Multi-store API |
| `fitmentApi.ts` | Fitment API |
| `fitmentVinListingsApi.ts` | VIN listings API |
| `ordersApi.ts` | Orders API |
| `inventoryApi.ts` | Inventory API |
| `channelsApi.ts` | Channels API |
| `publishApi.ts` | Publish operations API |
| `pricingApi.ts` | Pricing intelligence API |
| `templateApi.ts` | Templates API |
| `pipelineApi.ts` | Pipeline API |
| `imageDriveApi.ts` | Image Drive folder/file APIs and chunked folder-tree uploads |
| `listingGenerationApi.ts` | AI listing generation API |
| `rbacApi.ts` | RBAC admin API |
| `clientBrandingApi.ts` | Client branding API |
| `searchApi.ts` | Search API |
| `ingestionAdapters.ts` | Ingestion adapters |
| `ingestionPipeline.ts` | Ingestion pipeline helpers |
| `persistence.ts` | Local storage helpers |
| `sanitize.ts` | Sanitization utilities |
| `ebayFileExchangeParser.ts` | eBay file parsing |
| `catalogDestructiveUi.ts` | Deprecated; use RBAC for delete UI |
| `listingsQueryHooks.ts` | React Query hooks for listings |
| `imageDriveUpload.ts` | Browser directory traversal and upload-path helpers |

### Contexts (`src/contexts/`)

| File | Purpose |
|------|---------|
| `BrandingContext.tsx` | White-label branding provider |
| `AuthContext.tsx` | Authentication provider (in components/auth/) |

### Hooks (`src/hooks/`)

| File | Purpose |
|------|---------|
| `usePermissions.ts` | RBAC permission checking |
| `usePublicBranding.ts` | Public branding fetch |

### Types (`src/types/`)

| File | Purpose |
|------|---------|
| `catalog.ts` | Catalog-related types |
| `platform.ts` | Platform types |
| (others as needed) |

---

## Backend (`backend/src/`)

### Core Application Files

| File | Purpose |
|------|---------|
| `main.ts` | NestJS bootstrap, Swagger, CORS, global pipes |
| `app.module.ts` | Root module, imports all feature modules, global guards |
| `app.controller.ts` | Root controller |
| `app.service.ts` | Root service |
| `data-source.ts` | TypeORM CLI configuration for migrations |

### Module Structure

Each module follows standard NestJS structure:
```
module-name/
├── module-name.module.ts
├── module-name.controller.ts
├── module-name.service.ts
├── dto/                    # Data transfer objects
├── entities/               # TypeORM entities
├── processors/             # BullMQ job processors
├── guards/                 # Module-specific guards
└── decorators/             # Module-specific decorators
```

### Module Reference

| Module | Path | Key Files | Purpose |
|--------|------|-----------|---------|
| **auth** | `auth/` | `auth.controller.ts`, `auth.service.ts`, `jwt.strategy.ts`, `user-organization.service.ts` | JWT auth, login, register, user management |
| **rbac** | `rbac/` | `permission-registry.ts`, `rbac.service.ts`, `rbac-admin.controller.ts`, `guards/permissions.guard.ts` | Roles, permissions, access control |
| **listings** | `listings/` | `listings.controller.ts`, `listings-v2.controller.ts`, `listing-generation.controller.ts`, `export-rule.controller.ts`, `listing-record.entity.ts` | Listing CRUD, revisions, AI generation |
| **listing-optimization** | `listing-optimization/` | `listing-optimization.processor.ts` | Listing optimization queue |
| **ingestion** | `ingestion/` | `ingestion.controller.ts`, `pipeline.controller.ts`, `processors/ingestion.processor.ts`, `processors/pipeline.processor.ts` | Image/AI ingestion pipeline |
| **catalog-import** | `catalog-import/` | `catalog-import.controller.ts`, `catalog-product.controller.ts`, `compliance.controller.ts`, `processors/csv-import.processor.ts` | CSV import, compliance |
| **fitment** | `fitment/` | `fitment.controller.ts`, `processors/fitment-import.processor.ts` | Vehicle fitment (YMMT) |
| **motors-intelligence** | `motors-intelligence/` | `motors-intelligence.controller.ts`, `review-queue.controller.ts`, `processors/motors-pipeline.processor.ts` | AI attribute extraction |
| **channels** | `channels/` | `channels.controller.ts`, `stores.controller.ts`, `ai-enhancement.controller.ts`, `ebay-publish.controller.ts`, `processors/channel-publish.processor.ts` | Marketplace channel abstraction |
| **integrations/ebay** | `integrations/ebay/` | `controllers/integrations-ebay.controller.ts`, `controllers/ebay-multi-store.controller.ts`, `services/ebay-integrations-oauth.service.ts`, `services/ebay-sync.service.ts`, `processors/` | eBay OAuth, multi-store, sync |
| **inventory** | `inventory/` | `inventory.controller.ts`, `processors/inventory-sync.processor.ts` | Inventory ledger, allocations |
| **orders** | `orders/` | `orders.controller.ts`, `order-import-ebay.service.ts`, `processors/order-import.processor.ts` | Order management |
| **dashboard** | `dashboard/` | `dashboard.controller.ts`, `processors/aggregation.processor.ts` | KPIs, audit logs |
| **settings** | `settings/` | `settings.controller.ts` | Tenant settings, pricing rules |
| **client-settings** | `client-settings/` | `client-settings.controller.ts` | White-label branding |
| **automation** | `automation/` | `automation.controller.ts` | Automation rules |
| **templates** | `templates/` | `template.controller.ts` | Listing templates |
| **notifications** | `notifications/` | `notifications.controller.ts`, `notifications.gateway.ts` | WebSocket notifications |
| **storage** | `storage/` | `storage.controller.ts`, `image-drive.controller.ts`, `image-drive.service.ts`, `utils/image-drive-folder-upload.util.ts`, `processors/thumbnail.processor.ts`, `processors/cleanup.processor.ts` | S3 assets, thumbnails, Image Drive folder-tree uploads, and part-number lookup |
| **health** | `health/` | `health.controller.ts` | Health checks (@Public) |
| **pricing-intelligence** | `pricing-intelligence/` | `pricing-intelligence.controller.ts` | Pricing rules |
| **common/openai** | `common/openai/` | `openai-queue.service.ts` | OpenAI client, queued calls |
| **common/scheduler** | `common/scheduler/` | `scheduler.service.ts` | Cron jobs feeding queues |
| **common/feature-flags** | `common/feature-flags/` | `feature-flag.controller.ts`, `feature-flag.entity.ts` | Feature flags |
| **channels/ebay (util)** | `channels/ebay/` | `ebay-marketplace-tree.util.ts` | Canonical eBay category tree IDs per marketplace (US→`0`, AU→`15`, DE→`77`); `resolveCategoryTreeId()` |

### Migrations (`backend/src/migrations/`)

21 TypeORM migrations with phased naming, managed via `data-source.ts`. Migration commands: `npm run migration:run`, `:generate`, `:revert`, `:show`.

---

## Docker Configuration

### `docker-compose.yml`

| Service | Image | Ports | Purpose |
|---------|-------|-------|---------|
| postgres | postgres:16-alpine | 5432 | PostgreSQL database |
| redis | redis:7-alpine | 6379 | Redis cache + BullMQ |
| backend | (Dockerfile) | 4191 | NestJS API |
| frontend | (Dockerfile) | 8050 | Nginx + built React |

---

## Navigation Tips

1. **Finding a feature**: Check `src/App.tsx` (frontend routes) or `backend/src/app.module.ts` (backend modules)
2. **API endpoint**: Look in `backend/src/*/controllers/` or check [/docs/architecture/API_CONTRACTS.md](../architecture/API_CONTRACTS.md)
3. **Database table**: Find the entity in `backend/src/*/entities/` or check [/docs/architecture/DATABASE_SCHEMA.md](../architecture/DATABASE_SCHEMA.md)
4. **Permission**: Check `backend/src/rbac/permission-registry.ts`
5. **Queue processor**: Look in `backend/src/*/processors/`

---

*Last updated: 2026-06-11. Reorganized: 2026-06-06.*

## Fashion vertical boundary (2026-09-09)

The Fashion path is a distinct frontend route tree backed by /api/fashion controllers. Auth/RBAC is shared, while Fashion roles, review records, store configuration, and OAuth state are explicitly vertical-aware. Photos-first Add Item uploads through existing storage, optionally identifies a garment with the shared vision provider, and persists category-aware attributes on `catalog_products.vertical_attributes`. Automotive remains the default for legacy rows and routes.

Quick capture (2026-10-09): `/fashion/capture` uploads source photos as WebP, saves an intake item, and enqueues `fashion-intake-analysis`; the worker identifies the garment in the background. Processed, non-quarantined items move into the visible Fashion Catalog only through the explicit intake handoff, which records the actor and time. Store and policy selection happens from Catalog when selected items are published. `/fashion/reports` provides filterable activity details and CSV export. Size-chart and banner images are rendered server-side with sharp and stored beside intake photos. See docs/architecture/FASHION_QUICK_CAPTURE.md.

## Business & Industrial boundary (2026-09-09)

The B&I path is a distinct frontend route tree at `/business-industrial` backed
by `BusinessIndustrialController` and a dedicated eBay controller. It uses
organization-scoped `CatalogProduct` rows plus review, serialized-unit, and
incident tables. Its role namespace, category families, measurement units,
shipping checks, and dedicated eBay seller ownership are separate from
automotive and Fashion. The shared publish worker reuses the B&I projection and
fails closed on approval, quarantine, category, or shipping gaps.

The B&I image-intake branch adds organization-scoped upload job/group/asset
tables, `business-industrial-image-intake.controller.ts`, the sequential
`business-industrial-image-intake` worker, and the frontend
`/business-industrial/image-intake` screen. It feeds verified category metadata
into the existing B&I draft, compliance, and eBay publish path.

## Shared catalog workspace boundary (2026-09-12)

Fashion and Business & Industrial now converge on a shared catalog read/write
surface at their canonical catalog routes. `CatalogWorkspaceService` owns the
common server-side projection query, facets, suggestions, CSV export, audit
logging, and authorization scope; `FashionListingsService` and
`BusinessIndustrialService` remain authorities for vertical validation, review,
quarantine, and single-record edit rules. Existing automotive CatalogManager
and APIs remain intact, so legacy automotive data is not widened into the
non-automotive workspaces. The React `CatalogWorkspace` presents those APIs
with Auto Parts-style toolbar density and publish-job phases. B&I keeps its
desktop filter column and mobile filter drawer; Fashion places its primary and
garment-attribute dropdowns above results and opens the Advanced Filters drawer
at any viewport. B&I wraps the workspace in `VerticalWorkspaceShell` without
changing payload or permission contracts.

## Fashion Quick Capture (2026-10-09)

FashionCapturePage uploads fixed photo slots to organization storage as WebP, creates an intake record, and queues fashion-intake-analysis. FashionIntakeProcessor delegates image identification and persists suggested fields without replacing confirmed operator values. FashionIntakePage is the review and Catalog handoff screen; FashionActivityReportPage exposes filtered item provenance and publication outcomes. FashionPublishModal selects active Fashion stores and their policies after Catalog selection. Fashion warehouse/SKU tables are added by migration 1791000000000-CreateFashionIntake.

## MCP server (2026-12-07)

`backend/src/mcp/` contains:
- `McpController` — `POST /api/mcp`.
- `McpOAuthController` — OAuth, plus the `/.well-known/oauth-*` routes, which `main.ts`
  excludes from the `api` prefix and `docker/nginx.conf` forwards to the backend.
- `McpOAuthService` — clients, codes in Redis, tokens in Postgres.
- `McpToolsService` and `McpInternalApi` — tools that call the regular API in-process as the user.
- `McpServerService` — JSON-RPC.

See [../architecture/MCP_SERVER.md](../architecture/MCP_SERVER.md).

## Product Information Management (2026-12-13)

- Backend: `backend/src/pim/` (`pim-normalize.ts` record normalization, `pim-import.ts` streaming import, `pim-rules.ts` rules, `pim-analysis.ts` analysis and digest, `pim.service.ts`, `pim.controller.ts`), script `backend/src/scripts/pim-import.ts`, migration `1793100000000-CreatePimTables`.
- Frontend: `src/components/pim/`, `src/lib/pimApi.ts`, route in `src/App.tsx`.
- MCP tools `pim_*` in `backend/src/mcp/mcp-tools.service.ts`.
