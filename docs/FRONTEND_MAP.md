> ⚠️ MOVED → [/docs/frontend/COMPONENT_MAP.md](frontend/COMPONENT_MAP.md) (2026-06-06)

# Frontend Map

> Complete reference for the React frontend structure.
> For API clients, see `/docs/API_MAP.md`.
> For component hierarchy, see route table in `src/App.tsx`.

---

## Technology Stack

| Technology | Version | Purpose |
|------------|---------|---------|
| React | 18.3.1 | UI framework |
| TypeScript | ~5.6.2 | Type safety |
| Vite | 6.0.5 | Build tool, dev server |
| Tailwind CSS | 3.4.17 | Styling |
| React Router | 7.1.3 | Routing |
| TanStack Query | 5.90.21 | Server state management |
| Lucide React | 0.474.0 | Icons |
| Axios | 1.14.0 | HTTP client (legacy) |

---

## Entry Points

| File | Purpose |
|------|---------|
| `main.tsx` | React entry point, renders `<App />` |
| `App.tsx` | Route table, provider wrapping |
| `index.css` | Global styles, Tailwind directives |

---

## Provider Hierarchy

```
QueryProvider (TanStack Query)
└── AuthProvider (authentication state)
    └── BrandingProvider (white-label theming)
        └── Router (React Router)
            └── Routes
                ├── Public Routes (no Shell)
                │   ├── /login
                │   ├── /register
                │   ├── /forgot-password
                │   └── /channels/ebay/callback
                └── Protected Routes (with Shell)
                    └── ProtectedRoute (auth + permission check)
                        └── Shell (main layout)
                            └── Feature Routes
```

---

## Route Structure

### Public Routes (No Shell)

| Route | Component | Purpose |
|-------|-----------|---------|
| `/login` | `LoginPage` | User login |
| `/register` | `RegisterPage` | User registration |
| `/forgot-password` | `ForgotPasswordPage` | Password reset request |
| `/channels/ebay/callback` | `EbayOAuthCallback` | eBay OAuth callback |

### Protected Routes (With Shell)

All protected routes are wrapped in `<ProtectedRoute>` and `<Shell>`.

| Route | Component | Permission | Purpose |
|-------|-----------|------------|---------|
| `/` | `Dashboard` | `dashboard.view` | Main dashboard |
| `/listings/new` | `SingleListingPipeline` in `AddProductsLayout` | `listings.create` | Add products › One part |
| `/listings/:id/edit` | redirect → `/catalog/products/:id` | — | Retired 2026-12-20 (slice 3e): the old `ListingEditor` was removed; the URL opens the product editor |
| `/listings/:id/history` | `RevisionHistory` | `listings.view` | View revisions |
| `/catalog` | `CatalogManager` | `catalog.view` | Catalog browser |
| `/catalog/import` | `CatalogImportDashboard` in `AddProductsLayout` | `catalog.import` | Add products › Catalogue file import |
| `/catalog/motors-filters` | `CatalogMotorsFiltersPage` | `catalog.view` | Motors filters |
| `/catalog/products/:productId/publish/ebay` | redirect → `/catalog/products/:productId?publish=1` | — | Retired 2026-12-20 (Phase 3 slice 4); the product editor opens the Publish dialog |
| `/pipeline` | `PipelinePage` in `AddProductsLayout` | `pipeline.view` | Add products › Spreadsheet pipeline (`?job=` opens a job) |
| `/fitment` | `FitmentManager` | `fitment.view` | Fitment management |
| `/fitment/vin` | `VinListingsPage` | `fitment.view` | VIN lookup |
| `/inventory` | redirect → `/catalog?view=intake` | — | The Inventory workbench became Catalog's **Intake** view (Phase 3 slice 3f, 2026-12-19); `InventoryManager` was removed |
| `/bulk-actions` | redirect → `/auto-parts/catalog` | — | Bulk edits live in Catalog's bulk bar since 2026-12-19 |
| `/orders` | `OrdersPage` | `orders.view` | Order management |
| `/notifications` | `NotificationsPage` | `notifications.view` | Notifications (opened from the header bell, which shows the live unread count; no sidebar item since 2026-12-19) |
| `/audit` | `AuditTrailPage` | `audit.view` | Audit trail |
| `/settings` | `SettingsPage` | `settings.view` | General settings |
| `/settings/client` | `ClientSettingsPage` | (super_admin) | White-label settings |
| `/settings/users` | `UsersAdminPage` | (implicit) | User management |
| `/settings/permissions` | `PermissionsPage` | (implicit) | Permission management |
| `/ebay-quota` | `EbayQuotaPage` | `ebay.view` | eBay calls left today (menu: Tools) |
| `/settings/integrations/ebay` | `EbayStoresSettingsPage` | `ebay.view` | eBay + SellerPundit import/sync (`sellerpunditIntegrationsApi`) |
| `/settings/integrations/ebay/:accountId` | `EbayStoreDetailPage` | `ebay.view` | Store detail |
| `/settings/integrations/ebay/:accountId/policies` | `EbayPolicyMappingPage` | `ebay.manage` | Policy mapping |
| `/sku/:id` | `SkuDetailPage` | `catalog.view` | SKU detail |
| `/preview` | `EbayPreviewPage` | `listings.view` | Listing preview |

> **Removed 2026-12-19** (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)): `/ingestion` (`IngestionManager`, a client-side mock), `/motors`, `/motors/upload`, `/motors/review`, `/motors/:id` (Motors Intel + Review Queue), `/automation` and `/templates`. Old links under `/auto-parts/` redirect to `/auto-parts`. The Auto Parts header no longer has the placeholder search box, the always-on red dot or the hardcoded "Systems Operational" badge; the bell links to `/auto-parts/notifications` and shows `GET /api/notifications/unread-count`. The Auto Parts sidebar has 32 items. The Dashboard no longer shows the "Ingestion Pipeline" and "Demo Mode Activity" cards, and CSV Import no longer has "Delete everything" (`POST /api/catalog-import/clear-all` is gone).

---

### Parts Search portal (2026-10-26)

A sibling of the Auto Parts, Fashion and B&I workspaces (not under `/auto-parts`), with its own shell (`PartsSearchShell` on `VerticalWorkspaceShell`). Every route except the login requires `dashboard.view`, so exactly the Auto Parts users can open it; the session (JWT in `localStorage`) is shared, so no second sign-in.

| Route | Component | Permission | Notes |
|-------|-----------|------------|-------|
| `/auto-parts/whatsapp` (short link `/whatsapp` redirects) | `WhatsAppAssistantPage` | `whatsapp.view` | WATI assistant: connected accounts (`WatiAccountsPanel`: connect, mode Off/Test/Live, webhook URL, test connection), chats by lead stage, transcript with handoff summary, hand back / take over and dry run (`whatsapp.manage`). API in `src/lib/watiApi.ts` |
| `/parts-search/login` | `LoginPage` (`heading="Sign in to Parts Search"`) | public | Logs in with `vertical: 'automotive'`; returns to the requested URL including its query string |
| `/parts-search/change-password` | `ChangePasswordPage` | authenticated | Shared page: reads the workspace from the URL (label, colour, return path). Before 2026-12-19 Parts Search users were sent to `/fashion` after saving, and `ProtectedRoute` never sent them here |
| `/parts-search` | `PartsSearchHomePage` | `dashboard.view` | Search box, recent searches (per browser), example queries, data-source status |
| `/parts-search/results` | `PartsSearchResultsPage` | `dashboard.view` | All state in the query string (`q`, repeated list filters, `year`, `inStock`, `hasImage`, `sort`, `page`, `pageSize`) |
| `/parts-search/parts/:id` | `PartsSearchPartPage` | `dashboard.view` | Deep link / new tab: the same `PartDetailView` the result list opens in a modal |
| `/parts-search/demand` | `PartsSearchDemandPage` | `dashboard.view` | Searched-but-unsellable numbers/queries/vehicles and sourcing requests (status editable) |

**Since 2026-10-27** `/parts-search/results` is the "every sellable option" view (`PartsSearchResultsPage`, `components/parts-search/options/*`, `lib/partsSearchOptionsApi.ts`):
- **Header:** vehicle bar (`VehicleBar`: make → model → year → engine picker, or VIN decode; last vehicle remembered per browser), summary sentence with stock age, removable interpretation chips (`drop=`), did-you-mean.
- **Groups and rows:** one `OptionGroupSection` per group, with `possible`, `related` and `does_not_fit` collapsed. Dense `OptionRow`s show image (click to enlarge), match badge and "why this part?" trail, verdict and evidence, price, stock and location, Omni Core stock, sellers table and actions.
- **Nothing to sell:** a sourcing-request card when nothing is sellable.
- **URL state:** `q`, vehicle params (`vehicleConfigId`, `makeId`, `modelId`, `make`, `model`, `year`, `engineLitres`, `vlabel`, `vin`), `drop`, `all=1`, `page`.
- **Fallback:** without the internal key the page falls back to the buyer view (`PartsSearchClassicResults`, the 2026-10-26 results page).
- **List first, details in a modal (2026-10-27):**
  - **Typeahead part:** picking one no longer opens a single part page. It runs the options search for that part's number (`…/results?q=<MPN>&focus=<id>`), so every exact, superseded and equivalent option shows; the picked part is highlighted ("Picked") and scrolled into view. If it is hidden as not available, a banner offers "Open its details" / "Show not available".
  - **Row click:** clicking an option title opens `options/PartDetailDialog` over the list (scroll and expanded groups kept). The dialog shows why the part is in the list (match, trail, verdict, stock), then `PartDetailView`. ← / → step through the list, Esc closes, and ctrl/cmd-click still opens the full page in a new tab.
  - **`PartDetailView`** (shared with the part page): images and downloads, facts, **cross-references by role** (part numbers, supersedes, interchange, OEM cross-references, OE; each number searchable), sellers and stock, a **structured fitment table** with evidence level and a filter, the listing's compatibility list, item specifics, description and source records.
  - **Omni Core warehouse rows** open a summary from Omni Core data (no PartsBazar360 record).
  - Match and verdict labels live in `options/labels.ts`.
  - **Description** (`ListingDescription`): seller descriptions are usually full eBay listing HTML with their own `<style>` (incl. `body`/`html`/`:root` rules). They are sanitized (`sanitizeListingDocument`, DOMPurify, keeps `<style>`) and shown in a sandboxed `srcdoc` iframe (no `allow-scripts`), sized to its content and capped at 480 px with **Show full description**. Plain-text descriptions render as text.
- **Images (2026-10-27):** clicking a result thumbnail opens `ImageGalleryDialog`: every image of the part in high quality, arrows/thumbnails, **Download full size** and **All N (.zip)**. Rows also have an **Image** quick download, and the part page has both buttons, using the server image list so indexes match. Downloads go through `fetchDownloadResponse` (JWT) and save with the server's `Content-Disposition` name (`lib/partsSearchOptionsApi.ts`: `listPartImages`, `downloadPartImage`, `downloadPartImagesZip`, `downloadOmniImage`).


Components live in `src/components/parts-search/` (`SearchBox`, `ResultCard`, `FacetSidebar`, `InternalOffersTable`, `DataSourceNotice`). The Auto Parts sidebar links to the portal ("Parts Search" under "Other workspaces", module key `parts-search`), and since 2026-12-19 the workspace switcher in every shell lists it too. A 401 on a `/parts-search/*` page sends the user to `/parts-search/login`.

## Component Organization

```
src/components/
├── auth/               # Authentication
│   ├── AuthContext.tsx
│   ├── LoginPage.tsx
│   ├── RegisterPage.tsx
│   ├── ForgotPasswordPage.tsx
│   └── ProtectedRoute.tsx
├── layout/             # Layout components
│   ├── Shell.tsx       # Auto Parts shell; grouped menu NAV_GROUPS (see frontend/ROUTES_AND_SCREENS.md)
│   ├── Sidebar.tsx
│   ├── Header.tsx
│   └── Navigation.tsx
├── ui/                 # Reusable UI components
│   ├── Button.tsx
│   ├── Input.tsx
│   ├── Select.tsx
│   ├── Modal.tsx
│   ├── Table.tsx
│   └── (other primitives)
├── dashboard/          # Dashboard
│   └── Dashboard.tsx
├── listings/           # Listings
│   └── RevisionHistory.tsx
├── catalog/            # Catalog
│   ├── CatalogManager.tsx
│   ├── CatalogBulkEditPanel.tsx
│   └── (EbayPublishWizardPage.tsx removed 2026-12-20, slice 4)
├── catalog-import/     # Catalog import
│   ├── CatalogImportDashboard.tsx
│   └── CatalogMotorsFiltersPage.tsx
├── pipeline/           # Pipeline
│   └── PipelineWizard.tsx
├── fitment/            # Fitment
│   ├── FitmentManager.tsx
│   └── VinListingsPage.tsx
├── orders/             # Orders
│   └── OrdersPage.tsx
├── settings/           # Settings
│   ├── SettingsPage.tsx
│   ├── ClientSettingsPage.tsx
│   ├── UsersAdminPage.tsx
│   ├── PermissionsPage.tsx
│   ├── EbayStoresSettingsPage.tsx
│   ├── EbayStoreDetailPage.tsx
│   └── EbayPolicyMappingPage.tsx
├── notifications/      # Notifications
│   └── NotificationsPage.tsx
├── audit/              # Audit
│   └── AuditTrailPage.tsx
├── sku/                # SKU
│   └── SkuDetailPage.tsx
├── preview/            # Preview
│   ├── EbayPreviewPage.tsx   # edit mode: RichTextDescriptionEditor for seller description
│   └── EditListingPanel.tsx
└── channels/           # Channels
    └── EbayOAuthCallback.tsx
```

---

## Library (`src/lib/`)

### API Clients

| File | Purpose | Base Endpoint |
|------|---------|---------------|
| `authApi.ts` | Auth wrapper, JWT handling | `/api/auth` |
| `listingsApi.ts` | Listings API | `/api/listings` |
| `catalogImportApi.ts` | Catalog import | `/api/catalog-import` |
| `catalogProductsApi.ts` | Catalog products | `/api/catalog-products` |
| `ebayIntegrationsApi.ts` | eBay integrations | `/api/integrations/ebay` |
| `multiStoreApi.ts` | Multi-store | `/api/ebay` |
| `ordersApi.ts` | Orders | `/api/orders` |
| `inventoryApi.ts` | Inventory | `/api/inventory` |
| `fitmentApi.ts` | Fitment | `/api/fitment` |
| `fitmentVinListingsApi.ts` | VIN listings | `/api/fitment/vin` |
| `channelsApi.ts` | Channels | `/api/channels` |
| `publishApi.ts` | Publishing | `/api/channels/ebay` |
| `pipelineApi.ts` | Pipeline | `/api/pipeline` |
| `rbacApi.ts` | RBAC admin | `/api/rbac` |
| `clientBrandingApi.ts` | Client branding | `/api/client-settings` |
| `searchApi.ts` | Search | `/api/listings` |
| `partsSearchApi.ts` | Parts Search portal (PartsBazar360 universal search) | `/api/parts-search` |


### Core Utilities

| File | Purpose |
|------|---------|
| `authApi.ts` | `fetchWithAuth`, JWT handling, 401 redirect |
| `queryProvider.tsx` | TanStack Query configuration |
| `permissions.ts` | Permission checking utilities |
| `persistence.ts` | LocalStorage helpers |
| `sanitize.ts` | Input sanitization |
| `listingsQueryHooks.ts` | React Query hooks for listings |
| `ebayFileExchangeParser.ts` | eBay file parsing |

`motorsApi.ts`, `templateApi.ts`, `pricingApi.ts`, `ingestionAdapters.ts`, `ingestionPipeline.ts`, `catalogDestructiveUi.ts` and `types/catalog.ts` were deleted 2026-12-19 (unused or tied to removed pages).

---

## Contexts (`src/contexts/`)

| File | Purpose |
|------|---------|
| `BrandingContext.tsx` | White-label branding state |

---

## Hooks (`src/hooks/`)

| File | Purpose |
|------|---------|
| `usePermissions.ts` | Check user permissions |
| `usePublicBranding.ts` | Fetch public branding |

---

## Types (`src/types/`)

| File | Purpose |
|------|---------|
| `catalog.ts` | Catalog-related types |
| `platform.ts` | Platform types |

---

## Authentication Flow

### Login

```
1. User submits credentials
2. POST /api/auth/login
3. Store JWT in localStorage (key: mk_auth_token)
4. Store user data in localStorage (key: mk_auth_user)
5. Redirect to /
```

### Authenticated Requests

```
1. fetchWithAuth adds Authorization: Bearer <token> header
2. On 401 response:
   - Clear localStorage tokens
   - Redirect to /login
   - Throw error
```

### Logout

```
1. POST /api/auth/logout (audit only)
2. Clear localStorage tokens
3. Redirect to /login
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
if (can('listings.delete')) {
  // Show delete option
}
```

---

## State Management

### Server State (TanStack Query)

```tsx
// Query
const { data, isLoading } = useQuery({
  queryKey: ['listings'],
  queryFn: () => listingsApi.getAll()
});

// Mutation
const mutation = useMutation({
  mutationFn: listingsApi.create,
  onSuccess: () => {
    queryClient.invalidateQueries({ queryKey: ['listings'] });
  }
});
```

### Client State (React Context)

- `AuthContext`: Authentication state
- `BrandingContext`: White-label branding

---

## Build Configuration

### Vite Config (`vite.config.ts`)

```typescript
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3911,
    proxy: {
      '/api': {
        target: 'http://localhost:4191',
        changeOrigin: true,
      },
    },
  },
});
```

### Environment Variables

| Variable | Purpose |
|----------|---------|
| `VITE_INGESTION_PROVIDER` | Unused since 2026-12-19 (the ingestion mock that read it was removed; still declared in `src/vite-env.d.ts`) |
| `VITE_INGESTION_API_BASE_URL` | Unused since 2026-12-19 |
| `VITE_INGESTION_HEALTH_PATH` | Unused since 2026-12-19 |

---

## Styling

### Tailwind Configuration

- Config: `tailwind.config.js`
- Global styles: `src/index.css`
- Component styles: Inline Tailwind classes

### Common Patterns

```tsx
// Card
<div className="bg-white rounded-lg shadow p-6">

// Button
<button className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded">

// Form input
<input className="border border-gray-300 rounded px-3 py-2 w-full">

// Table
<table className="min-w-full divide-y divide-gray-200">
```

---

## Warehouse stock UI (2026-10-05)

`src/components/stock/` contains `StockWorkspace` and one file per tab: Overview, Items (+ `StockItemDrawer`), Orders, Procurement, Documents, Warehouses, Movements and SetupPanel. It also contains `stockUi.tsx`, which holds the shared primitives and the `useLoad`/`useAction` hooks. The API client is `src/lib/stockApi.ts`. Since 2026-12-19 `StockItemLocationsTab` (`?tab=locations`) shows where each SKU sits, with move/edit, history, add, and the SellerPundit import drawer; `src/lib/locationImport.ts` parses the export CSV/JSON in the browser and `itemLocationsApi` (in `stockApi.ts`) calls `/api/stock/item-locations`. `PimStockPage` shows each match's item locations. Routes are listed in [frontend/ROUTES_AND_SCREENS.md](frontend/ROUTES_AND_SCREENS.md#warehouse-stock-routes-2026-10-05).

Since 2026-12-26 the Item locations tab imports warehouse sheets in Fashion (`WarehouseSheetDrawer.tsx`, reader `src/lib/warehouseSheet.ts`) and SellerPundit exports elsewhere. `store-lists/StoreOrders.tsx` shows warehouse and box per order line.

## Fashion batch publish UI (2026-11-09)

`src/components/fashion/batch/`: `FashionBatchPublishModal` (opened by the Fashion-only
"Publish next..." button in `CatalogWorkspace`), `FashionBatchesPage` (`/fashion/batches`,
`/fashion/batches/:id`), `FashionComplianceReviewPage` (`/fashion/compliance-review`),
`ListingAuditLog` drawer, `batchApi.ts`. Nav entries "Publish batches" and "Compliance review" in
`FashionShell`. See [FASHION_BATCH_PUBLISH.md](architecture/FASHION_BATCH_PUBLISH.md).

## Fashion Publish Studio UI (2026-11-29)

`src/components/fashion/studio/`: `StudioTargetPicker` (2026-11-30: one dropdown of active store ×
marketplace targets, select all, one compact row per target with shipping/payment/return/location
selects, policy sync), `FashionPublishStudioPage` (`/fashion/publish-studio`: targets,
paste / CSV-XLSX / search tray, resolve table with flags and "What will happen" (Create / Update / Leave alone), the "If a SKU is already live" choice with the parts to update (2026-12-03; policies and location come from step 1), "Skip the AI check" (2026-12-03), mode, cost
estimate, recent runs), `FashionStudioRunPage` (`/fashion/publish-studio/runs/:id`: stores in this run, totals, grouped
issues with apply / mark as checked / hold / inline edit, re-check, row details with photos and AI
sources, CSV, "Track this batch"), `FashionStudioTrackPage` (`/fashion/publish-studio/runs/:id/track`, 2026-11-30:
batch tracking — the original run followed across every later run, per-store totals and progress bar, status filter,
per-listing status with eBay item link, last run and open issues, "Also live on" other stores, run history, CSV,
auto-refresh every 10 s while a run is going, "Publish to other stores" with `StudioTargetPicker`, and inline fixing: a "Fix N issue(s)" panel per
listing plus a re-check / re-check-and-publish bar), `StudioIssueFix.tsx` (the shared issue row: Apply / Edit / Mark as checked /
Hold / Release, Edit form, measurement unit buttons, the AI fixer's note per issue; used by the run report and the tracking page), `studioApi.ts`. 2026-12-01: "Let the AI fix the issues it finds" on the Studio page and "Fix N with AI" on the run report and tracking page (`recheck` with `aiFix: true`). Nav entry "Publish Studio" in `FashionShell`; routes in `src/App.tsx`.
`batchApi.ts` knows the new states `ENRICHING`, `SKIPPED` and `PAUSED`. See
[FASHION_PUBLISH_STUDIO.md](architecture/FASHION_PUBLISH_STUDIO.md).

## Store performance pages (2026-12-05)

`src/components/dashboard/StoreOverviewPage.tsx` takes `vertical` and is mounted three times:
`/auto-parts/store-overview` (`Shell` nav "Store performance", `dashboard.view`),
`/fashion/store-overview` (hidden for Fashion since 2026-12-06: the route now redirects to `/fashion`; see below) and
`/business-industrial/store-overview` (`BusinessIndustrialShell`, `business_industrial.dashboard.view`).
It reads `GET /api/dashboard/store-overview?vertical=&days=`; each page shows only that vertical's stores.
See [product/all-verticals-overview.md](product/all-verticals-overview.md).

## Fashion home without Overview or Store performance (2026-12-06)

At the owner's request the Fashion menu no longer shows **Overview** (`/fashion`, `FashionDashboardPage`) or
**Store performance** (`/fashion/store-overview`). The menu lives in `src/components/fashion/fashionNav.ts`
(`FASHION_NAV`, used by `FashionShell`). `/fashion` renders `FashionHomeRedirect`, which opens the first menu item
the user's permissions allow (Sales insights for anyone with `fashion.dashboard.view`), so login, the workspace
switcher and the landing page still work. `/fashion/store-overview` redirects to `/fashion`. `FashionDashboardPage.tsx`
was kept but not routed until 2026-12-19, when it was deleted as dead code; Auto Parts and B&I keep their Overview and Store performance pages.

## Fashion sales insights (2026-12-06)

`src/components/fashion/FashionInsightsPage.tsx` at `/fashion/insights` (`FashionShell` nav "Sales insights",
`fashion.dashboard.view`; the first Fashion menu item, so `/fashion` opens it). Reads `GET /api/fashion/insights?days=&account=`,
refreshes every 5 minutes while open. With `fashion.import` it shows the 3Dsellers upload (one `POST
/api/fashion/insights/import` per file, listings before orders) and "Sync from eBay now". See
[product/fashion-sales-insights.md](product/fashion-sales-insights.md).

## Related Documentation

- **API Map**: `/docs/API_MAP.md`
- **Auth/RBAC**: `/docs/architecture/auth-rbac.md`
- **Codebase Map**: `/docs/CODEMAP.md`

---

*Last updated: 2026-05-29*

## Store lists UI (2026-12-21)

- Route `/auto-parts/store-lists` → `src/components/store-lists/StoreListsPage.tsx` (permission `pim.claim`; sidebar "Store lists"). `/auto-parts/my-store` redirects here.
- Routes `/fashion/store-workspace` and `/business-industrial/store-workspace` → `StoreWorkspacePage.tsx` (`fashion.stores.view` / `business_industrial.stores.view`; menu "Store workspace"). Built 2026-12-25, not deployed. Same views as the Auto Parts page without its parts lists and photo templates.
- Route `/fashion/inbox` → `StoreInboxPage.tsx` (`fashion.stores.view`; menu "Inbox"). Live since 2026-12-26 18:15 UTC. Buyer questions of every Fashion store; opens `QuestionPanel.tsx`, which the Messages view uses too.
- Route `/fashion/warehouse-orders` → `StoreWarehouseOrdersPage.tsx` (`fashion.stores.view`; menu "Warehouse orders"). Live since 2026-12-26 19:47 UTC, every warehouse off. New orders on the warehouses' Google Sheets and tracking numbers to confirm.
- Views in all three: `StoreHealth`, `StoreMessages`, `StoreOffers`, `StoreFeedback`, `StorePromotions` (Sales & ads), `StoreMoney`; shared pieces in `DeskUi.tsx`, API in `storeDeskApi.ts`. `StoresAttention.tsx` is the store list of Fashion and B&I and a strip on the Auto Parts page: what waits in each store. `storeWorkspace.tsx` holds the workspace in use (`setWorkspace`, `sharedApi`, `deskApi`) and what the user may do there (`useStoreMay`); `LiveListings`, `StoreOrders` and `StoreReturns` use it instead of fixed permission keys and addresses.
- Store workspace (live since 2026-12-21 11:39 UTC): `?view=` is `list`, `not_live`, `live`, `photos` or `activity`; filters are also in the address. `StoreFilters.tsx` (filters), `LiveListings.tsx` (live listings and change log), `LivePanels.tsx` (edit and bulk changes), `PhotoTemplates.tsx` (templates, closing photos, preview).
- Store workspace, orders and returns (live since 2026-12-21 13:32 UTC): `?view=orders` (`StoreOrders.tsx`, `packingSlip.ts`) and `?view=returns` (`StoreReturns.tsx`), client `storeOrdersApi.ts`. Both views need `orders.view`.
- Automatic messages (live 2026-12-26 17:09 UTC, every store off): Fashion store workspace, `?view=automatic` → `StoreAutoMessages.tsx`, client `autoMessagesApi.ts`.
- `StoreListPanels.tsx` (release 2): price rule, set price, send prices and publish panels.
- `StoreListFiles.tsx` (release 3): export and import panels. `enrichFile.ts` builds and reads the Excel (`exceljs`, loaded only when needed) and CSV files in the browser, and holds the instructions for AI tools.
- `StoreDesigns.tsx` (release 4): the "Listing design" view, with the block editor and a preview in a sandboxed frame.
- `AddToStoreListDrawer.tsx` opens from the Catalog bulk bar and from Product data → Review & stock.
- Settings → Teams has a Stores dialog (`TeamsAdminPage.tsx`).
- `StoreListsOverview.tsx`: the Overview tab (`?view=overview&days=`), release 6. `src/components/virtual-stores/` was removed with it.

## My Store / virtual stores UI (2026-12-15)

> **Removed 2026-12-21** with store lists release 6. The old address redirects to store lists.

- Route `/auto-parts/my-store` → `src/components/virtual-stores/MyStorePage.tsx` (permission `pim.claim`; sidebar "My Store").
- `AddToStoreDrawer.tsx` is opened from the new Units column on `PimCatalogPage.tsx` (PIM Operations).
- API client: `src/components/virtual-stores/virtualStoreApi.ts`. Rules: [docs/product/virtual-stores.md](product/virtual-stores.md).

## PIM Seller Hub export (2026-12-15)

`src/components/pim/PimSellerHubExport.tsx` adds the "Export for eBay Seller Hub" button and settings panel next to Export CSV in `PimProductsTab.tsx`. It downloads `pimApi.sellerHubUrl(...)` with `downloadPimCsv`.

## Catalog review list (2027-01-02)

`/auto-parts/catalog?view=review` (also the default when a studio-day filter is set). Code in `src/components/catalog/review/`: `ReviewDesk.tsx` (the list, which draws only the rows on screen), `useReviewSaves.ts` (loading, saving, conflicts, undo, marks), `reviewModel.ts` (columns, checks, validation), `reviewApi.ts`.

Review view photos are private S3 files: render them with `OptimizedImage` (app proxy), never the stored URL.
