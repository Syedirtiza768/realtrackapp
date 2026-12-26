> ⚠️ MOVED → [/docs/architecture/API_CONTRACTS.md](API_CONTRACTS.md) (2026-06-06)

# API Map

All routes are served under the **global prefix `/api`** (`app.setGlobalPrefix('api')`
in `backend/src/main.ts`). Swagger UI: `GET /api/docs` (non-production only).

Auth model: every route is protected by global `JwtAuthGuard` + `PermissionsGuard`
unless marked `@Public()`. Controller-level `@RequirePermissions('module.action')`
sets the default; method-level decorators can override. See
[auth-rbac.md](auth-rbac.md).

> This map is generated from `@Controller(...)` prefixes and per-module
> permission decorators. Request/response shapes live in each module's `dto/`
> folder and entities — consult those for exact fields. Mark anything uncertain
> "Needs verification".

## Double-prefix caveat (resolved 2026-12-19)

Two controllers used to declare a path that already included `api/`, which combined
with the global prefix to produce `/api/api/...`. Both are resolved:

| Controller | Was | Now |
|-----------|-----|-----|
| `common/feature-flags/feature-flag.controller.ts` | `@Controller('api/feature-flags')` → `/api/api/feature-flags` | `@Controller('feature-flags')` → `/api/feature-flags` |
| `listings/export-rule.controller.ts` | `@Controller('api/export-rules')` → `/api/api/export-rules` | Deleted (no callers); `ExportRuleService` kept |

See [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md).

## Controller → route prefix → auth

Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)):
`/ingestion` and `/ingestion/review`, `/motors-intelligence` (+ `/review`), `/automation-rules`,
`/templates`, `/api/export-rules`, and `POST /catalog-import/clear-all`.

| Module | Controller | Base path (`/api/…`) | Default permission |
|--------|-----------|----------------------|--------------------|
| app | `app.controller.ts` | `/` | (root) |
| health | `health.controller.ts` | `/health` | `@Public()` |
| auth | `auth.controller.ts` | `/auth` | Public: `login`, `register`; JWT: `me`, `logout`, `organizations` |
| rbac | `rbac-admin.controller.ts` | `/rbac` | roles/users perms (see registry) |
| client-settings | `client-settings.controller.ts` | `/client-settings` | `branding` public; rest `client_settings.*` |
| listings | `listings.controller.ts` | `/listings` | `listings.*` |
| listings (v2) | `listings-v2.controller.ts` | `/v2/listings` | cached (RedisCacheInterceptor) |
| listings (gen) | `listing-generation.controller.ts` | `/listings` | `listings.generate` |
| ingestion (pipeline) | `pipeline.controller.ts` | `/pipeline` | `pipeline.*` |
| ingestion (images) | `image-enrichment.controller.ts` | `/pipeline/images` | `pipeline.run` |
| catalog-import | `catalog-import.controller.ts` | `/catalog-import` | `catalog.view` |
| catalog-import | `catalog-product.controller.ts` | `/catalog-products` | `catalog.view` |
| catalog-import | `compliance.controller.ts` | `/catalog-import/compliance` | `catalog.compliance` |
| fitment | `fitment.controller.ts` | `/fitment` | `fitment.view` |
| channels | `channels.controller.ts` | `/channels` | `channels.view` |
| channels | `stores.controller.ts` | `/stores` | `stores.view` |
| channels | `ai-enhancement.controller.ts` | `/ai-enhancements` | `listings.view` |
| openai | `ai-routing.controller.ts` | `/ai/routing` | `ai.routing.view` / `ai.routing.manage` |
| channels | `ebay-publish.controller.ts` | `/channels/ebay` | `ebay.publish` |
| integrations/ebay | `integrations-ebay.controller.ts` | `/integrations/ebay` | `ebay.view` |
| integrations/ebay | `ebay-multi-store.controller.ts` | `/ebay` | `ebay.view` |
| integrations/ebay | `ebay-platform-notifications.controller.ts` | `/integrations/ebay` | `platform-notifications` public (signature-checked); `accounts/:id/order-notifications` `ebay.notifications.manage` |
| integrations/ebay/account-deletion | `ebay-account-deletion.controller.ts` | `/ebay` | `account-deletion` GET/POST public (challenge token / `x-ebay-signature`) |
| integrations/ebay/sellerpundit | `sellerpundit-ebay.controller.ts` | `/integrations/ebay/sellerpundit` | `ebay.view` / `ebay.manage` / `ebay.connect` |
| inventory | `inventory.controller.ts` | `/inventory` | `inventory.*` |
| orders | `orders.controller.ts` | `/orders` | `orders.*` |
| dashboard (store performance) | `dashboard/all-verticals-overview.controller.ts` | `/dashboard/store-overview` | vertical's dashboard permission (see below) |
| fashion-insights | `fashion-insights/fashion-insights.controller.ts` | `/fashion/insights` | `fashion.dashboard.view`; import/sync `fashion.import` (see below) |
| dashboard | `dashboard.controller.ts` | `/dashboard` | `dashboard.view` |
| dashboard (audit) | `dashboard.controller.ts` | `/audit-logs` | `audit.view` |
| pricing | `pricing-intelligence.controller.ts` | `/pricing` | `pricing.view` |
| settings | `settings.controller.ts` | `/settings` | `settings.*` |
| notifications | `notifications.controller.ts` | `/notifications` | `notifications.view` |
| storage | `storage.controller.ts` | `/storage` | `storage.view` |
| feature-flags | `feature-flag.controller.ts` | `/feature-flags` | `feature_flags.view` |

## Parts Search portal (2026-10-26)

`/api/parts-search/*` — read-only proxy over PartsBazar360 universal search for the `/parts-search` portal (`backend/src/parts-search/`). Every route requires `dashboard.view`, the Auto Parts workspace permission.

| Method | Path | Upstream on PartsBazar360 | Notes |
|---|---|---|---|
| GET | `/api/parts-search/query` | `/api/integrations/realtrack/search` when `PARTSBAZAR360_SEARCH_API_KEY` is set, otherwise `/api/v1/search` | Params mirror PartsBazar360's `SearchQueryDto` (`q` ≤ 200, `page` ≤ 400, `pageSize` ∈ 24/48/72, list filters ≤ 25 values, sent as repeated params). `seller`/`sourceTag` only reach the internal endpoint. `meta.audience` = `internal` or `public`; `meta.internalUnavailableReason` is set when internal search answered 401/403/404/503 and public search was used instead. 503 `{degraded:true}` on timeout or 5xx. Throttled 5/s, 120/min per user. |
| GET | `/api/parts-search/suggest?q=` | `/api/search/suggest` | Typeahead. Fewer than 2 chars or any upstream failure returns empty lists, never an error. Throttled 20/s, 400/min. |
| GET | `/api/parts-search/parts/:id` | `/api/integrations/realtrack/search/parts/:id` (keyed) or `/api/search/parts/:id` | Part detail. Internal view adds `internalOffers` (every offer, any status, with seller, store, source, SKU, base price, per-warehouse stock) and `sourceRecords`; since 2026-10-27 also `crossReferences` (number, role, source, verified), structured `fitments` + `fitmentCount`, `itemSpecifics`, `genuineOem` (passed through unchanged). 404 passes PartsBazar360's reason through. |
| GET | `/api/parts-search/status` | `/api/v1/search` probe + internal `/health` | Upstream reachable, index name, whether the internal key works. |
| GET | `/api/parts-search/options` | `/api/integrations/realtrack/search/options` (key required) | "Every sellable option" (2026-10-27). Params: `q`, vehicle (`vehicleConfigId` / `makeId`+`modelId`+`year` / `make`+`model`+`year`, `engineLitres`), `drop`, `includeUnavailable`, `page`, `pageSize`. Groups by relation (number queries) or fitment verdict (text), with live availability. Omni Core automotive warehouse stock is merged by normalized MPN/OEM number (scoped to the user's organizations) as an "In our warehouse" group plus badges. Not-available parts are hidden after the merge unless `includeUnavailable`. Every call is logged to `parts_search_events`. 503 `INTERNAL_SEARCH_UNAVAILABLE` without the key (the SPA then shows the buyer view). |
| POST | `/api/parts-search/events/select` | — | `{query, partId, requestRef?, action}`: audit of what staff opened, copied or followed. |
| POST | `/api/parts-search/requests` | — | Sourcing request `{query, numbers?, vehicle?, partId?, note?}` → `parts_search_events` (type `request`, status `open`). |
| PATCH | `/api/parts-search/requests/:id` | — | `{status: open / done / dismissed}`. |
| GET | `/api/parts-search/demand?days=7` | — | Searched-but-unsellable report: totals, top numbers, top queries, top vehicles, requests. |
| GET | `/api/parts-search/vehicles/{makes, makes/:id/models, models/:id/generations, generations/:id/configurations}` | `/api/vehicles/...` (public) | Vehicle picker; cached 1 h in Redis. |
| GET | `/api/parts-search/vin/:vin` | NHTSA vPIC `DecodeVinValues` | `{year, make, model, trim, engineLitres}`; cached 30 days; 17-char VIN check. |
| GET | `/api/parts-search/parts/:id/images` | `…/search/parts/:id` (internal or public) | High-quality previews `[{index, previewUrl, filename, origin}]`: our S3 originals via `/api/storage/serve/<original key>` (never responsive variants), eBay upgraded to the 1600 px rendition, others as stored. |
| GET | `/api/parts-search/parts/:id/images/:index/download` | image host | One image as an attachment (`<brand>-<mpn>-<n>.<ext>`), best quality: our private bucket read through `StorageService`, eBay `s-l1600`/`$_57` (falls back to the stored size on 404), other hosts fetched server-side. |
| GET | `/api/parts-search/parts/:id/images/zip` | image hosts | All images (≤ 30) as a zip; failures listed in `MISSING.txt`. |
| GET | `/api/parts-search/omni/:itemId/image/download` | our bucket / image host | Image of an Omni Core warehouse item ("In our warehouse"), scoped to the caller's organizations. |


Responses are cached in Redis for `PARTS_SEARCH_CACHE_TTL_SECONDS` (default 30 s; part detail ≥ 120 s), keyed separately for internal and public. Degraded answers are never cached.

## eBay Marketplace Account Deletion (2026-12-06, not yet deployed)

Code: `backend/src/integrations/ebay/account-deletion/`. Full record: `docs/operations/EBAY_ACCOUNT_DELETION.md`.

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/api/ebay/account-deletion?challenge_code=X` | Public, not throttled | 200 `application/json` `{"challengeResponse": sha256hex(X + EBAY_VERIFICATION_TOKEN + endpoint URL)}`. 400 without `challenge_code`, 503 when the token is not configured. |
| POST | `/api/ebay/account-deletion` | Public, not throttled; `x-ebay-signature` verified (ECDSA, eBay public key) | 412 for a missing/invalid signature, 500 if eBay's public key cannot be fetched (eBay retries), 204 once a `MARKETPLACE_ACCOUNT_DELETION` notification is queued in `ebay_account_deletion_requests` (`pending`; duplicates by notification id are acknowledged and not stored again). Other topics: 204, not stored. |

## eBay sale notifications (2026-11-18)

Push path for eBay sales (Trading API Platform Notifications). Code: `backend/src/integrations/ebay/controllers/ebay-platform-notifications.controller.ts`, `services/ebay-platform-notifications.service.ts`, `services/ebay-platform-notification.util.ts`.

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| POST | `/api/integrations/ebay/platform-notifications` | Public, not throttled; `NotificationSignature` checked | eBay's SOAP XML (`text/xml`). Rejects a bad or older-than-10-minutes signature with 401, a non-SOAP body with 400, and answers 503 while `EBAY_DEV_ID` is unset. `FixedPriceTransaction` / `AuctionCheckoutComplete` / `ItemSold` for a connected seller queue `sync-orders` on `ebay-order-sync` → `EbayOrderImportService.importFromConnectedAccount`; other events and unknown sellers get 200 `{ status: 'ignored' }`. |
| GET | `/api/integrations/ebay/accounts/:id/order-notifications` | `ebay.notifications.manage` + org role that can connect eBay | Reads `GetNotificationPreferences` (app URL, per-seller event switches) and returns `{ ebayUsername, expectedUrl, applicationUrl, applicationEnabled, events, subscribed }`; `subscribed` is false while `ebayUsername` is empty. |
| POST | `/api/integrations/ebay/accounts/:id/order-notifications` | same | Body `{ replaceApplicationUrl?: boolean }`. First calls `GetUser` and stores the seller's login in `connected_ebay_accounts.ebay_username` when missing or different (notifications are matched by it). Then sets the app `ApplicationURL` to `EBAY_PLATFORM_NOTIFICATION_URL` and enables the three events for the seller (`SetNotificationPreferences` with the seller's token). 409 when the app URL already points elsewhere and `replaceApplicationUrl` is not true; 400 for SellerPundit-connected or inactive accounts or missing env. **Changes settings on eBay.** |
| DELETE | `/api/integrations/ebay/accounts/:id/order-notifications` | same | Disables the three events for the seller; leaves the shared app URL alone. **Changes settings on eBay.** |

`main.ts` adds a `text` body parser for `text/xml`, `application/xml` and `application/soap+xml` (2 MB), so XML bodies arrive as a string with `rawBody`.


## Fashion sales insights (2026-12-06)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/fashion/insights?days=&account=` | `fashion.access` + `fashion.dashboard.view` | Totals, per-store rows, trend, what sells (brand/type/category/department/size/colour/condition), price bands, listing age, order status, ship-to, stock location, listing health, latest sales, data/sync state, `profitability` (totals, per store, top brands; live orders estimated from recorded rates) and `skus` (unique-SKU stock, value, sell-through, per-store split, sold-but-still-listed list) and `storeViews` (per store: top brands and item types, listing health, ships-from, 5 latest sales). `days` ∈ 30, 90, 180, 365, 0 (= all; else 90). `account` = `<seller login>\|<US\|UK…>` or `all`. Reads only the `fashion_market_*` tables. |
| POST | `/api/fashion/insights/import` | `fashion.access` + `fashion.import` | multipart `file` (one 3Dsellers .csv, ≤ 150 MB) + optional `exportedAt` (ISO). Streams the file, upserts listings or order lines, deletes the upload. Returns kind, rows, skipped, ended, sellers. |
| GET | `/api/fashion/insights/imports` | `fashion.dashboard.view` | Last 30 loaded files. |
| POST | `/api/fashion/insights/sync` | `fashion.access` + `fashion.import` | Runs the live sync now for every Fashion eBay store (orders from Omni, listing changes from eBay). 409 if one is running. Throttled 3/min. |

## Store performance per vertical (2026-12-05)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/stores/by-channel/:channel?includeUnavailable=1` | `stores.view` | Stores of a channel the user can access. For eBay, by default only publishable stores (active account, marketplace set up, default policies for native OAuth). With `includeUnavailable=1`, active stores that fail a check are added with `publishable: false`, `unavailableReason` and `ownerOrganizationId` (2026-12-12, used by the catalogue publish dialog). |
| GET | `/api/dashboard/store-overview?vertical=&days=` | `dashboard.view` / `fashion.dashboard.view` / `business_industrial.dashboard.view` for the vertical asked (403 otherwise) | One vertical's stores: connection state, active listings per eBay site and last sync, listed value per currency and ≈ USD, orders / units / revenue / AOV in the period vs the previous one, orders by eBay status, open orders, warehouse stock (value only with `stock.valuation.view`). No eBay calls: listing figures come from an hourly snapshot (`dashboard_metrics_cache` key `all-verticals:listings`, job `recompute-all-verticals`, cron `all-verticals-snapshot` at :17). `days` ∈ 7, 30, 90, 365 (else 30). |
| POST | `/api/orders/import/ebay/refresh-status?days=90` | `orders.import` | Re-reads the eBay status of orders created in the last N days (max 90) and updates the ones Omni has. Never imports a missing order (an old sale would start a cross-store sale sync); missing ones are only counted. One getOrders call per 50 orders per store; the poll watermark is untouched. After boot (and on a store's first poll) each polled store's last 90 days of eBay orders are brought in once: known orders get their status, missing ones older than an hour are imported for the record only (no `order.new`, so no stock allocation or cross-store sale sync). Off: `ORDER_STATUS_BACKFILL_ON_BOOT=0`. |

## Cross-store sale sync (2026-11-20)

A part sold on one eBay store is ended (or its quantity lowered) on every other store. It runs on its own for each imported eBay order (`order.new` → queue `ebay-cross-store-sale-sync`). Code: `backend/src/orders/cross-store-sale-sync.{service,util,controller}.ts`. Off switch: feature flag `ebay_cross_store_sale_sync`.

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/api/inventory-sync/ebay/sales?limit=&status=` | `orders.view` | Recent actions from `ebay_cross_store_sale_syncs`, newest first: sold store/SKU, target store/item, `action` (`end` / `set_quantity` / `none`), `status` (`done` / `skipped` / `failed`), `reason` (e.g. `already_ended`, `already_zero`, `account_not_connected`, `listing_not_found`, `different_make`), quantity before/after, error. |
| POST | `/api/inventory-sync/ebay/sales/run` | `orders.import` | Body `{ orderIds?: uuid[], since?: ISO date, dryRun?: boolean }`. `dryRun` reads eBay and returns what would change, without changing anything (≤ 100 orders). Otherwise queues the orders; pairs already done are not repeated. 400 while the flag is off. **Ends / revises live eBay listings.** |

## Warehouse stock (2026-10-05)

`/api/stock/*` — warehouses, bins, SKU stock, documents, procurement and purchase orders, order stock, and channel quantity sync. The full table is in [API_CONTRACTS.md](API_CONTRACTS.md#warehouse-stock-apistock) and the design is in [WAREHOUSE_INVENTORY.md](WAREHOUSE_INVENTORY.md). This is distinct from `/api/inventory/*` (the Auto Parts enrichment workbench).

`/api/stock/item-locations/*` (2026-12-19): where each SKU sits (warehouse / bin), SellerPundit / SalvageOS import, moves with history. See [API_CONTRACTS.md](API_CONTRACTS.md#item-locations-apistockitem-locations-2026-12-19).

## Fashion batch publish (2026-11-09)

`/api/fashion/batch-publish/*`: "Publish next N". `POST batches`, `GET batches[/:id[/report.csv]]`,
`POST items/:itemId/retry`, `GET review-queue`, `GET listings/:id[/audit]`,
`POST listings/:id/{apply-suggestion,reject-suggestion,recheck,approve,reject}`,
`GET|PUT compliance-config`. Full table with permissions: [FASHION_BATCH_PUBLISH.md](FASHION_BATCH_PUBLISH.md).

## Fashion Publish Studio (2026-11-29)

`/api/fashion/publish-studio/*`: `GET capabilities`, `GET search?q=`, `POST resolve` (SKUs → rows,
max 5,000 since 2026-12-07; `targets[]` since 2026-11-30), `POST runs` (live runs also need `fashion.publish.ai_auto`;
`targets[]` = store + marketplace + optional shipping/payment/return policy IDs, run one after another),
`GET runs`, `GET runs/:id` (adds `group[]`), `GET locations` (where items can be: enabled eBay merchant
locations of all Fashion stores, live; targets may carry `merchantLocationKey`, copied to the store
on eBay when a live run starts)
(report with grouped issues; rows carry `resolvedCodes`, `held`, `laterRun`, `measurements`, `measurementsUnit`; group rows carry `fixes[]`, `done`, `held`, `otherCodes`), `POST runs/:id/fixes` (`apply|accept|hold|release|remove`), `POST runs/:id/recheck` (`dryRun: false` re-checks and publishes rows of a check-only run; `aiFix: true` lets the AI fixer answer the issues, 2026-12-01; `POST runs` takes `aiFix` too), `GET runs/:id/tracking` (batch tracking: root run, per-target totals, per-listing status / eBay item / other stores / issue `groups` for inline fixes, run history; 2026-11-30).
2026-12-03: `POST runs` takes `onExisting` (`update` | `skip`, default `skip`) and `updateFields[]` (`title`, `description`, `specifics`,
`photos`, `price`, `quantity`; `policies` alone = nothing else). Policies and location picked on a target go to live listings too; report rows return `action` and `changes[]`.
`POST runs` and `POST runs/:id/recheck` take `skipAi` and, for live runs, `confirmAuthenticity`; `GET capabilities` returns `canSkipAiLive`.
`GET /api/fashion/batch-publish/batches` now lists only "Publish next N" batches. Full table:
[FASHION_PUBLISH_STUDIO.md](FASHION_PUBLISH_STUDIO.md).

## Auth endpoints (detail)

| Method | Path | Handler | Auth | Purpose |
|--------|------|---------|------|---------|
| POST | `/api/auth/login` | `AuthController.login` | Public | Email+password → `{ accessToken, user }` |
| POST | `/api/auth/register` | `AuthController.register` | Public | Create user (assigned `staff` role + default org) |
| GET | `/api/auth/me` | `AuthController.me` | JWT | Current user profile + permissions + organizations |
| POST | `/api/auth/logout` | `AuthController.logout` | JWT | Audit log only (client discards token) |
| GET | `/api/auth/organizations` | `AuthController.listOrganizations` | JWT | Internal Omni Core workspaces (not eBay) |

Frontend usage: `src/lib/authApi.ts` (token storage), `src/components/auth/*`.

## Realtime

- Socket.IO gateway on the `notifications` namespace (`@nestjs/websockets` +
  `@nestjs/platform-socket.io`). See `backend/src/notifications/`.

## How to extend safely

1. Add the controller under the owning module; rely on the global `/api` prefix
   (do **not** prefix with `api/`).
2. Add a `@RequirePermissions('module.action')` and register the permission in
   `rbac/permission-registry.ts` (see [auth-rbac.md](auth-rbac.md)).
3. Add/extend DTOs with `class-validator` decorators (global ValidationPipe is strict).
4. Add the matching client in `src/lib/<domain>Api.ts`.
5. Update this file and the [task-completion-checklist](../development/task-completion-checklist.md).

## Site versions of a listing (2026-12-22, not deployed)

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/listing-localisation/:sku` | `catalog.update` | Body `{ marketplaces: ['AU'|'GB'|'UK'|'DE'] }`. Writes each site's listing row from the product record (AI). Returns per site `written`, `created` or `failed` with the reasons. Changes no live listing. |

## Store lists (2026-12-21)

`/api/store-lists`: `GET stores`, `GET overview?days=` (1 to 365, default 30: activity per store and person; other people are only named with `virtual_store.view_all`), `GET products?ids=`, `GET|POST :storeId/items`, `POST :storeId/items/remove`, `POST :storeId/sync`; release 2: `GET|PUT|DELETE :storeId/price-rule`, `POST :storeId/prices`, `POST :storeId/prices/send`, `POST :storeId/check`, `POST :storeId/publish`; release 3: `POST :storeId/export`, `GET|POST :storeId/imports`, `GET :storeId/imports/:importId`, `POST :storeId/imports/:importId/apply|undo`; release 4: `GET|POST :storeId/designs`, `PUT|DELETE :storeId/designs/:id`, `PUT :storeId/designs/default`, `POST :storeId/designs/preview|upload`, `POST :storeId/designs/:id/copy`. New `PUT /api/teams/:id/stores`; `GET /api/teams` also returns `stores`. Table with permissions: [docs/product/store-lists.md](../product/store-lists.md).

Assistants use these routes through the MCP connector (release 5, [MCP_SERVER.md](MCP_SERVER.md)). `GET products` also returns `sku` and `title`; `POST :storeId/export` rows carry `catalogProductId`. `POST /api/mcp/approvals/:id/approve` takes an optional `seenExpiresAt` and answers 409 when the proposal grew since.

Store workspace (live since 2026-12-21 11:39 UTC): `GET :storeId/facets`, `GET :storeId/live`, `GET :storeId/live/:itemId`, `GET|POST :storeId/live/changes`, `POST :storeId/live/refresh`, `GET :storeId/policies`, `GET|POST :storeId/photo-templates`, `PUT|DELETE :storeId/photo-templates/:id`, `POST :storeId/photo-templates/upload`, `POST :storeId/photo-templates/preview`, `PUT :storeId/photo-templates/settings`, `PUT :storeId/items/photo-template`. Details: [store-workspace.md](../product/store-workspace.md).

Orders and returns (live since 2026-12-21 13:32 UTC): `GET :storeId/orders`, `GET :storeId/orders/:id`, `POST :storeId/orders/:id/ship|cancel|refund`, `GET :storeId/returns`, `GET|POST :storeId/returns/:kind/:id`, `GET :storeId/returns/return/:id/photos`. `GET stores` also returns `toSend`. Permissions: [store-workspace.md](../product/store-workspace.md#release-b-orders-and-returns).

Every vertical (built 2026-12-25, not deployed): `/api/store-workspace/:workspace/…` with `workspace` = `auto-parts`, `fashion` or `business-industrial`. The live-listing, order and return routes above at this address, plus `GET stores` (with `may`), `GET :storeId/health`, `POST :storeId/health/apply`, `GET :storeId/limits`, `GET :storeId/questions`, `POST :storeId/questions/answer`, `GET :storeId/inbox`, `GET :storeId/inbox/:messageId`, `POST :storeId/messages`, `GET :storeId/offers`, `POST :storeId/offers/answer`, `GET|POST :storeId/offers/watchers`, `GET :storeId/feedback`, `GET :storeId/feedback/awaiting`, `POST :storeId/feedback/reply|leave`, `GET :storeId/promotions`, `POST :storeId/promotions/sales`, `GET :storeId/promotions/sales/:id`, `POST :storeId/promotions/sales/:id/end`, `POST :storeId/promotions/:id/pause|resume`, `GET|POST :storeId/ads`, `POST :storeId/ads/:id/state|listings`, `GET :storeId/money`, `GET :storeId/money/entries`, `GET :storeId/desk-log`. Second batch (2026-12-25): `GET attention` (every store with what waits in it), `POST :storeId/promotions/discounts` (volume pricing, order discount, coupon), `GET :storeId/promotions/discounts/:id`, `POST :storeId/promotions/:id/end`. Permissions per workspace and capability: `docs/product/store-workspace.md`.

Automatic messages, Fashion only (live 2026-12-26 17:09 UTC, every store off), under `/api/store-workspace/fashion/:storeId/auto-messages`: `GET` (mode, messages, counts, next to go out), `GET list`, `POST mode`, `POST rules`, `POST rules/suggested`, `GET rules/copyable`, `POST rules/copy`, `POST rules/:id/remove`, `POST preview`, `GET|POST measurements`, `POST :id/skip|retry`. Other workspaces get 404. Permissions: `docs/product/auto-messages.md`.

Inbox for every Fashion store (live 2026-12-26 18:15 UTC, drafts off), under `/api/store-workspace/fashion`: `GET inbox` (questions of every store, draft switches), `GET :storeId/conversation` (what was written before), `POST :storeId/questions/draft` (one draft by Claude; sends nothing), `POST :storeId/reply-drafts` (switch per store). Answers are still sent with `POST :storeId/questions/answer`. Rules: `docs/product/store-inbox.md`.

Orders on the warehouse sheets, Fashion only (live 2026-12-26 19:47 UTC, every warehouse off), under `/api/store-workspace/fashion/warehouse-orders`: `GET` (order lines, sheets, warehouses, rights), `POST sheets/check` (reads a sheet's tabs and headings), `POST sheets` (connect, mode off/test/on, automatic tracking), `POST lines/:id/warehouse` (choose, or without `warehouseId` "a person takes care of it"), `POST told`, `POST tracking` (confirms a parcel and sends it to eBay). Other workspaces get 404. Rules: `docs/product/warehouse-orders.md`.

## Virtual stores (2026-12-15; superseded by store lists)

> **Removed 2026-12-21** with store lists release 6. `/api/virtual-stores` answers 404. The store access checks named below stay, in `StoreAccessService`.

`/api/virtual-stores`: `GET stores`, `GET availability`, `GET|POST claims`, `PATCH claims/:id`, `POST claims/:id/release|reassign|publish`, `POST listings/:id/end`, `GET claims/:id/history`, `GET team`, `GET people`. Table with permissions: [docs/product/virtual-stores.md](../product/virtual-stores.md#api).
Changed: `POST /api/ebay/listings/publish` and `publish-bulk`, `/api/channels/ebay/publish|publish-batch|publish-by-listings|offers/*` and `POST /api/stores/publish-multi-store` now return 403 when a user limited to assigned stores targets a store they do not operate. They return 409 (catalog publish) when units of the auto-parts product are held in a virtual store.

## PIM Seller Hub export (2026-12-15)

`GET /api/pim/products/export-ebay.zip` (`pim.view`): a zip of eBay Seller Hub upload CSVs plus a report and a README, for the PIM filters or `ids`. Options: `country`, `location`, `shippingProfile`, `returnProfile`, `paymentProfile`, `fitment`, `skipProblems`, `zeroQtyAsOne`. Throttle: 6 a minute. Details: [docs/product/pim.md](../product/pim.md#export-for-ebay-seller-hub-2026-12-15).

Changed 2026-12-26: `POST /api/ebay/listings/publish-bulk` and `/check` take up to 50 `storeIds` (was 10). `publish-bulk` accepts `skipLive`: stores where the part is already live get a `skipped` target and nothing is sent to them.
