> ⚠️ MOVED → [/docs/context/FEATURE_REGISTRY.md](../context/FEATURE_REGISTRY.md) (2026-06-06)

# Product Features

Status legend: **Implemented** (working end-to-end) · **Partial** (present but
incomplete/unverified) · **Missing** (planned/scaffolding only) ·
**Needs verification** (code exists, behavior unconfirmed in this pass).

Derived from the route table (`src/App.tsx`), backend modules, and the prior
`docs/PRODUCT_FEATURE_CATALOG.md`. Where they disagree, trust code and re-verify.

| Feature | Frontend route | Backend module | Status | Notes |
|---------|---------------|----------------|--------|-------|
| Authentication (login/register/me) | `/login`, `/register`, `/forgot-password` | `auth` | Implemented | JWT; `forgot-password` flow **Needs verification** (no reset endpoint seen) |
| RBAC roles & permissions admin | `/settings/users`, `/settings/permissions` | `rbac` | Implemented | 8 roles, ~90 permissions, registry-driven |
| White-label / branding | `/settings/client` | `client-settings` | Implemented | Super-admin only; public branding endpoint |
| Dashboard / KPIs | `/` | `dashboard` | Implemented | Aggregation via BullMQ; cache table |
| Add Part (warehouse intake) | `/listings/new` | `listings` | Implemented | GridConnect-style: OEM/Aftermarket/Salvage, New/Used, Process SKU → inventory draft |
| Listing editor (edit) | `/catalog/products/:id` (`/listings/:id/edit` redirects) | `listings` | Implemented | One product editor since 2026-12-20 (slice 3e): per-marketplace tabs, eBay preview, condition, History link |
| Listing revision history | `/listings/:id/history` | `listings` | Implemented | `ListingRevision` |
| AI listing generation | (in editor) | `listings` (`listing-generation.controller`) | Partial | OpenAI-backed; verify quality/limits |
| Listings v2 (cached) | — | `listings` (`listings-v2.controller`) | Partial | Redis cache interceptor |
| Export rules | — | `listings` (`ExportRuleService`) | Partial | HTTP controller (was `/api/api/export-rules`, no callers) removed 2026-12-19; service kept |
| Catalog manager / search | `/catalog`, `/sku/:id` | `catalog-import` | Implemented | Faceted automotive search. Listing status badges: Published, Ready to Publish, Need Images, Needs Review (any unknown status also shows as Needs Review and never offers Publish) |
| Catalog manager / search | `/catalog`, `/sku/:id` | `catalog-import` | Implemented | Faceted automotive search; quick **Has Price** filter; **Studio Day** filter (the Image Drive day of the unit's photos); every column header sortable (asc/desc) via `GET /listings/search?sort=<col>_<asc\|desc>` |
| Catalog CSV/bulk import | `/catalog/import` | `catalog-import` | Implemented | BullMQ; memory-heavy |
| Motors filters view | `/catalog/motors-filters` | `catalog-import` | Implemented | Motors-specific facets |
| Compliance audits | (catalog) | `catalog-import` (`compliance.controller`) | Partial | `catalog.compliance` |
| Ingestion (images/AI) | `/ingestion` | `ingestion` | Removed 2026-12-19 | Never used in production; see [audit](../audits/2026-12-19-app-coherence-audit.md) (the page was a client-side mock). Image enrichment and the Pipeline remain |
| Pipeline wizard | `/pipeline` | `ingestion` (`pipeline.controller`) | Partial | Multi-step enrichment; review queue |
| Motors Intelligence dashboard | `/motors`, `/motors/:id` | `motors-intelligence` | Removed 2026-12-19 | Never used in production; see [audit](../audits/2026-12-19-app-coherence-audit.md) |
| Motors AI upload | `/motors/upload` | `motors-intelligence` | Removed 2026-12-19 | Never used in production; see [audit](../audits/2026-12-19-app-coherence-audit.md) |
| Motors review queue | `/motors/review` | `motors-intelligence` | Removed 2026-12-19 | Never used in production; see [audit](../audits/2026-12-19-app-coherence-audit.md) |
| Fitment manager (YMMT) | `/fitment` | `fitment` | Implemented | Make/model/year/submodel/engine |
| VIN listings / lookup | `/fitment/vin` | `fitment` | Partial | `VinCache` |
| Inventory manager | `/catalog?view=intake` (`/inventory` redirects) | `inventory` | Implemented | Catalog's Intake view since 2026-12-19 (Phase 3 slice 3f); ledger, allocations, events, sync |
| Orders | `/orders` | `orders` | Implemented | eBay order import |
| eBay store integration | `/settings/integrations/ebay` | `integrations/ebay` | Implemented | Multi-account/multi-store OAuth. Per-seller **Reconnect**; signing in again with an already-connected (or disconnected) seller re-authorizes its existing store instead of creating one (2026-11-18) |
| eBay store detail / policies | `/settings/integrations/ebay/:id[/policies]` | `integrations/ebay` | Partial | Business-policy mapping/sync |
| Publish dialog (was the eBay publish wizard) | Catalog row/bulk Publish, product editor; `/catalog/products/:id/publish/ebay` redirects | `integrations/ebay` (durable job) | Implemented | Phase 3 slice 4 (2026-12-20): one dialog, one durable job, per-store marketplace version (D6), "Check before publishing"; 2026-12-20: policies start on Automatic and the check lists each store's policies; a "Published" badge in the Catalog list shows where the part is live, and published rows have their own Publish button |
| eBay OAuth callback | `/channels/ebay/callback` | `integrations/ebay` | Implemented | Public callback |
| eBay/marketplace preview | `/preview` | `listings` | Implemented | Listing preview |
| Channels (multi-marketplace) | — | `channels` | Partial | Shopify/Amazon/Walmart scaffolding |
| AI enhancements (approve/apply) | — | `channels` (`ai-enhancement.controller`) | Partial | |
| Bulk actions | Catalog › select rows › **Bulk edit** (old `/bulk-actions` redirects) | `listings` | Live | `listings.update` |
| Automation rules | `/automation` | `automation` | Removed 2026-12-19 | Never used in production; see [audit](../audits/2026-12-19-app-coherence-audit.md) |
| Templates | `/templates` | `templates` | Removed 2026-12-19 | Never used in production; see [audit](../audits/2026-12-19-app-coherence-audit.md); `/api/listings/generate*` no longer takes `templateId` |
| Pricing intelligence | — (settings) | `pricing-intelligence` | Partial | Pricing rules/insights |
| Notifications (in-app + WS) | `/notifications` | `notifications` | Implemented | Socket.IO `notifications` namespace; Auto Parts header bell shows the live unread count and opens the page (no sidebar item since 2026-12-19) |
| Audit trail | `/audit` | `dashboard` (`audit-logs`) | Implemented | Auth + entity audit logs |
| Settings (tenant) | `/settings` | `settings` | Implemented | Pricing rules, shipping profiles |
| Storage / image assets | — | `storage` | Implemented | S3 + thumbnails + cleanup |
| Feature flags | — | `common/feature-flags` | Partial | Admin-gated; `/api/feature-flags` (double prefix fixed 2026-12-19) |
| Health checks | — | `health` | Implemented | `@Public()` |

## Warehouse stock and procurement (2026-10-05)

Shared by Auto Parts, Fashion and B&I at `/<workspace>/stock`. Design: [../architecture/WAREHOUSE_INVENTORY.md](../architecture/WAREHOUSE_INVENTORY.md).
- Warehouses and bins (grid generator, printable bin labels). Stock per SKU per bin. Serial and one-off unit tracking.
- Receive, adjust (with approval over a threshold), bin moves, damage/quarantine, transfers with in-transit, and blind cycle counts.
- Orders reserve stock automatically. Pick lists are grouped by warehouse and bin. Shipping deducts stock, and cancelling releases it.
- **Selling stock you don't hold yet:** SKUs can be *stocked*, *stock + source*, or *on demand*.
  - A shortfall raises a procurement request with the best supplier offer.
  - Requests become purchase orders. Received goods are reserved straight to the waiting order.
  - Suppliers can dropship directly to the buyer.
- Channel quantity per store = linked warehouse stock − buffer + capped supplier quantity. It runs in shadow mode until push is enabled per store.
- **Item locations (2026-12-19):** where each part sits (warehouse, rack/shelf/bin, batch), in the *Item locations* tab. Imported from the SellerPundit / SalvageOS location export (check first, then import; re-imports update in place and keep changes made in Omni Core), moved or added by hand with full history, and shown in PIM Stock Lookup. Changing a location never changes stock quantities or listings. Guide: [../operations/ITEM_LOCATIONS_IMPORT.md](../operations/ITEM_LOCATIONS_IMPORT.md).
- **Item locations from warehouse sheets, Fashion (live 2026-12-26 19:05 UTC):** import a warehouse's Excel or CSV sheet (SKU, box, quantity). Omni shows per item the warehouse, box and pieces, marks it reserved when it sells and takes it out when it ships, and shows the box on the store's orders. Guide: `docs/operations/WAREHOUSE_SHEETS_IMPORT.md`.
- Weighted-average cost, valuation and aging reports, and a CSV-exportable ledger.

## eBay Marketplace Account Deletion (2026-12-06, not yet deployed)

eBay compliance endpoint `https://app.omnicoreholding.com/api/ebay/account-deletion`: answers eBay's verification challenge and queues signed account-deletion notifications (`ebay_account_deletion_requests`, status `pending`). Data erasure is behind feature flag `ebay_account_deletion_erasure` (off) and waits for an approved plan. Record: `docs/operations/EBAY_ACCOUNT_DELETION.md`.

## Store performance per vertical (2026-12-05)

Automotive and Business & Industrial each have a **Store performance** page for their own stores (Fashion had one too until 2026-12-06, when the owner asked to hide Fashion's Overview and Store performance pages; `/fashion` now opens Sales insights): how many listings are live on each eBay marketplace, what that stock is listed for, how many orders came in over 7 / 30 / 90 / 365 days compared with the period before, what state those orders are in on eBay (awaiting shipment, shipped, cancelled, refunded…), and which stores need attention (eBay login expired, listing figures not synced for 8 days). Details and decisions: [all-verticals-overview.md](all-verticals-overview.md).
- Orders now record their eBay status. Sales made before a store joined Omni are brought in once (last 90 days) for the record, without ending or lowering listings elsewhere.

## Fashion sales insights (2026-12-06)

Fashion → **Sales insights** shows how the Fashion eBay stores are selling: sales, profit, eBay fees, sell-through, what sells by brand, type, size, colour and price, listing health and the latest sales. It starts from a 3Dsellers export uploaded on the page and stays current from the connected stores (orders every minute, listing changes every hour). Details: [fashion-sales-insights.md](fashion-sales-insights.md).

## Cross-store sale sync (2026-11-20)

When a part sells on one eBay store, Omni removes it from every other connected eBay store, in every workspace, within a few minutes of the order import.
- One-off parts (quantity 1) are ended. Stocked parts drop by the quantity sold.
- Quantities are read live from eBay first. Listings already ended or at 0 are left alone.
- The SKU must match **and** the title must describe the same item (part number, car make, brand/model words, size), so a SKU label reused for different parts never ends the wrong listing. Translated copies on DE/FR/ES/IT sites still count.
- Stores whose eBay account is disconnected cannot be changed. Omni sends a notification listing those listings, so they can be ended by hand or the account reconnected.
- History and a dry run: `/api/inventory-sync/ebay/sales`. Off switch: feature flag `ebay_cross_store_sale_sync`.

## Parts Search portal (2026-10-26)

`/parts-search` — search the whole PartsBazar360 catalogue from inside Omni Core. Anyone who can open the Auto Parts workspace can use it (same `dashboard.view` permission, same login).
- One search box understands OEM/part numbers in any separator format (`86401-12020`, `86401 12020`, `A 221 820 02 64`), partial numbers, typos and year/make/model phrases. Typeahead suggests parts, makes, categories and brands.
- Results show what the engine understood ("Part number: 8640112020"), why each part matched (OEM, interchange, superseded number), and say plainly when only related parts were found.
- Filters: make, model, year, category, brand, part type, condition, in stock, has photos; plus seller and source in the internal view. Every search is a shareable URL.
- **Internal view** (when `PARTSBAZAR360_SEARCH_API_KEY` is configured): every offer on a part, including paused/ended ones and offers hidden by the Superior priority rule, with seller, store, source tag and key, seller SKU, seller base price and per-warehouse stock, each labelled Live / Hidden / Outranked. Part pages add the import source records.
- Without the key, or if PartsBazar360's internal endpoint is unavailable, the portal shows the buyer view and says so.
- **Every sellable option (2026-10-27):**
  - **Number expansion:** a part number returns the exact part, superseded numbers, OEM and aftermarket equivalents (with a "why this part?" trail), and unverified cross-references in a collapsed group. Other-make parts that merely share digits are left out, compared by manufacturer family.
  - **Availability now:** checked against PartsBazar360's database at query time, not the search index; ended listings are hidden but counted. Omni Core's own automotive warehouse stock is listed first as "In our warehouse".
  - **Fitment:** pick make/model/year/engine or decode a VIN (or type it: "left headlight 2018 Audi Q5"). Each part gets *Fits / Likely fits / Not confirmed / Does not fit*. "Fits" needs catalogue or compatibility-table evidence for the right engine; title-derived data is at most "likely"; the wrong side is "does not fit".
  - **Never lose a sale:** searches with no results or no stock are logged as demand, staff can add a sourcing request, and `/parts-search/demand` lists top unsellable numbers, queries and vehicles plus open requests.
- Writes only to Omni Core's own `parts_search_events` (audit + demand). Nothing is written to PartsBazar360 or to fitment data. "Reserve / quote" is a placeholder.
- **List, then details (2026-10-27):** searching — including picking a part in the typeahead — always shows the list of every option for that number; the picked part is highlighted. Clicking an option opens its full description in a modal without leaving the list:
  - why it is an option;
  - every cross-reference number by role (each one click to search);
  - every vehicle it is documented for, with how strong the evidence is;
  - stock and sellers;
  - item specifics.

  Arrow keys move to the next or previous option.
- **Cross-compatibility used in full (2026-10-27):** number search now also reads the listing's item specifics. That covers interchange numbers, superseded numbers, and OE numbers in five languages. It also finds numbers inside comma-separated OE lists, and uses structured fitment rows alongside each part's compatibility list. Superseded numbers now show as "Replaces / replaced by" instead of a plain OE match.
- **Image downloads (2026-10-27):** from any result (gallery or the row's **Image** button) or the part page, download the full-size image or all images of a part as a zip. "Full size" means:
  - the original file for photos in Omni Core's storage, not a resized web copy;
  - eBay's largest rendition (1600 px) for eBay photos, or the stored size when eBay has nothing larger.

  Files are named after the part (`Toyota-86401-12020-1.jpg`).

## Fashion batch publish: "Publish next N" (2026-11-09)

From the Fashion Catalog, **Publish next...** takes the oldest N unpublished listings, stores each
photo in S3 (original + thumb/small/large WebP + eBay JPEG master), runs a counterfeit/VeRO check on
text, price and photos, applies safe fixes, and publishes listings that pass using the S3 masters.
A dry run shows what would publish without touching eBay or the catalog. A live batch needs a
reviewer to confirm authenticity once for passing listings; anything risky goes to
`/fashion/compliance-review`, where a reviewer sees the issues, photo previews and an AI fix diff.
Batch progress, per-listing audit log, retries and the CSV report are at `/fashion/batches`. Business
rule: fixes make a listing accurate and never hide a possible counterfeit. Replica wording, a logo
mismatch, or a below-floor price on a protected brand blocks publishing. Spec:
[FASHION_BATCH_PUBLISH.md](../architecture/FASHION_BATCH_PUBLISH.md).

## Fashion Publish Studio (2026-11-29)

**Skip the AI check** (2026-12-03): a checkbox on the Studio page and in "Publish to other stores", off by default. The
run uses only the basic checks (photos, banned words, policies, eBay), costs nothing and leaves the text alone. A live
run asks the person to confirm that the items are authentic. A listing an earlier AI check blocked stays blocked while its
photos and details are the same. The run report can also run its paused, failed and needs-fix rows without the AI check.

**Create or update** (2026-12-03): give the Studio SKUs; a SKU that is not on the store gets a new listing, a SKU that
is live gets its listing updated. You tick which parts an update sends (title, description, item specifics and
category, photos by default; price and quantity only if you tick them). A policy or location you pick for the store goes on new
and live listings; with "Default", live listings keep theirs. Everything else stays as it is on eBay. "Leave it alone" creates only the missing ones. The review table says Create / Update / Leave alone
per store, and the report shows what changed. A check-only run shows the same without sending anything.

**AI fixes the issues** (2026-12-01): "Let the AI fix the issues it finds" (on by default for new runs) and "Fix N with AI"
on the run report and the tracking page. Claude answers each open issue (size and Size Type, department, category,
measurement unit, price from web comparables, brand, title, missing item specifics) or confirms a low-confidence check.
On a live run the answers it is sure of are written and the rows are re-checked and published automatically; the rest
show as one-click fixes with the AI's reason. Authenticity doubts always wait for a person.

**Batch tracking** (2026-11-30, `/fashion/publish-studio/runs/:id/track`, "Track this batch" on every run report and
"Track" in Recent runs): follows a batch of SKUs from its original run to the end, across every later run however it
was started (re-checks, retries, live title updates, the older Publish batches screen). Per store target it shows how
many are published, in progress, need a fix, blocked or failed; per listing its status, eBay item link, last run and
open issues, and the other stores it is already live on. It refreshes itself while a run is going and exports CSV.
**Publish to other stores**: select listings (or "all published"), pick stores and marketplaces with their policies and
location, and start a check-only or check-and-publish run; it reuses the stored AI check and, since 2026-12-03, updates
listings already live on a chosen store; its own tracking page opens.
**Fix on the tracking page** (2026-11-30): each unfinished listing has "Fix N issue(s)", which opens its issues in place with
the same Apply / Edit / Mark as checked / Hold actions as the run report; a bar then offers Re-check or Re-check and publish
for everything fixed, and the page follows the result.

`/fashion/publish-studio`: paste SKUs, upload a CSV/Excel file, or search and multi-select, then pick
**one or more** active eBay stores and marketplaces from one dropdown (one click selects them all),
each with its own shipping, payment and return policy and item location (where the items are, e.g.
Karachi, for any store; copied to that store's eBay account on a live run)
(default: the store's own; since 2026-11-30). Stores run one
after another. Claude (Haiku 5.5, with web search) checks each item's photos and listing and
enriches the title, item specifics (only eBay-allowed values) and description **once per canonical**.
The stored result is reused for the next store, and nothing is paid again unless the photos or data
change. A Fashion admin's live run publishes every listing that passes the AI gate **with no approval
step**; listings already live on the store are left alone unless "Update live listing" is ticked. The
rest come back in a report grouped by issue (size not allowed, stock photos only, low confidence,
authenticity risk...), with **Apply fix** (to the whole group or the selected rows), **Mark as checked**,
**Hold** and inline edits; **Re-check** publishes what now passes. Business rules: the label in the
photos beats seller data; nothing web-only is written; counterfeit signs, the wrong item in the
photos and placeholder-only photos always block; AI approvals are marked `ai_auto`. Spec:
[FASHION_PUBLISH_STUDIO.md](../architecture/FASHION_PUBLISH_STUDIO.md).

## For each major module — quick reference

For purpose, key files, data flow, DB tables, permissions, and extension notes
per module see [/docs/architecture/codebase-map.md](../architecture/codebase-map.md),
[database.md](../architecture/database.md), and [api-map.md](../architecture/api-map.md).

Detailed business/feature narrative (sales-oriented) is preserved in
`docs/PRODUCT_FEATURE_CATALOG.md`.

## Branding note

The app shell and login use "Omni Core"; the internal database name remains `listingpro`.
Standardize before external use. (Tracked in known-gaps.)

## Product information (PIM)

Auto Parts → **Product Info (PIM)** holds the product master loaded from a PIM export. It finds a product by words, SKU or part number in any notation, says for each product whether it is ready for eBay, needs optimization or is blocked, lists what is missing or inconsistent, and proposes values it can fill from data already present. Details: [pim.md](pim.md).

## WhatsApp sales assistant (2026-12-18)

Customers on the WATI WhatsApp number are answered by Claude Haiku 5.5 from Parts Search (buyer prices, stock, fitment). It collects the vehicle and part, and hands buyers who are ready to order, want a price or delivery quote, need sourcing, or ask for a person to a WATI sales agent with a summary. If it cannot answer within 3 minutes, a person gets the chat. Any WATI account can be connected from `/whatsapp` (no deploy); each goes off → test numbers → everyone. See [WATI_ASSISTANT.md](../architecture/WATI_ASSISTANT.md).

## Inbox for every Fashion store, with reply drafts (live 2026-12-26 18:15 UTC, drafts on for The Fashion Story only)

Buyer questions of all Fashion stores in one list, the longest waiting first. Claude drafts an answer from the listing, measurements, shipping terms and order; a person checks and sends it. Returns, refunds, cancellations, address changes, authenticity and complaints always go to a person. Off per store until switched on. Rules: [store-inbox.md](store-inbox.md).

## Orders on the warehouse sheets (Fashion, live 2026-12-26 19:47 UTC, every warehouse off)

Each new order is added to the Google Sheet of the warehouse that has the item, with its box. The tracking number the warehouse types there is confirmed by a person and sent to eBay. Orders without a clear warehouse wait for a person. Off per warehouse until switched on. Rules: [warehouse-orders.md](warehouse-orders.md).

## Automatic messages to Fashion buyers (live 2026-12-26 17:09 UTC, every store off)

Each Fashion store can send its buyers messages by itself after an order is placed, shipped or delivered, including the garment's measurements. Off by default, with a test run that sends nothing, a list of orders whose measurements are missing, and a history of what was sent. Rules: [auto-messages.md](auto-messages.md).

## Store workspace in every vertical, with buyers, sales, money and health (built 2026-12-25, not deployed)

Auto Parts, Fashion and Business & Industrial each open a connected eBay store and work in the same views: **Health** (what eBay's rules and good practice say about the store, with one-click fixes), **Live on eBay**, **Orders**, **Returns**, **Messages** (buyer questions, inbox), **Offers** (best offers, offers to watchers), **Feedback**, **Sales & ads** (markdown sales, promoted listings), **Money** (payouts, fees, selling limit) and **Changes**. Fashion and B&I reach it under "Store workspace"; Auto Parts under Store lists. The store page opens with what waits in each store today. Sales & ads also creates volume pricing, order discounts and coupons. A fashion listing is never taken under its MergeKart price. Details: [store-workspace.md](store-workspace.md).

## Store workspace (live since 2026-12-21 11:39 UTC)

Opening a store shows its parts, the parts not live there yet, everything it has on eBay (edit, reprice, end, relist), its photo templates and a log of changes. **Orders** (send with tracking, several at once, packing slips, cancel, refund) and **Returns** (returns, cancellations, "item not received" requests, answered from the page). Seller Hub areas still to come, and those eBay keeps to itself: [store-workspace.md](store-workspace.md).

## Store lists (2026-12-21)

Each eBay store has a list of the parts its team chose from PIM, with stage (picked, live, ended, sold out), stock, price and the other stores that have the part. Teams are given stores in Settings → Teams. Stock is shared, so a part can be in several lists. Since release 2 each store has its own prices (typed, or a price rule) and publishes from its list, with a ready check and the reason for anything held back; a changed price can be sent to live listings after confirming. Since release 3 it exports parts to Excel or CSV for Claude or any other tool, and imports the result for that store only, with a preview of every change and an undo. Since release 4 each store can have its own listing design, applied to every publish ([store-designs.md](store-designs.md)). Rules: [store-lists.md](store-lists.md).

**With Claude (release 5):** a connected assistant can read store lists, add parts, propose a store's own text, prices and vehicles, and publish ready parts. Every change waits for approval in AI approvals.

**Overview (release 6):** where every store's parts stand, and what was added, published, sold and handled in the last 1, 7, 30 or 90 days, per store and person.

## Personal virtual stores — "My Store" (2026-12-15)

> **Removed 2026-12-21** with store lists release 6. Replaced by store lists.

People pick PIM units into their own store and publish them to their assigned eBay stores, split across stores. Units are exclusive and expire after 14 days unlisted. Sales and PIM stock drops are booked automatically. Managers get a team view and can release or move items. Full rules: [docs/product/virtual-stores.md](virtual-stores.md).
