# Database Models

**Auto Parts PIM:** `CatalogProduct` carries source, production type, production and intake dates, part class, engine condition, bin reference and review evidence. The inbox uses parameterized SQL against `pim_inquiries`. See [database schema](../architecture/DATABASE_SCHEMA.md).


**2026-11-02 local candidate:** MotoArk lifecycle tables use explicit
`EntityManager` SQL for atomic inbox/order/stock transactions:
`primemotive_sale_receipts`, `motoark_order_events`, `motoark_orders`,
`motoark_order_lines`, `motoark_returns`, and `motoark_refunds`.
`EbayPublishedListing.revision` and `EbayPublishedListingChange.sequence`
are decimal-string bigint entity fields. See the
[schema reference](../architecture/DATABASE_SCHEMA.md) and
[lifecycle contract](../architecture/MOTOARK_ORDER_LIFECYCLE.md). Neither
migration is deployed yet.

> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Note**: Lightweight satellite to [/docs/architecture/DATABASE_SCHEMA.md](../architecture/DATABASE_SCHEMA.md).
> Extracted from entity details in `docs/architecture/database.md` (2026-05-29).
> For the complete schema with columns and indexes, see DATABASE_SCHEMA.

---

## Entity Organization

~79 TypeORM entity files, auto-loaded via `autoLoadEntities: true` in `app.module.ts` and `data-source.ts`. Each entity uses `@Entity()` decorator with TypeORM column decorators (`@Column`, `@PrimaryColumn`, `@ManyToOne`, etc.).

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
| integrations/ebay | 15 | ConnectedEbayAccount, EbayAccountMarketplace, EbayOauthToken, EbayBusinessPolicy, EbayHostedImage, EbayListingJob, EbayListingJobTarget, EbayListingChannel, EbayListingSyncLog, EbayApiAuditLog, EbayApiError, InternalStore, InventoryMovement, ListingActionLog, ListingStoreOverride |
| inventory | 3 | InventoryEvent, InventoryLedger, StoreInventoryAllocation |
| orders | 2 | Order, OrderItem |
| dashboard | 3 | AuditLog, DashboardCache, SalesRecord |
| settings | 3 | TenantSetting, PricingRule, ShippingProfile |
| client-settings | 1 | ClientSettings |
| storage | 1 | ImageAsset |
| notifications | 1 | Notification |
| feature-flags | 1 | FeatureFlag |
| verticals | 3 | BusinessIndustrialReview, BusinessIndustrialUnit, BusinessIndustrialIncident |

> **Removed 2026-12-19** (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)): IngestionJob, AiResult, the nine Motors Intelligence entities, AutomationRule and ListingTemplate. Migration `1794000000000-RemoveUnusedFeatures` drops their 13 tables only if all are empty. EbayCategoryMapping (`ebay_category_mappings`) is kept and moved to `backend/src/channels/ebay/entities/`.

---

## TypeORM Patterns in Use

### Column Types

```typescript
@PrimaryGeneratedColumn('uuid') id: string;
@Column({ type: 'varchar', length: 200, unique: true }) email: string;
@Column({ type: 'text', select: false }) passwordHash: string;
@Column({ type: 'numeric', precision: 12, scale: 2 }) totalAmount: number;
@Column({ type: 'jsonb', nullable: true }) data: Record<string, any>;
@Column({ type: 'tsvector', select: false }) searchVector: string;
```

### Timestamps

```typescript
@CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
@UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
@DeleteDateColumn({ type: 'timestamptz' }) deletedAt: Date;  // Soft delete
```

### Relations

```typescript
@ManyToOne(() => ListingRecord)
@JoinColumn({ name: 'listingRecordId' })
listingRecord: ListingRecord;

@OneToMany(() => OrderItem, (item) => item.order)
items: OrderItem[];
```

### Indexes

```typescript
@Index()  // Single-column
@Index(['sourceFileName', 'sheetName', 'sourceRowNumber'], { unique: true })  // Composite
```

### Optimistic Locking / Concurrency

```typescript
@VersionColumn() version: number;
```

---

## Critical Entities

### `ListingRecord` — Central entity, 76+ columns

The most important entity in the system. All listings, eBay publish targets, and channel associations trace back to this table. Contains both legacy TEXT columns (`startPrice`, `quantity`) and numeric equivalents (`startPriceNum`, `quantityNum`) — prefer `*Num` variants.

### `User` — Auth entity

`select: false` on `passwordHash` prevents accidental exposure. Legacy `role` column bridged to RBAC via `LEGACY_USER_ROLE_TO_SLUG`.

### `ConnectedEbayAccount` + `EbayOauthToken` — eBay auth

Tokens stored encrypted. Separate from user auth. Links to `InternalStore` (logical store within platform) and `EbayAccountMarketplace` (marketplace-specific settings).

### `InventoryLedger` + `InventoryEvent` — Inventory

Ledger tracks current quantities; events provide the audit trail of all changes. `StoreInventoryAllocation` links to stores for per-store allocation tracking.

---

## Entity Creation Checklist

When adding a new entity:

1. Create entity file in module's `entities/` directory
2. Use `@Entity('table_name')` with explicit table name
3. Add proper column types (not TEXT for numbers)
4. Add indexes for query patterns
5. Add FK relations with `@ManyToOne` / `@OneToMany`
6. Add `@CreateDateColumn` / `@UpdateDateColumn` for timestamps
7. Generate migration: `cd backend && npm run migration:generate`
8. Review migration SQL before applying
9. Update [/docs/architecture/DATABASE_SCHEMA.md](../architecture/DATABASE_SCHEMA.md)

---

*Created: 2026-06-06 (satellite).*

## Fashion capture models (2026-10-09)

FashionWarehouse maps to fashion_warehouses and stores organization-owned warehouse code, name, country, and active state. FashionSkuCounter maps to fashion_sku_counters and atomically allocates sequence numbers by organization and batch. Capture items themselves are catalog_products rows with JSONB workflow metadata; queue attempts use the existing BullMQ/Redis infrastructure and completed actions use listing_action_logs.
## B&I image intake entities (2026-09-10)
`BusinessIndustrialImageIntakeJob`, `BusinessIndustrialImageIntakeGroup`, and
`BusinessIndustrialImageIntakeAsset` represent organization-scoped folder
uploads, grouped dot-suffix instances, AI/category evidence, and B&I-owned S3
assets. They are persisted by the `1790800000000-CreateBusinessIndustrialImageIntake`
migration and are processed by the dedicated BullMQ worker.
## Fashion quick capture entities (2026-09-28)
- `FashionWarehouse` (`backend/src/verticals/entities/fashion-warehouse.entity.ts`, table `fashion_warehouses`) — organization stock locations offered at quick capture. Not linked to eBay merchant locations.
- `FashionSkuCounter` (`backend/src/verticals/entities/fashion-sku-counter.entity.ts`, table `fashion_sku_counters`) — per-organization, per-batch last issued SKU number.
See docs/architecture/FASHION_QUICK_CAPTURE.md.

## MCP connector entities (2026-12-07)

- `McpOAuthClient` (`backend/src/mcp/entities/mcp-oauth-client.entity.ts`) → `mcp_oauth_clients`.
- `McpOAuthToken` (`backend/src/mcp/entities/mcp-oauth-token.entity.ts`) → `mcp_oauth_tokens`.
  Holds only the sha256 of each token; `kind` is `access` or `refresh`; `grantId` groups the
  tokens of one connection.

See [../architecture/MCP_SERVER.md](../architecture/MCP_SERVER.md).

## PIM tables have no entities (2026-12-13)

The `pim_*` tables (migration `1793100000000`) are read and written with raw SQL in `backend/src/pim/`. Bulk upserts use `jsonb_to_recordset`, and the analysis is set-based SQL, so entity classes would add nothing. See docs/architecture/DATABASE_SCHEMA.md.
