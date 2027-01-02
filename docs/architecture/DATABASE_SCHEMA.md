# Database Schema

`pim_draft_batches` groups local draft plans by organization, store and a hash of sorted unique SKUs. `pim_draft_rows` stores the matched product, staged SKU, reviewer, notes and reviewed content version. These tables record planning decisions for local catalog products.

**Auto Parts PIM migration `1793400000000`** adds nullable `pim_stock_source`, `pim_production_type`, `pim_produced_on`, `pim_stocked_on`, `pim_part_class`, `pim_engine_condition` and `pim_bin_reference` to `catalog_products`, plus `pim_review_state` and `pim_review_evidence`. The source/date and normalized part-number indexes support reporting and lookup. The review trigger resets inspection evidence on changes to listing identity, part type, condition, description, photos or fitment. `pim_inquiries` stores the organization, connector event ID, part number, optional decoded vehicle and receipt timestamp. Its primary key is `(organization_id, event_id)`.


## MotoArk lifecycle additions (deployed 2026-11-03)

Migration `1791500000000-MotoarkOrderLifecycle` adds `primemotive_sale_receipts`
(organization/event primary key), `motoark_order_events` (durable payload hash,
state, retry/result), `motoark_orders` (organization/external-order uniqueness,
generic-order link, version and financial balances), `motoark_order_lines`
(stable external line, inventory/generic-line links, shipped/cancelled limits),
`motoark_returns` (requested/received/restocked/disposed balances and physical
unit identity), and `motoark_refunds` (unique refund ID and positive amount).
Domain processing writes these tables and the existing warehouse ledger in
one transaction; no schema synchronization is used.

Migration `1791600000000-PrimemotiveOrderedChanges` adds bigint listing
`revision`, nullable promoted change `sequence`, a sequence allocator, cursor
and pending-delivery indexes, and replacement change/revision triggers. The
old capture function is retained for rollback. Existing events are promoted
in bounded batches after their source transactions commit. See
[schema behavior and deployment limits](MOTOARK_ORDER_LIFECYCLE.md).

> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Source**: Consolidated from `docs/DATABASE_MAP.md` (513 lines, entity-focused) and `docs/architecture/database.md` (108 lines, engine/ORM config focused) — 2026-05-29. Updated: 2026-06-11.

---

## Engine & Access Layer

- **Database**: PostgreSQL 16 (`postgres:16-alpine` in Docker). Default DB name `listingpro`.
- **ORM**: TypeORM 0.3 via `@nestjs/typeorm`.
- **Driver**: `pg`. Connection pool: `DB_POOL_MAX=20`, `DB_POOL_MIN=5`, 30s idle, 5s connect, 30s statement timeout.
- **Runtime config**: `app.module.ts` `TypeOrmModule.forRootAsync`.
- **CLI/migration config**: `backend/src/data-source.ts`.

> `synchronize` defaults to **false** (`DB_SYNCHRONIZE`). Schema changes must go through migrations. `DB_MIGRATIONS_RUN=true` runs pending migrations on boot.

### Connection Configuration

```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: 5432,
  username: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME || 'listingpro',
  autoLoadEntities: true,
  synchronize: false,
  migrationsRun: true,
  migrations: [__dirname + '/migrations/*{.ts,.js}'],
  migrationsTransactionMode: 'each',
  extra: { max: 20, min: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, statement_timeout: 30000 }
}
```

---

## Entities (82 Entity Files, 78 Unique Tables)

Grouped by module:

| Module | Key Entities |
|--------|-------------|
| auth | `User` (`users`), `Organization`, `OrganizationMember` |
| rbac | `Role`, `Permission`, `RolePermission`, `UserRoleAssignment` |
| listings | `ListingRecord`, `ListingRevision`, `ListingCompliance`, `EbayOffer`, `EbayCategory`, `MasterProduct`, `CompetitorPrice`, `CrossReference`, `MarketSnapshot`, `ExportRule` |
| catalog-import | `CatalogImport`, `CatalogImportRow`, `CatalogProduct`, `ComplianceAuditLog` |
| fitment | `FitmentEngine`, `FitmentMake`, `FitmentModel`, `FitmentSubmodel`, `FitmentYear`, `PartFitment`, `VinCache` |
| ingestion | `PipelineJob` |
| channels | `ChannelConnection`, `ChannelListing`, `ChannelWebhookLog`, `ListingChannelInstance`, `Store`, `AiEnhancement`, `DemoSimulationLog`, `EbayCategoryMapping` (`channels/ebay/entities`) |
| integrations/ebay | `ConnectedEbayAccount`, `EbayAccountMarketplace`, `EbayOauthToken`, `EbayBusinessPolicy`, `EbayHostedImage`, `EbayListingJob`, `EbayListingJobTarget`, `EbayListingChannel`, `EbayListingSyncLog`, `EbayApiAuditLog`, `EbayApiError`, `InternalStore`, `InventoryMovement`, `ListingActionLog`, `ListingStoreOverride` |
| inventory | `InventoryEvent`, `InventoryLedger`, `StoreInventoryAllocation` |
| orders | `Order`, `OrderItem` |
| dashboard | `AuditLog`, `DashboardCache`, `SalesRecord` |
| settings | `TenantSetting`, `PricingRule`, `ShippingProfile` |
| client-settings | `ClientSettings` |
| storage | `ImageAsset`, `ImageDriveFolder`, `ImageDriveAsset` |
| notifications | `Notification` |
| common/feature-flags | `FeatureFlag` |

> **Removed 2026-12-19** (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)): `IngestionJob` (`ingestion_jobs`), `AiResult` (`ai_results`), the Motors Intelligence entities (`motors_products`, `product_candidates`, `extracted_attributes`, `validation_results`, `review_tasks`, `listing_generations`, `correction_rules`, `ebay_aspect_requirements`, `motors_feedback_logs`), `AutomationRule` (`automation_rules`) and `ListingTemplate` (`listing_templates`). Migration `1794000000000-RemoveUnusedFeatures` deletes their permissions and drops those 13 tables only if all are empty (otherwise it drops nothing and raises a NOTICE). `EbayCategoryMapping` (`ebay_category_mappings`) is kept and now lives in `backend/src/channels/ebay/entities/`.

---

## Core Entity Details

### Auth Module

#### `users` (User)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `email` | varchar(200) | Unique |
| `passwordHash` | text | `select: false` |
| `name` | varchar(200) | Nullable |
| `role` | varchar(20) | Legacy enum: super_admin, admin, manager, user, viewer |
| `active` | boolean | Default: true |
| `lastLoginAt` | timestamptz | Nullable |

**Indexes**: `email` (unique)

### RBAC Module

| Table | Key Columns |
|-------|------------|
| `roles` | `id`, `slug` (unique), `name`, `description`, `isSystem` |
| `permissions` | `id`, `key` (unique, module.action format), `label`, `module` |
| `role_permissions` | `roleId` FK, `permissionId` FK |
| `user_role_assignments` | `userId` FK, `roleId` FK, `assignedBy` FK |

### Listings Module

#### `listing_records` (ListingRecord) — Primary table, 76+ columns

One SKU is one record, ignoring letter case and surrounding whitespace (migration `1796300000000-UniqueSkuGuards`): unique `uq_catalog_sku_ci` on `catalog_products`, unique `uq_listing_sku_ci_active` on active `listing_records` per marketplace (no marketplace counts as one), and triggers on `pim_products` that skip a new case variant with a warning. To undo the 2026-12-30 cleanup, clear `deletedAt` for the ids in `sku_dedupe_retired_listings_20261230` (drop `uq_listing_sku_ci_active` first).

Index `idx_listing_records_lower_sku` on `lower("customLabelSku") text_pattern_ops` (migration `1794100000000-ListingRecordsLowerSkuIndex`, created `CONCURRENTLY`, 2026-12-20). It serves the Catalog search's whole-SKU fast path (equality and prefix match).

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | PK |
| `organizationId` | uuid | Multi-tenant |
| `customLabelSku` | text | SKU |
| `categoryId` | text | eBay category ID |
| `title` | text | Listing title |
| `startPrice` | text | ⚠️ Legacy TEXT column — prefer `startPriceNum` |
| `quantity` | text | ⚠️ Legacy TEXT column — prefer `quantityNum` |
| `startPriceNum` | numeric(12,2) | Numeric version (preferred) |
| `quantityNum` | int | Numeric version (preferred) |
| `conditionId` | text | eBay condition |
| `description` | text | HTML description |
| `status` | varchar(20) | draft, ready, published, sold, delisted, archived |
| `version` | int | Optimistic locking |
| `deletedAt` | timestamptz | Soft delete |
| `ebayListingId` | varchar(64) | eBay item ID |
| `searchVector` | tsvector | Full-text search (DB-managed trigger) |

**Indexes**: SKU, categoryId, title, brand, condition, type, source file, org, extractedMake, extractedModel, searchVector (GIN).

**SKU generation**: PostgreSQL sequence `sku_seq` (migration `1785200000000`). `allocateSku()` calls `nextval('sku_seq')` and formats as `BLA-XXXXX`. Atomic under concurrency; the Add Part intake flow retries generated-SKU conflicts.

**Warehouse intake source rows**: PostgreSQL sequence `warehouse_intake_row_seq` (migration `1789100000000`) allocates `sourceRowNumber` for `/listings/new` Add Part rows. This avoids `MAX(sourceRowNumber)+1` races against `uq_listing_source_row` when multiple users save intake parts at nearly the same time.

#### `listing_revisions` (ListingRevision)

`id`, `listingRecordId` FK, `version`, `data` (jsonb snapshot), `createdBy`, `createdAt`

### Catalog Import Module

#### `catalog_products` (CatalogProduct)

Index `idx_catalog_products_org_vertical_created` on `(organization_id, vertical, "createdAt" DESC, id)` (migration `1792000000000-CatalogProductsOrgVerticalCreatedIndex`, created on production with `CONCURRENTLY` on 2026-11-22). It serves the catalog list's default sort, counts, facets and summary. See [CATALOG_WORKSPACE.md](CATALOG_WORKSPACE.md).

Index `idx_catalog_products_org_vertical_lower_sku` on `(organization_id, vertical, lower(sku))` (migration `1793610000000-CatalogProductsLowerSkuIndex`, created `CONCURRENTLY`, 2026-12-14). It serves the catalogue **SKU list** filter (`lower(sku) = ANY(...)`).

Typed-search columns (migration `1792000000002-CatalogProductsSearchText`, 2026-11-22):
- `search_text` (text) is the search document: `concat_ws(' ', sku, title, brand, mpn, category_id, category_name, description, part_type, source_file, location, vertical_attributes::text)`.
- `search_trgm_count` (integer) is its number of distinct pg_trgm trigrams.
- Both are maintained by the BEFORE INSERT OR UPDATE trigger `trg_catalog_products_search_text` (function `catalog_products_search_text_update()`). The application never writes them.
- `idx_catalog_products_search_text_trgm` is a GIN `gin_trgm_ops` index on `search_text`.
- `idx_catalog_products_search_trgm_count` is on `(organization_id, vertical, search_trgm_count)`.
- The migration opts out of its transaction, backfills in batches of 500, and builds both indexes `CONCURRENTLY`. Revert it with `migration:revert -t none`.
- `catalog_products` triggers must never be disabled.

See [CATALOG_WORKSPACE.md](CATALOG_WORKSPACE.md) "Typed search".

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | PK |
| `sku` | varchar | Product SKU |
| `name` | text | Product name |
| `brand` | varchar | Brand |
| `categoryId` | varchar | Category ID |
| `mpn` | varchar | Manufacturer Part Number |
| `images` | jsonb | Array of image URLs |
| `attributes` | jsonb | Key-value attributes |
| `fitmentData` | jsonb | Vehicle fitment info |
| `status` | varchar | draft, active, discontinued |

### eBay Integration Module

#### `connected_ebay_accounts`
`id`, `organizationId`, `accountName`, `ebayUserId`, `environment` (SANDBOX/PRODUCTION), `isActive`, `connection_source` (native / sellerpundit)

#### `ebay_oauth_tokens`
`id`, `connectedEbayAccountId` FK, `accessToken` (encrypted), `refreshToken` (encrypted), `expiresAt`, `scope`

#### `internal_stores`
`id`, `connectedEbayAccountId` FK, `name`, `storeType`, `marketplaceId`, `isDefault`, `settings` (jsonb)

#### `ebay_hosted_images`
Store-scoped mapping from a source image URL to the eBay Picture Services URL
used by Inventory API and SellerPundit publishes. The unique
`(store_id, source_url)` key prevents repeated uploads; `expiration_date`
tracks eBay's unused-image expiration response so stale cache entries can be
replaced.

#### `ebay_published_listings` and `ebay_published_listing_changes`

`listing_site` (2026-12-22, migration `1795600000000`): the eBay site the listing is on (US, GB, DE, …; eBay Motors = US). `marketplace_id` is the store's own marketplace and is the same for all its listings. Index `idx_epl_org_site_status_updated`.
Partial index `idx_epl_catalog_product_id` on `(catalog_product_id) WHERE catalog_product_id IS NOT NULL` (migration `1792000000001-EbayPublishedListingsCatalogProductIndex`; created on production with `CONCURRENTLY` on 2026-11-22). Only about 38k of the table's 1.39M rows carry a catalog product, so the index is about 1 MB. It serves the catalog publication check and the foreign key to `catalog_products`, so catalog deletes no longer scan the whole table. The migration opts out of its transaction (`CONCURRENTLY`), and on a large table it should be provisioned out of band first.

The published-listing mirror includes `is_test_listing` (default `false`) to
identify synthetic integration fixtures. Migration
`1791400000000-PrimemotiveListingChangeFeed` adds the append-only change/outbox
table and a PostgreSQL trigger that records meaningful Primemotive listing
inserts, edits, ended rows, and deletes in the same transaction. Change rows
retain a listing snapshot so consumers can process removals after the mirror
row is no longer present. Delivery attempt, next-attempt, last-error, and
delivered timestamps support signed outbound webhook retries.

### Orders Module

#### `orders`
`id`, `channelOrderId`, `channel`, `status`, `buyerUsername`, `buyerEmail`, `totalAmount` numeric(12,2), `currency`, `shippingAddress` jsonb, `orderDate`

#### `order_items`
`id`, `order_id` FK, `listing_id` FK → listing_records, `external_item_id` (eBay `lineItemId`), `external_listing_id` (eBay item number, added 2026-11-18), `sku`, `title`, `quantity`, `unit_price` numeric(10,2), `total_price`, `fulfilled`, `inventory_item_id`, `stock_status`. Full column notes in [DATABASE_MAP.md](../DATABASE_MAP.md).

### Inventory Module

#### `inventory_ledger`
`id`, `listingRecordId` FK, `sku`, `quantity`, `reservedQuantity`, `availableQuantity`

#### `inventory_events`
`id`, `ledgerId` FK, `eventType`, `quantityChange`, `reason`, `referenceId`, `createdBy`

### Motors Intelligence Module

Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)). `motors_products`, `product_candidates` and the other Motors tables are dropped by migration `1794000000000-RemoveUnusedFeatures` when empty.

---

## Product Vertical Pilot Tables and Columns

`AddProductVerticals1790300000000` is additive and must be applied through
TypeORM migrations; `DB_SYNCHRONIZE` remains disabled.

- `stores.vertical_config` stores enabled/default/workflow vertical settings.
- `catalog_products.organization_id`, `vertical`, `vertical_attributes`, and
  `vertical_validation_status` carry explicit product routing and validation.
- `listing_records.vertical` and `vertical_attributes` preserve the same
  routing at the source-listing boundary.
- `catalog_imports.vertical`, `pipeline_jobs.vertical`,
  `ebay_listing_job_targets.vertical`, and `ebay_listing_channels.vertical`
  keep background work and publish state vertical-aware.
- `product_families` groups non-automotive products for variation publishing;
  `product_variants` stores SKU-level price, quantity, identifiers, images, and
  variation attributes; `variant_marketplace_mappings` stores per-account
  offer/listing state; and `product_marketplace_categories` caches
  marketplace/category/aspect/condition metadata.

Legacy rows may remain null and resolve to automotive in application code.
## Migrations

Location: `backend/src/migrations/` (27 files). `migrationsTransactionMode: 'each'`.

| Migration | Theme |
|-----------|-------|
| `ListingRecordsBase`, `InitialSchema` | Base listing tables + initial schema |
| `Phase1SafeFoundations` | Foundational tables |
| `Phase2AutomationAndTemplates` | Automation + templates |
| `Phase3PriceTypesMigration` | Price column type fixes |
| `Phase3ComplianceSatellite` | Compliance tables |
| `Phase3Partitioning` | Partitioning |
| `Phase3DeprecateChannelListings` | Channel listing deprecation |
| `Phase3MultiTenant` | Multi-tenant columns |
| `Phase4MultiStoreFoundation` | Multi-store base |
| `MotorsIntelligenceSystem` | Motors AI pipeline |
| `CatalogImportSystem` | Catalog import tables |
| `Phase1UpgradeSchema`, `Phase2VinCache` | Upgrade + VIN cache |
| `ListingRecordsSearchVectorTrigger` | Full-text search trigger |
| `EbayMultiAccountIntegration`, `EbayMultiStoreExtensions` | eBay multi-account/store |
| `ListingOptimizationPipeline` | Optimization pipeline |
| `RbacFoundation` | Roles/permissions tables |
| `ClientSettings` | Client settings |
| `SellerPunditExtensions` | SellerPundit integration |
| `AddAiEnhancementConfidenceScore` | AI enhancement confidence |
| `AiRunLogsAndRoutingPolicy` | AI routing system |
| `AddComplianceScoreToAiRunLogs` | AI compliance scoring |
| `AddListingRecordPipelineMarketplace` | Pipeline marketplace |
| `AddOptimizationByMarketplace` | Optimization marketplace |

Commands (`backend/`):
```bash
npm run migration:run        # apply pending
npm run migration:generate   # generate from entity diff
npm run migration:revert     # revert last
npm run migration:show       # status
```

## Seed Data

- `listingpro.dump` restored on first Postgres volume init
- RBAC roles/permissions seeded from `permission-registry.ts` via `RbacSeedService` (`RBAC_SYNC_PERMISSIONS=true`)
- Demo seed scripts: `backend/src/scripts/seed-rbac.ts`, `seed-demo-ebay.ts`
- Demo users created from `DEFAULT_*_EMAIL` / `DEFAULT_*_PASSWORD` env vars when `SEED_DEMO_USERS=true`

## Multi-Tenant / Org Scoping

Internal tenancy via `Organization` / `OrganizationMember`. `Phase3MultiTenant` added tenant columns. eBay "stores"/"accounts" are a separate marketplace-side concept — **not** the same as internal orgs. Row-level tenant isolation is inconsistent per prior audit.

## Known DB Risks

- TEXT-typed price/quantity columns (prefer `*Num` columns)
- Missing foreign keys on some entity relationships
- Dual channel-mapping tables (`channel_listings` + `listing_channel_instances`)
- Some tables historically created outside migrations
- Full list: [/docs/context/KNOWN_ISSUES.md](../context/KNOWN_ISSUES.md)

## Query Patterns

### Multi-tenant Queries
```typescript
const listings = await listingRepo.find({
  where: { organizationId: currentUser.organizationId }
});
```

### Soft Deletes
Entities with `@DeleteDateColumn` automatically exclude soft-deleted rows. Use `withDeleted: true` to include them.

### Full-text Search
`listing_records` has `searchVector` tsvector column with DB-level trigger updating on title/description changes.

---

*Consolidated & reorganized: 2026-06-06. Updated: 2026-06-11.*

## Fashion vertical schema (2026-09-09)

The additive vertical migration adds explicit vertical and vertical_attributes fields to catalog/listing/import/job tables, per-store vertical_config, and product family/variant/category metadata tables. Fashion garment identification stores category-aware clothing/footwear/accessory attributes plus `_` review-metadata keys (`_suggestedKeys`, `_confirmedKeys`, `_analysisStatus`, and related flags) in `catalog_products.vertical_attributes` JSON; underscore-prefixed keys are stored as-is and are not camel-cased. No additional table or migration was required. Migration 1790400000000-CreateFashionWorkspaceSecurity adds fashion_reviews with organization_id, catalog_product_id, status, authenticity_confirmed, private evidence_keys, reviewer, notes, and timestamps. Evidence keys are never returned by public listing payloads.

CatalogProduct retains the existing global SKU uniqueness constraint during the pilot. Fashion endpoints reject an existing SKU rather than overwriting another vertical. DB_SYNCHRONIZE remains disabled; neither vertical migration has been run by this implementation.

### Artistic Server Fashion import (2026-10-21)

The importer stores the source format marker, original item specifics, source measurements and unit-review state, source marketplace/channel identifiers, source image URLs, and mirror counts/status in the existing `catalog_products.vertical_attributes` JSONB value. Unknown eBay item specifics are paired in `customAspectNames` / `customAspectValues` so they remain editable and can be included in Fashion publishing. Imported images replace the catalog gallery URLs with application S3 WebP URLs once copied successfully. No table, column, or migration is added.

### Fashion quick capture (2026-09-28)
Migration `1791000000000-CreateFashionIntake` (additive):
- `fashion_warehouses` — `id` uuid PK, `organization_id` uuid, `code` varchar(40) (unique per organization via `uq_fashion_warehouses_org_code`), `name` varchar(120), `country_code` varchar(2) null, `active` boolean default true, `created_at`, `updated_at`.
- `fashion_sku_counters` — PK (`organization_id`, `batch` varchar(20)), `last_value` integer, `updated_at`. Advanced with `UPDATE … RETURNING` / `INSERT … ON CONFLICT DO UPDATE … RETURNING`.
New measurement keys and `_intake*`, `_warehouse*`, `_photoRoles` (`role:url` entries), `_sizeChartImageUrl` meta keys live in `catalog_products.vertical_attributes`. See docs/architecture/FASHION_QUICK_CAPTURE.md.
Fashion staged intake and activity reporting (2026-10-09) reuse `catalog_products.vertical_attributes` and existing `listing_action_logs`; there is no added table or migration. `_catalogAdded`, `_catalogAddedBy`, and `_catalogAddedAt` track the handoff into the shared Fashion Catalog. `_intakeCreatedBy` / `_createdByUserId` identify the uploader when available. The `fashion.intake.catalog_added` action log records the handoff actor and time. Photo objects are canonical WebP; reports read attributes from JSONB and publication/policy history from existing eBay listing job targets.
Fashion catalogue-export imports also reuse `catalog_products.vertical_attributes` JSONB: source marketplace/channel provenance, item-specific name/value arrays, original measurement JSON, measurement-unit review state, and WebP mirror counts/status live alongside curated Fashion fields. After the image-mirror step succeeds, `catalog_products.image_urls` contains only application WebP URLs for this source format. No table, column, index, or migration is added; publish validation checks the JSONB mirror status and unresolved measurement unit before allowing an imported row to publish.
## Business & Industrial vertical schema (2026-09-09)

Migration `1790500000000-BusinessIndustrialWorkspaceSecurity` adds three
organization-scoped tables: `business_industrial_reviews` for provenance,
specification, testing, restricted-category, evidence, and risk decisions;
`business_industrial_units` for serialized inventory with private serials kept
out of public listing payloads; and `business_industrial_incidents` for verified
counterfeit, intellectual-property, product-safety, recall, and other
enforcement signals. Unique organization/product and organization/serial/event
constraints make review and incident ingestion idempotent.

The migration is additive and is not run by this change. Remote eBay takedown
attempts are recorded as structured incident targets for authorized manual
completion; local quarantine is immediate and fail-closed.

## B&I Drive pilot projection (2026-09-11)

The public-folder pilot intentionally adds no new tables or columns. It reuses
the image-intake job/group/asset tables above, the existing ai_run_logs
aggregation for token/cost reporting, and the existing catalog_products records
created by B&I draft application. Each created draft is also mirrored to the
existing organization-scoped listing_records table with
vertical=business_industrial, status=draft, the WebP image URLs, and the
enrichment payload. This keeps the pilot visible in the shared Inventory
workbench while preserving the normal review and eBay publish gates.

## B&I image intake schema (2026-09-10)

Migration `1790800000000-CreateBusinessIndustrialImageIntake` adds three
organization-scoped tables. `business_industrial_image_intake_jobs` tracks the
folder upload and sequential worker progress. `business_industrial_image_intake_groups`
stores one base part per run, all raw instance folder names/suffixes, AI
identification, confidence, category suggestions, item-specific metadata,
warnings, and the linked B&I draft. `business_industrial_image_intake_assets`
stores source folder/path and B&I-owned S3/CDN metadata for each image.

The group uniqueness key is `(job_id, base_part_normalized)` and the asset key
is `(job_id, relative_path)`. All three tables cascade from the organization;
assets are never read through the legacy global Image Drive tables. The
migration is additive and requires the normal production migration approval.

## Warehouse inventory schema (2026-10-05)

Migration `1791100000000-CreateWarehouseInventory` (additive). The design is in [WAREHOUSE_INVENTORY.md](WAREHOUSE_INVENTORY.md).

| Table | Purpose / key constraints |
|---|---|
| `warehouses` | `UNIQUE(organization_id, code)`; one `is_default` per org (partial unique); `ebay_merchant_location_key`; `legacy_fashion_warehouse_id` |
| `warehouse_locations` | Bins; `UNIQUE(warehouse_id, code)`; type storage/receiving/staging/returns/quarantine; `external_source`/`external_id` (2026-12-19, SellerPundit rack/shelf/bin, `UNIQUE(warehouse_id, external_source, external_id)`) |
| `item_locations` | (2026-12-19; `sales_from`, generated `sku_key` and source `warehouse_sheet` added 2026-12-26 by `1796100000000-WarehouseSheets`) Where each SKU sits: `sku`, `parent_sku`, `warehouse_id`, `location_id` (nullable), `batch_no`, `source_quantity` (snapshot), `source`, `external_id` (`UNIQUE(organization_id, source, external_id)`), `edited_in_omni_at`, `needs_push`. Not part of the stock ledger. Migration `1793900000000-CreateItemLocations` |
| `item_location_events` | (2026-12-19) Append-only history of item location changes |
| `suppliers` | `UNIQUE(organization_id, code)`; `supports_dropship`, `default_lead_time_days` |
| `inventory_items` | SKU master; `UNIQUE(organization_id, sku)`; nullable FKs to `catalog_products`, `listing_records`, `product_variants`; `tracking_mode`, `sourcing_mode`, weighted-average `unit_cost` |
| `inventory_items.pim_product_id` | (2026-12-22, migration `1795400000000`) nullable FK to `pim_products`, `ON DELETE SET NULL`; unique per organization. Set only by `POST /api/stock/pim-link` |
| `inventory_item_sources` | Supplier offer per item; `UNIQUE(inventory_item_id, supplier_id)`; `fulfillment_mode` ship_to_warehouse/dropship |
| `stock_levels` | Projection; `UNIQUE NULLS NOT DISTINCT (inventory_item_id, warehouse_id, location_id)`; CHECKs non-negative and `reserved + damaged <= on_hand`; `available` generated |
| `inventory_units` | Serial/one-off units; unique private serial per org; `source_ref` (e.g. `bi_unit:<id>`) |
| `stock_documents` / `stock_document_lines` | receipt/transfer/adjustment/count/purchase_order; numbers from `stock_document_seq` (`RCV-`, `TRF-`, `ADJ-`, `CNT-`, `PO-`) |
| `stock_movements` | Append-only ledger (trigger `trg_stock_movements_append_only`; purge needs `SET LOCAL stock.allow_purge = 'on'`); unique `idempotency_key`; `operation_key` |
| `stock_reservations` | Per order line / bin / unit; active → picked → shipped / released |
| `procurement_requests` | open → ordered → received / dropshipped → fulfilled / cancelled; links to PO and PO line, order and order line |
| `store_warehouse_links`, `store_stock_policies` | Store ↔ warehouse priority; push (default off), buffer, max, sourced-quantity cap |
| `channel_stock_sync_state` | PK (store_id, inventory_item_id); dirty flag = outbox; desired/pushed/channel qty |
| `user_warehouse_assignments` | Optional per-user warehouse restriction |
| `order_items` (+2 cols) | `inventory_item_id`, `stock_status` |

Legacy `inventory_ledger`, `inventory_events`, `inventory_movements` and `store_inventory_allocations` are **superseded (2026-10-05)** but not dropped.

## Fashion capture additions (2026-10-09)

Migration 1791000000000-CreateFashionIntake adds organization-scoped fashion_warehouses and fashion_sku_counters. SKU counter uniqueness is scoped to organization and batch. Captured listing content is saved to the existing catalog_products table; capture source, batch, warehouse, photo-role, identification, uploader, and Catalog handoff metadata live in vertical_attributes JSONB. Explicit Catalog handoffs also append fashion.intake.catalog_added to listing_action_logs. No separate intake product table is used.

## MCP connector OAuth (2026-12-07)

Migration `1793000000000-McpOAuth` adds two tables:
- `mcp_oauth_clients` — dynamically registered OAuth clients (Claude, ChatGPT, …).
  - `client_id` is unique.
  - `client_secret_hash` holds a sha256 and is null for public clients.
  - Also stores `redirect_uris` (jsonb) and `token_endpoint_auth_method`.
- `mcp_oauth_tokens` — opaque access and refresh tokens, stored only as hashes.
  - `token_hash` is a unique sha256.
  - `kind` is `access` or `refresh`.
  - Also stores `client_id`, `scope`, `resource`, `expires_at`, `revoked_at` and `last_used_at`.
  - `user_id` references `users`, with ON DELETE CASCADE.
  - `grant_id` is shared by all tokens of one connection, so a connection can be revoked at once.
  - Indexed on `grant_id` and on (`user_id`, `created_at`).

Authorization codes are kept in Redis (`mcp:oauth:code:*`, 10 minutes), not in Postgres.

### WhatsApp assistant (2026-12-18)

- `wati_accounts` — connected WATI workspaces: `api_endpoint`, `api_token_enc` and `webhook_secret_enc` (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`), `webhook_secret_hash` (SHA-256, unique, webhook lookup), `mode` off/test/all, `is_active`, `test_numbers[]`, `handoff_emails[]`, `answer_assigned_chats` (migration `1793810000000`), limits, last webhook/test/error.
- `wati_conversations` — one row per (`account_id`, `wa_id`), cascade-deleted with the account: `status` bot/human, `lead_stage`, `customer_details` jsonb, handoff reason/summary/assignee/error, last inbound/reply times.
- `wati_messages` — `direction` in/out/note, unique inbound `wati_message_id`, `replied_at` (NULL = unanswered), `meta` (tool calls, usage, send errors). Cascade-deleted with the conversation.
See [MCP_SERVER.md](MCP_SERVER.md).

## Product Information Management tables (2026-12-13)

Migration `1793100000000-CreatePimTables`. Raw SQL through `DataSource`; there are no TypeORM entities for these tables.

| Table | Key | Notes |
|---|---|---|
| `pim_products` | `id` bigint identity, unique `sku` | Source fields, derived fields, `quality_score`, `ebay_status`, `issue_codes text[]`, `enriched jsonb`, `search_tsv`, `search_text` |
| `pim_product_part_numbers` | (`product_id`, `number`, `kind`) | Normalized numbers; btree on `number` (`text_pattern_ops`) |
| `pim_product_specifics` | (`product_id`, `name`, `value`) | Canonical English names; index (`name`, `value`) |
| `pim_product_issues` | (`product_id`, `code`) | `detail jsonb`; index on `code` |
| `pim_enrichment_suggestions` | `id`, unique (`product_id`, `field`, `rule`) | `status` pending / applied / rejected |
| `pim_analysis_runs` | `id` uuid | `summary jsonb` is the digest |
| `pim_import_batches` | `id` uuid | One row per import run |

Child tables reference `pim_products` with `ON DELETE CASCADE`. Trigger `trg_pim_products_search` (function `pim_products_search_update`) maintains `search_tsv` and `search_text` and fires only on writes to the searched columns. GIN indexes: `search_tsv`, `search_text` (trigram), `part_numbers`, `issue_codes`, `specifics`. Size after the December 2026 import: about 900 MB.

### PIM sources and fitment (2026-12-13, migration `1793200000000-PimProductSources`)

| Table / column | Notes |
|---|---|
| `pim_product_sources` | PK (`product_id`, `source`); `source` is `listing`, `catalog` or `record`. Brand, MPN, condition (new / used / remanufactured), category, photos (jsonb, ≤ 24), specifics (jsonb), description text, fitment count, listing and live-listing counts. Rebuilt by the source sync |
| `ebay_mvl_entries` | eBay's vehicle list, one release per marketplace. `EbayMvlStoreService` compares lower(make) and lower(model): index `idx_ebay_mvl_entries_names` (`release_id`, lower(make), lower(model), `year`), migration `1794700000000-MvlEntriesNameIndex` |
| `pim_product_fitments` | `year_from`, `year_to`, `make`, `model`, `trim`, `engine`, `source` (`listing`, `catalog`, `record`, `same_part`, `febest_ktype`, `mvl`). `mvl` rows are read from `ebay_mvl_entries` via `ebay_mvl_releases` (marketplace US, status active). `febest_ktype` rows come from `pim_supplier_ktypes` (sku, ktype: the FEBEST master file, loaded 2026-12-14; 3,171,178 pairs) joined to `ebay_mvl_entries.ktype`, for FEBEST products with no other fitment. Migration `1793300000000-AddPimSupplierKtypes`. Indexes (`product_id`, `year_from`, `year_to`) and (lower(make), lower(model), `year_from`) |
| `pim_products` | New: `fitment_count`, `fitment_year_from`, `fitment_year_to`, `fitment_makes` text[], `live_listings`. 2026-12-14: `stock_source varchar(40)`, the Source picker's business bucket (migration `1793500000000-AddPimStockSource`); NULL = not assigned. 2026-12-24: `selling_price numeric(12,2)` and `selling_currency varchar(3)`, both or neither (migration `1795700000000-AddPimSellingPrice`); NULL = `price` is also the selling price |

`pim_enrichment_suggestions.status` can also be `superseded`. New object only otherwise.

## photo_sheet_rows (2026-12-25, migration 1795800000000)

Rows of sheets uploaded in the pipeline: `pipeline_job_id`, `row_no`, `sku`, `part_key`, `data` (the parsed row), `folder_ids` (Image Drive), `status` (waiting, queued, done, review), `reasons`, `before` (listing as it was at upload).

## photo_folder_stickers (2026-12-30, migration 1796600000000)

SKUs read from the stickers of Image Drive folders on hold: `folder_id` (PK, cascades with the folder), `skus` text[], `read_through` (newest photo read), `claimed_at`, `attempts`. Reading makes no `photo_listing_items` row.

Migration `1796600100000-PhotoFolderDrafts` adds what fills the pipeline sheet: `facts` (from the photos), `drafts` (the rows, with the eBay listings found), `drafted_at`, `wanted_at` (a sheet was asked for), `wanted` (photos asked for and not read yet), `read_ids` (photos read), `issued` (cells as downloaded, by SKU), `exported` (when, by SKU), `error`; and `photo_sheet_rows.finish` (Sonnet's answer, so a retried job or the same row uploaded again does not pay again) with index `idx_photo_sheet_rows_job`.

## listing_reviews (2027-01-02)

A reviewer's mark on a part in the Catalog review list: `listing_id` (primary key), `status` (`reviewed` or `follow_up`), `reviewed_by`, `reviewed_at`. Kept apart from `listing_records` so marking a part does not change its version or history.
