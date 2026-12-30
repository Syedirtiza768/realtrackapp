> ⚠️ MOVED → [/docs/architecture/DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) (2026-06-06)

# Database

## Engine & access layer

- **Database**: PostgreSQL 16 (`postgres:16-alpine` in Docker). Default DB name
  `listingpro`.
- **ORM**: TypeORM 0.3 via `@nestjs/typeorm`.
- **Driver**: `pg`. Connection pool tuned in `app.module.ts`
  (`DB_POOL_MAX`/`DB_POOL_MIN`, 30s idle, 5s connect, 30s statement timeout).
- **Runtime config**: `app.module.ts` `TypeOrmModule.forRootAsync`.
- **CLI/migration config**: `backend/src/data-source.ts` (used by `typeorm` CLI).

> `synchronize` defaults to **false** (`DB_SYNCHRONIZE`). Schema changes must go
> through migrations. `DB_MIGRATIONS_RUN=true` runs pending migrations on boot
> (the default in Docker compose).

## Entities (79 entity files)

Entities are auto-loaded (`autoLoadEntities: true`) plus an explicit list for the
core listing tables. Grouped by module:

| Module | Key entities (table) |
|--------|----------------------|
| auth | `User` (`users`), `Organization`, `OrganizationMember` |
| rbac | `Role`, `Permission`, `RolePermission`, `UserRoleAssignment` |
| listings | `ListingRecord`, `ListingRevision`, `ListingCompliance`, `EbayOffer`, `EbayCategory`, `MasterProduct`, `CompetitorPrice`, `CrossReference`, `MarketSnapshot`, `ExportRule` |
| catalog-import | `CatalogImport`, `CatalogImportRow`, `CatalogProduct`, `ComplianceAuditLog` |
| fitment | `FitmentEngine`, `FitmentMake`, `FitmentModel`, `FitmentSubmodel`, `FitmentYear`, `PartFitment`, `VinCache`, `EbayMvlRelease`, `EbayMvlEntry` |
| ingestion | `PipelineJob` |
| channels | `ChannelConnection`, `ChannelListing`, `ChannelWebhookLog`, `ListingChannelInstance`, `Store`, `AiEnhancement`, `DemoSimulationLog`, `EbayCategoryMapping` (`channels/ebay/entities`) |
| integrations/ebay | `ConnectedEbayAccount`, `EbayAccountMarketplace`, `EbayOauthToken`, `EbayBusinessPolicy`, `EbayHostedImage`, `EbayListingJob`, `EbayListingJobTarget`, `EbayListingChannel`, `EbayListingSyncLog`, `EbayApiAuditLog`, `EbayApiError`, `InternalStore`, `InventoryMovement`, `ListingActionLog`, `ListingStoreOverride` |
| inventory | `InventoryEvent`, `InventoryLedger`, `StoreInventoryAllocation` |
| orders | `Order`, `OrderItem` |
| dashboard | `AuditLog`, `DashboardCache`, `SalesRecord` |
| settings | `TenantSetting`, `PricingRule`, `ShippingProfile` |
| client-settings | `ClientSettings` |
| storage | `ImageAsset` |
| notifications | `Notification` |
| common/feature-flags | `FeatureFlag` |

> **Removed 2026-12-19** (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)): `IngestionJob` (`ingestion_jobs`), `AiResult` (`ai_results`), the Motors Intelligence entities (`motors_products`, `product_candidates`, `extracted_attributes`, `validation_results`, `review_tasks`, `listing_generations`, `correction_rules`, `ebay_aspect_requirements`, `motors_feedback_logs`), `AutomationRule` (`automation_rules`) and `ListingTemplate` (`listing_templates`). Migration `1794000000000-RemoveUnusedFeatures` deletes their permissions and drops those 13 tables only if all are empty (otherwise it drops nothing and raises a NOTICE). `EbayCategoryMapping` (`ebay_category_mappings`) is kept and now lives in `backend/src/channels/ebay/entities/`.

## Migrations

Location: `backend/src/migrations/` (21 files), table `typeorm_migrations`.
`migrationsTransactionMode: 'each'` — each migration commits independently so a
later failure doesn't roll back earlier ones.

Phased history (chronological by timestamp prefix):

| Migration | Theme |
|-----------|-------|
| `…990-ListingRecordsBase`, `…999-InitialSchema` | Base listing tables + initial schema |
| `Phase1SafeFoundations` | Foundational tables |
| `Phase2AutomationAndTemplates` | Automation + templates |
| `Phase3PriceTypesMigration` | Price column type fixes |
| `Phase3ComplianceSatellite` | Compliance tables |
| `Phase3Partitioning` | Partitioning |
| `Phase3DeprecateChannelListings` | Channel listing deprecation |
| `Phase3MultiTenant` | Multi-tenant columns |
| `Phase4MultiStoreFoundation` | Multi-store base |
| `MotorsIntelligenceSystem` | Motors AI pipeline tables |
| `1772145877171-Migration` | Generated migration |
| `CatalogImportSystem` | Catalog import tables |
| `Phase1UpgradeSchema`, `Phase2VinCache` | Upgrade + VIN cache |
| `ListingRecordsSearchVectorTrigger` | Full-text search vector trigger |
| `EbayMultiAccountIntegration`, `EbayMultiStoreExtensions` | eBay multi-account/store |
| `ListingOptimizationPipeline` | Optimization pipeline tables |
| `RbacFoundation` | Roles/permissions tables |
| `ClientSettings` | White-label client settings |
| `AddOriginToListingRecords` (1789200000000) | Adds `listing_records.origin` (`add_part`/`pipeline_import`), replacing the `sourceFileName === 'warehouse-intake'` sentinel-string pattern |

Note: this table was last reconciled before several later migrations (e.g.
`AddWeightToListingRecord`, `BackfillTeamIdOnListingRecords`,
`AddEnrichmentRetryTrackingToListingRecords`,
`CreateWarehouseIntakeRowSequence`) — treat `backend/src/migrations/` as the
source of truth for the full list.

Commands (run from `backend/`):

```bash
npm run migration:generate   # build + generate from entity diff
npm run migration:run        # apply pending
npm run migration:revert     # revert last
npm run migration:show       # status
```

A PowerShell helper exists: `scripts/run-migrations.ps1`.

### Parts Search events (2026-10-27)

`1791600000000-CreatePartsSearchEvents` creates `parts_search_events` (see DATABASE_MAP). Its timestamp is above every migration recorded in production; production also has `1791200000000`–`1791400000000` Primemotive migrations that are not in `main`.

### Fashion batch publish (2026-11-09)

Migration `1791700000000-CreateFashionBatchPublish` adds `fashion_listing_pipeline` (PK
`catalog_product_id`, per-listing pipeline state, issues, images, eBay IDs),
`fashion_publish_batches`, `fashion_publish_batch_items` (unique `batch_id, catalog_product_id`) and
`fashion_compliance_configs` (PK `organization_id`). Additive only. The pipeline also writes
`catalog_products.vertical_attributes._ebayMasterUrls` and `_ebayMasterSourceUrls` (flat string arrays; see the 2026-11-09 correction in [FASHION_BATCH_PUBLISH.md](FASHION_BATCH_PUBLISH.md)). See
[FASHION_BATCH_PUBLISH.md](FASHION_BATCH_PUBLISH.md).

### Fashion Publish Studio (2026-11-29)

2026-12-03: migration `1792600000000-FashionStudioSkipAi` adds `fashion_publish_batches.skip_ai boolean` (run without the AI check).

2026-12-03: migration `1792500000000-FashionStudioUpsert` adds `fashion_publish_batches.on_existing`
(`update` | `skip`, default `skip`) and `update_fields text[]` (parts an update sends), and
`fashion_publish_batch_items.action` (`create` | `update`) and `changes jsonb` (before and after).

2026-12-01: migration `1792400000000-FashionStudioAiFix` adds `fashion_publish_batches.ai_fix boolean`
(the AI fixer answers the run's issues), `ai_fix_round int` (automatic follow-up number, max 2) and
`fashion_publish_batch_items.ai_fixed boolean` (the fixer changed the listing in that batch).

2026-11-30: migration `1792300000000-FashionStudioMultiStore` adds `fashion_publish_batches.run_group_id`
(partial index), `next_batch_id`, `policy_overrides jsonb` and `requested_product_ids uuid[]`, and the
batch status `waiting`, for Studio runs over several stores/marketplaces with chosen policies.

Migration `1792200000000-FashionPublishStudio` adds `fashion_enrichments` (one row per Claude check of
a Fashion canonical: fingerprint / applied fingerprint, validated output, web citations, usage,
applied fields and before-values for rollback). It also adds `fashion_publish_batches.mode`
(`next_n` | `studio`), `update_live_product_ids`, `parent_batch_id`;
`fashion_listing_pipeline.enrichment_id`, `live_snapshot` (live inventory item + offer saved before
a revise); `fashion_reviews.approval_source` (`human` | `ai_auto`). New pipeline states `ENRICHING`,
`SKIPPED`, `PAUSED` (varchar, no constraint). Additive only. The Studio also writes
`vertical_attributes._studioFixedFields` and `_studioRemovedImageUrls`. See
[FASHION_PUBLISH_STUDIO.md](FASHION_PUBLISH_STUDIO.md).

## Seed data

- `listingpro.dump` (repo root) is restored into a fresh Postgres volume by
  `docker/postgres/init/01-restore-listingpro.sh` on first init. If absent,
  migrations create the schema.
- RBAC roles/permissions seeded from `rbac/permission-registry.ts` via
  `RbacSeedService` (see [auth-rbac.md](auth-rbac.md)).
- Demo seed scripts: `backend/src/scripts/seed-rbac.ts`, `seed-demo-ebay.ts`.

## Multi-tenant / org scoping

- Internal tenancy via `Organization` / `OrganizationMember` (auth module).
  `Phase3MultiTenant` added tenant columns. New users get a default org
  (`UserOrganizationService.ensureDefaultForUser`).
- eBay "stores"/"accounts" (`ConnectedEbayAccount`, `Store`, `InternalStore`) are
  a separate, marketplace-side concept — **not** the same as internal orgs.
- **Needs verification**: extent of row-level tenant isolation enforced in
  queries (the historical audit flagged inconsistent scoping).

## Known DB risks

See `docs/FULL_SYSTEM_AUDIT_AND_ROADMAP.md` (prior audit) and
[/docs/handover/risk-register.md](../handover/risk-register.md):
TEXT-typed price/quantity columns, missing foreign keys, dual channel-mapping
tables, and some tables historically created outside migrations.

## eBay account deletion queue (2026-12-06)

`ebay_account_deletion_requests` (migration `1792900000000-EbayAccountDeletionRequests`) holds verified eBay Marketplace Account Deletion notifications as `pending`. It stores the eBay username, user id and EIAS token needed for erasure. Details and the buyer-data map: `docs/DATABASE_MAP.md`, `docs/operations/EBAY_ACCOUNT_DELETION.md`.

## Store list tables (2026-12-21)

Migrations `1794300000000-CreateStoreLists` and `1794300000001-PublishedListingsStoreSkuIndex`:
- `team_stores` (team_id → teams, store_id → stores, created_by): the stores a team runs; members get `operate` access. Primary key (team_id, store_id).
- `store_list_items` (organization_id, store_id, catalog_product_id, source picked|existing, added_by, live_status none|live|ended, ebay_item_id, live_price, live_currency, live_quantity, live_checked_at). Unique (store_id, catalog_product_id).
- `store_list_events` (organization_id, store_id, catalog_product_id, actor_user_id, action, detail): audit trail.
- Index `idx_epl_store_sku_active` on `ebay_published_listings` (store_id, sku) for active rows.
- Release 2 (migration `1794410000000`): `store_price_rules` (store_id PK → stores, percent, amount, rounding none|0.99|0.95|whole, minimum, updated_by, updated_at) and new `store_list_items` columns for the typed price's PIM price, the last check, the last publish and the last price sent.
- Release 3 (migration `1794800000000`): `store_list_imports` (one import: store, file, status preview|applied|undone, who and when) and `store_list_import_rows` (one part: status ok|conflict|unchanged|refused, messages, before and after, new values, `previous` for the undo, outcome). `listing_store_overrides` gained `aspect_overrides` (jsonb, item specifics by name) and `condition_note_override`; publishing auto parts reads both.
- Release 4 (migration `1795000000000`): `store_designs` (store, name, `look` and `blocks` jsonb, `is_default` with one per store, `category_ids` text[], version, updated_by).
Rules: [docs/product/store-lists.md](../product/store-lists.md).

Store workspace (live since 2026-12-21 11:39 UTC): `store_photo_templates`, `store_photo_settings` (default template, closing photos), `store_photo_originals` (gallery before a template), `store_live_changes` (each change sent to a live listing, with the old values; one open per listing), `store_list_items.photo_template`, and index `idx_epl_store_workspace` on `ebay_published_listings`.

Store workspace, orders and returns (migration `1795200000000`, live since 2026-12-21 13:32 UTC): `store_order_actions` (each shipment, cancellation, refund and answer sent from the store page; `status` running, done, failed or unknown; one running per store and subject) and `orders.ship_by` (the date eBay wants the parcel sent).

Automatic messages (migration `1795900000000`, live 2026-12-26): `store_message_settings` (one row per store: off, test or on, and since when), `store_message_rules` (event, delay, text; removed ones keep `archived_at`), `store_messages` (one row per order and rule, unique; status queued, waiting, sending, sent, failed, unknown, skipped or test). `orders.shipment_checked_at`, `orders.delivery_checked_at` and `order_items.transaction_id` (eBay's sale number) belong to the parcel reads.

Reply drafts (migration `1796000000000`, live 2026-12-26): `store_reply_drafts` (per question: topic, whether a person is needed and why, the draft, numbers to check, what was sent, when and by whom; never the buyer's own text) and `store_message_settings.reply_drafts` (per store, default false).

Orders on the warehouse sheets (migration `1796200000000`, live 2026-12-26): `warehouse_order_sheets` (one per warehouse: Google Sheet, tab, mode off/test/on, automatic tracking, since when, last error) and `warehouse_order_lines` (one per order line: warehouse, status, box, sheet row, tracking, carrier, reason, who sent it; no buyer data).

## Virtual store tables (2026-12-15)

> **Unused since 2026-12-21** (store lists release 6). No code reads or writes them, and all four are empty on production. They are dropped in a later migration, so that rolling back the release stays possible.

Migration `1793700000000-CreateVirtualStores` (new tables only):
- `virtual_store_claims` (organization_id, user_id → users, catalog_product_id → catalog_products, qty_claimed, qty_sold, status active|released|expired|sold_out, expires_at, reminded_at, release_reason, released_by/at). Unique open claim per (user_id, catalog_product_id).
- `virtual_store_listings` (claim_id, catalog_product_id, store_id, ebay_account_id, marketplace_id, qty_listed, status pending|live|ended|failed|sold_out, job_id, last_error, access_flagged_at). Unique open row per (catalog_product_id, ebay_account_id, marketplace_id) and per (claim_id, store_id).
- `virtual_store_sales` (order_item_id PK → order_items, claim_id, listing_id, qty): each order line is applied once.
- `virtual_store_events` (organization_id, claim_id, actor_user_id, action, detail jsonb): audit trail.
Also written by the feature: `listing_store_overrides.quantity_override/price_override`, and `catalog_products.quantity` when a claimed unit sells. Rules: [docs/product/virtual-stores.md](../product/virtual-stores.md).

## Salvage OS product sync (`1795500000000`)

`salvageos_sync`: one row per SKU sent to (or found in) Salvage OS. See
[SALVAGEOS_PRODUCT_SYNC.md](SALVAGEOS_PRODUCT_SYNC.md).

## Page-load indexes (migration `1796500000000-PageLoadIndexes`, on production since 2026-12-30)

- `idx_catalog_fashion_hidden` on `catalog_products`: only the captured Fashion rows not yet added to the catalogue. `CatalogWorkspaceService.baseQuery` excludes them with `NOT IN`; its predicate must stay identical to the index's.
- `idx_catalog_fashion_visible` on `catalog_products`: for releases that still check those flags row by row.
- `idx_catalog_fashion_intake_batch` on `catalog_products`: Fashion rows by intake batch.
- `idx_epl_overview_active` on `ebay_published_listings`: covers the hourly all-verticals snapshot (173 s to 60 s in the first real run, with almost no disk reads; the rest is processor time). Since the grouped query of 2026-12-30: the job groups by the start of `listing_url` before the host pattern and site rules, 51 s to 1.6 s. Keep the pattern and `LISTING_SITE_SQL` out of the per-listing level.

Postgres does not count the cost of reading a large JSON value, so do not filter whole-catalogue queries on `vertical_attributes` row by row.
