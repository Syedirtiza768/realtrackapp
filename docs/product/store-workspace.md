# Store workspace: run an eBay store without Seller Hub

**Status (2026-12-21):** release A (listings and photo templates) is live since 11:39 UTC (PR #149, `stmanage-6e299108-20261221`), not yet tried on a real eBay listing. Releases B to E are not built. · **Route:** `/auto-parts/store-lists` · **API:** `/api/store-lists` · Extends [store-lists.md](store-lists.md).

## The request (owner, 2026-12-21)

On Store lists: show only connected stores; keep all live listings up to date; make the photos visible; give the same filters as Catalog and PIM; manage the eBay listings from here (create, read, change, end); show what is not live yet; give every store photo templates, set up by uploading a sample, with a choice of which photos (2nd, 3rd, 5th…) carry them, plus photos added at the end. Then: make it so complete that nobody has to open Seller Hub.

## The improved brief

> Turn each store list into the store's **workspace**. A team opens its store and can do its whole day's work there: list, price, edit and end listings, brand its photos, ship orders, answer buyers, handle returns, run offers and sales, and see how the store is doing. Every change is sent to eBay, read back, and logged with who made it and what it replaced. Nothing is reported as done until eBay shows it. Where eBay gives outside apps no access, the page says so and links to the exact Seller Hub page.

## What was wrong (checked on production, 2026-12-21)

| Seen | Cause |
|---|---|
| No photos | The page opened private S3 links directly (403). Catalog and PIM go through `/api/storage/serve` (200). |
| Stores that can't be managed | 4 of 15 stores have an expired or disabled eBay login. |
| Lists far smaller than the store | A list holds only parts whose SKU is in the catalogue. BLACKLINE has 240,854 active listings and 22,589 in its list. |
| No edit or end | Existing revise and end calls work only for listings with an Inventory API offer; most listings have none. |

## Release A: listings and photo templates

### Views
1. **Parts in this store**: the list, as before.
2. **Not live yet**: every auto part in the catalogue with no active listing in this store. Publishing one adds it to the list first.
3. **Live on eBay**: every listing in the synced copy of eBay, in the catalogue or not. Also out-of-stock and ended ones.
4. **Photo templates**
5. **Changes**: what was sent to eBay from here, by whom, and the result.

### Rules
- Export ([store-lists.md](store-lists.md), release 3) takes every filter of "Parts in this store", so the file holds what the page shows.
- Only stores with an active eBay login are shown. The others are named with a link to reconnect.
- Filters: the ones on PIM's page plus brand, category, part type, condition, stock, photos, fitment, live elsewhere, PIM eBay status, SKU, title and part number. They are kept in the page address. "Live on eBay" has its own set, limited to columns in `idx_epl_store_workspace`; there is no photo-count filter there, because it would read every full row.
- Changes to live listings: edit (title, price, quantity, category, photos, specifics, policies, description), and in bulk price, quantity, policies, photo template, end and relist. At most 200 listings per request.
- One open change per listing. Each is queued (`store-live-changes`, two at a time, never retried by itself), read back from eBay, and kept in `store_live_changes` with the values it replaced.
- Only changed fields are sent. A listing made with the Inventory API is changed through its item and offer; if the offer's stored price differs from the live price, the change is refused, because saving the offer would move the price (KNOWN_ISSUES R36).
- A price more than 30% under the current eBay price needs a confirmation, checked again on the server.
- A price set on a live listing becomes the part's own price in that store.
- Quantity changes one store only. Shared stock in Omni is not changed.
- Relisting is refused for a sold-out part and for a SKU already live in the store.
- Each change costs 3 calls from the shared 5,000-a-day Trading allowance; a request that would leave fewer than 1,500 is refused. "Read all from eBay" costs about one call per 200 listings plus 20.

### Photo templates
- Upload a sample (PNG, JPG or WebP, at least 800 px). A see-through window, or else the largest plain-coloured rectangle, is taken as the place for the product photo. The user can drag and resize it.
- Choose the photos that carry it, counted from 1. A listing with fewer photos skips the missing ones. New templates start with 2, 3 and 5.
- A store can have several templates and one default. A part can use another one, or none; the choice is offered when publishing.
- Up to 6 **closing photos** are added after every listing's own photos, and after the shared "New condition" cards.
- eBay's limit is 24 photos. Closing photos always fit; the last product photos are left out if needed.
- The setting applies to **every** publish to the store (this page, Catalog, MCP), because it is applied in `EbayPublishService.publishToStore`.
- The gallery from before the template is kept in `store_photo_originals`, so a template is never put on twice and can be undone.
- If one photo can't be opened, it is sent without the template and the reason is noted.
- **eBay's picture policy** doesn't allow borders, text or artwork added to listing photos. The page warns when the 1st photo is chosen. The owner decides how far to use templates.

## Seller Hub coverage

"Login has it" means the permission is requested when a store connects today. The stored list of granted permissions is unreliable (it shows only the basic one for every store), so each is checked with a read-only call before that release starts.

| Seller Hub area | Here | How | Needs |
|---|---|---|---|
| Active, unsold, out-of-stock listings; edit, end, relist | **Release A** | Trading and Inventory APIs | – |
| Create a listing | **Release A** for catalogue parts | Existing publish job | – |
| Photo branding | **Release A** | – | – |
| Scheduled listings, drafts, auctions, variations | Release E | Trading API | – |
| Orders: awaiting shipment, tracking, cancel, refund | Release B (the Orders page already does part of this for all stores) | Fulfillment API | Login has it |
| Returns, item not received, cancellations, disputes | Release B | Post-Order and Fulfillment APIs | Check access |
| Buyer messages and questions | Release C | Trading or Message API | Check access |
| Best offers; offers to watchers | Release C | Trading and Negotiation APIs | Login has it |
| Feedback | Release C | Trading or Feedback API | Check access |
| Sales, coupons, volume discounts, promoted listings | Release D | Marketing API | Login has it |
| Shipping, return and payment policies | Release A can apply them; create and edit in release D | Account API | Login has it |
| Store categories, time away, storefront | Release D | Trading and Stores APIs | Check access |
| Traffic, seller level, service metrics | Release E | Analytics API | **Reconnect every store** with a new permission |
| Payouts, fees, transactions | Release E | Finances API | **Reconnect**; UK and EU stores also need signed requests |
| Buying shipping labels | Not planned | eBay limits this API to approved partners | Seller Hub or own carrier |
| Product research (Terapeak sold data) | Not planned | Marketplace Insights is restricted; tickets were filed 2026-12-14 | Seller Hub |
| Bank account, identity checks, tax details, store subscription, selling limits, appeals | Never | eBay offers no access to outside apps | Seller Hub |

So Seller Hub can be left for daily work, not for account administration.

### Order of the next releases
B (orders and returns) first, because late shipping and unanswered returns harm the seller level. Then C (messages, offers, feedback), D (promotions, policies, storefront), E (reports, money, special listing types).

## API (all under `/api/store-lists/:storeId`, with `organizationId`)

Reading needs `pim.claim` and view access to the store. Changing needs `pim.claim`, `ebay.publish` and `operate` access.

| Method | Path | Purpose |
|---|---|---|
| GET | `items` | Also takes `view=not_live`, all filters above, `sort`; `addedAs` replaces the old `source` filter (`source` is now PIM's stock source) |
| GET | `facets` | Values suggested in the filter boxes |
| GET | `live` | The store's listings from the synced copy, 50 a page |
| GET | `live/:itemId` | One listing read from eBay now (1 Trading call) |
| POST | `live/changes` | `{ itemIds (≤200), action, fields?, mode?, value?, template?, confirmLow? }`; returns `batchId`, `queued`, `skipped`. Actions: `edit`, `price`, `quantity`, `policies`, `photos`, `restore_photos`, `refresh`, `end`, `relist` |
| GET | `live/changes` | The log, or one `batchId` |
| POST | `live/refresh` | Read the whole store from eBay |
| GET | `policies` | The store's synced business policies |
| GET | `photo-templates` | Templates, default, closing photos |
| POST | `photo-templates/upload?kind=template\|closing` | Multipart `file`; returns the address and the detected window |
| POST, PUT, DELETE | `photo-templates`, `photo-templates/:id` | Manage templates |
| PUT | `photo-templates/settings` | `{ defaultTemplateId, closingImages }` |
| POST | `photo-templates/preview` | A part's photos as they would be published |
| PUT | `items/photo-template` | A template for chosen parts: an id, `default` or `none` |

`GET /api/store-lists/stores` now returns connected stores only, each with `onEbay` (all active listings), and `disconnected` with the names of the rest.

## Data

- `store_photo_templates`, `store_photo_settings`, `store_photo_originals`, `store_live_changes` (new), `store_list_items.photo_template` (migration `1794900000000`).
- `idx_epl_store_workspace` on `ebay_published_listings`, and cleanup of that table after about 35,000 changed rows instead of 350,000 (migration `1794900000001`, built concurrently). Before it, on production: counting BLACKLINE's active listings took 19 s, and a title search or "newest first" passed 25 s.
- Pictures with a template are stored once per photo and template version under `store-photo-renders/`.

## Still to do for release A

1. Try one real listing of each kind (Trading-made and Inventory-made): edit, photo template, undo, end, relist.
2. **"Live on eBay" is only as fresh as the last full read.** The weekly read of 2026-12-20 failed or never finished for BLACKLINE (last good read 12-10), GMCadi and VW & RR (12-13), Primemotive (10-25) and Artistic Haul. The page shows each store's date. "Read from eBay" on chosen listings is always current.
