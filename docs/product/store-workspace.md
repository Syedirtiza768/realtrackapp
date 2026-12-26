# Store workspace: run an eBay store without Seller Hub

**Status (2026-12-25):** release A (listings and photo templates, live since 2026-12-21 11:39 UTC, PR #149) and release B (orders and returns, live since 13:32 UTC, PR #165) are in production for Auto Parts. **Live since 2026-12-25 13:05 UTC (PRs #191 and #192):** the workspace for Fashion and Business & Industrial, the views Messages, Offers, Feedback, Sales & ads (with volume pricing, order discounts and coupons) and Money, Store health with one-click actions, and the list of what waits in every store, in all three workspaces. Of the customised roles, `super_admin` and `admin` were given the sales and money permissions on 2026-12-25; `staff` has none of the five `store_workspace.*` permissions (audit: [2026-12-25-vertical-parity-seller-hub-audit.md](../audits/2026-12-25-vertical-parity-seller-hub-audit.md)). No real change was made on eBay from any view yet. · **Routes:** `/auto-parts/store-lists`, `/fashion/store-workspace`, `/business-industrial/store-workspace` · **API:** `/api/store-lists` (Auto Parts, unchanged) and `/api/store-workspace/:workspace` (every vertical) · Extends [store-lists.md](store-lists.md).

## The request (owner, 2026-12-21)

On Store lists: show only connected stores; keep all live listings up to date; make the photos visible; give the same filters as Catalog and PIM; manage the eBay listings from here (create, read, change, end); show what is not live yet; give every store photo templates, set up by uploading a sample, with a choice of which photos (2nd, 3rd, 5th…) carry them, plus photos added at the end. Then: make it so complete that nobody has to open Seller Hub.

## The improved brief

> Turn each store list into the store's **workspace**. A team opens its store and can do its whole day's work there: list, price, edit and end listings, brand its photos, ship orders, answer buyers, handle returns, run offers and sales, and see how the store is doing. Every change is sent to eBay, read back, and logged with who made it and what it replaced. Nothing is reported as done until eBay shows it. Where eBay gives outside apps no access, the page says so and links to the exact Seller Hub page.

## What was wrong (checked on production, 2026-12-21)

| Seen | Cause |
|---|---|
| No photos | The page opened private S3 links directly (403). Catalog and PIM go through `/api/storage/serve` (200). |
| Stores that can't be managed | 4 of 15 stores have an expired or disabled eBay login. |
| Lists far smaller than the store | A list holds only parts whose SKU is in the catalogue. BLACKLINE showed 240,854 active listings and had 22,589 in its list. (Corrected the same day: about 120,000 are really live, the rest were copies from before its marketplace was corrected.) |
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
- Since 2026-12-25 (not deployed): calls use the site the listing is on, quantity 0 is saved as out of stock, and the same queue serves [[product/published-listings-table|edits in the Published Listings table]].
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
| Orders: awaiting shipment, tracking, cancel, refund, packing slips | **Release B** | Fulfillment and Post-Order APIs | Works with today's login |
| Returns, item not received, cancellations | **Release B** | Post-Order API | Works with today's login |
| eBay cases | **Release B**, reading only | Post-Order API | eBay has no reply or refund call for cases |
| Payment disputes | Seller Hub for now | Fulfillment API | Refused (403): **reconnect every store** with a new permission |
| Uploading a return label, sending a replacement, correcting a tracking number | Seller Hub | – | – |
| Buyer questions, the eBay inbox, a message to an order's buyer | **Built 2026-12-25** | Trading API | Works with today's login. eBay's newer Message API is refused (403) and not needed |
| Best offers; offers to watchers | **Built 2026-12-25** | Trading and Negotiation APIs | Works with today's login |
| Feedback: read, reply, leave | **Built 2026-12-25** | Trading API | Works with today's login |
| Sales (markdown): create, end. Promoted listings: campaigns, add listings, pause, end | **Built 2026-12-25** | Marketing API | Works with today's login |
| Order discounts, coupons, volume pricing | **Built 2026-12-25**: create, read, pause, resume, end | Marketing API | Works with today's login |
| Shipping, return and payment policies | Release A can apply them; create and edit in release D | Account API | Login has it |
| Store categories, time away, storefront | Later | Stores API | Refused (403): **reconnect every store** with a new permission |
| Traffic, seller level, service metrics | Release E | Analytics API | **Reconnect every store** with a new permission |
| Payouts, funds on hold, fees, refunds; the selling limit | **Built 2026-12-25**, reading only | Finances and Account APIs | Works with today's login for all 16 stores (checked 2026-12-25); UK and EU registered sellers may need signed requests (KNOWN_ISSUES R39) |
| eBay's report of policy violations per listing | Not available | Compliance API | eBay answers 404 with nothing for these logins; Store health checks its rules itself |
| Buying shipping labels | Not planned | eBay limits this API to approved partners | Seller Hub or own carrier |
| Product research (Terapeak sold data) | Not planned | Marketplace Insights is restricted; tickets were filed 2026-12-14 | Seller Hub |
| Bank account, identity checks, tax details, store subscription, selling limits, appeals | Never | eBay offers no access to outside apps | Seller Hub |

So Seller Hub can be left for daily work, not for account administration.

### Order of the next releases
A and B are live. Built 2026-12-25 and waiting for release: every vertical, messages, offers, feedback, sales, promoted listings, money, store health. Next: traffic, seller level and disputes (after the stores are reconnected with more permissions), creating policies and the other promotion kinds, special listing types.

## Release B: orders and returns

### Orders
- States: to send (most urgent first, late ones marked), cancellation asked, not paid, sent, cancelled or refunded, all. Search by order, buyer, SKU, title or tracking number.
- Opening "To send" asks eBay for the store's open orders, at most once a minute, so orders already sent on eBay disappear. New orders still come from the one-minute order poll, which also handles their stock.
- **Send:** carrier and tracking number, for one order, some lines of it, or up to a page of orders at once. Sending without tracking has to be ticked. Refused for unpaid, cancelled, refunded and already sent orders, and while the buyer is asking to cancel.
- **Cancel** (nothing sent yet): checked with eBay first; eBay refunds the buyer in full. Omni then frees the stock. It does not put the quantity back on the listing.
- **Refund** part or all of an order, up to what eBay says is left.
- **Packing slips:** one page per order, printed from the browser.

### Returns
- Returns, cancellations, "item not received" requests and cases of the last 180 days, read from eBay when the view opens and kept for a minute. If one kind can't be read, the others are shown and the page says so.
- "Waiting for us" comes first, with the date to answer by.
- A return shows the buyer's words and photos, the return parcel and the history. Only answers eBay offers at that moment are shown: accept, decline (with a reason), offer part of the money, refund, mark as received, message.
- "Item not received": give the tracking number, refund in full, or message.
- Cases are shown, but can only be answered on eBay.

### Rules
- eBay first, then Omni. Every action is in `store_order_actions` with who asked and what eBay said, and shown under the order or return.
- Anything that gives money back needs `orders.refund` (managers and admins) and a confirmation with the amount.
- If eBay does not answer, the action is "not certain", and another refund for it is refused for 5 minutes.
- One action at a time per order or return.

### Known limits
- eBay sometimes names a cancellation by item and transaction number instead of the order. It is matched through the item; when several orders could be meant, the cancellation still works, but the order's stock has to be freed by hand.
- UK and EU registered sellers: see KNOWN_ISSUES R39.

| Method | Path | Needs besides `pim.claim` |
|---|---|---|
| GET | `orders?view=&q=&from=&to=&offset=`, `orders/:id` | `orders.view` |
| POST | `orders/:id/ship` `{ carrier, trackingNumber, shippedDate?, lineItemIds?, withoutTracking? }` | `orders.ship` |
| POST | `orders/:id/cancel` `{ reason }` | `orders.refund` |
| POST | `orders/:id/refund` `{ amount, reason, comment?, refundedSoFar }` | `orders.refund` |
| GET | `returns?refresh=yes`, `returns/:kind/:id`, `returns/return/:id/photos` | `orders.view` |
| POST | `returns/:kind/:id` `{ action, message?, amount?, parts?, carrier?, trackingNumber?, shippedDate? }` | `orders.update`; `orders.refund` when it gives money back |

`kind`: `return`, `cancellation`, `not_received`, `case`. All changes need `operate` access to the store.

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
- `idx_epl_store_workspace` on `ebay_published_listings`, and cleanup of that table after about 35,000 changed rows instead of 350,000 (migration `1794900000001`, built concurrently).
- `store_order_actions` and `orders.ship_by` (migration `1795200000000`, release B). Before it, on production: counting BLACKLINE's active listings took 19 s, and a title search or "newest first" passed 25 s.
- Pictures with a template are stored once per photo and template version under `store-photo-renders/`.

## Still to do

1. **Release A:** try one real listing of each kind (Trading-made and Inventory-made): edit, photo template, undo, end, relist.
2. **Release B**, with a real order each: send with tracking, a small refund, a cancellation, and an answer to a return.
3. "Live on eBay" is as fresh as the last full read; the page shows the date. Parts published from Omni Core are added at once (`EbayPublishedCopyService`); listings made on eBay itself wait for the read. The weekly read was repaired on 2026-12-21 (PR #156).

## Every vertical (built 2026-12-25)

Auto Parts, Fashion and Business & Industrial have the same views for everything that happens after a listing is live. They are the same components and the same services; only the address and the permissions differ.

| | Auto Parts | Fashion | Business & Industrial |
|---|---|---|---|
| Page | `/auto-parts/store-lists` | `/fashion/store-workspace` | `/business-industrial/store-workspace` |
| Menu | Selling → Store lists | Store workspace | Store workspace |
| Health, Live on eBay, Orders, Returns, Messages, Offers, Feedback, Sales & ads, Money, Changes | Yes | Yes | Yes |
| Parts lists, prices, listing designs, photo templates | Yes | No: they belong to the auto parts catalogue and its publish path | No |

### Rules
- A workspace's address opens only that workspace's stores. The store filter is `stores.vertical_config.ownerVertical`, else `defaultVertical`, else auto parts (`storeScopeSql`). The Auto Parts address still uses exactly the filter it always had.
- Each route first checks what the user may do in that workspace (table below), then runs the same service the Auto Parts page uses.
- In Fashion and B&I, "Live on eBay" has no catalogue link, no catalogue filters and no photo-template action.
- **Fashion price floor:** a live price is never lowered under the item's MergeKart price (`catalog_products.vertical_attributes._sellerpundit.Price`, US dollars, 0 = none; owner rule 2026-12-16). A listing already under its floor may be raised towards it. A sale or an offer to watchers leaves out the listings it would take under the floor and says how many.
- A change made here to a Fashion or B&I listing changes eBay and the synced copy. That vertical's own catalogue record is not changed; the daily liveness check ends its record when the listing ended.

### What a user may do

| Capability | Auto Parts needs | Fashion needs | B&I needs |
|---|---|---|---|
| Open a store; live listings, sales, campaigns, selling limit, health | `pim.claim` | `fashion.access` + `fashion.stores.view` | `business_industrial.access` + `business_industrial.stores.view` |
| Change live listings; accept or counter an offer | + `ebay.publish` | + `fashion.publish` | + `business_industrial.publish` |
| See orders, returns, questions, offers, feedback | + `orders.view` | + `store_workspace.orders.view` | + `store_workspace.orders.view` |
| Send orders | + `orders.ship` | + `store_workspace.orders.manage` | + `store_workspace.orders.manage` |
| Answer returns, questions, feedback; decline an offer | + `orders.update` | + `store_workspace.orders.manage` | + `store_workspace.orders.manage` |
| Give money back | + `orders.refund` | + `store_workspace.orders.refund` | + `store_workspace.orders.refund` |
| Sales, promoted listings, offers to watchers | + `store_workspace.promotions.manage` | the same | the same |
| Payouts and fees | + `store_workspace.money.view` | the same | the same |
| Automatic messages (Fashion only) | not available | + `store_workspace.messages.automate` | not available |

The five `store_workspace.*` keys are new. Defaults: orders view and manage for every Fashion and B&I role, refund for their managers and admins; promotions for managers and admins of every workspace; money for admins and managers. They are added to roles at start-up; a role customised in Permissions keeps its own list and must be given them by hand. Fashion and B&I roles still hold no `orders.*` key, so `/api/orders` stays closed to them. All changes also need `operate` access to the store.

## Messages, offers, feedback (built 2026-12-25)

- Read from eBay when the view opens, kept for two minutes; "Read again" reads now. Nothing is stored but the log of what was sent (`store_order_actions`, subjects `question:`, `buyer:`, `offer:`, `feedback:`).
- **Questions:** waiting, answered or all, 7 to 90 days back. An answer can also be shown on the listing. eBay does not send the earlier answer along for answered questions. The buyer's e-mail address is never passed on.
- **Inbox:** headers of 30 days; opening a message reads its text and marks it read on eBay. Scripts and markup are dropped.
- **A new message** goes only to the buyer of one of the store's own orders (eBay: within 90 days).
- **Offers:** eBay lists only offers still waiting. Accept sells at once and cannot be undone; a counter has to be above the offer. Accept and counter need the right to change listings.
- **Offers to watchers:** the listings eBay names as eligible; at least 5% off, open 2 days, 50 listings a request. More than 30% asks again.
- **Feedback:** received feedback with the score, a public reply (permanent), and positive feedback for up to 25 buyers at a time. A sale the store has already rated is not listed.
- **eBay calls:** each list is one Trading call. Reading stops when fewer than 500 of the day's shared allowance are left; answers go on until 50 are left.

## Sales, promoted listings, money (built 2026-12-25)

- **Sales:** eBay's markdown sales. New: 5 to 80% off chosen listings (500 at most, own listings only) or the whole store, at most 45 days, starting within minutes. More than 30%, or the whole store, asks again. A running sale is ended by moving its end to a few minutes from now (eBay does not allow deleting it); one that has not started is deleted.
- **Volume pricing, order discounts, coupons** (built 2026-12-25, second batch): created, read, paused, resumed and ended here. Their shape follows promotions these stores already run on eBay.
  - Volume pricing: a percentage for 2, 3 and 4 or more of the same item, without a gap and never lower for more.
  - Order discount: a percentage or an amount off the order when the buyer buys a number of items or spends an amount.
  - Coupon: a code of 4 to 15 capital letters and digits, public (shown on the listings) or only for people given it; optional minimum spend and largest saving.
  - eBay shows a banner for order discounts and coupons, so one of the listings' photos kept on eBay is sent with them; without one the request is refused with the reason.
  - Ending: as for sales, a running one gets its end moved to a few minutes from now; one that has not started is deleted.
- **Fashion price floor on promotions:** on chosen listings, those a percentage would take under their MergeKart price are left out. eBay cannot leave listings out of a whole-store promotion, so there the number of listings that would go under the floor is shown and has to be confirmed.
- **Promoted listings:** campaigns with their rate; pause, resume, end. Listings are added only to fixed-rate campaigns paid per sale, or to a new one made here. An ad rate above 15% asks again.
- **Money:** funds held, ready, on hold; payouts with what is in each; sales, refunds and fees. Reading only. The payout account shows its last four digits only.
- **Selling limit:** eBay's monthly value and quantity limits next to what is live.
- Kept for one minute. Log subjects `sale:`, `promotion:`, `campaign:`, `watchers:`.

## Store health (built 2026-12-25)

What eBay's rules and good selling practice say about the store now. It only advises: nothing is blocked by it. The rules, with the reason behind each and its one-click action, are in the [audit](../audits/2026-12-25-vertical-parity-seller-hub-audit.md#store-health-rules).

- A score out of 100; each finding shows the points it costs. A finding about a share of the listings costs more the larger the share. 85 and above is "in good shape", 65 and above "needs some attention".
- Findings a user may not see (buyers, money) are left out for that user; an action the user may not take is shown greyed.
- A part that could not be read is named and left out of the score.
- Kept for five minutes; an applied action clears it. Listing counts come from the synced copy and take a few seconds on a store of 100,000 listings; they run one after another.
- **One click** shows exactly what will happen on eBay and asks once. The server works out again what it acts on: feedback for 25 buyers, a 10% sale for 14 days on up to 500 stale listings, a 10% offer to the watchers of up to 50 listings, a full read of the store, a check of suspected duplicates (200), ending confirmed duplicates (100).
- **Duplicates:** the same SKU live twice on the same eBay site. Because the copy can be behind eBay, a group is ended only when every listing in it was read from eBay within the last day; until then the action is "Check on eBay". The listing with the most sales, then the oldest, stays.
- eBay gives these logins no report of policy violations, so each rule is checked here.

## Every store at a glance (built 2026-12-25, second batch)

The store page of each workspace opens with what waits in every store the user may open, most urgent first: orders past their send-by date, cancellation requests, orders due within 24 hours, things eBay never confirmed, changes eBay refused in the last day, other orders to send, and a note when the copy of the store is more than 8 days old. Each count opens the view that deals with it.

- Counted from Omni's own tables (`orders`, `store_live_changes`, `store_order_actions`), so opening it costs no eBay call. Orders arrive through the one-minute order poll.
- Order counts are left out for someone who may not see buyers.
- "Check health" reads that store's health (which does ask eBay) and shows its score; nothing is read until it is asked for.
- Fashion and B&I: this is the store list. Auto Parts: a strip above the store cards, shown only when something waits.

Fashion also has one inbox for all its stores, with reply drafts by Claude: [store-inbox.md](store-inbox.md) (live 2026-12-26 18:15 UTC, drafts off).

Fashion orders can also go to the warehouses' own Google Sheets, with tracking read back: [warehouse-orders.md](warehouse-orders.md) (live 2026-12-26 19:47 UTC, every warehouse off).

## API for every vertical (`/api/store-workspace/:workspace/…`, with `organizationId`)

`workspace` is `auto-parts`, `fashion` or `business-industrial`. The live-listing, order and return routes are the ones listed above, at this address.

| Method | Path | Capability |
|---|---|---|
| GET | `stores` (also returns `may`: what the user may do) | view |
| GET | `attention`: every store with what waits in it | view (order counts only with buyers) |
| GET | `:storeId/health?refresh=yes` | view |
| POST | `:storeId/health/apply` `{ action }` | the action's own |
| GET | `:storeId/limits` | view |
| GET | `:storeId/questions?status=&days=&page=`, `inbox`, `inbox/:messageId` | buyers |
| POST | `:storeId/questions/answer`, `:storeId/messages` | answer |
| GET | `:storeId/offers` | buyers |
| POST | `:storeId/offers/answer` `{ offerId, itemId, action, offered, price? }` | answer; listings to accept or counter |
| GET, POST | `:storeId/offers/watchers` | view; promotions |
| GET | `:storeId/feedback?rating=&page=`, `feedback/awaiting` | buyers |
| POST | `:storeId/feedback/reply`, `feedback/leave` | answer |
| GET | `:storeId/promotions`, `promotions/sales/:id`, `promotions/discounts/:id`, `ads` | view |
| POST | `:storeId/promotions/sales`, `promotions/sales/:id/end`, `promotions/discounts`, `promotions/:id/pause\|resume\|end`, `ads`, `ads/:id/state`, `ads/:id/listings` | promotions |
| GET | `:storeId/money`, `money/entries?payoutId=&type=` | money |
| GET | `:storeId/desk-log?kind=buyers\|promotions` | buyers; view |

## AI assistants (MCP)

`list_store_workspaces`, `get_store_health`, `read_store_desk`, and, approved in the web app before anything is sent: `apply_store_health_action`, `answer_buyer_question`, `answer_best_offer`, `reply_to_feedback`, `create_store_sale`, `create_store_discount`, `send_offers_to_watchers`, `change_live_listings`. They call the API above as the user. See [MCP_SERVER.md](../architecture/MCP_SERVER.md).
