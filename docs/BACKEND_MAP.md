> ⚠️ MOVED → [/docs/backend/MODULE_MAP.md](backend/MODULE_MAP.md) (2026-06-06)

# Backend Map

> Complete reference for the NestJS backend structure.
> For API endpoints, see `/docs/API_MAP.md`.
> For database entities, see `/docs/DATABASE_MAP.md`.

---

## Technology Stack

| Technology | Version | Purpose |
|------------|---------|---------|
| NestJS | 11.0.1 | Framework |
| TypeScript | 5.7.3 | Language |
| TypeORM | 0.3.28 | ORM |
| PostgreSQL | 16 | Database |
| Redis | 7 | Cache + BullMQ |
| BullMQ | 5.70.1 | Job queues |
| Passport | 0.7.0 | Authentication |
| JWT | 11.0.2 | Token signing |
| Socket.IO | 4.8.3 | WebSocket |
| OpenAI | 6.25.0 | AI integration |
| AWS SDK | 3.998.0 | S3 storage |

---

## Application Structure

```
backend/src/
├── main.ts                    # Bootstrap, Swagger, CORS
├── app.module.ts              # Root module, global guards
├── app.controller.ts          # Root controller
├── app.service.ts             # Root service
├── data-source.ts             # TypeORM CLI config
├── auth/                      # Authentication
├── rbac/                      # Authorization
├── listings/                  # Listings
├── listing-optimization/      # Listing optimization
├── ingestion/                 # Enrichment pipeline (/api/pipeline) + image enrichment
├── catalog-import/            # Catalog import
├── fitment/                   # Vehicle fitment
├── channels/                  # Marketplace channels
├── integrations/ebay/         # eBay integration
├── inventory/                 # Inventory management
├── orders/                    # Order management
├── dashboard/                 # Dashboard + audit
├── settings/                  # Tenant settings
├── client-settings/           # White-label settings
├── notifications/             # Notifications + WebSocket
├── storage/                   # S3 asset management
├── health/                    # Health checks
├── pricing-intelligence/      # Pricing rules
├── common/                    # Shared modules
│   ├── openai/                # OpenAI client
│   ├── scheduler/               # Cron jobs
│   └── feature-flags/         # Feature flags
├── migrations/                # TypeORM migrations
└── scripts/                   # Seed scripts
```

---

## Core Application Files

### `main.ts`

Application bootstrap:

```typescript
- NestFactory.create(AppModule, { rawBody: true })
- Compression middleware (gzip level 6)
- CORS configuration
- Global prefix: '/api'
- ValidationPipe (whitelist, forbidNonWhitelisted, transform)
- Swagger UI at /api/docs (non-production)
- Listen on PORT (default 4191)
```

### `app.module.ts`

Root module configuration:

```typescript
imports:
  - ConfigModule (global, env vars)
  - EventEmitterModule
  - ScheduleModule
  - ThrottlerModule (10/s, 100/min, 1000/hr)
  - TypeOrmModule (PostgreSQL connection)
  - BullModule (Redis connection)
  - All feature modules (23 total)

providers (global guards):
  - ThrottlerGuard (rate limiting)
  - JwtAuthGuard (authentication)
  - PermissionsGuard (authorization)
```

### `data-source.ts`

TypeORM CLI configuration for migrations:

```typescript
- Same DB config as app.module.ts
- autoLoadEntities: true
- migrations: [__dirname + '/migrations/*{.ts,.js}']
```

---

## Module Reference

### Auth Module (`auth/`)

**Purpose**: JWT authentication, user management

| File | Purpose |
|------|---------|
| `auth.module.ts` | Module definition |
| `auth.controller.ts` | Login, register, me, logout endpoints |
| `auth.service.ts` | Authentication logic, JWT signing |
| `jwt.strategy.ts` | Passport JWT strategy |
| `user-organization.service.ts` | User-org relationship management |
| `auth-audit.service.ts` | Authentication audit logging |
| `entities/user.entity.ts` | User entity |
| `entities/organization.entity.ts` | Organization entity |
| `entities/organization-member.entity.ts` | Membership entity |
| `guards/jwt-auth.guard.ts` | JWT authentication guard |
| `decorators/public.decorator.ts` | @Public() decorator |
| `decorators/current-user.decorator.ts` | @CurrentUser() decorator |
| `dto/login.dto.ts` | Login request DTO |
| `dto/register.dto.ts` | Register request DTO |

**Endpoints**: See `/docs/API_MAP.md` → Auth

---

### RBAC Module (`rbac/`)

**Purpose**: Role-based access control

| File | Purpose |
|------|---------|
| `rbac.module.ts` | Module definition |
| `rbac.service.ts` | Role/permission business logic |
| `rbac-admin.controller.ts` | User/role management endpoints |
| `rbac-seed.service.ts` | Seed roles/permissions from registry |
| `permission-registry.ts` | **Source of truth** for permissions |
| `entities/role.entity.ts` | Role entity |
| `entities/permission.entity.ts` | Permission entity |
| `entities/role-permission.entity.ts` | Role-Permission join |
| `entities/user-role-assignment.entity.ts` | User-Role join |
| `guards/permissions.guard.ts` | Permission checking guard |
| `decorators/require-permissions.decorator.ts` | @RequirePermissions() decorator |

**Permission Registry**: `backend/src/rbac/permission-registry.ts`
- 8 system roles
- ~90 permissions
- Default role assignments

**Endpoints**: See `/docs/API_MAP.md` → RBAC

---

### Listings Module (`listings/`)

**Purpose**: Listing CRUD, revisions, generation

| File | Purpose |
|------|---------|
| `listings.module.ts` | Module definition |
| `listings.controller.ts` | Main listing endpoints |
| `listings-v2.controller.ts` | Cached listing endpoints |
| `listing-generation.controller.ts` | AI generation endpoints |
| `listings.service.ts` | Business logic |
| `search.service.ts` | Search functionality |
| `export-rule.service.ts` | Export rule logic (its controller, at `/api/api/export-rules`, was removed 2026-12-19) |
| `listing-generation.service.ts` | AI generation logic |
| `entities/listing-record.entity.ts` | Main listing entity (76+ columns) |
| `entities/listing-revision.entity.ts` | Revision history |
| `entities/listing-compliance.entity.ts` | Compliance status |
| `entities/ebay-offer.entity.ts` | eBay offer data |
| `entities/ebay-category.entity.ts` | eBay category |
| `entities/master-product.entity.ts` | Master product |
| `entities/competitor-price.entity.ts` | Competitor pricing |
| `entities/cross-reference.entity.ts` | Cross-references |
| `entities/market-snapshot.entity.ts` | Market data |
| `entities/export-rule.entity.ts` | Export rules |
| `dto/*.dto.ts` | Request/response DTOs |

**Endpoints**: See `/docs/API_MAP.md` → Listings

---

### Listing Optimization Module (`listing-optimization/`)

**Purpose**: Listing optimization pipeline

| File | Purpose |
|------|---------|
| `listing-optimization.module.ts` | Module definition |
| `listing-optimization.processor.ts` | BullMQ processor |

---

### Ingestion Module (`ingestion/`)

**Purpose**: Enrichment pipeline (`/api/pipeline`) and image enrichment

| File | Purpose |
|------|---------|
| `ingestion.module.ts` | Module definition |
| `pipeline.controller.ts` | Pipeline control endpoints |
| `pipeline.service.ts` | Pipeline orchestration |
| `enterprise-listing-intelligence.service.ts` | AI analysis |
| `processors/pipeline.processor.ts` | Pipeline job processor |
| `image-enrichment/image-enrichment.controller.ts` | Image AI endpoints |
| `image-enrichment/image-enrichment.service.ts` | Image AI logic |
| `entities/pipeline-job.entity.ts` | Pipeline job |

The legacy ingestion half (`ingestion.controller.ts`, `ingestion.service.ts`, `processors/ingestion.processor.ts`, `review/`, `ai/`, `IngestionJob`, `AiResult`, queue `ingestion`) — Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)).

**Endpoints**: See `/docs/API_MAP.md` → Ingestion & Pipeline

---

### Catalog Import Module (`catalog-import/`)

**Purpose**: CSV import, compliance

| File | Purpose |
|------|---------|
| `catalog-import.module.ts` | Module definition |
| `catalog-import.controller.ts` | Import endpoints |
| `catalog-product.controller.ts` | Product endpoints |
| `controllers/compliance.controller.ts` | Compliance endpoints |
| `catalog-import.service.ts` | Import logic |
| `catalog-product.service.ts` | Product logic |
| `compliance.service.ts` | Compliance checking |
| `processors/csv-import.processor.ts` | CSV processing (BullMQ) |
| `entities/catalog-import.entity.ts` | Import job |
| `entities/catalog-import-row.entity.ts` | Import row |
| `entities/catalog-product.entity.ts` | Product |
| `entities/compliance-audit-log.entity.ts` | Compliance audit |
| `dto/*.dto.ts` | Request/response DTOs |

**Endpoints**: See `/docs/API_MAP.md` → Catalog Import

---

### Fitment Module (`fitment/`)

**Purpose**: Vehicle fitment (YMMT)

| File | Purpose |
|------|---------|
| `fitment.module.ts` | Module definition |
| `fitment.controller.ts` | Fitment endpoints |
| `fitment.service.ts` | Fitment logic |
| `processors/fitment-import.processor.ts` | Import processor |
| `entities/fitment-engine.entity.ts` | Engine data |
| `entities/fitment-make.entity.ts` | Vehicle make |
| `entities/fitment-model.entity.ts` | Vehicle model |
| `entities/fitment-submodel.entity.ts` | Submodel |
| `entities/fitment-year.entity.ts` | Model year |
| `entities/part-fitment.entity.ts` | Part compatibility |
| `entities/vin-cache.entity.ts` | VIN lookup cache |

**Endpoints**: See `/docs/API_MAP.md` → Fitment

---

### Motors Intelligence Module (`motors-intelligence/`)

Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)). `entities/ebay-category-mapping.entity.ts` (`ebay_category_mappings`, still used by publishing) moved to `channels/ebay/entities/`.

---

### Channels Module (`channels/`)

**Purpose**: Marketplace channel abstraction

| File | Purpose |
|------|---------|
| `channels.module.ts` | Module definition |
| `channels.controller.ts` | Channel endpoints |
| `stores.controller.ts` | Store endpoints |
| `ai-enhancement.controller.ts` | AI enhancement endpoints |
| `ebay-publish.controller.ts` | eBay publish endpoints |
| `channels.service.ts` | Channel logic |
| `stores.service.ts` | Store logic |
| `ai-enhancement.service.ts` | AI enhancement logic |
| `ebay-publish.service.ts` | eBay publish logic |
| `ebay/au-fitment-translator.ts` | US fitment rows → eBay AU Make/Model/Year/Variant rows (engine size + fuel), used by `ebay-publish.service.ts` for EBAY_AU (2026-12-20) |
| `processors/channel-publish.processor.ts` | Publish processor |
| `entities/channel-connection.entity.ts` | Channel connection |
| `entities/channel-listing.entity.ts` | Channel listing |
| `entities/channel-webhook-log.entity.ts` | Webhook logs |
| `entities/listing-channel-instance.entity.ts` | Listing-channel join |
| `entities/store.entity.ts` | Store entity |
| `entities/ai-enhancement.entity.ts` | AI enhancement |
| `entities/demo-simulation-log.entity.ts` | Demo logs |
| `ebay/entities/ebay-category-mapping.entity.ts` | eBay category mappings (moved from motors-intelligence 2026-12-19) |

**Endpoints**: See `/docs/API_MAP.md` → Channels

---

### eBay Integration Module (`integrations/ebay/`)

- `account-deletion/` (2026-12-06): `EbayAccountDeletionModule` — `GET`/`POST /api/ebay/account-deletion` (challenge + signed Marketplace Account Deletion notifications), `EbayNotificationPublicKeyService` (getPublicKey cache), entity `ebay_account_deletion_requests`. See `docs/operations/EBAY_ACCOUNT_DELETION.md`.

**Purpose**: eBay OAuth, multi-store, sync

| File | Purpose |
|------|---------|
| `ebay-integrations.module.ts` | Module definition |
| `controllers/integrations-ebay.controller.ts` | Main endpoints |
| `controllers/ebay-multi-store.controller.ts` | Multi-store endpoints |
| `services/ebay-integrations-oauth.service.ts` | OAuth flow |
| `services/ebay-sync.service.ts` | Data sync |
| `services/ebay-policy-sync.service.ts` | Policy sync |
| `services/ebay-listing.service.ts` | Listing operations |
| `services/ebay-inventory.service.ts` | Inventory sync |
| `services/ebay-order.service.ts` | Order import |
| `processors/ebay-listing-publish.processor.ts` | Listing publish |
| `processors/ebay-inventory-sync.processor.ts` | Inventory sync |
| `processors/ebay-order-sync.processor.ts` | Order sync |
| `entities/connected-ebay-account.entity.ts` | Connected account |
| `entities/ebay-account-marketplace.entity.ts` | Marketplace settings |
| `entities/ebay-oauth-token.entity.ts` | OAuth tokens |
| `entities/ebay-business-policy.entity.ts` | Business policies |
| `entities/ebay-listing-job.entity.ts` | Listing jobs |
| `entities/ebay-listing-job-target.entity.ts` | Job targets |
| `entities/ebay-listing-channel.entity.ts` | Listing channels |
| `entities/ebay-listing-sync-log.entity.ts` | Sync logs |
| `entities/ebay-api-audit-log.entity.ts` | API audit |
| `entities/ebay-api-error.entity.ts` | API errors |
| `entities/internal-store.entity.ts` | Internal store |
| `entities/inventory-movement.entity.ts` | Inventory movements |
| `entities/listing-action-log.entity.ts` | Action logs |
| `entities/listing-store-override.entity.ts` | Store overrides |

**Endpoints**: See `/docs/API_MAP.md` → eBay Integration

---

### Inventory Module (`inventory/`)

**Purpose**: Inventory tracking, allocations

| File | Purpose |
|------|---------|
| `inventory.module.ts` | Module definition |
| `inventory.controller.ts` | Endpoints |
| `inventory.service.ts` | Business logic |
| `processors/inventory-sync.processor.ts` | Sync processor |
| `entities/inventory-event.entity.ts` | Inventory events |
| `entities/inventory-ledger.entity.ts` | Inventory ledger |
| `entities/store-inventory-allocation.entity.ts` | Allocations |

**Endpoints**: See `/docs/API_MAP.md` → Inventory

---

### Fashion Insights Module (`fashion-insights/`) — 2026-12-06

Fashion sales dashboard data: 3Dsellers baseline import (`fashion-insights-import.service.ts`, streamed CSV via `csv-stream.util.ts`), live sync (`fashion-insights-sync.service.ts`: Omni orders + eBay GetSellerEvents/GetSellerList, cron `fashion-insights-sync` hourly at :20 and `fashion-insights-full-sync` Mon 04:40), aggregations (`fashion-insights.service.ts`), batched upserts (`fashion-insights.store.ts`), pure mapping (`fashion-insights.mapper.ts`). Uses `EbayTradingApiService.getSellerLogin / getSellerEventsXml / getSellerListDetailXml`. See [product/fashion-sales-insights.md](product/fashion-sales-insights.md).

### Orders Module (`orders/`)

**Purpose**: Order management, eBay import

| File | Purpose |
|------|---------|
| `orders.module.ts` | Module definition |
| `orders.controller.ts` | Endpoints |
| `orders.service.ts` | Business logic |
| `order-import-ebay.service.ts` | eBay order import |
| `processors/order-import.processor.ts` | Import processor |
| `cross-store-sale-sync.service.ts` | A sale on one eBay store ends / lowers the same SKU on every other store (listens to `order.new`) |
| `cross-store-sale-sync.util.ts` | Pure rules: quantity plan, SKU guard, same-item title check |
| `cross-store-sale-sync.controller.ts` | `/api/inventory-sync/ebay/sales` (list, re-run, dry run) |
| `processors/cross-store-sale-sync.processor.ts` | Queue `ebay-cross-store-sale-sync` worker (concurrency 1) |
| `entities/order.entity.ts` | Order |
| `entities/order-item.entity.ts` | Order line items |

**Endpoints**: See `/docs/API_MAP.md` → Orders

---

### Dashboard Module (`dashboard/`)

**Purpose**: KPIs, audit logs

| File | Purpose |
|------|---------|
| `dashboard.module.ts` | Module definition |
| `dashboard.controller.ts` | Endpoints (includes audit-logs) |
| `dashboard.service.ts` | Business logic |
| `processors/aggregation.processor.ts` | KPI aggregation |
| `entities/audit-log.entity.ts` | Audit trail |
| `entities/dashboard-cache.entity.ts` | Cached KPIs |
| `entities/sales-record.entity.ts` | Sales data |

**Endpoints**: See `/docs/API_MAP.md` → Dashboard

---

### Settings Module (`settings/`)

**Purpose**: Tenant settings, pricing rules

| File | Purpose |
|------|---------|
| `settings.module.ts` | Module definition |
| `settings.controller.ts` | Endpoints |
| `settings.service.ts` | Business logic |
| `entities/tenant-setting.entity.ts` | Settings |
| `entities/pricing-rule.entity.ts` | Pricing rules |
| `entities/shipping-profile.entity.ts` | Shipping profiles |

**Endpoints**: See `/docs/API_MAP.md` → Settings

---

### Parts Search Module (`parts-search/`)

Read-only proxy over PartsBazar360 universal search for the `/parts-search` portal (2026-10-26).

| File | Purpose |
|------|---------|
| `parts-search.controller.ts` | `/api/parts-search/{query,suggest,parts/:id,status}`; class-level `@RequirePermissions('dashboard.view')`; per-route `@Throttle` |
| `parts-search.service.ts` | Chooses internal vs public upstream, falls back to public on internal 401/403/404/503 (and says why in `meta.internalUnavailableReason`), maps outages to 503, Redis cache via `APP_REDIS`, one structured log line per query |
| `parts-search.client.ts` | `fetch` client, `PARTSBAZAR360_SEARCH_API_KEY` as bearer for internal calls, timeouts, retry on 502/503/504 |
| `dto/parts-search-query.dto.ts` | Allow-listed, bounded params mirroring PartsBazar360's `SearchQueryDto`; `toUpstreamParams` sends lists as repeated params |

Since 2026-10-27 also:

| File | Purpose |
|------|---------|
| `parts-search-options.service.ts` | `/options` proxy to PartsBazar360 internal options search; Omni Core automotive stock merge (`inventory_items` ⋈ `catalog_products` ⋈ `stock_levels`/`warehouses`, matched by normalized MPN/OEM, user's organizations only); visibility after merge; `parts_search_events` logging; demand report; vehicle proxy (Redis 1 h); NHTSA VIN decode (Redis 30 d) |
| `dto/parts-search-options.dto.ts` | Options/select/request/status/demand DTOs; `toOptionsParams` (always fetches unavailable parts so the merge can decide) |
| `entities/parts-search-event.entity.ts` | `parts_search_events` (query / select / request) |
| `parts-search-images.service.ts` | High-quality image list/download/zip. `resolve()` classifies stored URLs (our bucket → `StorageService.getObjectStream`, original before variants; eBay → 1600 px with fallback; other http(s) hosts). Remote fetches: public addresses only (DNS checked, every redirect re-checked, ports 80/443), `image/*` only, ≤ 25 MB, 15 s timeout. Zip via `archiver` (store, ≤ 30 images). Module now imports `StorageModule`. |

Migration `1791600000000-CreatePartsSearchEvents`. Module imports `TypeOrmModule.forFeature([PartsSearchEvent])` and `AuthModule` (for `UserOrganizationService`).

### Client Settings Module (`client-settings/`)

**Purpose**: White-label branding (super_admin only)

| File | Purpose |
|------|---------|
| `client-settings.module.ts` | Module definition |
| `client-settings.controller.ts` | Endpoints |
| `client-settings.service.ts` | Business logic |
| `entities/client-settings.entity.ts` | Settings entity |

**Endpoints**: See `/docs/API_MAP.md` → Client Settings

---

### Common Modules (`common/`)

#### OpenAI (`common/openai/`)

| File | Purpose |
|------|---------|
| `openai.module.ts` | Module definition |
| `openai.service.ts` | OpenAI client |
| `pipelines/` | AI pipelines (`OpenAiQueueService`, its `openai` queue and `CrossReferencePipeline` were removed 2026-12-19) |

#### Scheduler (`common/scheduler/`)

| File | Purpose |
|------|---------|
| `scheduler.module.ts` | Module definition |
| `scheduler.service.ts` | Cron jobs feeding queues |

#### Feature Flags (`common/feature-flags/`)

| File | Purpose |
|------|---------|
| `feature-flag.module.ts` | Module definition |
| `feature-flag.controller.ts` | Endpoints (`/api/feature-flags`) |
| `feature-flag.service.ts` | Business logic |
| `entities/feature-flag.entity.ts` | Feature flag |

---

## BullMQ Queues

| Queue | Module | Purpose |
|-------|--------|---------|
| `pipeline` | ingestion | AI processing pipeline |
| `catalog-import` | catalog-import | CSV import processing |
| `fitment` | fitment | Fitment data import |
| `inventory` | inventory | Inventory sync |
| `orders` | orders | Order import/processing |
| `channels` | channels | Channel publish |
| `ebay-listing-publish` | integrations/ebay | eBay listing publish |
| `ebay-inventory-sync` | integrations/ebay | eBay inventory sync |
| `ebay-order-sync` | integrations/ebay | eBay order import |
| `storage-thumbnails` | storage | Thumbnail generation |
| `storage-cleanup` | storage | Asset cleanup |
| `dashboard` | dashboard | KPI aggregation |
| `listing-optimization` | listing-optimization | Listing optimization |

Queues `ingestion`, `openai`, `motors-pipeline`, `ebay-listing-validation` and `ebay-listing-revision` were removed 2026-12-19 (unused; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)).

---

## Stock module (2026-10-05)

`backend/src/stock/` provides warehouse inventory, procurement and channel quantity sync. See [backend/MODULE_MAP.md](backend/MODULE_MAP.md#stock-module-2026-10-05) and [architecture/WAREHOUSE_INVENTORY.md](architecture/WAREHOUSE_INVENTORY.md). The `inventory/` module is still the Auto Parts enrichment workbench. Its ledger endpoints (`/api/inventory/:id/adjust|reserve|release|allocations`) are legacy as of 2026-10-05.

## Fashion batch publish module (2026-11-09)

`backend/src/fashion-batch-publish/`: `FashionBatchPublishModule` (registered in `app.module.ts`).
Controller `/fashion/batch-publish`; `FashionBatchPublishService` (picking, state machine, review
actions, CSV); BullMQ processor on queue `fashion-batch-publish`; `FashionImagePipelineService`
(sharp variants to S3); `FashionVisionCheckService` (OpenRouter vision); pure rules in
`fashion-compliance.rules.ts`. Reuses `EbayMultiStoreListingService.createPublishJob`,
`FashionListingsService.review`, and `EbayMediaApiService` (via the resolver hook in
`catalog-publish-resolver.service.ts`). See [FASHION_BATCH_PUBLISH.md](architecture/FASHION_BATCH_PUBLISH.md).

## Fashion Publish Studio (2026-11-29)

Part of `FashionBatchPublishModule`, which now imports `AnthropicModule`
(`backend/src/common/anthropic/`). Controller `/fashion/publish-studio`
(`FashionPublishStudioController`). `FashionPublishStudioService` handles resolve, search, starting
runs, the report, fixes and re-checks. AI fixer (2026-12-01): `FashionAiFixService` (second Claude call that answers each open issue; category look-up via Taxonomy suggestions), pure rules and prompt in `fashion-ai-fix.rules.ts`, the shared fix writer `writeStudioField` in `fashion-studio-fix.util.ts` (used by person fixes and the fixer). `FashionEnrichmentService` runs the Claude call with Taxonomy
aspects, the strict JSON schema and fingerprint reuse; `buildEnrichmentPatch` holds the patch rules.
Studio runs are `fashion_publish_batches` rows with `mode = 'studio'`, handled by
`FashionBatchPublishService.processStudio` (live check, photos, `ENRICHING`, gate, AI approval,
publish or update). `FashionLiveUpdateService` (2026-12-03) asks eBay whether a SKU is live on the store
and updates it, Inventory API first, Trading API only for listings with no Inventory offer; pure rules in
`fashion-live-update.rules.ts`. See [FASHION_PUBLISH_STUDIO.md](architecture/FASHION_PUBLISH_STUDIO.md).

## Global Guards

Applied in order in `app.module.ts`:

1. **ThrottlerGuard** (`@nestjs/throttler`)
   - 10 requests/second
   - 100 requests/minute
   - 1000 requests/hour

2. **JwtAuthGuard** (`auth/guards/jwt-auth.guard.ts`)
   - Validates JWT token
   - Skipped with `@Public()` decorator

3. **PermissionsGuard** (`rbac/guards/permissions.guard.ts`)
   - Checks required permissions
   - Uses `@RequirePermissions()` decorator

---

## Decorators

| Decorator | Location | Purpose |
|-----------|----------|---------|
| `@Public()` | `auth/decorators/public.decorator.ts` | Skip auth |
| `@CurrentUser()` | `auth/decorators/current-user.decorator.ts` | Inject user |
| `@RequirePermissions(...)` | `rbac/decorators/require-permissions.decorator.ts` | Require permissions |

---

## Related Documentation

- **API Map**: `/docs/API_MAP.md`
- **Database Map**: `/docs/DATABASE_MAP.md`
- **Auth/RBAC**: `/docs/architecture/auth-rbac.md`
- **Codebase Map**: `/docs/CODEMAP.md`

---

*Last updated: 2026-05-29*

## WhatsApp assistant module (2026-12-18)

`backend/src/wati-assistant/`: `WatiWebhookController` (public webhook), `WatiAdminController` (`/api/wati/*`), `WatiConversationService` (ingest, reply, handoff, sweep), `WatiAssistantService` (Claude tool loop), `WatiAccountsService` (accounts, encrypted credentials, webhook secrets), `WatiClient` (stateless WATI HTTP per connection), `WatiInboundProcessor` (queue `wati-inbound`), `WatiSweeperService` (cron, leader). Imports `AnthropicModule`, `PartsSearchModule`, `SchedulerModule`. See [architecture/WATI_ASSISTANT.md](architecture/WATI_ASSISTANT.md).

## Store lists module (2026-12-21)

`backend/src/store-lists/`: controller `/api/store-lists`; `StoreListsService` lists, adds and removes parts, copies eBay's state onto items (`refreshLive`) and brings in live parts (`syncStore`, cron `store-lists-sync` 04:25 UTC under the scheduler leader lock). It reuses `PimService.filteredProducts` for "add everything that matches". Release 2: `StoreListPricesService` (prices, rule, sending prices; queue `store-list-prices` with `StoreListPricesProcessor`), `StoreListPublishService` (check and publish through `EbayMultiStoreListingService`), `StorePriceRuleService` in `integrations/ebay/services/` (read by `ListingBuilderService`), and the pure `listings/utils/store-price.ts`. Release 3: `StoreListEnrichService` (export, import preview, save, undo) with the pure `store-list-enrich.util.ts` (version codes, reading cells, vehicles); it only reads eBay's taxonomy. `StoreListSpecificsService` keeps the specifics eBay asks for per category in Redis (`store-lists:specifics:<category>`), asks eBay one at a time and fills them nightly (cron `store-lists-specifics` 04:50 UTC, leader lock). Release 4: `StoreListDesignsService` manages listing designs; `channels/ebay/store-designs.service.ts` applies them in `EbayPublishService.publishToStore` through `store-design.util.ts` (rendering, and taking the product text out of older layouts). Team stores are in `backend/src/teams/`; access is resolved by `effectiveStoreLevels` in `channels/store-access.service.ts`.

Assistant tools for store lists: `backend/src/mcp/mcp-store-list-tools.ts` (prepare) and `McpActionRunner.runStoreList` (after approval), both through this controller.

Weekly read of a store: `published-listings/services/published-listings-store-read.service.ts` (pages, waiting, old copies), driven by `PublishedListingsSyncService.syncAccount` and the `published-listings-sync` worker, which keeps the place in the job.

Store workspace (live since 2026-12-21 11:39 UTC): `StoreLiveService` (live listings, change queue `store-live-changes`), `StoreLiveEbayService` (one change on eBay, Trading or Inventory, with read-back), `StorePhotoTemplatesService` (managing templates). `StorePhotosService` and `store-photo-render.util.ts` in `backend/src/channels/ebay/` put the template on photos and are called by `EbayPublishService.publishToStore`.

Store workspace, orders and returns (live since 2026-12-21 13:32 UTC): `StoreOrdersController` (`/api/store-lists/:storeId/orders`, `/returns`), `StoreOrdersService` (list, send, cancel, refund), `StoreReturnsService` (returns, cancellations, "item not received", cases), `StoreOrderActionsService` (one action at a time per order or return, log in `store_order_actions`). `backend/src/channels/ebay/ebay-post-order-api.service.ts` holds every Post-Order API call. `EbayPublishedCopyService` (same folder) adds a listing to `ebay_published_listings` right after `EbayPublishService.publish` succeeds.

Every vertical, and the buyer, sales and money views (built 2026-12-25, not deployed): `StoreWorkspaceController` (`/api/store-workspace/:workspace/…`, workspace = `auto-parts`, `fashion`, `business-industrial`) runs the services above inside `inStoreVertical` (`store-vertical.scope.ts`), so `StoreListsService.resolveStore` finds only that vertical's stores; outside a scope it still means auto parts. `StoreWorkspaceAccess` holds what each capability needs per vertical (`STORE_WORKSPACE_PERMISSIONS`). `StoreBuyersService` (questions, inbox, best offers, feedback; Trading calls built and read in `channels/ebay/ebay-trading-desk.util.ts` through `EbayTradingApiService.call`), `StoreMarketingService` (sales, promoted listings, offers to watchers, payouts, selling limit; `channels/ebay/ebay-seller-desk-api.service.ts`), `StoreHealthService` (findings, score, one-click actions). All log to `store_order_actions`. Rules: `docs/product/store-workspace.md`.

Automatic messages (live 2026-12-26 17:09 UTC, every store off), in `backend/src/store-lists/`: `StoreAutoMessagesService` (every minute under the scheduler lock: plans what is due, claims each row, sends with `AddMemberMessageAAQToPartner`), `StoreParcelsService` (every 2 minutes: tracking and delivery of Fashion orders), `auto-message.util.ts` (placeholders, forbidden text, measurements), `StoreAutoMessagesController`. Rules: `docs/product/auto-messages.md`.

Inbox for every Fashion store (live 2026-12-26 18:15 UTC, drafts off), in `backend/src/store-lists/`: `StoreInboxService` (merges `StoreBuyersService.allQuestions` of every store, marks questions already replied to in the eBay inbox, writes drafts with `AnthropicService`), `reply-draft.util.ts` (topics that need a person, what Claude is told, checks on the draft), `StoreInboxController`. `ebay-trading-desk.util.ts` gained `parseInboxQuestions`, `parseConversation` and `parseListingFacts`.

`StoreListOverviewService` (`GET /api/store-lists/overview`) counts activity from `store_list_events`, publish jobs, `store_live_changes`, `store_order_actions` and orders in one query.

## Virtual stores module (2026-12-15)

> **Removed 2026-12-21** with store lists release 6. `updateReturning()` lives in `common/utils/update-returning.ts` now, the publish access checks in `StoreAccessService`. `CrossStoreSaleSyncService` no longer skips stores.

`backend/src/virtual-stores/`:
- `VirtualStoresModule`: controller `/api/virtual-stores`; `VirtualStoresService` handles claims, publishing through `EbayMultiStoreListingService.createPublishJob`, and ending listings.
- `VirtualStoreUpkeepService`: listens to `order.new` and runs an hourly cron `virtual-store-upkeep` under the scheduler leader lock.
- `VirtualStoreGuardModule` exports `VirtualStorePublishGuard`, which `EbayMultiStoreController` uses. It is separate to avoid a module cycle.
- Pure rules are in `virtual-store-rules.ts`.
- `CrossStoreSaleSyncService` skips stores that hold a virtual-store listing of the sold SKU.
