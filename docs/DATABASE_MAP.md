> ⚠️ MOVED → [/docs/architecture/DATABASE_SCHEMA.md](architecture/DATABASE_SCHEMA.md) (2026-06-06)

# Database Map

> Comprehensive database schema reference for Omni Core.
> For TypeORM entities, see `backend/src/*/entities/`.
> For migrations, see `backend/src/migrations/`.

---

## Database Engine

- **PostgreSQL**: 16 (via `postgres:16-alpine` Docker image)
- **ORM**: TypeORM 0.3
- **Database Name**: `listingpro`
- **Migrations**: 21 files in `backend/src/migrations/`
- **Migration Table**: `typeorm_migrations`

### Connection Configuration

```typescript
// From app.module.ts
{
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: 5432,
  username: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME || 'listingpro',
  autoLoadEntities: true,
  synchronize: false,  // NEVER true in production
  migrationsRun: true, // Auto-run on boot
  migrations: [__dirname + '/migrations/*{.ts,.js}'],
  migrationsTransactionMode: 'each',
  extra: {
    max: 20,           // Connection pool max
    min: 5,            // Connection pool min
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
  }
}
```

---

## Entity Overview (~79 Entities)

### By Module

| Module | Entity Count | Key Entities |
|--------|--------------|--------------|
| auth | 3 | User, Organization, OrganizationMember |
| rbac | 4 | Role, Permission, RolePermission, UserRoleAssignment |
| listings | 10+ | ListingRecord, ListingRevision, ListingCompliance, EbayOffer, EbayCategory, MasterProduct, CompetitorPrice, CrossReference, MarketSnapshot, ExportRule |
| catalog-import | 4 | CatalogImport, CatalogImportRow, CatalogProduct, ComplianceAuditLog |
| fitment | 8 | FitmentEngine, FitmentMake, FitmentModel, FitmentSubmodel, FitmentYear, PartFitment, VinCache |
| ingestion | 1 | PipelineJob |
| channels | 8 | ChannelConnection, ChannelListing, ChannelWebhookLog, ListingChannelInstance, Store, AiEnhancement, DemoSimulationLog, EbayCategoryMapping (channels/ebay/entities) |
| integrations/ebay | 12 | ConnectedEbayAccount, EbayAccountMarketplace, EbayOauthToken, EbayBusinessPolicy, EbayListingJob, EbayListingJobTarget, EbayListingChannel, EbayListingSyncLog, EbayApiAuditLog, EbayApiError, InternalStore, InventoryMovement, ListingActionLog, ListingStoreOverride |
| inventory | 3 | InventoryEvent, InventoryLedger, StoreInventoryAllocation |
| orders | 2 | Order, OrderItem |
| dashboard | 3 | AuditLog, DashboardCache, SalesRecord |
| settings | 3 | TenantSetting, PricingRule, ShippingProfile |
| client-settings | 1 | ClientSettings |
| storage | 1 | ImageAsset |
| notifications | 1 | Notification |
| feature-flags | 1 | FeatureFlag |

> **Removed 2026-12-19** (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)): `IngestionJob` (`ingestion_jobs`), `AiResult` (`ai_results`), the Motors Intelligence entities (`motors_products`, `product_candidates`, `extracted_attributes`, `validation_results`, `review_tasks`, `listing_generations`, `correction_rules`, `ebay_aspect_requirements`, `motors_feedback_logs`), `AutomationRule` (`automation_rules`) and `ListingTemplate` (`listing_templates`). Migration `1794000000000-RemoveUnusedFeatures` deletes their permissions and drops those 13 tables only if all are empty (otherwise it drops nothing and raises a NOTICE). `EbayCategoryMapping` (`ebay_category_mappings`) is kept and now lives in `backend/src/channels/ebay/entities/`.

---

## Core Entity Details

### Auth Module

#### `users` (User)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `email` | varchar(200) | Unique, case-sensitive |
| `passwordHash` | text | `select: false` (never returned) |
| `name` | varchar(200) | Nullable |
| `role` | varchar(20) | Legacy enum: super_admin, admin, manager, user, viewer |
| `active` | boolean | Default: true |
| `lastLoginAt` | timestamptz | Nullable |
| `createdAt` | timestamptz | Auto-generated |

**Indexes**: `email` (unique)

#### `organizations` (Organization)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `name` | varchar | Organization name |
| `slug` | varchar | URL-friendly identifier |
| `createdAt` | timestamptz | Auto-generated |

#### `organization_members` (OrganizationMember)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `userId` | uuid | FK to users |
| `organizationId` | uuid | FK to organizations |
| `role` | varchar | Role within org |
| `joinedAt` | timestamptz | Auto-generated |

---

### RBAC Module

#### `roles` (Role)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `slug` | varchar | Unique identifier (super_admin, admin, etc.) |
| `name` | varchar | Display name |
| `description` | text | Role description |
| `isSystem` | boolean | System role vs custom |
| `createdAt` | timestamptz | Auto-generated |

**System Roles**: super_admin, admin, manager, staff, viewer, catalog_manager, listing_manager, ops_user

#### `permissions` (Permission)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `key` | varchar | Unique (module.action format) |
| `label` | varchar | Display name |
| `module` | varchar | Module/category |
| `description` | text | Description |

#### `role_permissions` (RolePermission)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `roleId` | uuid | FK to roles |
| `permissionId` | uuid | FK to permissions |

#### `user_role_assignments` (UserRoleAssignment)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `userId` | uuid | FK to users |
| `roleId` | uuid | FK to roles |
| `assignedBy` | uuid | FK to users (admin who assigned) |
| `assignedAt` | timestamptz | Auto-generated |

---

### Listings Module

#### `listing_records` (ListingRecord)

**Primary table for marketplace listings. 76+ columns.**

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable, multi-tenant |
| `sourceFileName` | text | Import source (real filename for pipeline imports; sentinel value `'warehouse-intake'`/`'manual'`/`'ai-ingestion'`/etc. for non-file origins — kept for lineage/debugging, no longer the source of truth for origin, see `origin` below) |
| `sourceFilePath` | text | File path |
| `origin` | varchar(20) | `'add_part'` \| `'pipeline_import'`. Added by `1789200000000-AddOriginToListingRecords`. Set explicitly at every creation site (single-part form, CSV/catalog import, AI-ingestion review, VIN search cache, marketplace clones — which propagate the source listing's `origin`). Replaces the old `sourceFileName === 'warehouse-intake'` string-comparison pattern used throughout `inventory-workbench.service.ts`. |
| `sheetName` | text | Default: 'Listings' |
| `sourceRowNumber` | int | Row in source file |
| `importedAt` | timestamptz | Auto-generated |
| `action` | text | eBay action (Add, Revise, etc.) |
| `customLabelSku` | text | SKU |
| `categoryId` | text | eBay category ID |
| `categoryName` | text | eBay category name |
| `title` | text | Listing title |
| `startPrice` | text | **Legacy TEXT column** |
| `quantity` | text | **Legacy TEXT column** |
| `startPriceNum` | numeric(12,2) | **Numeric version** (preferred) |
| `quantityNum` | int | **Numeric version** (preferred) |
| `conditionId` | text | eBay condition |
| `description` | text | HTML description |
| `format` | text | Listing format |
| `status` | varchar(20) | draft, ready, published, sold, delisted, archived |
| `version` | int | Version column (optimistic locking) |
| `deletedAt` | timestamptz | Soft delete |
| `updatedAt` | timestamptz | Auto-generated |
| `updatedBy` | uuid | User who last updated |
| `publishedAt` | timestamptz | When published |
| `ebayListingId` | varchar(64) | eBay item ID |
| `shopifyProductId` | varchar(64) | Shopify product ID |
| `extractedMake` | varchar(100) | AI-extracted vehicle make |
| `extractedModel` | varchar(100) | AI-extracted vehicle model |
| `searchVector` | tsvector | Full-text search (DB-managed) |

**Indexes**:
- `uq_listing_source_row` (sourceFileName, sheetName, sourceRowNumber) - Unique
- `idx_listing_sku` (customLabelSku)
- `idx_listing_category_id` (categoryId)
- `idx_listing_title` (title)
- `idx_listing_brand` (cBrand)
- `idx_listing_condition` (conditionId)
- `idx_listing_c_type` (cType)
- `idx_listing_source_file` (sourceFileName)
- `idx_listing_records_org` (organizationId)
- `idx_listing_origin` (origin)
- `idx_listing_extracted_make` (extractedMake)
- `idx_listing_extracted_model` (extractedModel)

**Note**: Price/quantity have both TEXT (legacy) and numeric (new) columns. Application should prefer `*Num` columns.

#### `listing_revisions` (ListingRevision)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `listingRecordId` | uuid | FK to listing_records |
| `version` | int | Version number |
| `data` | jsonb | Full listing data snapshot |
| `createdBy` | uuid | User who created revision |
| `createdAt` | timestamptz | Auto-generated |

#### `listing_compliance` (ListingCompliance)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `listingRecordId` | uuid | FK to listing_records |
| `complianceStatus` | varchar | Status enum |
| `issues` | jsonb | Array of compliance issues |
| `checkedAt` | timestamptz | When checked |

---

### Catalog Import Module

#### `catalog_products` (CatalogProduct)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable, multi-tenant |
| `sku` | varchar | Product SKU |
| `name` | text | Product name |
| `description` | text | Description |
| `brand` | varchar | Brand |
| `categoryId` | varchar | Category ID |
| `categoryName` | varchar | Category name |
| `mpn` | varchar | Manufacturer Part Number |
| `upc` | varchar | UPC code |
| `images` | jsonb | Array of image URLs |
| `attributes` | jsonb | Key-value attributes |
| `fitmentData` | jsonb | Vehicle fitment info |
| `status` | varchar | draft, active, discontinued |
| `createdAt` | timestamptz | Auto-generated |
| `updatedAt` | timestamptz | Auto-generated |
| `search_text` | text | Typed-search document, trigger-maintained (2026-11-22) |
| `search_trgm_count` | integer | Distinct trigrams in `search_text`, trigger-maintained (2026-11-22) |

*Outdated as of 2026-11-22: several rows above (`name`, `images`, `attributes`, `status`) do not match the current entity. The source of truth is `backend/src/catalog-import/entities/catalog-product.entity.ts` and [architecture/DATABASE_SCHEMA.md](architecture/DATABASE_SCHEMA.md).*

#### `catalog_imports` (CatalogImport)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable |
| `fileName` | text | Original filename |
| `filePath` | text | Storage path |
| `fileSize` | bigint | Size in bytes |
| `rowCount` | int | Total rows |
| `processedCount` | int | Successfully processed |
| `errorCount` | int | Errors encountered |
| `status` | varchar | pending, processing, completed, failed |
| `errorLog` | jsonb | Error details |
| `createdBy` | uuid | User who started import |
| `createdAt` | timestamptz | Auto-generated |
| `completedAt` | timestamptz | When finished |

---

### eBay Integration Module

#### `connected_ebay_accounts` (ConnectedEbayAccount)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable |
| `accountName` | varchar | Display name |
| `ebayUserId` | varchar | eBay username |
| `environment` | varchar | SANDBOX or PRODUCTION |
| `isActive` | boolean | Connection status |
| `createdAt` | timestamptz | Auto-generated |
| `updatedAt` | timestamptz | Auto-generated |

#### `ebay_oauth_tokens` (EbayOauthToken)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `connectedEbayAccountId` | uuid | FK to connected_ebay_accounts |
| `accessToken` | text | OAuth access token (encrypted) |
| `refreshToken` | text | OAuth refresh token (encrypted) |
| `expiresAt` | timestamptz | Token expiry |
| `scope` | text | OAuth scopes |
| `createdAt` | timestamptz | Auto-generated |
| `updatedAt` | timestamptz | Auto-generated |

#### `internal_stores` (InternalStore)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable |
| `connectedEbayAccountId` | uuid | FK to connected_ebay_accounts |
| `name` | varchar | Store name |
| `storeType` | varchar | ebay, shopify, etc. |
| `marketplaceId` | varchar | eBay marketplace (EBAY_US, etc.) |
| `isDefault` | boolean | Default store for account |
| `settings` | jsonb | Store-specific settings |
| `createdAt` | timestamptz | Auto-generated |

---

### Orders Module

#### `orders` (Order)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable |
| `channelOrderId` | varchar | Order ID from marketplace |
| `channel` | varchar | ebay, shopify, etc. |
| `status` | varchar | pending, processing, shipped, cancelled (internal lifecycle) |
| `channel_status` | varchar(30) | Marketplace state (2026-12-05): awaiting_payment, payment_failed, awaiting_shipment, partly_shipped, shipped, cancel_requested, cancelled, partly_refunded, refunded; null = not tracked yet. See `orders/order-channel-status.util.ts` |
| `channel_status_detail` | jsonb | Raw eBay states `{ fulfillment, payment, cancel }` |
| `channel_updated_at` | timestamptz | eBay `lastModifiedDate` of the last change seen |
| `buyerUsername` | varchar | Customer username |
| `buyerEmail` | varchar | Customer email |
| `totalAmount` | numeric(12,2) | Order total |
| `currency` | varchar(3) | USD, etc. |
| `shippingAddress` | jsonb | Address object |
| `orderDate` | timestamptz | When placed |
| `createdAt` | timestamptz | Auto-generated |
| `updatedAt` | timestamptz | Auto-generated |

#### `order_items` (OrderItem)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `order_id` | uuid | FK to orders (cascade delete) |
| `listing_id` | uuid | FK to listing_records (set null). Not filled by the eBay importer |
| `external_item_id` | varchar(100) | Channel line ID. eBay: `lineItemId` — sent back to eBay by shipping fulfillment |
| `external_listing_id` | varchar(100) | Channel listing number the line sold from. eBay: item number (`legacyItemId`); joins to `ebay_published_listings.ebay_item_id`. Added 2026-11-18 (migration `1791800000000`); older rows are NULL |
| `sku` | varchar(100) | SKU on the channel order |
| `title` | text | Item title |
| `quantity` | int | Quantity ordered |
| `unit_price` | numeric(10,2) | Price per unit |
| `total_price` | numeric(10,2) | Line total |
| `fulfilled` | boolean | Default false |
| `inventory_item_id` | uuid | SKU-master item the line consumes (StockModule) |
| `stock_status` | varchar(24) | See WAREHOUSE_INVENTORY.md |
| `created_at` | timestamptz | Auto-generated |

*Corrected 2026-11-18 from the entity: the table previously listed `listingRecordId` and camelCase names.*

---

#### `ebay_cross_store_sale_syncs` (2026-11-20, migration `1791900000000`)

One row per (order line, other listing of the sold SKU), written by `CrossStoreSaleSyncService` (raw SQL, no entity). Unique `(order_item_id, target_key)` makes retries safe.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `order_id` / `order_item_id` | uuid | FK to orders / order_items (cascade delete) |
| `target_key` | varchar(64) | Target published listing id, or `line` when the whole line was skipped |
| `target_published_listing_id`, `target_store_id`, `target_item_id` | uuid / uuid / varchar | The other listing acted on |
| `sku`, `sold_item_id`, `sold_qty` | varchar / varchar / int | What sold, where |
| `action` | varchar(20) | `end`, `set_quantity`, `none` |
| `status` | varchar(20) | `done`, `skipped`, `failed` |
| `reason` | varchar(60) | Why skipped: `already_ended`, `already_zero`, `account_not_connected`, `stock_sync_managed`, `different_part_number` / `different_make` / `different_size` / `unrelated_title`, `no_sku`, `sku_too_short`, `sku_too_common` |
| `quantity_before`, `quantity_after` | int | Live available on eBay before, and what it was set to |
| `error`, `attempts` | text / int | Last eBay error; times the pair was processed |
| `created_at`, `updated_at` | timestamptz | |

### Parts Search Module (2026-10-27)

`parts_search_events` (migration `1791600000000-CreatePartsSearchEvents`). It is the audit + demand log for the Parts Search portal.

- **Type:** `type` (`query` | `select` | `request`).
- **Who:** `user_id`, `user_email`.
- **What was asked:** `query`, `numbers text[]` (normalized, GIN-indexed), `vehicle jsonb`.
- **Outcome:** `result_count`, `in_stock_count`, `fits_count`.
- **Demand:** `demand` is true when nothing was found or nothing was in stock.
- **Selection:** `part_id`, `request_ref` (ties a selection to its search).
- **Requests:** `note`, `status` (open/done/dismissed), `updated_by`, `updated_at`.
- **Indexes:** `(type, created_at)`, `(demand, created_at)`, `numbers` GIN.
- **Retention:** none; the table is append-only apart from request status.

### Inventory Module

#### `inventory_ledger` (InventoryLedger)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `organizationId` | uuid | Nullable |
| `listingRecordId` | uuid | FK to listing_records |
| `sku` | varchar | Product SKU |
| `quantity` | int | Current quantity |
| `reservedQuantity` | int | Reserved for orders |
| `availableQuantity` | int | Available (calculated) |
| `updatedAt` | timestamptz | Auto-generated |

#### `inventory_events` (InventoryEvent)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid | Primary key |
| `ledgerId` | uuid | FK to inventory_ledger |
| `eventType` | varchar | adjustment, sale, receipt, etc. |
| `quantityChange` | int | Delta (+/-) |
| `reason` | text | Human-readable reason |
| `referenceId` | varchar | Order ID, etc. |
| `createdBy` | uuid | User who made change |
| `createdAt` | timestamptz | Auto-generated |

---

### Motors Intelligence Module

Removed 2026-12-19 (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)). `motors_products`, `product_candidates` and the other Motors tables are dropped by migration `1794000000000-RemoveUnusedFeatures` when empty.

---

## Migration History

| Migration | Timestamp | Purpose |
|-----------|-----------|---------|
| `ListingRecordsBase` | 1708999999990 | Base listing tables |
| `InitialSchema` | 1708999999999 | Initial schema setup |
| `Phase1SafeFoundations` | 1709078400000 | Foundational tables |
| `Phase2AutomationAndTemplates` | 1709164800000 | Automation + templates |
| `Phase3PriceTypesMigration` | 1709251200000 | Price column type fixes |
| `Phase3ComplianceSatellite` | 1709337600000 | Compliance tables |
| `Phase3Partitioning` | 1709424000000 | Table partitioning |
| `Phase3DeprecateChannelListings` | 1709510400000 | Channel listing cleanup |
| `Phase3MultiTenant` | 1709596800000 | Multi-tenant columns |
| `Phase4MultiStoreFoundation` | 1709683200000 | Multi-store base |
| `MotorsIntelligenceSystem` | 1709769600000 | Motors AI pipeline |
| `Migration` | 1772145877171 | Generated migration |
| `CatalogImportSystem` | 1772600000000 | Catalog import tables |
| `Phase1UpgradeSchema` | 1774000000000 | Schema upgrade |
| `Phase2VinCache` | 1774100000000 | VIN cache table |
| `ListingRecordsSearchVectorTrigger` | 1774300000000 | Full-text search |
| `EbayMultiAccountIntegration` | 1775200000000 | eBay multi-account |
| `EbayMultiStoreExtensions` | 1775300000000 | eBay multi-store |
| `ListingOptimizationPipeline` | 1775300000000 | Optimization pipeline |
| `RbacFoundation` | 1775400000000 | RBAC tables |
| `ClientSettings` | 1775400000001 | Client settings |
| `OrderChannelStatus` | 1792700000000 | `orders.channel_status`, `channel_status_detail`, `channel_updated_at` (2026-12-05; additive, nullable) |
| `FashionMarketInsights` | 1792800000000 | `fashion_market_listings`, `fashion_market_order_lines`, `fashion_market_sellers`, `fashion_market_imports` (2026-12-06; new tables only) |
| `EbayAccountDeletionRequests` | 1792900000000 | `ebay_account_deletion_requests` (2026-12-06; new table only) |

---

## Known Database Issues

### From Prior Audits

1. **TEXT-typed price columns**: `startPrice`, `quantity` in `listing_records` are TEXT. Numeric columns (`startPriceNum`, `quantityNum`) added by `Phase3PriceTypesMigration`. Application should prefer numeric columns.

2. **Missing foreign keys**: Some tables lack FK constraints (historical issue):
   - `listing_revisions` → `listing_records`
   - `order_items` → `orders`
   - `sales_records` (verify)
   - `inventory_events` → `inventory_ledger`

3. **Dual channel tables**: `channel_listings` being deprecated in favor of `listing_channel_instances` (per `Phase3DeprecateChannelListings`).

4. **Tenant isolation**: `organizationId` columns added but row-level enforcement inconsistent.

---

## Query Patterns

### Multi-tenant Queries

Most entities have `organizationId` for tenant isolation:

```typescript
// Example pattern
const listings = await listingRepo.find({
  where: { organizationId: currentUser.organizationId }
});
```

### Soft Deletes

Entities with `@DeleteDateColumn` support soft deletes:

```typescript
// TypeORM automatically excludes soft-deleted rows
const active = await listingRepo.find(); // Excludes deletedAt != null

// Include deleted
const all = await listingRepo.find({ withDeleted: true });
```

### Full-text Search

`listing_records` has `searchVector` tsvector column with DB trigger:

```sql
-- Generated by migration
-- Trigger updates searchVector on title, description changes
```

---

## Warehouse inventory tables (2026-10-05)

Sixteen new tables plus two `order_items` columns. They are listed in [architecture/DATABASE_SCHEMA.md](architecture/DATABASE_SCHEMA.md#warehouse-inventory-schema-2026-10-05) and designed in [architecture/WAREHOUSE_INVENTORY.md](architecture/WAREHOUSE_INVENTORY.md). `stock_movements` is the source of truth for stock. Product `quantity` columns are a projection for `stocked` items. *Outdated as of 2026-10-05:* `inventory_ledger` / `inventory_events` / `inventory_movements` / `store_inventory_allocations` are legacy and no longer written by new code.

## Item location tables (2026-12-19)

`item_locations` (where each SKU sits: warehouse + optional bin; SellerPundit / SalvageOS import, a warehouse's own sheet, or set in Omni Core; `sales_from` and `sku_key` since `1796100000000`) and `item_location_events` (history), plus `external_source` / `external_id` on `warehouses` and `warehouse_locations`. Migration `1793900000000-CreateItemLocations`. Not part of the stock ledger: no quantity is derived from them (`source_quantity` is a snapshot of the source's number). Details: [architecture/WAREHOUSE_INVENTORY.md §10a](architecture/WAREHOUSE_INVENTORY.md#10a-item-locations-2026-12-19).

## Fashion batch publish tables (2026-11-09)

| Table | Key | Notes |
|---|---|---|
| `fashion_listing_pipeline` | `catalog_product_id` (FK catalog_products, cascade) | State machine UNPUBLISHED to PUBLISHED/FAILED; `active_batch_id` locks a listing to one batch; issues/fixes/images/vision jsonb; `ebay_master_urls`, `ebay_image_urls` text[] |
| `fashion_publish_batches` | `id` | `dry_run`, `ebay_account_id`, `marketplace_id`, `confirmed_by_user_id`, `status` |
| `fashion_publish_batch_items` | `id`; unique (`batch_id`,`catalog_product_id`) | per-batch outcome for progress view and CSV |
| `fashion_compliance_configs` | `organization_id` | rule-list overrides (jsonb) |
| `fashion_enrichments` | `id`; idx (`catalog_product_id`,`created_at`), (`catalog_product_id`,`fingerprint`), (`catalog_product_id`,`applied_fingerprint`) | Publish Studio (2026-11-29): one Claude check + enrichment per canonical state; `output` jsonb, `citations`, `usage`, `applied_fields`, `before_values` (rollback) |

2026-12-03 additions: `fashion_publish_batches.skip_ai` (migration `1792600000000`), `on_existing`, `update_fields text[]`; `fashion_publish_batch_items.action`, `changes jsonb` (Studio create or update, migration `1792500000000`).

2026-12-01 additions: `fashion_publish_batches.ai_fix boolean`, `ai_fix_round int`; `fashion_publish_batch_items.ai_fixed boolean` (Studio AI fixer, migration `1792400000000`).

2026-11-30 additions: `fashion_publish_batches.run_group_id` (idx `idx_fpb_run_group`), `next_batch_id`, `policy_overrides jsonb`, `requested_product_ids uuid[]`; status `waiting` (Studio multi-store chain).
2026-11-29 additions: `fashion_publish_batches.mode` (`next_n`/`studio`), `update_live_product_ids uuid[]`, `parent_batch_id`; `fashion_listing_pipeline.enrichment_id`, `live_snapshot jsonb`; `fashion_reviews.approval_source` (`human`/`ai_auto`). See [architecture/FASHION_PUBLISH_STUDIO.md](architecture/FASHION_PUBLISH_STUDIO.md).

Details: [FASHION_BATCH_PUBLISH.md](architecture/FASHION_BATCH_PUBLISH.md).

## Fashion sales insights tables (2026-12-06)

Module `backend/src/fashion-insights/`; record [product/fashion-sales-insights.md](product/fashion-sales-insights.md).

| Table | Key | Holds |
|---|---|---|
| `fashion_market_listings` | `item_id` | One eBay listing of a Fashion seller: seller_id (eBay login), marketplace (US/UK/…), status active/ended, sku, title, url, price, currency, quantity, quantity_sold, start/end/last_sale times, category id/path/leaf, department (normalised), product_type, brand, size, color, condition, item_location, 3Dsellers tags, image_count, specifics_count, watch_count, source `3dsellers`\|`ebay`. Index (seller_id, marketplace, status). |
| `fashion_market_order_lines` | `line_id` = `<order id>:<item id>` | ordered/paid/shipped, status (awaiting_payment, awaiting_shipment, shipped, cancel_requested, cancelled, refunded, not_tracked), return_status, currency, item_id, sku, title, quantity, line_total, order_total/profit/refund (whole order, repeated per line), fee (line), ship_country, ship_state, buyer_key (hash), shipping_service, store_id, source `3dsellers`\|`omni`\|`both`. **No buyer names, addresses, phones or emails.** |
| `fashion_market_sellers` | `seller_id` | Seller login → Omni store_id / ebay_account_id / store_name; baseline_at; listings_synced_to and orders_synced_to watermarks; last sync time, status (ok/failed/not_connected), error, changes. |
| `fashion_market_imports` | uuid | One uploaded 3Dsellers file: name, kind, sellers, marketplaces, rows, skipped, ended, exported_at, status, error, user, times. |

## eBay account deletion queue (2026-12-06)

| Table | Key | Contents |
|-------|-----|----------|
| `ebay_account_deletion_requests` | uuid; unique `notification_id` | One verified eBay Marketplace Account Deletion notification: topic, schema_version, event/publish dates, publish_attempt_count, `ebay_username`, `ebay_user_id`, `eias_token` (**personal data, never logged; to be cleared on completion**), status (`pending` on insert → processing/completed/failed), received_at, processed_at, last_error. Index (status, received_at). |

Erasure is gated by feature flag `ebay_account_deletion_erasure` (seeded off) and not implemented yet. Data map of buyer personal data and the proposed plan: `docs/operations/EBAY_ACCOUNT_DELETION.md`.

## WhatsApp assistant tables (2026-12-18)

`wati_accounts` (connected WATI workspaces: endpoint, encrypted token and webhook secret, mode, test numbers, handoff agents), `wati_conversations` (one per account and WhatsApp number: bot/human status, lead stage, handoff record) and `wati_messages` (inbound/outbound/note; inbound `replied_at` NULL = unanswered). Migration `1793800000000-CreateWatiAssistant`. See [architecture/WATI_ASSISTANT.md](architecture/WATI_ASSISTANT.md#data).

`image_drive_assets.google_uploaded_at` (migration `1796700000000`): when the photo was uploaded to Google Drive; null if it is not from there. `google_day` (migration `1796800000000`): the day of its Google Drive day folder (`28 DEC 2026`); null if it is in none. `created_at` is when Omni saved it.

`image_drive_sync_renames` (migration `1796900000000`): one row per Drive folder rename applied to Image Drive: old and new name, `renamed_folder`, from and to folder ids, photo ids, catalogue SKUs under the old number.

`google_drive_sync_files` (migration `1794200000000`): one row per Google Drive photo the Image Drive sync has handled: Drive file id (key), path, part number, status (`imported`/`existing`/`skipped`/`failed`), attempts, error, and the Image Drive asset id without a foreign key, so a deleted photo is not imported again.

`photo_listing_jobs` (one per Image Drive folder: queue status, `held` = on hold, `added_at` for newest first, claim) and `photo_listing_items` (one per SKU found: outcome, reasons, the worker's full answer, links to the catalogue rows), migration `1794400000000`. The same migration adds `image_drive_folders.notes`.

## Related Documentation

- **Architecture**: `/docs/architecture/overview.md`
- **API Map**: `/docs/architecture/api-map.md`
- **Codebase Map**: `/docs/CODEMAP.md`
- **Known Gaps**: `/docs/KNOWN_GAPS_AND_RISKS.md`

---

*Last updated: 2026-05-29*

## Store list tables (2026-12-21)

Migrations `1794300000000-CreateStoreLists` and `1794300000001-PublishedListingsStoreSkuIndex`:
- `team_stores` (team_id → teams, store_id → stores, created_by): the stores a team runs; members get `operate` access. Primary key (team_id, store_id).
- `store_list_items` (organization_id, store_id, catalog_product_id, source picked|existing, added_by, live_status none|live|ended, ebay_item_id, live_price, live_currency, live_quantity, live_checked_at). Unique (store_id, catalog_product_id).
- `store_list_events` (organization_id, store_id, catalog_product_id, actor_user_id, action, detail): audit trail.
- `catalog_sale_deductions` (order_item_id PK, catalog_product_id, sku, qty, quantity_before, quantity_after, created_at): one row per eBay order line that took stock off `catalog_products.quantity`; makes the deduction happen once (migration `1795300000000`).
- Index `idx_epl_store_sku_active` on `ebay_published_listings` (store_id, sku) for active rows.
- `ebay_published_listings.listing_site` (migration `1795600000000`): the eBay site the listing is on (US, GB, DE, …; Motors = US), unlike `marketplace_id`, which is the store's. Index `idx_epl_org_site_status_updated`.
- Release 2 (migration `1794410000000`): `store_price_rules` (store_id PK → stores, percent, amount, rounding none|0.99|0.95|whole, minimum, updated_by, updated_at) and new `store_list_items` columns for the typed price's PIM price, the last check, the last publish and the last price sent.
- Release 3 (migration `1794800000000`): `store_list_imports` (one import: store, file, status preview|applied|undone, who and when) and `store_list_import_rows` (one part: status ok|conflict|unchanged|refused, messages, before and after, new values, `previous` for the undo, outcome). `listing_store_overrides` gained `aspect_overrides` (jsonb, item specifics by name) and `condition_note_override`; publishing auto parts reads both.
- Release 4 (migration `1795300000000`): `store_designs` (store, name, `look` and `blocks` jsonb, `is_default` with one per store, `category_ids` text[], version, updated_by).
Rules: [docs/product/store-lists.md](product/store-lists.md).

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
Also written by the feature: `listing_store_overrides.quantity_override/price_override`, and `catalog_products.quantity` when a claimed unit sells. Rules: [docs/product/virtual-stores.md](product/virtual-stores.md).

## Page-load indexes (migration `1796500000000-PageLoadIndexes`, on production since 2026-12-30)

- `idx_catalog_fashion_hidden` on `catalog_products`: only the captured Fashion rows not yet added to the catalogue. `CatalogWorkspaceService.baseQuery` excludes them with `NOT IN`; its predicate must stay identical to the index's.
- `idx_catalog_fashion_visible` on `catalog_products`: for releases that still check those flags row by row.
- `idx_catalog_fashion_intake_batch` on `catalog_products`: Fashion rows by intake batch.
- `idx_epl_overview_active` on `ebay_published_listings`: covers the hourly all-verticals snapshot (173 s to 60 s in the first real run, with almost no disk reads; the rest is processor time). Since the grouped query of 2026-12-30: the job groups by the start of `listing_url` before the host pattern and site rules, 51 s to 1.6 s. Keep the pattern and `LISTING_SITE_SQL` out of the per-listing level.

Postgres does not count the cost of reading a large JSON value, so do not filter whole-catalogue queries on `vertical_attributes` row by row.
