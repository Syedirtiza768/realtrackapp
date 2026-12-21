# Routes & Screens

- `/auto-parts/catalog/pim` opens PIM stock and review, daily production and store reconciliation. Requires `catalog.view`. Individual actions use the catalog, PIM approval and published-listing permissions. The PIM workspace picker initially prefers the session workspace when it contains automotive catalog records, otherwise it opens an authorized workspace with records.
- `/auto-parts/pim-stock` opens part-number lookup, optional VIN filtering and the connector inbox. Requires `pim.stock.lookup`. Warehouse and catalog links require their corresponding read permissions. Stock Lookup offers a workspace picker and follows the selected workspace when opened from PIM Operations.


> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Source**: Extracted from `docs/FRONTEND_MAP.md` route table (2026-05-29).
> For component details and file paths, see [COMPONENT_MAP.md](COMPONENT_MAP.md).
> For API endpoints backing each screen, see [/docs/architecture/API_CONTRACTS.md](../architecture/API_CONTRACTS.md).

---

## Route Structure

All protected routes wrapped in `<ProtectedRoute>` and `<Shell>`. Public routes render without Shell.

### Public Routes (No Shell)

| Route | Component | Purpose |
|-------|-----------|---------|

| `/` | `LandingPage` | Public connected-commerce overview with illustrative product stories, interactive intake/enrich/review/publish walkthrough, FAQ, and links to the Auto Parts, Business & Industrial, and Fashion workspaces |

| `/login` | `LoginPage` | General/Auto Parts login; returns to `/auto-parts` after sign-in |
| `/auto-parts/login` | `LoginPage` | Explicit Auto Parts login; returns to `/auto-parts` after sign-in |
| `/register` | `RegisterPage` | User registration |
| `/forgot-password` | `ForgotPasswordPage` | Password reset request |
| `/channels/ebay/callback` | `EbayOAuthCallback` | eBay OAuth callback |

### AI approvals (2026-12-19, no Shell)

| Route | Component | Permission | Purpose |
|---|---|---|---|
| `/ai-approvals` | `AiApprovalsPage` | `mcp.write` | Changes an AI assistant prepared, and their runs |
| `/ai-approvals/:id` | `AiApprovalsPage` | `mcp.write` | Preview (counts, per-item values, photo thumbnails), Approve / Reject, live progress, Stop |

Outside the vertical trees so the one link an assistant gives works for every workspace.
Since 2026-12-19 the auto-parts, fashion and Business & Industrial menus show an "AI approvals" item for users with `mcp.write` (sidebar module key `ai-approvals` in `SIDEBAR_MODULE_PERMISSIONS`), and the page has a "Back to Omni Core" link.
Client: `src/lib/aiApprovalsApi.ts`.

### Protected Routes (With Shell)

| Route | Component | Permission | Purpose |
|-------|-----------|------------|---------|
| `/auto-parts` | `Dashboard` inside `Shell` | `dashboard.view` | Canonical Auto Parts / automotive application landing page |
| `/listings/new` | `SingleListingPipeline` | `listings.create` | **Add Part** — GridConnect-style intake: part type (OEM/Aftermarket/Salvage), condition (New/Used), brand, part #, price, qty → unidentified draft. Add at least two photos in Inventory before automatic identification; photo-less drafts are not assigned a guessed part title. |
| `/listings/new` | `SingleListingPipeline` | `listings.create` | **Add Part** — GridConnect-style intake: part type (OEM/Aftermarket/Salvage), condition (New/Used), brand, vehicle make, part #, price, qty → unidentified draft. The draft save does not wait on optional Image Drive lookup; fetched images attach in the background only if the listing is still photo-less. Add at least two photos in Inventory before automatic identification; photo-less drafts are not assigned a guessed part title. A 45-second client timeout tells operators to check Inventory before retrying. |
| `/listings/:id/edit` | redirect → `/catalog/products/:id` | — | Retired 2026-12-20 (slice 3e): the old `ListingEditor` was removed; the URL opens the product editor |
| `/listings/:id/history` | `RevisionHistory` | `listings.view` | View revisions |
| `/catalog` | `CatalogManager` | `catalog.view` | Table-first catalog ops: quick filters, team badges, workflow status including manual-review holds, bulk publish/policies; held rows are excluded from Ready to Publish and rejected by single/bulk publish; row title opens inventory summary modal |
| `/catalog/products/:id` | `CatalogProductDetail` | `catalog.view` (editing: `listings.update`; shared brand/part numbers: `catalog.update`) | **The one full product editor** (since slice 3e): WYSIWYG preview, one tab per marketplace version (US/AU/DE), per-version title, description, condition and policies, shared price/quantity/specifics, images, History link, publish. Accepts a listing id or a catalog product id |
| `/catalog/import` | `CatalogImportDashboard` | `catalog.import` | CSV import with an explicit Automotive, Business & Industrial, or Fashion vertical selector; vertical is sent with the upload |
| `/catalog/motors-filters` | `CatalogMotorsFiltersPage` | `catalog.view` | Motors filters |
| `/catalog/products/:productId/publish/ebay` | redirect → `/catalog/products/:productId?publish=1` (keeps `?storeId=`) | — | Retired 2026-12-20 (slice 4): the wizard page was removed; the product editor opens the one Publish dialog |
| `/pipeline` | `PipelinePage` | `pipeline.view` | Team-scoped bulk upload (product vertical + condition + team), pipeline queue table (`UPL-*` IDs, status filter), job detail via `?job=` |
| `/pipeline` (FEBEST mode) | `PipelinePage` | `pipeline.run` | Select `pre_enriched_febest_v1`; client checks exact Manifest/Products/Fitments sheet names and the server dry-run validator rechecks the workbook before enqueue |
| `/fitment` | `FitmentPage` → `FitmentManager` | `fitment.view` | Fitment rows of one listing, via `?listing=<id>`. Without it, the page explains where fitment is set (donor vehicle, PIM, AI approvals). Not in the menu |
| `/fitment/vin` | `VinListingsPage` | `fitment.view` | VIN lookup. If none of our listings match, other sellers' eBay items are shown with an amber "not in your catalogue" notice and a link to eBay; they are not saved (2026-12-19) |
| `/inventory` | redirect → `/catalog?view=intake` | — | Retired 2026-12-19 (Phase 3 slice 3f): the Workbench screen became Catalog's Intake view |
| `/bulk-actions` | redirect → `/catalog` | — | Retired 2026-12-19 (Phase 3 slice 1). Select rows in Catalog › **Bulk edit** for price (set / markup % / markdown %), category and status. The bulk bar's old "Edit" button, which opened the export-template dialog, is now **Export selected** |
| `/orders` | `OrdersPage` | `orders.view` | Order management |
| `/notifications` | `NotificationsPage` | `notifications.view` | Notifications; opened from the header bell, which shows the live unread count (`GET /api/notifications/unread-count`). No sidebar item since 2026-12-19 |
| `/audit` | `AuditTrailPage` | `audit.view` | Audit trail |
| `/settings` | `SettingsPage` | `settings.view` | General settings; tabs include **Store policies** (`ebay.view` / `ebay.manage` for edit) |
| `/settings/client` | `ClientSettingsPage` | (super_admin) | White-label settings |
| `/settings/users` | `UsersAdminPage` | (implicit) | User management |
| `/settings/permissions` | `PermissionsPage` | (implicit) | Permission management |
| `/settings/ai-routing` | `AiRoutingDashboardPage` | `ai.routing.view` | AI routing stats, policy, optimizer |
| `/settings/integrations/ebay` | `EbayStoresSettingsPage` | `ebay.view` | eBay + SellerPundit import/sync plus per-store vertical pilot configuration |
| `/settings/integrations/ebay/:accountId` | `EbayStoreDetailPage` | `ebay.view` | Store detail |
| `/settings/integrations/ebay/:accountId/policies` | `EbayPolicyMappingPage` | `ebay.manage` | Policy mapping |
| `/sku/:id` | `SkuDetailPage` | `catalog.view` | SKU detail |
| `/preview` | `EbayPreviewPage` | `listings.view` | Listing preview |
| `/image-drive` | `ImageDrivePage` | `image_drive.view` | Google Drive-style file manager; flat folder browser with recursive drag/drop folder upload, automatic part-number subfolder linking, nested-path preservation, pipeline auto-attach, search, sort, bulk select/delete, file preview lightbox, copy URL, download, pagination |

> **Removed 2026-12-19** (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)): `/ingestion`, `/motors`, `/motors/upload`, `/motors/review`, `/motors/:id`, `/automation`, `/templates`. `src/App.tsx` redirects those paths under `/auto-parts/` to `/auto-parts`. The Auto Parts header lost its placeholder search box, always-on red dot and hardcoded "Systems Operational" badge; the Dashboard lost its "Ingestion Pipeline" and "Demo Mode Activity" cards; CSV Import lost "Delete everything". The sidebar now has 32 items.

---

## Authentication Flow

## Vertical catalog routes (2026-09-12)

The canonical parity surfaces are `/auto-parts/catalog`, `/business-industrial/catalog`, and `/fashion/catalog`. The B&I and Fashion `/listings` collection routes remain aliases to the shared workspace; their `/listings/editor` and `/fashion/listings/:id[/edit]` routes remain full vertical editors. Both shared surfaces use `CatalogWorkspace` with loading-safe checkbox facets, searchable/collapsible filters, empty-catalog versus no-match states, server-side pagination, URL/session persistence, quick view, drag-reorder image management, bulk actions with pending and record-level failure feedback, export, and publish-job progress that distinguishes submitted, processing, published, partially failed, and failed without treating panel close as cancellation. B&I keeps its desktop filter column and mobile filter drawer. Fashion uses horizontal dropdowns above results for brand, category, condition, status, stock, Fashion category, department, item type, size, color, and material; less-used filters open in an accessible Advanced Filters drawer on desktop and mobile. Category selections use the facet's stable category ID and imported-to dates are inclusive.
The canonical parity surfaces are `/auto-parts/catalog`, `/business-industrial/catalog`, and `/fashion/catalog`. The B&I and Fashion `/listings` collection routes remain aliases to the shared workspace; their `/listings/editor` and `/fashion/listings/:id[/edit]` routes remain full vertical editors. Both shared surfaces use `CatalogWorkspace` with loading-safe checkbox facets, searchable/collapsible filters, horizontal dropdown filters above results, and an Advanced Filters drawer for less-used criteria. Fashion's dropdown row includes brand, category, condition, catalog status, stock, department, item type, size, color, and material. The workspaces also provide empty-catalog versus no-match states, server-side pagination, URL/session persistence, quick view, drag-reorder image management, bulk actions with pending and record-level failure feedback, export, and publish-job progress that distinguishes submitted, processing, published, partially failed, and failed without treating panel close as cancellation. Category selections use the facet's stable category ID and imported-to dates are inclusive.

The B&I catalog reuses the Auto Parts catalog's table-first header and action
hierarchy (summary, refresh, export, policy edit, add item, selection bar,
filtered-result feedback, dense results, and created date). Its filter panel is
deliberately vertical-scoped: eBay category, review status, stock, and only
populated B&I attributes. It does not render automotive make/model/fitment
controls or empty legacy import/location/condition facets.

### One product editor (2026-12-20, Phase 3 slice 3e)

- **One editor:** `CatalogProductDetail` (`/auto-parts/catalog/products/:id`) is the only full product editor (decision D4).
- **Redirects:** `/auto-parts/listings/:id/edit` and `/auto-parts/inventory/:id/edit` redirect to it (`RedirectToProductEditor` in `src/App.tsx`). The id may be a listing id or a catalog product id.
- **Tabs:** one per marketplace version. The open tab is the version a save goes to: one `PATCH /api/listings/:id/product` on that row.
- **Field ownership** (slice 3c):
  - Title, description, condition and policies belong to that version.
  - Price, quantity, brand, part numbers and other specifics are shared by every version. A price is typed in the tab's currency.
- **Locked tabs:** while edits are unsaved, the other tabs are locked.
- **Permissions:** editing needs `listings.update`. Shared specifics also need `catalog.update`; without it the editor stops the save and says why.
- **409:** shows **Reload latest**. It refetches the versions and keeps the edits in the form.
- **History** opens `/auto-parts/listings/:id/history` for the version shown.

### Automotive modal image mutations

**One detail panel (2026-12-19, Phase 3 slice 3d):** `CatalogInventoryDetailModal` is the part detail panel for both Catalog and Workbench (`InventoryManager`); the old Workbench panel `inventory/InventoryDetailModal` is removed.
- Its `ListingInsightsSection` adds what only the Workbench panel had: part numbers and description, readiness (missing fields, AI enrichment status with **Run / Run again**, gated `inventory.enrich`), the US/AU/DE versions, the live eBay store listings (price in each site's currency), the pipeline job, and part fitments when the catalogue has none. It reads `GET /api/inventory/listings/:id/detail` and is hidden without `inventory.view`.
- Photos uploaded from Workbench still start AI enrichment (`autoEnrichUploads`); from Catalog, enrichment runs only on request (D3). Since slice 3f the Workbench is Catalog's Intake view, which keeps `autoEnrichUploads`.
- The Workbench panel's "Open full editor" link to `/auto-parts/inventory/:id/edit` is gone; the panel links to the product editor. Since slice 3e (D4) that URL redirects to the product editor.

The Auto Parts `CatalogInventoryDetailModal` receives a `listing_records` ID. Reorder/remove uses `PATCH /api/inventory/listings/:listingId/images/reorder`, while newly uploaded images use `PATCH /api/inventory/listings/:listingId/images` with uploaded asset IDs. At least two photos are required for part identification. The image-save endpoint queues one photo-first enrichment job; new images can restart a completed job. If photos do not confirm the entered part number, lookup fails closed and surfaces a review-needed error instead of falling back to seller listings. Later enrichment cannot overwrite photo-derived title, type, description, or MPN, and failed validation cannot write generated identity fields.
The Auto Parts `CatalogInventoryDetailModal` receives a `listing_records` ID, which is the source of truth for its image list. The primary part photo is shown in a contain-fit frame; saved photos appear in the existing Product Images gallery lower in the modal, where authorized users can reorder, remove, upload, and copy URLs. Selecting a gallery thumbnail opens the full image viewer. There is no second thumbnail strip near the title, so the same saved photos are not repeated in two galleries. The shared `OptimizedImage` component sizes its image to the frame so `objectFit` is honored. Before appending uploaded assets with `PATCH /api/inventory/listings/:listingId/images`, the modal persists pending removals/reordering through `PATCH /api/inventory/listings/:listingId/images/reorder`; this prevents previously removed images from returning after refresh. Add Part saves the selected vehicle make but leaves product identity unassigned until at least two photos are available. Optional Image Drive lookup runs after the draft response and re-reads the listing before attaching photos, so it cannot replace a user upload made after save. The backend queues one photo-first enrichment job; new photos can restart a completed run. If photos do not confirm the part number, lookup fails closed and surfaces a review-needed error instead of falling back to seller listings. Inventory labels that case `Needs review`; `Needs photo` is limited to explicit missing-photo or photo-coverage errors. A failed AI quality gate cannot overwrite the photo-derived title, type, description, or MPN. The client stops waiting for a draft-save response after 45 seconds and prompts the operator to check Inventory before retrying to avoid duplicates.

### Backend contract

- Fashion: `/api/fashion/catalog/search`, `/search/suggest`, `/search/facets`, `/products/:id`, `/bulk/*`, and `/export`. `search` and `search/facets` also accept `POST` with a JSON body, which the page uses when the **SKU list** filter is set (paste or CSV/Excel upload; see `docs/architecture/CATALOG_WORKSPACE.md`).
- Business & Industrial: `/api/business-industrial/catalog/search`, `/search/suggest`, `/search/facets`, `/summary`, `/products/:id`, `/bulk/*`, `/categories`, and `/export`.
- Both verticals’ catalog responses include only organization/vertical/team-authorized records and publication summaries from accessible stores. B&I requires exact organization and `business_industrial` tags for catalog products, inventory mirrors, and channel joins; Automotive alone retains compatibility with historical null-tagged rows.

### Login
```
Submit credentials → POST /api/auth/login → Store JWT (localStorage, mk_auth_token) → Store user (mk_auth_user) → Redirect to /
```

### Authenticated Requests
```
fetchWithAuth adds Authorization: Bearer <token> → On 401: clear localStorage, redirect to /login
```

### Logout
```
POST /api/auth/logout (Redis token revocation + audit) → Clear localStorage → Redirect to the vertical login
```

---

## Permission System

### Route-level Protection
```tsx
<ProtectedRoute permissions={['listings.create']}>
  <SingleListingPipeline />
</ProtectedRoute>
```

### Component-level Protection
```tsx
<Can permission="listings.delete">
  <DeleteButton />
</Can>
```

### Hook Usage
```tsx
const { can } = usePermissions();
if (can('listings.delete')) { /* show delete */ }
```

---

*Created: 2026-06-06.*

## Fashion workspace routes (2026-09-09)

Fashion has a separate shell and login boundary rather than reusing the automotive navigation.

| Route | Component | Permission | Purpose |
|-------|-----------|------------|---------|
| /fashion/login | FashionLoginPage | public | Fashion-specific login on the shared light canvas |
| /fashion | FashionHomeRedirect | (first allowed menu item) | Opens the first Fashion menu item the user may see (since 2026-12-06; `FashionDashboardPage` was deleted 2026-12-19) |
| /fashion/catalog | FashionCatalogPage | fashion.listings.view | Shared catalog workspace with Fashion-specific horizontal filter dropdowns above results; Add Item opens the photos-first editor |
| /fashion/listings | FashionCatalogPage | fashion.listings.view | Alias of `/fashion/catalog` |
| /fashion/listings/new | FashionListingEditorPage | fashion.listings.create | Photos-first Add Item: collect photos, optional identification, category-aware Fashion fields, save |
| /fashion/listings/:id | FashionListingEditorPage | fashion.listings.view | Reopen a saved Fashion item |
| /fashion/listings/:id/edit | FashionListingEditorPage | fashion.listings.update | Edit a saved Fashion item |
| /fashion/import | FashionImportPage | fashion.import | CSV/XLSX Fashion import |
| /fashion/review | FashionReviewPage | fashion.review | Explicit authenticity approval |
| /fashion/stores | FashionStoresPage | fashion.stores.view | Fashion seller connections and store enablement |
| /fashion/users | FashionUsersPage | fashion.users.manage | Fashion-admin workspace members and roles |

A 401 from a Fashion page preserves the Fashion login route. A Fashion-authenticated user is not given access to automotive routes by this route tree.

## Business & Industrial workspace routes (2026-09-09)

| Route | Component | Permission | Purpose |
|-------|-----------|------------|---------|
| /business-industrial/login | BusinessIndustrialLoginPage | public | Dedicated B&I login surface |
| /business-industrial | BusinessIndustrialDashboardPage | business_industrial.dashboard.view | Metrics and dedicated stores |
| /business-industrial/catalog | BusinessIndustrialCatalogWorkspacePage | business_industrial.listings.view | Shared Auto Parts-style catalog workspace with direct Product/SKU/Price/Date column sorting; header filters for MPN, category, condition, price/stock, images, date, and publication status; brand/category/condition/review/stock and populated B&I facets; horizontal quick-filter bar and advanced-filter drawer; compact mobile product cards; mixed selection checkboxes; canonical detail hydration; complete image viewer/lightbox; drag-reorder images; live Published status from channels/`ebay_item_id`/listing records; multi-store validation/publish and bulk shared profile/policy dropdowns; export; and publish progress phases |
| /business-industrial/listings | BusinessIndustrialCatalogWorkspacePage | business_industrial.listings.view | Legacy alias to the shared B&I catalog workspace |
| /business-industrial/listings/editor | BusinessIndustrialListingsPage | business_industrial.listings.view | Sectioned technical editor (identity, category/marketplace, evidence, specifications, inventory, shipping) with supported unit controls, validation jump, unsaved-change warning, direct `?edit=` loading via catalog product, seller selection, live eBay leaf-category search, required item specifics, per-target validation, publish-job tracking, and publication end. Saving returns the draft to compliance review; visible completeness does not authorize publication. |
| /business-industrial/image-intake | BusinessIndustrialImageIntakeWorkspacePage | business_industrial.import | Production image intake workspace for public Google Drive or local folders, organization-scoped background processing, WebP storage, exact-folder grouping, full image retention, group evidence review, retry, Excel export, and catalog draft creation |
| /business-industrial/import | BusinessIndustrialImportPage | business_industrial.import | B&I CSV/XLSX upload, progress, preview, retry, cancel, and client error report |
| /business-industrial/review | BusinessIndustrialReviewPage | business_industrial.review | Provenance/specification/testing/restricted-category approval and private unit actions |
| /business-industrial/stores | BusinessIndustrialStoresPage | business_industrial.stores.view | Dedicated eBay seller connections, policies, and marketplace configuration |
| /business-industrial/incidents | BusinessIndustrialIncidentsPage | business_industrial.incidents.view | Verified enforcement, remote takedown status/retry, and gated release |
| /business-industrial/users | BusinessIndustrialUsersPage | business_industrial.users.manage | Temporary-password account creation, B&I roles, store assignments, and deactivation |
| /business-industrial/change-password | ChangePasswordPage (`components/auth`, shared by all four workspaces since 2026-12-19) | authenticated B&I account | Required first-login password change with B&I branding, light canvas, and return path |

The B&I route tree uses a separate Auto Parts-style sidebar shell
(`VerticalWorkspaceShell` via `BusinessIndustrialShell`) with an Outlet-based
child route tree and preserves its login path on a 401. It never grants access
to automotive or Fashion permissions. `BusinessIndustrialShell` forces the
active organization to the user's owned `business-industrial-*` workspace so
catalog/search APIs do not scope to Super Admin when the account is a member of
both. Overview Create listing requires `business_industrial.listings.create` and
opens `/business-industrial/listings/editor`. Phone and tablet layouts use a
drawer, 44px controls, and stacked actions; catalog results use cards below
`lg` and a contained table on desktop.

Business Industrial image intake accepts a public Google Drive folder or a local
directory/drop, previews source images, uploads in API-sized batches, queues
server-side processing, polls enrichment progress, displays image evidence and
warnings per exact source folder, creates each Drive-folder catalog draft as
soon as all of that folder's images are retained, and downloads the Excel
export. Folder/image work uses bounded concurrency and download retries;
incomplete folders stay retryable and are not exposed as partial drafts.
The screen clearly labels AI output as reviewable suggestions and hands drafts
into the existing listing/compliance/eBay publish flow.

The screen also accepts a public Google Drive folder URL for production intake.
It queues the server-side worker, polls processing progress, and exposes the
resulting drafts in B&I Catalog and the shared Inventory workbench. Every direct
folder with supported images is independent, decimal suffixes remain in the
`BNI-<exact-folder-name>` SKU, all available images are retained, MPN is stored
separately, and same-SKU re-intake overwrites enrichment in place. Each Drive
job processes every direct folder (unless explicitly skipped) and requires the server-side
`GOOGLE_DRIVE_API_KEY`; it never auto-publishes.

## Auto Parts sidebar groups (2026-12-19)

`Shell.tsx` builds the Auto Parts menu from `NAV_GROUPS`. The groups follow the user's job:

| Group | Items |
|---|---|
| (no heading) | Dashboard, Store performance |
| Products | **Catalog** (tabs Catalog / Workbench / VIN lookup), **Add products**, **Product data** (tabs Quality & readiness / Review & stock / Motors readiness) |
| Selling | Published Listings, Store lists, Orders |
| Warehouse | **Stock** (tabs Warehouse stock / Part lookup) |
| Tools (collapsible) | Image Drive, eBay Preview |
| Assistants | WhatsApp assistant, AI approvals |
| Other workspaces | B&I workspace, Parts Search |
| Admin (collapsible) | Settings, Users, Teams, Permissions, Client settings, eBay stores, AI routing, Audit Trail |

How the menu behaves:
- **Unchanged links and settings:** paths and sidebar module keys are the same as before, so role sidebar configs (`SIDEBAR_MODULE_PERMISSIONS`) still apply. A group with no visible item is hidden.
- **Collapsible groups:** Tools and Admin start closed. They open on their own when the current page is in them. The user's open/closed choice is saved in `localStorage` under `omni.autoparts.nav.collapsed`.
- **Active item:** the most specific matching item is the active one. `/auto-parts/catalog/import` highlights CSV Import only, no longer Catalog as well.
- **Fitment page:** `/auto-parts/fitment` is no longer in the menu. Since Phase 2 it takes `?listing=<id>`; without one it explains where fitment is set.
- **Workspace switcher:** it now also lists Parts Search, which is gated on `dashboard.view` like its route.

## Tools moved into Products (2026-12-19, Phase 3 slice 7)

- **VIN lookup** (`/fitment/vin`, `fitment.view`) is a third tab on the Catalog tab bar (`ProductsLayout`). It finds products that fit a decoded VIN.
- **Motors readiness** (`/catalog/motors-filters`, `catalog.view`, `CatalogMotorsFiltersPage`) is a third tab on Product data (`ProductDataLayout`). It filters imported `catalog_products` by eBay Motors readiness, routing, price band and localisation.
  - The page dropped its own full-page wrapper and its "CSV Import / Motors ops filters" breadcrumb.
  - Its Refresh and Reset buttons were dark-on-dark in light mode and are now readable.
- **Menu:** both left the Tools group, which now holds Image Drive and eBay Preview. Their module keys moved into the `alternatives` of the Catalog and Product data entries.

## Product data and Stock tabs (2026-12-19, Phase 3 slice 6)

Both are built on `PageTabsLayout`. The URLs are unchanged, and each pair has one menu entry through `NavItem.alternatives`.

| Menu entry | Tab | Route | Permission | Page |
|---|---|---|---|---|
| Product data | Quality & readiness | `/pim` | `pim.view` | `PimPage`: the `pim_products` master (readiness, findings, enrichment, exports) |
| Product data | Review & stock | `/catalog/pim` | `catalog.view` | `PimCatalogPage` (was "PIM Operations", heading "Auto Parts PIM"): review, production, reconciliation, store drafts |
| Stock | Warehouse stock | `/stock` | `stock.view` | `StockWorkspace vertical="automotive"` |
| Stock | Part lookup | `/pim-stock` | `pim.stock.lookup` | `PimStockPage` (was "Stock Lookup" / "PIM Stock Lookup") |

- **Where the tabs show:** only the Auto Parts stock routes get the Stock tab bar. Fashion and B&I mount `StockWorkspace` without it.
- **Menu group:** the menu group holding Stock is titled **Warehouse**.

## Products: Catalog with an Intake view (2026-12-19, Phase 3 slices 2 and 3f)

> **Updated 2026-12-19 (slice 3f):** the Workbench tab is gone. Catalog has two views and `/inventory` redirects to `/catalog?view=intake`. The notes below the table describe slice 2, when Workbench was still a separate tab.

| View | URL | Permission | Use it for |
|---|---|---|---|
| All products | `/catalog` | `catalog.view` | Search every product, edit in bulk, set shipping policies, publish to eBay |
| Intake | `/catalog?view=intake` | `catalog.view` + `inventory.view` (switch shown only with `inventory.view`) | Parts entered with Add part (`origin=add_part`): photos, storage location (inline edit, saved through `PATCH /api/listings/:id/product`), validation, enrichment status, fitments; **Send to catalog** in the More menu (`inventory.enrich`); uploads in the detail panel start enrichment |

- **Filters:** Intake adds "Fewer than 2 photos", the enrichment status and a weight range. They are sent to `GET /api/listings/search` as `missingPhotos`, `enrichment`, `minWeight` / `maxWeight`, with `include=intake`.
- **URL:** the view and these filters live in the URL.
- **Sorts:** Intake-only sorts reset to Newest when switching back to All products.
- **Access:** on prod (2026-12-19) every role with `inventory.view` also had `catalog.view`, so nobody lost access.

- **One menu entry:** the menu shows one **Catalog** entry for both, through `NavItem.alternatives`.
- **Why "Workbench":** the page was renamed from Inventory so it is not confused with warehouse **Stock**.
- **Same records, two screens for now:** both pages list `listing_records`. They stay separate until slice 3's shared detail panel makes one list possible.
- **Shared tab bar:** `components/layout/PageTabsLayout.tsx` is the tab bar behind both this and Add products.

## Add products (2026-12-19, Phase 3 slice 5)

`/listings/new`, `/pipeline` and `/catalog/import` each render inside `AddProductsLayout` (`components/add-products/`), a shared tab bar:

| Tab | Route | Permission | Use it for |
|---|---|---|---|
| One part | `/listings/new` | `listings.create` | One part by hand, with photos and a part-number lookup |
| Spreadsheet pipeline | `/pipeline` | `pipeline.view` | A team's Excel/CSV sheet; titles, categories and fitment are optimised first |
| Catalogue file import | `/catalog/import` | `catalog.import` | A catalogue or eBay File Exchange file mapped straight into the product master |

How it works:
- **Addresses unchanged:** the pages keep their URLs (deep links such as `/pipeline?job=` and Inventory's "Add Part" link still work).
- **Tab bar:** shows only the tabs the user may open, plus a link to Image Drive.
- **Menu:** the three entries became one **Add products** item in the Products group. It uses `NavItem.alternatives`: it shows if any of the three is allowed (permission and role sidebar module key), links to the first allowed one, and is highlighted on all three.

## Unified vertical routing and account switching (2026-09-11)

- `/` is always the public Omni Core landing page.
- Every Auto Parts screen is canonical under `/auto-parts/*`. Historical global
  paths such as `/catalog`, `/inventory`, and `/settings/*` redirect to the
  equivalent prefixed route so saved links remain usable.
- Auto Parts sidebar paths are relative to the vertical prefix: the Catalog
  item is `/catalog`, and `Shell.tsx` adds `/auto-parts` once. Storing
  `/auto-parts/catalog` in that item would produce the duplicated path below.
- A duplicated Auto Parts prefix (`/auto-parts/auto-parts/*`) redirects to the
  canonical `/auto-parts/*` route while preserving query parameters and hashes.
- Fashion and B&I remain under `/fashion/*` and `/business-industrial/*`.
- All three authenticated shells expose the same workspace switcher. A user
  with multiple vertical permissions switches without signing in again; every
  shell and access-denied page also offers **Sign out and use another account**.
- Dedicated login screens preserve an authorized deep-link destination. Required
  password setup returns to the current vertical, including Auto Parts at
  `/auto-parts/change-password`.
- Auto Parts settings child routes use the permission keys from
  `SIDEBAR_PERMISSION_MAP`; inventory edit requires both `inventory.view` and
  `listings.update`.

## Fashion quick capture and activity routes (2026-10-09)

| Route | Component | Permission | Purpose |
|---|---|---|---|
| `/fashion/capture` | `FashionCapturePage` | `fashion.listings.create` | Phone-first capture: session settings, batch SKU, photo slots, measurement chart, Save & next garment |
| `/fashion/intake` | `FashionIntakePage` | `fashion.listings.view` | Paginated intake history with background identification status, retry, and Add to Catalog for processed items |
| `/fashion/reports` | `FashionActivityReportPage` | `fashion.listings.view` | Filtered user/item activity report with per-store publication details and CSV export |

Fashion navigation adds **Quick capture**, **Intake history**, and **Activity report**. Processed intake items enter the Fashion Catalog only after an explicit handoff. Store and policy choices are made when selected catalog items are published. Fashion settings gains a Warehouses panel. The item editor (`/fashion/listings/:id`) uses photo slots, the measurement chart and an **Identify in background** action. See docs/architecture/FASHION_QUICK_CAPTURE.md.

## Warehouse stock routes (2026-10-05)

| Route | Guard | Component |
|---|---|---|
| `/auto-parts/stock` | `stock.view` | `StockWorkspace vertical="automotive"` |
| `/fashion/stock` | `stock.view` | `StockWorkspace vertical="fashion"` |
| `/business-industrial/stock` | `stock.view` | `StockWorkspace vertical="business_industrial"` |

The tabs are held in `?tab=`: `overview`, `items` (`&item=<id>` opens the drawer), `orders` (`&view=pick|exceptions`), `procurement` (`&view=requests|pos|suppliers|reorder`, `&po=<id>`), `operations` (`&doc=<id>`), `warehouses`, `movements`, and `locations` (2026-12-19, item locations; `&loc=<id>` opens the location panel; works before stock setup). Nav entries labelled "Stock" were added to the Auto Parts, Fashion and B&I shells. The Orders page shows a per-line stock status. See [../architecture/WAREHOUSE_INVENTORY.md](../architecture/WAREHOUSE_INVENTORY.md#9-ui).

## Fashion capture and activity report (2026-10-09)

| Route | Guard | Screen |
|---|---|---|
| /fashion/capture | fashion.listings.create | FashionCapturePage — phone-first photo slots, SKU/batch, measurements, and queued identification. |
| /fashion/intake | fashion.listings.view | FashionIntakePage — processing history and explicit Catalog handoff. |
| /fashion/reports | fashion.listings.view | FashionActivityReportPage — full activity report and CSV export. |

Catalog selection opens FashionPublishModal, where active destination stores and per-store shipping, payment, and return policies are selected. Fashion Add Item no longer chooses a store.

## Product information route (2026-12-13)

| Route | Component | Permission |
|---|---|---|
| `/auto-parts/pim` | `components/pim/PimPage.tsx` | `pim.view` |

Query parameters hold the whole view: `tab` (overview, products, findings, enrichment), the product filters (`q`, `ebayStatus`, `issue`, `source`, `brand`, `make`, `categoryId`, `partType`, `condition`, `inStock`, `hasImages`), `sort`, `page` and `product` (the open detail drawer). Sidebar entry "Product Info (PIM)" in `Shell.tsx`, module key `pim`.
