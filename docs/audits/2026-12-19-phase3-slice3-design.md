# Phase 3 slice 3 design: one detail panel, one editor, one list (2026-12-19)

Follows `2026-12-19-phase3-plan.md`. This is a design only: nothing here is built yet.

Sources:
- three code reads of `main` `598fee99`: the detail panels, the editors and the list backends;
- 14 days of prod API traffic (nginx, excluding the failing PartsBazar360 login bot);
- direct checks of the claims marked **confirmed**.

## 1. What people actually use (prod, 14 days)

| Surface | Traffic | Reading |
|---|---|---|
| Catalog list (`/api/listings/search`, facets) | 760 searches, 669 facet loads | The main screen |
| Catalog detail panel (`GET /api/listings/:id`) | 1,649 opens | Heavily used |
| Photo edits from the panels (`PATCH /api/inventory/listings/:id/images[/reorder]`) | 151 saves, 536 reorders | Photos are the main thing edited |
| Field saves (`PUT /api/listings/:id`, `PATCH /api/catalog-products/:id`) | 54 + 54 | One save from the Catalog panel sends both |
| Workbench list (`/api/inventory/listings`) | 91 loads, 15 detail opens | Light |
| Inventory editor (`/api/inventory/:id/editor`) | **0** | Unused |
| ListingEditor, AI generate (`/api/listings/generate`) | **0** | No links lead to them; AI generate is broken |
| eBay publish wizard (`/api/v2/listings`) | **0** | Reached only from PIM links, which are broken (see §2.2) |
| Publish | `POST /api/ebay/listings/publish-bulk` 36; `channels/ebay/publish` 0; `inventory/:id/publish` 0 | All real publishing is Catalog bulk publish |

## 2. Problems to fix before or while merging

### 2.1 Security: Workbench endpoints ignore organization and store access (confirmed in code)

- `GET /api/inventory/listings` and its facets scope only by team. They return other organizations' and other verticals' rows.
- `GET /api/inventory/listings/:id/detail`, `DELETE /api/inventory/listings/:id` and `POST /api/inventory/listings/bulk-delete` do no access check at all (`inventory-workbench.service.ts` 751-830 and 2936-2960, `getListingOrThrow` 2408).
- `PUT /api/inventory/:id/editor` and `PATCH .../donor-vehicle` find the listing, its siblings and `catalog_products` by SKU alone, with no scope.
- The Catalog endpoints already apply `automotiveScope` and store-access filters.

**Effect:** any user who has `inventory.view` / `inventory.delete` can read, and soft-delete, rows outside their organization.

### 2.2 Broken links: product links from PIM and My Store open "Listing not found" (confirmed)

`/auto-parts/catalog/products/:id` (`CatalogProductDetail`) calls `GET /api/listings/:id`, which looks the id up only as a `listing_records` id (`listings.service.ts` 325). These links pass a **`catalog_products` id**:
- PIM Review & stock: product title link.
- Part lookup: "Open part".
- PIM draft batches.
- PIM product review: "Open photos and product details".
- My Store: `c.catalogProductId`.

### 2.3 One save writes conflicting values

- **Catalog panel Save** sends `PUT /api/listings/:id` and then `PATCH /api/catalog-products/:id`:
  - The PATCH copies `title` and the policy names to **every** listing with that SKU, so localised AU/DE titles are overwritten.
  - Price and quantity are written twice.
  - What gets saved depends on which of `listings.update` / `catalog.update` the user has.
- **Full editor (`CatalogProductDetail`)** sends `title` to both endpoints, so editing the AU tab's title also overwrites US and DE.
- **Inventory editor** saves per-marketplace prices. Any later `PUT /api/listings/:id` price change copies one price to all siblings and wipes them. It also has no version check, no revision and no `listings.revise` / `price_override` check.
- **Photos** are saved only to one listing row's `itemPhotoUrl`. `catalog_products.imageUrls` and the SKU siblings are not updated. Uploading photos from the Catalog panel also starts a **forced auto-enrichment** once there are 2 or more photos.
- **Fitment** comes from two sources: the Catalog panel reads `catalog_products.fitmentData`, and Workbench reads the `part_fitments` table.
- **Condition** uses three vocabularies: `new/used` slugs (ListingEditor), eBay labels (Inventory editor) and eBay ids (`3000`, Catalog).
- **Missing UI gates:** location, donor vehicle and retry-enrichment have no permission check in the UI.

### 2.4 Lists disagree on the same SKU

- **Representative row:** Catalog shows the US-marketplace row for a SKU; Workbench shows the Add-Part (`origin='add_part'`) row. So the same SKU shows a different title, price and photo in each list, and row actions hit different rows.
- **Definitions differ:** "In stock" is > 0 in Catalog and > 2 in Workbench. Catalog's Status reflects channel and eBay state; Workbench shows the raw `status`. Workbench's "Catalog: Ready" only means enrichment completed.
- **Blank SKUs:** Workbench groups every blank SKU into one row, because `COALESCE(sku, id)` does not trim.
- **Dead sidebar filters:** Workbench's Make / Model / Category filters show counts but cannot be selected (`onChange={() => {}}`).
- **Performance:** there is no index on `importedAt`, the default sort for both lists. There is no trigram index, so both lists' `ILIKE '%…%'` / `similarity()` scan all ~102k rows.

## 3. Target design

### 3.1 Field ownership: one rule for where a field lives

| Level | Fields | Stored in | Edited from |
|---|---|---|---|
| **Product** (shared by every marketplace version of a SKU) | brand, MPN, OEM #, part type, placement, material, features, country of origin, **photos**, **fitment**, donor vehicle, eBay category | `catalog_products`, synced to all SKU rows | Panel and editor, "Product" section |
| **Marketplace version** (one per US / AU / DE / UK row) | title, description, condition + condition note, item specifics | that `listing_records` row only | Editor, marketplace tabs |
| **Price and quantity** | *decision D1* | either Product level (today's `PUT` behaviour) or Marketplace level (the Inventory editor's intent) | |
| **Listing logistics** | storage location, team, shipping / return / payment policies | the listing row (location on the intake row) | Panel |

### 3.2 One save API

`PATCH /api/products/by-listing/:listingId` with body `{ version, product?: {...}, versions?: { US?: {...}, AU?: {...} }, logistics?: {...} }`.
- **Server-side routing:** the server applies the field-ownership rule, so the client can no longer send a field to the wrong place.
- **Guards:** it keeps every guard of today's `PUT /api/listings/:id`: org / store scope, version 409, `listings.revise`, `listings.price_override`, revisions and audit log.
- **Photos:** written to `catalog_products.imageUrls` and every SKU row in one transaction. Auto-enrichment only starts when the request asks for it (decision D3).
- **Old endpoints:** `PUT /api/listings/:id`, `PATCH /api/catalog-products/:id` and `PUT /api/inventory/:id/editor` stay for a while. Each logs a deprecation warning and is removed once nothing calls it (MCP tools included).

### 3.3 One detail panel

Base it on the Catalog panel (`CatalogInventoryDetailModal`, the one that gets used), plus the Workbench-only sections:

| Section | Contents | Comes from |
|---|---|---|
| Photos | upload, reorder, delete, zoom | both today (via the new save API) |
| Product | brand, MPN/OEM, type, country, category, fitment (one source: `catalog_products.fitmentData` + `fitmentRows`), donor vehicle | both, unified |
| This listing | title, condition, price/qty, location, team, policies | Catalog panel |
| Readiness | missing-fields list, enrichment status with Retry (gated `inventory.enrich`), pipeline job link | Workbench panel |
| Where it is listed | marketplace versions (US/AU/DE), live eBay store listings | Workbench panel |
| Actions | Open full editor, Publish (opens the slice 4 dialog), Delete (access-checked route) | |

The panel is keyed on `listing_records.id`. It resolves the product once, with a scoped lookup.

### 3.4 One full editor

- **Base:** `CatalogProductDetail`, which has the real eBay preview and is the one with links pointing to it.
- **Added from the Inventory editor:** editable marketplace tabs (title, description, condition, specifics; price/qty per D1).
- **Added from ListingEditor:** the 409 "changed while you were editing" message and the History link.
- **Route:** `/auto-parts/catalog/products/:id` accepts a **listing id or a catalog product id**. A product id resolves to its primary listing row, which fixes the links in §2.2.
- **Retired:**
  - `ListingEditor`: unreachable, with fake demo content and a broken AI generate.
  - `InventoryListingEditor`: no traffic.
  - Both old routes redirect to the new editor.

### 3.5 One list

- **Endpoint:** `GET /api/listings/search` (Catalog's) becomes the single list endpoint. It gains:
  - Workbench's columns: location, validation count, enrichment status, fitment count.
  - Workbench's filters: missing photos (< 2), weight, enrichment.
  - The derived columns are computed **after** SKU grouping and paging, so the per-page cost stays flat.
- **Views:** Catalog becomes one table with two saved views:
  - **All products:** today's Catalog.
  - **Intake:** `origin = add_part`, with the location / validation / enrichment columns, Add-Part rows first. It replaces the Workbench tab.
- **Indexes:** add `(importedAt DESC, id)` and trigram indexes on title and SKU (migration, `CONCURRENTLY`).
- **Retirement:** `/api/inventory/listings` and its facets are retired once the Intake view replaces Workbench.
- **One definition of stock levels:** decision D5.

## 4. Delivery order (each step is its own PR and release)

| Step | What | Risk | Why this order |
|---|---|---|---|
| **3a** | Scope the Workbench endpoints (list, facets, detail, delete, bulk-delete, editor, donor-vehicle) with the same automotive org / store / vertical filter as Catalog | Low, backend | Security; small and independent |
| **3b** | Editor route accepts catalog product ids (fixes the 5 broken PIM / My Store links) | Low | Live bug |
| **3c** | One save API + field-ownership rule; panel and editor switch to it; stop the title / policy overwrite | Medium, backend + frontend | Removes the data conflicts before any UI is merged |
| **3d** | One detail panel (Catalog panel + Workbench sections) | Medium, frontend | Uses 3c |
| **3e** | One editor; retire ListingEditor and InventoryListingEditor | Medium | Uses 3c |
| **3f** | One list: search endpoint gains the Workbench columns, Intake view, indexes; retire `/api/inventory/listings` | Medium-high (performance on ~102k rows) | Last, behind real query plans on a prod-schema copy |

**Slice 4** (one Publish dialog) comes after 3d / 3e. The panel and editor will open it.

## 5. Decisions

**Status:** 3a and 3b are merged (PR #73) and live since 15:52 UTC 2026-12-19 (`p3s3a-38164438-20261219`). 3c (`PATCH /api/listings/:id/product`) is merged (PR #74) and live since 16:28 UTC 2026-12-19 (`p3s3c-009a120b-20261219`). 3d (one part detail panel) is merged (PR #76) and live since 19:04 UTC 2026-12-19 (frontend `p3s3d-1880a246-20261219`). D4 and D5 are decided; 3e and 3f can start.

**Taken by the owner, 2026-12-19:**
- **D1 Price and quantity: shared per SKU.** One price and quantity for every marketplace version. They sit at Product level in §3.1.
  - **Finding while building 3c:** the versions differ by currency, not by pricing. On prod, AU rows sit at a median 1.55 × US (AUD) and DE at 0.92 × US (EUR), the Seller Hub template rates.
  - **So:** the shared price is the US-dollar base on `catalog_products.price`, and each version stores it converted (`listings/utils/marketplace-price.ts`).
  - **Bug it exposed:** the old sync copied the US number unchanged to AU/DE. 621 of 1,825 AU rows equal their US price, probably from that copy; they need a separate repair.
- **Policies:** they differ per marketplace on 1,862 SKUs, so they stay per version (the "Listing logistics" row of §3.1).
- **D2 Title and description: separate per marketplace.** A save must never overwrite another version's title. This fixes today's overwrite.
- **D3 Photos uploaded in the Catalog panel: no automatic enrichment.** Enrichment runs only when asked for (Intake view or a "Run enrichment" button).
- **3a and 3b go first,** as one small PR.

**Taken by the owner, 2026-12-20 (before 3e and 3f):**
- **D4 Retire both old editors.** 3e deletes `ListingEditor` (`/auto-parts/listings/:id/edit`: demo content, broken AI generate) and `InventoryListingEditor` (`/auto-parts/inventory/:id/edit`: no traffic, unlinked since 3d).
  - **First:** their useful parts move into the Catalog product editor (`/auto-parts/catalog/products/:id`): editable per-marketplace tabs, the 409 "changed while you were editing" message and the History link.
  - **Then:** both old routes redirect there.
- **D5 "In stock" means quantity > 0** (Catalog's rule), used by the merged list in 3f.
  - **Low stock kept:** quantities 1–2 also carry a "low stock" tag and filter, so the Workbench's low-stock view is not lost.
  - **Out of stock** is quantity 0.
  - **Replaces** the Workbench's `quantityNum > 2` = in stock (`inventory-workbench.service.ts`).

Original questions:

- **D1 Price and quantity:** shared across a SKU's US/AU/DE versions (today's behaviour of the main save), or separate per marketplace (what the unused Inventory editor tried to do)?
- **D2 Title and description:** separate per marketplace, so localised titles are kept? Today one save can overwrite them all.
- **D3 Photos uploaded in the Catalog panel:** keep auto-starting enrichment, or start it only from the Intake view / on request?
- **D4 Retiring `ListingEditor` and `InventoryListingEditor`:** OK, with redirects to the one editor?
- **D5 "In stock":** quantity > 0 (Catalog) or > 2 (Workbench)?
- **Ship 3a and 3b first,** before the rest of the design is settled? They don't depend on D1–D5.
