> ⚠️ MOVED → [/docs/context/SYSTEM_MAP.md](context/SYSTEM_MAP.md) (2026-06-06)

# Codebase Map

> File and module reference for navigating the Omni Core codebase.
> For architecture overview, see `/docs/architecture/overview.md`.
> For API details, see `/docs/architecture/api-map.md`.

---

## Repository Root Structure

```
F:\apps\realtrackapp/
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
├── layout/             # Shell, navigation, layout components
├── ui/                 # Reusable UI components (buttons, inputs, etc.)
├── dashboard/          # Dashboard, KPIs, charts
├── listings/           # Listing editor, revision history
├── catalog/            # Catalog manager, bulk actions, eBay publish
├── catalog-import/     # CSV import, motors filters
├── pipeline/           # Pipeline wizard
├── fitment/            # Fitment manager, VIN listings
├── inventory/          # Inventory manager
├── orders/             # Orders page
├── settings/           # Settings pages (general, eBay, users, permissions)
├── notifications/      # Notifications page
├── audit/              # Audit trail
├── sku/                # SKU detail page
├── preview/            # eBay listing preview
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
| `ebayIntegrationsApi.ts` | eBay integration API |
| `multiStoreApi.ts` | Multi-store API |
| `fitmentApi.ts` | Fitment API |
| `fitmentVinListingsApi.ts` | VIN listings API |
| `ordersApi.ts` | Orders API |
| `inventoryApi.ts` | Inventory API |
| `channelsApi.ts` | Channels API |
| `publishApi.ts` | Publish operations API |
| `pipelineApi.ts` | Pipeline API |
| `rbacApi.ts` | RBAC admin API |
| `clientBrandingApi.ts` | Client branding API |
| `partsSearchApi.ts` | Parts Search portal API (`/api/parts-search`) |

| `searchApi.ts` | Search API |
| `persistence.ts` | Local storage helpers |
| `sanitize.ts` | Sanitization utilities |
| `ebayFileExchangeParser.ts` | eBay file parsing |
| `listingsQueryHooks.ts` | React Query hooks for listings |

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
| **listings** | `listings/` | `listings.controller.ts`, `listings-v2.controller.ts`, `listing-generation.controller.ts`, `listing-record.entity.ts` | Listing CRUD, revisions, AI generation |
| **listing-optimization** | `listing-optimization/` | `listing-optimization.processor.ts` | Listing optimization queue |
| **ingestion** | `ingestion/` | `pipeline.controller.ts`, `pipeline.service.ts`, `processors/pipeline.processor.ts`, `image-enrichment/` | Enrichment pipeline and image enrichment (legacy `/api/ingestion` jobs removed 2026-12-19) |
| **catalog-import** | `catalog-import/` | `catalog-import.controller.ts`, `catalog-product.controller.ts`, `compliance.controller.ts`, `processors/csv-import.processor.ts` | CSV import, compliance |
| **fitment** | `fitment/` | `fitment.controller.ts`, `processors/fitment-import.processor.ts` | Vehicle fitment (YMMT) |
| **channels** | `channels/` | `channels.controller.ts`, `stores.controller.ts`, `ai-enhancement.controller.ts`, `ebay-publish.controller.ts`, `processors/channel-publish.processor.ts` | Marketplace channel abstraction |
| **integrations/ebay** | `integrations/ebay/` | `controllers/integrations-ebay.controller.ts`, `controllers/ebay-multi-store.controller.ts`, `services/ebay-integrations-oauth.service.ts`, `services/ebay-sync.service.ts`, `processors/` | eBay OAuth, multi-store, sync |
| **inventory** | `inventory/` | `inventory.controller.ts`, `processors/inventory-sync.processor.ts` | Inventory ledger, allocations |
| **orders** | `orders/` | `orders.controller.ts`, `order-import-ebay.service.ts`, `processors/order-import.processor.ts` | Order management |
| **dashboard** | `dashboard/` | `dashboard.controller.ts`, `processors/aggregation.processor.ts` | KPIs, audit logs |
| **fashion-insights** | `fashion-insights/` | `fashion-insights.controller.ts`, `fashion-insights-sync.service.ts` | Fashion sales dashboard: 3Dsellers baseline + live eBay sync (2026-12-06) |
| **settings** | `settings/` | `settings.controller.ts` | Tenant settings, pricing rules |
| **client-settings** | `client-settings/` | `client-settings.controller.ts` | White-label branding |
| **notifications** | `notifications/` | `notifications.controller.ts`, `notifications.gateway.ts` | WebSocket notifications |
| **storage** | `storage/` | `storage.controller.ts`, `processors/thumbnail.processor.ts`, `processors/cleanup.processor.ts` | S3 assets, thumbnails |
| **health** | `health/` | `health.controller.ts` | Health checks (@Public) |
| **pricing-intelligence** | `pricing-intelligence/` | `pricing-intelligence.controller.ts` | Pricing rules |
| **common/openai** | `common/openai/` | `openai.service.ts`, `pipelines/` | OpenAI client and AI pipelines |
| **common/scheduler** | `common/scheduler/` | `scheduler.service.ts` | Cron jobs feeding queues |
| **common/feature-flags** | `common/feature-flags/` | `feature-flag.controller.ts`, `feature-flag.entity.ts` | Feature flags (`/api/feature-flags`) |

> Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)): backend modules `motors-intelligence/`, `automation/`, `templates/`, the legacy ingestion controller/service/processor and `ingestion/ai/`, `ExportRuleController`, `EbayTradingPublishService`, `OpenAiQueueService`; frontend folders `ingestion/`, `motors/`, `templates/`, `automation/`, `pricing/` and `motorsApi.ts`, `templateApi.ts`, `pricingApi.ts`. `EbayCategoryMapping` moved to `channels/ebay/entities/`.

### Migrations (`migrations/`)

| Migration | Purpose |
|-----------|---------|
| `1708999999990-ListingRecordsBase.ts` | Base listing tables |
| `1708999999999-InitialSchema.ts` | Initial schema |
| `1709078400000-Phase1SafeFoundations.ts` | Foundational tables |
| `1709164800000-Phase2AutomationAndTemplates.ts` | Automation + templates |
| `1709251200000-Phase3PriceTypesMigration.ts` | Price column type fixes |
| `1709337600000-Phase3ComplianceSatellite.ts` | Compliance tables |
| `1709424000000-Phase3Partitioning.ts` | Partitioning |
| `1709510400000-Phase3DeprecateChannelListings.ts` | Channel listing deprecation |
| `1709596800000-Phase3MultiTenant.ts` | Multi-tenant columns |
| `1709683200000-Phase4MultiStoreFoundation.ts` | Multi-store base |
| `1709769600000-MotorsIntelligenceSystem.ts` | Motors AI pipeline tables |
| `1772145877171-Migration.ts` | Generated migration |
| `1772600000000-CatalogImportSystem.ts` | Catalog import tables |
| `1774000000000-Phase1UpgradeSchema.ts` | Upgrade schema |
| `1774100000000-Phase2VinCache.ts` | VIN cache |
| `1774300000000-ListingRecordsSearchVectorTrigger.ts` | Full-text search |
| `1775200000000-EbayMultiAccountIntegration.ts` | eBay multi-account |
| `1775300000000-EbayMultiStoreExtensions.ts` | eBay multi-store |
| `1775300000000-ListingOptimizationPipeline.ts` | Optimization pipeline |
| `1775400000000-RbacFoundation.ts` | RBAC tables |
| `1775400000001-ClientSettings.ts` | Client settings |

### Scripts (`scripts/`)

| Script | Purpose |
|--------|---------|
| `seed-rbac.ts` | Seed RBAC roles/permissions |
| `seed-demo-ebay.ts` | Seed demo eBay data |

---

## Docker Configuration

### `docker-compose.yml`

| Service | Image | Ports | Purpose |
|---------|-------|-------|---------|
| postgres | postgres:16-alpine | 5432 | PostgreSQL database |
| redis | redis:7-alpine | 6379 | Redis cache + BullMQ |
| backend | (Dockerfile) | 4191 | NestJS API |
| frontend | (Dockerfile) | 8050 | Nginx + built React |

### `docker/` Directory

```
docker/
├── nginx/
│   └── nginx.conf          # Nginx configuration
└── postgres/
    └── init/
        └── 01-restore-listingpro.sh  # Seed dump restore script
```

### Dockerfiles

| File | Purpose |
|------|---------|
| `Dockerfile` | Frontend: Node build + Nginx serve |
| `backend/Dockerfile` | Backend: Node production image |

---

## Scripts Directory (`scripts/`)

| Script | Purpose |
|--------|---------|
| `import-ebay-inventory.mjs` | eBay inventory import utility |
| `run-migrations.ps1` | PowerShell migration helper |
| `price-enrich-catalog.mjs` | Pricing stage: eBay Browse comparables → the 13 pricing columns + validation report; `--refilter` re-derives stored results under the comparable-relevance rules offline ([methodology](operations/CATALOG_PIPELINE.md#pricing-enrichment)) |
| `price-enrich-catalog.test.mjs` | `node --test` coverage for the pricing helpers |
| `price-web-research.mjs` | Web-search pricing (GPT-5.6 Luna via OpenRouter) for rows Browse could not price; re-verifies every cited page ([method](operations/CATALOG_PIPELINE.md#web-search-pricing-gpt-56-luna)) |
| `price-web-research.test.mjs` | `node --test` coverage for URL safety, page verification, structured-price correction, and the decision matrix |
| `seo-content.mjs` | Deterministic vehicle-aware SEO title (house style, <= 80 chars) + structured HTML description composer ([rules](operations/CATALOG_PIPELINE.md#vehicle-aware-seo-titles-and-descriptions)) |
| `seo-content-apply.mjs` | Dry-run-by-default CLI that writes the composer output into the pipeline CSVs (backup first, no DB writes) |
| `seo-content.test.mjs` | `node --test` coverage for the composer, incl. the Febest/BMW example |
| `fitment-compat.mjs` | Fitment from eBay `check_compatibility`: candidates from listing text, year sampling, verification, same-product (brand + MPN) guard |
| `fitment-from-ebay-compat.mjs` | eBay client + per-row orchestration for the above (capped, resumable, stops on 429); run off-host |
| `fitment-compat-apply.mjs` | Writes confirmed fitment into the source CSV (dry-run default, backup, round-trip guard) |
| `fitment-compat-eval.mjs` | Scores the finder against already-validated fitment |
| `persist-fitment-sql.mjs` | DB write of fitment + title/description via `psql` over ssh (no Node on the host); dry-run default, backup, `--restore` |
| `mvl-pull.sh`, `sql/mvl-us-variants.sql` | Read-only export of the eBay US vehicle list through `psql` in the Postgres container |
| `csv-safe.mjs` | Shared byte-exact CSV read/write guard used by the appliers |
| `persist-seo-content.mjs` | Narrow, transactional DB write of SEO title/description for validated-fitment SKUs (dry-run default, backup, `--restore`) |
| `persist-seo-content.test.mjs` | `node --test` coverage for its validation logic |
| `pricing-retry-local.sh` | Finishes the eBay pricing retry from another machine and only copies results to the host (replaces the deprecated server watcher) |
| `ebay-quota-probe.mjs` | Exit 0/1/2 probe: is the eBay Browse quota answering for this app token |
| `pricing-retry-watcher.sh` | Host-side watcher: polls the Browse quota, then runs `--retry-failed` + regenerates the exports |
| `create-partsbazar360-csv.mjs` | Builds the PartsBazar360 audit + postable exports; enforces the pricing publish gate |
| (other utility scripts) |

---

## Configuration Files

| File | Purpose |
|------|---------|
| `.env.example` | Environment variable template |
| `vite.config.ts` | Vite dev server, proxy config |
| `tailwind.config.js` | Tailwind CSS configuration |
| `postcss.config.js` | PostCSS configuration |
| `tsconfig.json` | TypeScript config (frontend) |
| `tsconfig.app.json` | TypeScript app config |
| `tsconfig.node.json` | TypeScript node config |
| `backend/tsconfig.json` | Backend TypeScript config |
| `nginx.conf` | Nginx reverse proxy config |
| `ecosystem.config.cjs` | PM2 process manager config |
| `deploy.sh` | Deployment automation script |

---

## Key Entity Files by Domain

### Auth/RBAC
- `backend/src/auth/entities/user.entity.ts`
- `backend/src/auth/entities/organization.entity.ts`
- `backend/src/auth/entities/organization-member.entity.ts`
- `backend/src/rbac/entities/role.entity.ts`
- `backend/src/rbac/entities/permission.entity.ts`

### Listings
- `backend/src/listings/entities/listing-record.entity.ts`
- `backend/src/listings/entities/listing-revision.entity.ts`
- `backend/src/listings/entities/listing-compliance.entity.ts`

### Catalog
- `backend/src/catalog-import/entities/catalog-product.entity.ts`
- `backend/src/catalog-import/entities/catalog-import.entity.ts`

### eBay Integration
- `backend/src/integrations/ebay/entities/connected-ebay-account.entity.ts`
- `backend/src/integrations/ebay/entities/ebay-oauth-token.entity.ts`
- `backend/src/integrations/ebay/entities/internal-store.entity.ts`

### Orders/Inventory
- `backend/src/orders/entities/order.entity.ts`
- `backend/src/orders/entities/order-item.entity.ts`
- `backend/src/inventory/entities/inventory-ledger.entity.ts`

### Motors
- Motors Intelligence entities were removed 2026-12-19. `backend/src/channels/ebay/entities/ebay-category-mapping.entity.ts` (`ebay_category_mappings`) is the surviving table from that schema.

---

### Parts Search portal (2026-10-26)
- Backend: `backend/src/parts-search/` (start at `parts-search.service.ts`; HTTP in `parts-search.client.ts`)
- Frontend: `src/components/parts-search/`, `src/lib/partsSearchApi.ts`; routes in `src/App.tsx` under `/parts-search`
- Upstream: PartsBazar360 `apps/api/src/modules/search/internal/` (keyed internal search) and `v1/` (public)

### Warehouse stock (2026-10-05)
- Backend: `backend/src/stock/` (start at `stock-ledger.service.ts`)
- Frontend: `src/components/stock/StockWorkspace.tsx`, `src/lib/stockApi.ts`
- Design: `docs/architecture/WAREHOUSE_INVENTORY.md`
- Item locations (2026-12-19): `backend/src/stock/item-locations.service.ts`, `src/components/stock/StockItemLocationsTab.tsx`, `src/lib/locationImport.ts` (CSV/JSON parsing in the browser)
- Warehouse sheets (2026-12-26): `backend/src/stock/warehouse-sheet.util.ts` (SKU and box rules, state from orders), `importSheet` in `item-locations.service.ts`, `src/lib/warehouseSheet.ts`, `src/components/stock/WarehouseSheetDrawer.tsx`

### Fashion batch publish (2026-11-09)

- `backend/src/fashion-batch-publish/`: Publish-next-N pipeline (module, service, processor, image pipeline, vision check, rules, entities)
- `backend/src/migrations/1791700000000-CreateFashionBatchPublish.ts`
- `src/components/fashion/batch/`: batch modal, batches page, compliance review page, audit drawer

### Fashion Publish Studio (2026-11-29)

- `backend/src/common/anthropic/`: `AnthropicService` (official SDK; model pinned to `claude-haiku-5-5`, effort `medium`)
- `backend/src/fashion-batch-publish/fashion-enrichment.service.ts`: Claude check + enrichment, JSON schema, patch rules
- `backend/src/fashion-batch-publish/fashion-studio.rules.ts`: photo decisions, gate, issue grouping, SKU parsing
- `backend/src/fashion-batch-publish/fashion-live-update.{service,rules}.ts`: create or update (is the SKU live on eBay, what an update sends), 2026-12-03
- `backend/src/fashion-batch-publish/fashion-publish-studio.{controller,service,dto}.ts`: `/api/fashion/publish-studio`
- `backend/src/migrations/1792200000000-FashionPublishStudio.ts`, `1792300000000-FashionStudioMultiStore.ts` (multi-store targets, 2026-11-30)
- `src/components/fashion/studio/StudioTargetPicker.tsx`: store × marketplace targets with policies
- `src/components/fashion/studio/`: Studio page, run report page, API client
- Spec: `docs/architecture/FASHION_BATCH_PUBLISH.md`

## Navigation Tips

1. **Finding a feature**: Check `src/App.tsx` (frontend routes) or `backend/src/app.module.ts` (backend modules)
2. **API endpoint**: Look in `backend/src/*/controllers/` or check `/docs/architecture/api-map.md`
3. **Database table**: Find the entity in `backend/src/*/entities/` or check `/docs/architecture/database.md`
4. **Permission**: Check `backend/src/rbac/permission-registry.ts`
5. **Queue processor**: Look in `backend/src/*/processors/`

---

*Last updated: 2026-05-29*

### Store lists (2026-12-21)
- Backend: `backend/src/store-lists/`, team stores in `backend/src/teams/`
- Frontend: `src/components/store-lists/` (StoreListsPage, AddToStoreListDrawer, storeListApi)
- Product rules: `docs/product/store-lists.md`
- Store workspace: `StoreFilters`, `LiveListings`, `LivePanels`, `PhotoTemplates` in the same folder; rules in `docs/product/store-workspace.md`
- Automatic buyer messages: `StoreAutoMessages`, `autoMessagesApi`; backend `store-auto-messages.*`, `store-parcels.service.ts`, `auto-message.util.ts` in `backend/src/store-lists`
- Inbox for every Fashion store and reply drafts: `StoreInboxPage`, `QuestionPanel`, `inboxApi`; backend `store-inbox.*`, `reply-draft.util.ts` in `backend/src/store-lists`
- Orders on the warehouse sheets, tracking to eBay: `StoreWarehouseOrdersPage`, `warehouseOrdersApi`; backend `warehouse-orders.*`, `google-sheets.client.ts` in `backend/src/store-lists`
- Every vertical (2026-12-25): `StoreWorkspacePage`, `StoreHealth`, `StoreMessages`, `StoreOffers`, `StoreFeedback`, `StorePromotions`, `StoreMoney`, `DeskUi`, `storeDeskApi`, `storeWorkspace` in the same folder; backend `store-workspace.controller.ts`, `store-vertical.scope.ts`, `store-buyers.service.ts`, `store-marketing.service.ts`, `store-health.service.ts` in `backend/src/store-lists/`

### Virtual stores (2026-12-15)

> **Removed 2026-12-21** with store lists release 6. See `backend/src/store-lists/`.
- Backend: `backend/src/virtual-stores/` (rules, service, upkeep, publish guard, migration `1793700000000-CreateVirtualStores`)
- Frontend: `src/components/virtual-stores/` (MyStorePage, AddToStoreDrawer, virtualStoreApi)
- Product rules: `docs/product/virtual-stores.md`
