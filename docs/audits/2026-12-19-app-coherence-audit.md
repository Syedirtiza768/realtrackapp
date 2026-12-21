# Omni Core coherence and redundancy audit — 2026-12-19

**Scope:** the whole application at `origin/main` **08fef6dc** (frontend, backend, data model, repo, docs),
plus production usage evidence (row counts and 14 days of nginx API logs, read-only).
Line references are to that commit. The primary checkout `F:\apps\realtrackapp` is on
`fresh-from-main-20261124` (3 weeks behind), so open files from a `main` checkout when following them.

---

## 0. The question, sharpened

The original ask was "the app looks like clutter, functionality all around, not coherent, confusing."
Rewritten as a prompt that can be checked and acted on:

> Audit Omni Core for coherence. For each job a user does (find a product, add products, fix product
> data, publish to eBay, manage live listings, manage stock, handle orders, administer users and stores),
> find every screen, endpoint and table that does that job. For each job, say which one should be
> canonical. Say which of the others to merge, hide or delete, and give evidence: code paths, plus
> production usage (row counts, API traffic). Also flag:
> 1. Screens that are broken, mocked or never used.
> 2. Places where the three vertical workspaces do the same thing differently.
> 3. Repo, database, doc and permission clutter.
>
> End with a phased plan that changes no live behaviour until the user approves each phase, and a short
> list of decisions only the owner can make.

The gaps this fills: "redundant" is measured per **user job**, not per file. **Usage evidence** decides
what to keep. **Bugs** found along the way are separated from clutter. The plan is **phased and reversible**.

---

## 1. Headline

The app is confusing because the same thing is built several times, not because there are many features:

| Thing | How many exist | Should be |
|---|---|---|
| Product master tables | **6** (`listing_records`, `catalog_products`, `pim_products`, `master_products`, `motors_products`, `product_families/variants`) + `inventory_items` | 1 (+ PIM as a quality layer) |
| Auto Parts sidebar items | **38, flat, ungrouped** (7 share the same gear icon) | ~15 in 6 groups |
| Ways to put a product on eBay (UI entry points) | **11**, into **5+** backend publishers | 1 publish dialog, 1 publisher |
| Ways to bring products in (intake/import) | **~12** | 3 (one part / spreadsheet / photos) |
| Screens that edit title/price | **8**; images 8; policies 7 | 1 product editor + live-listing revise |
| eBay listing mirrors (pull from eBay) | **4** jobs/tables | 1 |
| Inventory/quantity systems | **2 modules**, quantity written to **7 places** | 1 (`stock`) |
| eBay account models | **3** (`stores`, `channel_connections`, `connected_ebay_accounts`) + 3 token services | 1 |
| AI client set-ups | **4** + 3 listing-generation pipelines | 1 client, 1 generator |
| Fitment implementations | **~7** stores/engines | 1 store + 1 resolver |
| eBay description builders | **8**; condition mappers 5; policy pickers 5 | 1 each |
| Workspace shells / login pages | 2 shells / **3 login pages** / 1 "Fashion" password page used for every vertical | 1 / 1 / 1 |
| Docs on the same topic | up to **9** per topic; CLAUDE.md and AGENTS.md name **different** files for the same update | 1 per topic |

On top of the duplication, about **a third of the Auto Parts sidebar is unused, mocked or broken** (section 3).

---

## 2. What production actually uses (evidence)

### 2a. API traffic, 14 days (host nginx, `/api/<area>` request counts)

| Heavily used | Calls | Lightly used | Calls | **Zero calls in 14 days** |
|---|---|---|---|---|
| published-listings | 34,522 | inventory | 882 | orders |
| fashion (studio 10.2k, catalog 5.6k, ebay 2.6k, listings 2.6k, batch 841, insights 645) | 22,697 | dashboard | 848 | motors-intelligence |
| ebay | 12,930 | image-drive | 376 | automation-rules |
| parts-search | 5,951 | ingestion¹ | 165 | templates |
| listings | 3,305 | ai-enhancements¹ | 165 | fitment (VIN, makes/models) |
| pipeline | 2,545 | stock | 111 | notifications |
| pim | 2,510 | pim-operations | 56 | audit-logs |
| wati | 2,181 | catalog-products | 54 | pricing |
| catalog-import | 1,342 | virtual-stores | 13 | business-industrial |
| | | settings | 3 | |

¹ These are the Dashboard's own stats widgets, not people using the Ingestion screen.

(`/api/auth` had 66k calls; nearly all are a single failing client. See section 9.)

### 2b. Data behind each feature (prod row counts)

- **Never used (0 rows):** `motors_products`, `review_tasks`, `motors_feedback_logs` (the whole Motors Intel / AI Upload / Review Queue);
  `ingestion_jobs`, `ai_results`; `automation_rules`; `listing_templates`; `pricing_rules`, `competitor_prices`,
  `market_snapshots`; `master_products`, `ebay_offers`, `cross_references`; `product_families`, `product_variants`;
  `inventory_ledger`, `inventory_events*`, `store_inventory_allocations`, `inventory_movements`;
  `shipping_profiles`, `tenant_settings`, `client_settings`; all `business_industrial_*` tables (units, reviews,
  incidents, image intake); `virtual_store_*` (shipped 15 Dec); `channel_listings_deprecated`, `internal_stores`, `export_rules`.
- **Live product data:** `listing_records` 102k (96k pipeline_import, 6.3k add_part); `catalog_products` 74.5k
  (45k null-vertical = automotive, 5.4k automotive, 23k fashion, 407 B&I); `pim_products` 125k; `ebay_published_listings` 1.65M;
  `inventory_items` 1.9k; `orders` 1.9k.
- **Clutter:** 398 tables, of which **191 are one-off backup tables (444 MB)** such as `*_backup_2026MMDD`, `merge_backup_*` and `bak_*`,
  and 176 are near-empty.

**Reading:** the business runs on **Published listings, Fashion Studio/Catalog, PIM, Pipeline/CSV import,
Parts Search and WhatsApp**. Motors, Ingestion, Automation, Templates, Pricing, Fitment screens, Notifications,
Audit trail and the whole B&I workspace carry no real use.

---

## 3. Auto Parts workspace: sidebar item by item

`src/components/layout/Shell.tsx:53-326`, one flat list of 38 items. For each item: what it is, its evidence of use, and the verdict.

| Sidebar item | What it really is | Evidence | Verdict |
|---|---|---|---|
| Dashboard | KPIs; includes a "Demo Mode Activity" card and stats from empty Ingestion/AI tables | 848 calls | **Keep**; remove demo card and dead widgets |
| Store performance | Orders + listings per store | (dashboard) | **Merge** as a Dashboard tab |
| B&I workspace | Link to another workspace | 0 B&I calls | **Move** to workspace switcher |
| WhatsApp assistant | WATI inbox | 2.2k | Keep (group "Assistants") |
| AI approvals | MCP-prepared changes | 155 mcp | Keep (group "Assistants") |
| Parts Search | Link to separate portal | 6k | **Move** to workspace switcher (it is missing there today) |
| Ingestion | **Client-side mock**: provider `'mock'` returns a random part from 5 hard-coded ones (`src/lib/ingestionAdapters.ts:35-60,132`); its queue is in localStorage; its "Create draft" hands off to a page that ignores the seed | 0 rows | **Delete** |
| Motors Intel | Photo → AI → listing over `motors_products`; publish asks for a raw connection UUID via `prompt()` (`MotorsProductDetail.tsx:198`) | 0 rows, 0 calls | **Delete** (or hide) |
| Review Queue | Motors `review_tasks` | 0 rows | **Delete** with Motors |
| Add Part | `SingleListingPipeline` → `listing_records` (origin add_part) | 6.3k rows | **Keep** → "Add products › One part" |
| Fitment | `FitmentManager` mounted **without a listingId** (`App.tsx:146`), so the list never loads and "Add" posts to `/api/fitment/listing/` | 0 calls | **Broken**: fold into the product editor, then remove the page |
| VIN Lookup | Decodes a VIN, then **saves other sellers' eBay items into `listing_records` as drafts** (`ebay-vin-search.service.ts:85-106`) | **50 `EBAY-*` rows on prod** | **Fix** (stop persisting), then make it a tab of Products |
| Catalog | `CatalogManager` over `listing_records` | 3.3k listings calls | **Keep** → becomes "Products" |
| Product Info (PIM) | `PimPage` over `pim_products` | 2.5k | Keep → "Product data" |
| PIM Operations | `PimCatalogPage` over `pim_*` **columns of `catalog_products`**; a different table from "PIM", with a confusingly similar name | 56 | **Merge** as tabs of "Product data" |
| My Store | Virtual stores | 13 calls, 0 rows | Keep (new); group under Selling |
| Stock Lookup | Part-number lookup across catalogue + stock bins | — | **Merge** as a Stock tab |
| CSV Import | `/api/catalog-import`; writes **both** `catalog_products` and `listing_records`; has a "Delete everything" button that also deletes every `listing_records` row (`catalog-import.controller.ts:339-346`) | 1.3k | Keep → "Add products › Spreadsheet"; **gate or remove "Delete everything"** |
| Motors CSV filters | Read-only filter view of `catalog_products` | 54 | **Merge** as saved filters in Products |
| Inventory | `InventoryManager` over **the same `listing_records` rows as Catalog**, sorted with Add-Part rows first | 882 | **Merge** into Products (a filter/view) |
| Stock | `StockWorkspace` (8 tabs) | 111 | Keep |
| Published Listings | Live eBay mirror | 34.5k (most-used) | Keep → "Live on eBay" |
| Pipeline | Bulk xlsx/csv upload → `listing_records` | 2.5k | Keep → "Add products › Spreadsheet"; later merge with CSV Import |
| Image Drive | Images by SKU | 376 | Keep (Products › Images) |
| eBay Preview | In-browser File Exchange preview; **each edit silently PATCHes `catalog_products` by SKU** (`EbayPreviewPage` ~line 899) | — | **Hide** or remove the silent write |
| Bulk Actions | Loads only 100 listings; image operations call `/api/listings/bulk-image-ops`, which **does not exist** in the backend; its header says "Phase 2 … alongside CatalogManager" | — | **Merge** its working actions into Products bulk bar; delete page |
| Orders | Orders, ship, refund | **0 calls** | Keep, but check why nobody opens it (orders arrive via the 1-min poll) |
| Automation | Rules CRUD only. **No executor**: the service emits `automation.execute.*` and nothing listens (`automation.service.ts:128`) | 0 rows | **Delete** (or build the executor) |
| Templates | `listing_templates` CRUD | 0 rows, 0 calls | **Delete** or hide |
| Audit Trail | `audit_logs` viewer (only auth events are logged) | 0 calls | Move under Admin |
| Notifications | Notification list; the header bell is a fake (no handler, permanent red dot) | 0 calls | Wire the bell to it, drop the nav item |
| Settings | 6 tabs: a raw key/value editor ("Settings will appear here once created via the API"), Channels (**second eBay connection system**, offers Shopify/Amazon/Walmart, "seed demo eBay" button), store policies, Shipping (local profiles that duplicate eBay business policies), Pricing rules (unused), Account (password) | 3 calls | **Gut**: keep Account and Store policies; remove the rest |
| Users / Teams / Permissions / Client settings / eBay stores / AI routing | Admin pages | low | Group under one **Admin** section |

Not in the nav and unreachable from it: `/auto-parts/sku/:id` (`SkuDetailPage`, 1,364 lines, nothing links to it;
it carries a DEMO badge and a "Simulate Order" button), and `ListingEditor`, whose only link came from the dead `ListingCard`.

**Header** (`Shell.tsx:521-570`) is decorative: the search box has no handler, the bell has no `onClick` and a
permanent red dot, and "Systems Operational" is hardcoded.

### Proposed Auto Parts navigation (38 → 15 items, 6 groups)

```
Home            Dashboard (tabs: Overview · Store performance)
Products        Products (Catalog+Inventory+Bulk actions+Motors filters+VIN)
                Product data (PIM: Overview · Findings · Enrichment · Review & drafts)
                Images
Add products    One part · Spreadsheet (Pipeline / CSV import)
Selling         Live on eBay · My Store · Orders
Stock           Stock (tabs incl. Lookup, Item locations)
Assistants      WhatsApp · AI approvals
Admin ▸         Users & teams · Roles · eBay stores · Store policies · Branding · AI routing · Audit
```
Other workspaces (Fashion, B&I, Parts Search) are reached only through the workspace switcher.

---

## 4. The same job done in several places

### 4a. Product data: six masters, copied between each other
- `listing_records` (original), `catalog_products` (its doc comment says "the single source of truth"),
  `master_products` (its doc comment *also* says "single source of truth", 0 rows), `pim_products` (125k, synced
  daily from `catalog_products` by `pim-daily-sync` 01:30), `motors_products` (0 rows), `product_families/variants` (0 rows).
  `inventory_items` (stock) holds both `catalog_product_id` and `listing_record_id`.
- Copying: the CSV import writes both tables (`csv-import.processor.ts:653`), catalogue edits are copied to every
  `listing_record` with the same SKU (`catalog-product.service.ts:307-428`), and Inventory "Send to catalog" goes the other way.
- **Quantity** is written to `listing_records.quantity` (text) + `quantityNum`, `catalog_products.quantity`,
  `product_variants.quantity`, `stock_levels`, `virtual_store_claims.qty`, `ebay_published_listings`, plus the
  empty `inventory_ledger`/allocations (`stock-ledger.service.ts:437-448`).
- The UI exposes this: `CatalogProductDetail` at `/catalog/products/:id` takes a *listing* id. `EbayPublishWizardPage` tries
  `/api/catalog-products/:id` and falls back to `/api/v2/listings/:id` (lines 47-61).

### 4b. Publishing to eBay
- UI entry points (Auto Parts):
  1. Catalog publish modal, single → `/api/channels/ebay/publish`
  2. The same modal, bulk → `/api/ebay/listings/publish-bulk`
  3. CatalogProductDetail
  4. EbayPublishWizardPage
  5. InventoryListingEditor → `/api/inventory/:id/publish`
  6. My Store
  7. Motors detail
  8. SKU page multi-store (demo)
  9. PartsBazar360 bulk
  10. PIM draft batches → wizard
  11. `generate-publish`, which has no caller
- Fashion has 4 more: the editor panel, which is dead code; "publish selected"; "Publish next N" batches; and Publish Studio, which runs on the batch pipeline.
- Backend publishers:
  - `EbayPublishService.publish()` (4,218-line service; Inventory API + Trading fallback + SellerPundit branch)
  - the multi-store job queue `createPublishJob`, with 6 callers
  - `published-listings-action.service` (direct offer/Trading calls)
  - `fashion-live-update.service`
  - `ebay-compatibility-reconciliation.service` (fitment)
  - `ebay-variant-publishing` (flag off)
  - `auto-reprice` (flag off)
  - `cross-store-sale-sync` and virtual-stores end/revise
  - PIM Seller Hub CSV export
  - `EbayTradingPublishService`, which no module imports and which re-implements XML helpers
- Copied builder logic: **8 description builders**, 5 item-specifics builders, 5 condition mappers, 5 policy pickers (paths in section 10).

### 4c. Intake / import (~12 paths)
1. Ingestion (mock)
2. Add Part
3. Pipeline upload
4. CSV Import
5. Motors AI upload
6. Motors "Add product" modal
7. Image Drive
8. PIM CLI import + daily sync
9. Published-listings sync
10. Stock item-locations import
11. eBay Preview edits
12. VIN fallback (implicit writes)

Fashion adds Capture, Add Item, Import, Intake history and Activity report. B&I adds Import and Image intake.

### 4d. Editing the same fields
- **Title/price:** ListingEditor, InventoryListingEditor (per marketplace), CatalogInventoryDetailModal, CatalogProductDetail, eBay Preview, PublishedListingDetail (live), BulkActions, PIM suggestions.
- **Images:** 8 places.
- **Fitment:** 5 places.
- **Policies:** 7 places, including local `shipping_profiles` that duplicate eBay business policies.

### 4e. Background jobs that overlap or do nothing
- **eBay listing pulls:** published-listings delta (15 min) + full sync (Sun); liveness (05:30) + Trading liveness (08:30); fashion-insights sync (hourly, separate `fashion_market_listings` mirror); and `ebay-sync.service.syncListingsFromEbay` (manual).
- **Order import:** 3 routes (orders cron, `ebay-order-sync` queue, platform notifications).
- **Do nothing:**
  - `listing-refresh-48h` enqueues `refresh-stale-offers`, which no processor handles (`scheduler.service.ts:277`).
  - `channel-inventory-sync` returns 0 for both channels that exist (`channels.service.ts:802-816`).
  - `pricing-collect` is gated on a flag that is never seeded.
  - Queues `ebay-listing-validation`, `ebay-listing-revision` and `openai` have no producer or no consumer.

### 4f. Other duplicates
- **AI:** OpenRouter via `OpenAiService`, Anthropic via `AnthropicService`, plus two private `new OpenAI` clients in motors; listing generation exists 3×.
- **Fitment:** `part_fitments` (on listing_records), `catalog_products.fitment_data/fitment_rows`, `pim_product_fitments`, `motors_products.fitmentRows`, listing-optimization discovery/OEM lookup, motors resolver, MCP proposals. `inventory-workbench` has to take the max of two stores.
- **Images:** `sharp` processing re-implemented in 8 files; 4 image tables; 7 upload endpoints.
- **Accounts:** `stores` + `channel_connections` + `connected_ebay_accounts` (+ unused `internal_stores`); token handling 3×.
- **API prefixes reused:** `ebay`, `integrations/ebay` (×2), `stores` (×2), `fashion` (×2), `stock` (×2), `inventory` (×2), and two "PIM" modules (`/api/pim` on `pim_products` vs `/api/pim-operations` on `catalog_products` columns).

---

## 5. Three verticals, three ways of doing the same thing

| Function | Auto Parts | Fashion | B&I |
|---|---|---|---|
| Shell | own 579-line `Shell` (no grouping, fake header, no focus trap) | `VerticalWorkspaceShell` | `VerticalWorkspaceShell` |
| Login | `LoginPage` (the only one with forgot-password/register) | `FashionLoginPage` | `BusinessIndustrialLoginPage` (≈22 lines differ from Fashion's) |
| Change password | `FashionPasswordPage` **and** Settings › Account | `FashionPasswordPage` | `FashionPasswordPage` |
| Catalogue list | `CatalogManager` (827) | shared `CatalogWorkspace` | shared `CatalogWorkspace` |
| Editor | 4 editors | `FashionListingEditorPage` | `BusinessIndustrialListingsPage` |
| Import | `CatalogImportDashboard` | `FashionImportPage` | `BusinessIndustrialImportPage` (same backend, 3 frontends) |
| Users | `/api/rbac/users` + teams + permissions | `/api/fashion/users` | `/api/business-industrial/users` (backend services ~70% identical) |
| Stores | `/api/integrations/ebay` | `/api/fashion/ebay` | `/api/business-industrial/ebay` (same services underneath) |
| Accent colour | `var(--brand-primary)` | hardcoded `pink-*` | `cyan-600` mixed with brand var |

Notes:
- `catalogConfig.ts:5-7` already defines an `automotive` config for the shared `CatalogWorkspace`, but Auto Parts does not use it.
- `FashionPasswordPage` sends Parts Search users to `/fashion` after saving, and colours the Auto Parts button pink (`FashionPasswordPage.tsx:17-30`).
- Every sidebar has **two sign-out buttons**: the shell's, and the WorkspaceSwitcher's "Sign out and use another account".
- The switcher lists Auto Parts, B&I and Fashion, but not Parts Search.

**Fashion internally:**
- Publish: "Publish batches" and "Publish Studio" are two views of one pipeline (Studio runs return a `batchId`), and Studio run/track pages overlap `FashionBatchesPage`.
- Review: three review pages. "Authenticity review" and "Compliance review" check each other's permission names (`FashionSettingsPage.tsx:12`).
- History: "Intake history" and "Activity report" list overlapping items with different filters.
- Aliases: `/fashion/listings` and `/fashion/catalog` are the same page, and B&I has the same alias pair.

**No design system:** `src/components/ui` has 11 primitives and no Button, Table, Modal, Tabs or Input.
- 63 files render raw `<table>`.
- 37 files hand-roll modal overlays, and there are 29 `window.confirm` calls.
- There are more than 10 local `StatusBadge` copies and more than 13 local button class constants.
- Fashion pages import no `ui/` primitives at all.

---

## 6. Bugs found during the audit (not clutter, these misbehave)

1. **VIN lookup writes competitors' eBay items into your catalogue.** 50 `EBAY-*` draft rows exist on prod in `listing_records` (no organization). They show in Catalog and Inventory.
2. **Fitment page is broken**: no `listingId`, list disabled, Add posts to an empty id.
3. **Bulk Actions image operations call a route that does not exist** (`/api/listings/bulk-image-ops`, 404).
4. **CSV Import "Delete everything" also deletes all 102k `listing_records`**, not just imports.
5. **Automation rules never run.** Users can save them and nothing happens.
6. **Ingestion is a mock** dressed as a real AI screen.
7. **eBay Preview edits silently overwrite `catalog_products`** by SKU.
8. **Header search, bell and "Systems Operational" do nothing / always show the same.**
9. **Parts Search change-password** lands on `/fashion` (and is unreachable, since ProtectedRoute redirects to the Auto Parts one).
10. **Two no-op crons** run on prod (`listing-refresh-48h`, `channel-inventory-sync`).
11. **`multi_vertical_catalog` flag is off**, yet it gates B&I/Fashion pilot store setup and variant publishing, both of which are live workspaces.

---

## 7. Clutter (safe to remove; no behaviour change)

### Frontend dead code: 18 files, 3,131 lines, never reached from `main.tsx`
| File | Lines |
|---|---|
| `catalog/ResultsGrid.tsx` | 464 |
| `pricing/PricingDashboard.tsx` | 404 |
| `orders/OrderShipmentPanel.tsx` | 369 |
| `channels/ChannelListingPanel.tsx` | 347 |
| `catalog/DetailModal.tsx` | 263 |
| `catalog/CatalogPreviewModal.tsx` | 230 |
| `catalog/ListingCard.tsx` | 195 |
| `business-industrial/BusinessIndustrialImageIntakePage.tsx` | 169 |
| `business-industrial/BusinessIndustrialCatalogPage.tsx` | 145 |
| `lib/pricingApi.ts` | 123 |
| `layout/ResponsiveContainer.tsx` | 88 |
| `fashion/FashionListingsPage.tsx` | 71 |
| `fashion/FashionListingPublishPanel.tsx` | 70 |
| `types/catalog.ts` | 66 |
| `fashion/FashionPhotoAppend.tsx` | 58 |
| `fashion/FashionDashboardPage.tsx` | 41 |
| `auth/UnauthorizedPage.tsx` | 22 |
| `lib/catalogDestructiveUi.ts` | 6 |

### Backend dead code
- `EbayTradingPublishService` (in no module).
- `OpenAiQueueService` and the `openai` queue.
- Orphan queues `ebay-listing-validation` and `ebay-listing-revision`.
- `CrossReferencePipeline`.
- Unused entities: `ChannelListing`, `InventoryMovement`, `InternalStore`, `DemoSimulationLog`.
- `api/api` controllers: `feature-flags` and `export-rules` (`/api/api/...`; the frontend calls neither).
- `/api/ingestion/*` and `/api/ingestion/review`.
- `/api/inventory-sync/ebay`.
- `/api/pricing` (only the dead PricingDashboard calls it).
- `/api/v2/listings` (one caller).

### Repo root (all tracked by git)
- **Tracked files:**
  - `.rel/`: 2,166 files, ~16 MB of committed build output.
  - `drive-download-…/` MVL xlsx: 9.9 MB.
  - 3 eBay template xlsx files: 3.4 MB.
  - `CURRENT_TRUE_STATE_OF_APPLICATION.md`.
  - Audit JSONs, `SellerPundit_API_Reference.docx`, `fix-currency.patch.ps1`, `check-job.mjs`.
  - **`now()`**: psql output with 13 store names and SellerPundit IDs, committed by accident.
  - 0-byte shell-typo files: `1`, `cd`, `{console.error(e)`.
  - `listingpro.dump` (10 MB) is **still used** by docker-compose's restore, so keep it or move it under `docker/`.
- **`backend/`:**
  - 25 one-off `.sql` files.
  - Nested `backend/backend/`.
  - `backend/uploads/catalog/`: 4 copies of one 2.5 MB CSV.
- **`scripts/`:** 49 of 58 top-level files are referenced nowhere. They include run-once fixes (`requeue-abaca78f.*` ×2, `publish-dx231560aa.mjs`, `fix-now.sh`, …), 3 versions of `phased_analyzer.py`, and a committed `__pycache__`.
- **`backend/src/scripts`:** 13 of 24 are one-off repairs, compiled into the app.

### Database
- **191 backup tables, 444 MB**: `*_backup_2026MMDD`, `merge_backup_*`, `bak_*`.
- ~90 empty tables for features never used (listed in section 2b), plus empty future partitions.

### Permissions: 174 in `permission-registry.ts`
- **7 are never checked anywhere:** `auth.session`, `users.update`, `client_settings.branding/theme/whitelabel`, `channels.connect`, `ebay.audit`.
- **`listings.publish`, `channels.publish` and `ebay.publish` are granted to every role**, so they are effectively one permission.
- `fashion.*` (20) and `business_industrial.*` (20) repeat the same set of permissions.
- Near-duplicate pairs:
  - `inventory.*` vs `stock.*`
  - `storage.*` vs `image_drive.*`
  - `ebay.sync` / `channels.sync` / `published_listings.sync`
  - `stores.manage` / `channels.manage` / `ebay.manage`
- `ADMIN_UP` and `MANAGER_UP` are identical arrays.
- The route→permission map is written 3 times: `App.tsx` `protect()`, `Shell` `NAV_ITEMS`, and `SIDEBAR_MODULE_PERMISSIONS`.

### Feature flags
- **15 DB flags, and no UI can change them**: the controller sits behind the `/api/api` prefix.
- **Never read:** `template_system`, `amazon_integration`, `walmart_integration`, `order_auto_import`, `dashboard_aggregation`, `storage_cleanup`, `low_stock_alerts`, `store_aware_publish`, `motors_intelligence`.
- `automation_rules` is seeded off and never checked.
- `OPENAI_LISTING_ENRICHMENT_ENABLED` appears in `.env.example` and nothing reads it.
- There are two flag systems: DB flags and env vars.

### Docs
- **`docs/` has 192 files.** Up to 9 docs cover "system overview" alone:
  - `CURRENT_TRUE_STATE_OF_APPLICATION.md`
  - `CONTEXT.md`
  - `SYSTEM_OVERVIEW.md`
  - `architecture/ARCHITECTURE.md`
  - `architecture/overview.md`
  - `context/SYSTEM_MAP.md`
  - `context/PROJECT_OVERVIEW.md`
  - `context/CURRENT_STATE.md`
  - `handover/current-state.md`
- 5 docs each cover the database and RBAC, 3 cover the API, 4 cover gaps, and 6 cover setup.
- `AGENT_HANDOFF.md` exists twice.
- **Root cause:** CLAUDE.md (lines 83-91) and AGENTS.md (lines 95-103) tell agents to update **different** files for the same change, and give different reading orders. So every session keeps two parallel doc sets alive.

---

## 8. Consolidation plan

> **Status 2026-12-19:** Phase 0 and the removals from decision 2 were merged as PR #64 (`caa1e521`)
> and released to production at 13:21 UTC (`phase0-caa1e521-20261219`). See CHANGELOG "Phase 0 cleanup"
> and docs/architecture/deployment.md.
> Not done in that branch:
> - The backup-table archive (decision 4; a separate ops step).
> - Doc-set consolidation, and making the CLAUDE.md and AGENTS.md doc tables match.
> - The pricing-intelligence backend.
> - The `/api/v2/listings` duplicate.
>
> Extra finding while verifying: `ListingEditor` always showed an "AI Generated Content …
> Confidence Score: 94%" banner. 94 was a hardcoded fallback used when no Ingestion hand-off
> existed. The banner was removed in the same branch. Its create-mode defaults (a sample
> "OEM Alternator … Camry" title) are still there for Phase 3's single editor to replace.


Each phase is shippable alone and needs your OK. Phases 0–1 change no data.

**Phase 0: dead weight out (low risk, ~1 day)**
- Delete the 18 dead frontend files and the backend dead code in section 7.
- Fix or remove the `api/api` controllers.
- Clean up the repo:
  - Untrack `.rel/`, the root artifacts, `now()` and the 0-byte files.
  - Move the one-off scripts to `scripts/archive/` with a README.
  - Remove the duplicate `backend/uploads` CSVs.
- Remove the fake header elements, or wire search to the Products search and the bell to Notifications.
- Stop the two no-op crons and the orphan queues.

**Phase 1: navigation, not data (low risk, ~2 days)**

> **Status 2026-12-19:** the sidebar grouping and the switcher change are done on branch `feat/phase1-nav-groups`. The removed screens went in Phase 0. Kept from the original plan: the B&I link stays in the sidebar (decision 1), and eBay Preview and Bulk Actions stay, under Tools, until Phase 3 merges them. Not done yet: moving Auto Parts onto `VerticalWorkspaceShell`, the single login and password page, and grouping the Fashion menu (17 flat items).
- Regroup the Auto Parts sidebar as in section 3: 6 groups, about 15 items, Admin collapsed.
- Move B&I and Parts Search links into the workspace switcher, and add Parts Search to the switcher.
- Hide the unused screens: Ingestion, Motors Intel, Review Queue, Automation, Templates, Pricing, the Fitment page, eBay Preview and Bulk Actions. Keep their routes redirecting for one release.
- Move Auto Parts onto `VerticalWorkspaceShell`, so there is one shell and one sign-out.
- Use one login page and one password page, parameterised by vertical.

**Phase 2: fix the bugs in section 6 (medium, ~2 days)**

> **Status 2026-12-19:** released 13:56 UTC as PR #66 (`phase2-83caf6e0`). The 50 `EBAY-*` rows were deleted, with a backup in `vin_ebay_rows_backup_20261219`. Earlier status, from branch `fix/phase2-bugs`:
> - Done: VIN results not saved, the eBay Preview write removed, Bulk Actions Image Ops removed, one shared password page with the Parts Search fix, and the Fitment page needing `?listing=`.
> - Already done in Phase 0: "Delete everything" removed.
> - Still open: deleting the 50 `EBAY-*` rows (at release, after a backup), and the `multi_vertical_catalog` flag (owner's decision).
> - Correction to section 4d: `InventoryListingEditor` only shows a fitment count. Fitment is set through the donor vehicle, PIM suggestions and AI fitment proposals.
- VIN: stop persisting eBay results, and delete the 50 `EBAY-*` rows (back them up first).
- Gate "Delete everything" behind super-admin, or limit it to imports only.
- Remove the eBay Preview silent write.
- Fix the Parts Search password redirect.
- Decide the `multi_vertical_catalog` flag.

**Phase 3: one Products screen (medium, ~1–2 weeks)**
- Merge Catalog, Inventory, Bulk Actions, Motors CSV filters and VIN into one Products screen on `CatalogWorkspace`, which already has an `automotive` config.
- Make one product editor (ListingEditor, InventoryListingEditor, CatalogProductDetail and the two detail modals become one).
- Have one Publish dialog that every screen opens, calling one endpoint.
- Make one "Add products" hub (one part / spreadsheet / photos).
- Make "Product data" the single PIM screen, with tabs.

**Phase 4: backend convergence (high, staged over weeks)**
- **One product master:** `catalog_products`, with `pim_products` as its quality layer. Stop the double write to `listing_records`, then make `listing_records` a view or retire it.
- Drop `master_products`, `ebay_offers`, `motors_products`, `product_families/variants` and the `inventory` ledger tables. They hold 0 rows, so nothing needs migrating.
- **One publisher:** the multi-store job queue on top of `EbayPublishService`, with one description/aspect/condition/policy builder.
- **One eBay mirror:** fold `fashion_market_listings` and `ebay-sync` into published-listings sync.
- **One AI client wrapper and one account model.**

**Docs (with Phase 0):** keep one file per topic (the `docs/Home.md` set) and mark the others "superseded 2026-12-19 → <file>". Make the CLAUDE.md and AGENTS.md doc tables identical.

**Database (any time, needs your OK):** dump the 191 backup tables to S3, or to a file on the server, then drop them.

---

## 9. Decisions only you can make

1. **Business & Industrial workspace:** zero API calls in 14 days, and every B&I table is empty except 407 catalogue rows. Keep, freeze or remove?
2. **Motors Intel / AI upload:** never used. Delete, or is it planned?
3. **Automation and Templates:** delete, or build properly (automation has no executor)?
4. **Orders page:** zero opens in 14 days. Is order handling done elsewhere (eBay / SellerPundit)?
5. **"Delete everything"** in CSV Import: remove entirely?
6. **Backup tables (444 MB):** OK to archive and drop the ones older than 7 days?

### Decisions taken (owner, 2026-12-19)

| # | Decision | Effect on the plan |
|---|---|---|
| 1 | **B&I: keep as is** | Leave the workspace, its routes and its sidebar link untouched. Phase 1 still adds it to the workspace switcher, but it stays in the sidebar too. |
| 2 | **Remove Motors Intel + Review Queue, Ingestion, Automation rules, Templates** | Delete frontend pages, backend modules/controllers/queues, and permissions. Drop their empty tables in a migration (all hold 0 rows on prod; re-check before dropping). This goes into Phase 1. |
| 3 | **Remove "Delete everything"** from CSV Import (UI + `POST /api/catalog-import/clear-all`) | Phase 0. Any full wipe goes through a deliberate admin script only. |
| 4 | **Backup tables: archive, then drop** those older than 7 days | Dump to a compressed file on the server + S3, verify the restore, then drop. Separate ops step; needs a go-ahead at run time. **Done 2026-12-21:** 196 archived and verified (server + operator machine, no S3), 124 dated ≤ 2026-12-13 dropped, 72 kept; see [operations/BACKUP_TABLE_ARCHIVE_2026-12-21](../operations/BACKUP_TABLE_ARCHIVE_2026-12-21.md). |
| 5 | Orders page (zero opens in 14 days) | Open question. |

**Side finding (security/ops):** since **16 Dec** one client has failed to log in **~22,000 times a day**: AWS IP `3.217.241.37`, user agent `node`, one account. That is 63,965 `auth.login_failed` rows in 4 days. It looks like a server-side script with a stale password, possibly on another of your EC2 hosts, rather than an attack. It fills `audit_logs` and takes 2/3 of all API traffic.

---

## 10. Reference: where the duplicated builders live

- **Descriptions:**
  - `ebay-listing-text.util.ts:513`
  - `ebay-english-listing.util.ts:170`
  - `ebay-german-listing.util.ts:487`
  - `motors-intelligence/services/listing-generator.service.ts:624`
  - `pim/pim-ebay-export.ts:254`
  - `catalog-import/services/ebay-compliance.service.ts:1108`
  - `ingestion/enterprise-listing-intelligence.service.ts:2340`
  - `verticals/fashion.config.ts:725`
- **Item specifics:**
  - `ebay-listing-aspects.util.ts:76`
  - `ebay-english-listing.util.ts:206`
  - `ebay-german-listing.util.ts:521`
  - `verticals/fashion-item-specifics.util.ts`
  - `pim-ebay-export`
- **Condition mappers:**
  - `ebay-listing-condition.util.ts:55`
  - `motors-publisher.service.ts:130`
  - `verticals.service.ts:916,949`
  - `ebay-variant-publishing.service.ts:281`
  - `pim-ebay-export.ts:115`
- **Policy pickers:**
  - `ebay-publish.service.ts:3234/3285/3330`
  - `ebay-business-policy.util.ts:409,449`
  - `sellerpundit-listing.adapter.ts:340`
  - `ebay-compatibility-reconciliation.service.ts:760`
  - `pim/pim-export-policies.ts:125`
- **AI clients:**
  - `common/openai/openai.service.ts:67`
  - `common/anthropic/anthropic.service.ts:50`
  - `motors-intelligence/services/vision-extraction.service.ts:110`
  - `motors-intelligence/services/listing-generator.service.ts:331`
- **`sharp` image processing:**
  - `storage/image-processor.service.ts`
  - `ingestion/image-enrichment/image-optimizer.service.ts`
  - `fashion-batch-publish/fashion-image-pipeline.service.ts`
  - `verticals/fashion-intake-images.service.ts`
  - `ingestion/services/single-listing-form.service.ts`
  - `mcp/mcp-image-stager.ts`
  - `mcp/mcp-image-tools.ts`
  - `channels/partsbazar360/partsbazar360.service.ts`
