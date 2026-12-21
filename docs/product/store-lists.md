# Store lists

> **Extended 2026-12-21, live 11:39 UTC:** [store-workspace.md](store-workspace.md) adds "Not live yet", "Live on eBay" with edit, end and relist, all Catalog and PIM filters, and photo templates per store. It also hides stores whose eBay login has expired.

**Added:** 2026-12-21, live since 05:29 UTC. **Release 2 (prices and publishing):** live since 2026-12-21 08:41 UTC. **Release 3 (export and import):** live since 2026-12-21 10:49 UTC. **Release 4 (listing designs):** live since 2026-12-21 12:16 UTC; see [store-designs.md](store-designs.md). **Release 5 (with Claude or another assistant):** live since 2026-12-21 13:44 UTC. (Release plan: the plan is in [store-lists-design.md](store-lists-design.md)) · **Route:** `/auto-parts/store-lists` · **API:** `/api/store-lists` · **Code:** `backend/src/store-lists/`, `src/components/store-lists/`

## Why

Several teams run several eBay stores from one PIM. Each team chooses the parts its stores sell and needs to see them apart from everyone else's. Store lists replace [My Store](virtual-stores.md), which held units for one person and was never used on production.

## Business rules

1. **A list belongs to a store.** Everyone who can use the store sees the same list. Each part shows who added it.
2. **Stock is shared (owner's decision, 2026-12-21).** The same part may be in any number of lists. Adding a part reserves nothing and changes nothing on the part.
3. **Teams run stores.** An admin ticks a team's stores in Settings → Teams. Every member of an active team then has `operate` access to those stores, everywhere in Omni Core, not only in store lists. Assigning a store to one person still works; the higher level wins.
4. **Only a store's admin can hand it to a team.** Changing a team's stores, or the people of a team that has stores, needs `admin` access to those stores (or access to all stores), besides `teams.manage`.
5. **All-store access is unchanged.** A person with `users.store_access_all = true` still sees every store. To limit someone to their team's stores, an admin switches that off for them.
6. **Some parts can't be added.** `pimPublishBlock()` decides (offline-only stock, inspection not approved, and so on). The refusal shows the reason.
7. **Stages**, first match wins: *Live* (an active eBay listing for the SKU in this store), *Publishing*, *Sold out* (not live, no stock), *Failed* (the last publish failed; the reason shows), *Needs work* (the last check found problems; they show), *Ready* (the last check passed), *Ended* (was live, isn't now), *Picked*.
8. **Live parts, and parts being published, can't be removed.** End the listing first. Other parts can be removed at any time; they stay in the catalogue.
9. **Parts already live are brought in.** Every night at 04:25 UTC, and on demand with "Bring in live listings", catalogue parts with an active listing in the store are added and marked "Already on eBay".
10. **Auto parts only.** Stores owned by another vertical (`stores.vertical_config`) have no list.
11. **One part number once per store (owner, 2026-12-21).** Adding a part is skipped when the store's list already holds another catalogue row with the same normalised manufacturer part number (7 characters or more), under any SKU. Parts picked together are cut the same way: the first stays. The result names each skipped SKU and the one it matched (`samePart`). Other stores are unaffected. Lists made before this rule were not changed: on 2026-12-21 prod had 14,096 rows sharing a part number with another row of the same store.
12. **A sale in one store sells the part everywhere (owner's rule, 2026-12-21).** When an eBay order arrives: (a) `PimSaleStockService` takes the sold quantity off the shared `catalog_products.quantity` once per order line (`catalog_sale_deductions`), so the part is *Sold out* in every list and cannot be published again; (b) `CrossStoreSaleSyncService` (flag `ebay_cross_store_sale_sync`) ends every other live listing of the SKU on eBay, in any connected store, or lowers it when more units remain, and copies the result to `store_list_items` at once (no wait for the 04:25 refresh). Left alone: parts with warehouse stock (the stock ledger owns their quantity), a SKU shared by two parts, past orders imported for the record, stores with a disconnected eBay login (a notification names the listings to end by hand), and stores whose stock the StockModule pushes. A cancelled order does not put the quantity back or relist anything.

## Where "live" comes from

A part is live when either is true for its SKU and the store:
- `ebay_published_listings` has an active row (the synced copy of eBay, refreshed weekly in full);
- `ebay_listing_channels` has a `published` row (what Omni published, checked daily by `ListingLivenessService`).

The parts on screen are re-checked against these tables each time a page of the list is opened. Nothing here calls eBay, so a listing ended outside Omni can show as live until those syncs notice.

Matching is by exact SKU. A SKU reused for a different part would match too.

## Prices (release 2)

What a store asks for a part, first that applies:
1. **A price typed for this store.** Saved in `listing_store_overrides.price_override` for the store's eBay account and marketplace, the field publishing already reads.
2. **The store's price rule** (`store_price_rules`): the PIM price plus or minus a percentage, then plus or minus an amount, then rounded up (to .99, .95 or a whole number), never below a minimum.
3. **The PIM price.** That is the US-dollar base, converted for the store's marketplace the same way publishing converts it: AU ×1.55, DE ×0.92, GBP at `EBAY_FX_USD_GBP`. When the SKU has its own row for the marketplace (for example an AU row), that row's price is used as it is.

Rules for prices:
- A store's price never changes the PIM price or another store's price.
- "PIM price plus or minus a percentage" (or an amount) always starts from the PIM price, so applying it twice gives the same result.
- A price more than 30% under the PIM price is saved only after confirming.
- When the PIM price changes after a price was typed, the list shows "PIM price is now …". The typed price stays.
- The rule and typed prices are used by **every** publish to that store: from the list, the Catalog, the product page or the MCP connector. Fashion and B&I prices are not affected.
- Listings already live keep their eBay price until someone sends the new one (below).

## Publishing (release 2)

- **Check only** runs the Publish dialog's "Check before publishing" for each chosen part, at most 100 at a time, 4 at once. Nothing is sent to eBay. The result is kept: *Ready*, or *Needs work* with the reasons.
- **Publish** runs the same check, then puts the ready parts into one durable publish job, the same job the Catalog uses. Parts that are live, being published or out of stock are left out and counted.
- A part is claimed before the job is created, so two people cannot publish it twice. If the job cannot be created (daily limit, eBay call allowance), the parts go back to their previous stage.
- Each publish starts from the same listing row the Catalog would use: the SKU's row for the store's marketplace, else its US row.
- When the job finishes, a success shows as *Live* and a failure as *Failed* with eBay's or the check's reason. The page refreshes every 5 seconds while anything is publishing.
- Stores whose eBay login has expired cannot check or publish.
- People limited to certain stores may also publish auto parts from the Catalog, to stores they operate (since release 1).

## Sending a price to a live listing (release 2)

- Only for live parts whose own store price (typed or by rule) differs from eBay's. A live part still on the PIM price is never sent, so choosing a page of live parts cannot reset them all.
- The person sees each part's eBay price and new price, and confirms. The server refuses a part whose store price changed after it was shown.
- Each price goes through a queue (`store-list-prices`, two at a time, no automatic retry):
  1. GetItem: the listing must be active. A listing Omni did not create must show one of the part's numbers in its eBay title, because SKUs can be reused for other parts.
  2. A listing made with the Trading API gets `ReviseFixedPriceItem` with the price only, then GetItem again to confirm.
  3. A listing made with the Inventory API (its offer, or eBay error 21919474) gets the verified offer update (KNOWN_ISSUES R36).
- Up to 3 calls from the shared 5,000-a-day Trading allowance per price. A batch is refused when it would leave fewer than 1,500.
- A refusal (for example a price rise during a markdown sale) is shown on the part; the eBay price stays as it was.

## Export, enrich, import (release 3)

A team can take parts out of Omni Core, have Claude or any other tool improve them, and bring the result back for its own store.

**Export.** Chosen parts, or everything the page is filtered to; at most 2,000 per file, larger lists in several files. Excel has an instruction sheet (also behind "Copy instructions for Claude"), the parts, their vehicles now, and an empty "New vehicles" sheet. CSV has the parts only. Exporting changes nothing, and people with view access can do it.
- Each part is shown as this store would publish it now: its own values first, else the row for the store's marketplace, else the PIM.
- Every field has a "now" column to read and a **"New" column that starts empty**. Fields: title, description, item specifics, category ID, condition note, price, vehicles.
- Photo links go through the app's public photo address, because stored photos are private in S3. They do not expire.
- "Specifics eBay asks for" lists the required and up to 12 recommended specifics of the part's category. When eBay does not answer, the column is empty and the export goes on. eBay answers about two of these questions a second, so the answers are kept in Redis for 30 to 40 days and a nightly run (04:50 UTC) asks about every category in a store list that is missing or about to expire. An export waits at most 8 s per 200 parts for new categories; the page says when some were not ready, and they are fetched behind it.
- **Version** is a short code for the part, the store and each field's value at export.

**Import.** The file is read in the browser; the server gets rows. Nothing is saved until the person confirms the preview.
- An empty cell, a missing column or an untouched part means **no change**. `CLEAR` goes back to the PIM value.
- Matched by SKU. The Version code must belong to the same part and store. A row without a code is accepted with a note.
- **Refused, with the reason:** a SKU not in this store's list or twice in the file, a title over 80 characters or with HTML, a description over 4,000 characters or with scripts, styles or forms, a category that is not a lowest-level eBay Motors category, a specific over 65 characters, a price that isn't a plain number, and vehicles of which none is in eBay's vehicle list. One bad cell refuses the whole row.
- Brand, MPN and UPC belong to the part and are corrected in the PIM. An unchanged Brand line in the specifics is ignored.
- **Vehicles** replace the part's list for this store. The ones eBay's US list does not have are left out and named. A trim or engine eBay does not list is dropped and the vehicle kept.
- **Changed since export:** someone edited one of the row's fields in Omni Core after the export. Such parts are saved only when the person ticks that option. An edit between the preview and saving is skipped too.
- A price more than 30% under the PIM price needs a tick, as when typing it.
- A part-number-like code in the new text that is nowhere on the part's record is pointed out, because AI tools can invent them. It doesn't block.
- Single parts can be unticked.

**What saving does.** It writes to `listing_store_overrides` for the store's eBay account and marketplace, so every publish to that store uses it (list, Catalog, MCP connector). The PIM record and other stores never change. The list shows the store's own title and which fields are the store's own. A saved part loses its last check or failure and needs a new check. **Listings already live keep their eBay text**; there is no "update the live listing" from the list yet.

**Undo.** The latest 20 saved imports are listed and can be undone as a whole: every part gets back what it had before, including a value the store had already set. A part published since, or a field edited since, stays as it is and is counted as kept.

## Overview (release 6)

Store lists → **Overview** shows every store the person may open. The period is 24 hours, 7, 30 or 90 days.

**Stores.** Parts now: picked, needs work, ready, failed, live; a number opens those parts. In the period: added, published, sold, not published, orders handled. A store whose eBay login has expired is shown when something happened in it.

**People.** The same period per person, for all stores or one.

| Column | Counts |
|---|---|
| Added | Parts put into a list |
| Improved | Parts whose text, specifics or vehicles were saved from a file or an assistant |
| Priced | Parts whose store price was set, reset or sent |
| Published | Parts that went live, from a list, the Catalog or an assistant |
| Sold | Units sold, without cancelled and refunded orders |
| Not published | Parts that failed and that nobody got live in the period |
| Listings edited, Ended | Live listings changed or ended from Omni Core |
| Orders handled | Orders and returns sent, cancelled, refunded or answered from Omni Core |

1. A part counts once per person and store in a period, however often it was touched.
2. **A sale is credited to whoever last published the part to that store.** Parts listed outside Omni Core, and automatic jobs, have "No person on record".
3. **People who share a login count as one person.** On 2026-12-21 almost all publishing on production was done under one shared admin login, so the people table only becomes useful once everyone signs in as themselves.
4. The page counts parts and units, not money. Revenue is on Store performance.

## Permissions

| Key | Use |
|---|---|
| `pim.claim` | Open store lists; add, remove and sync in stores with `operate` access. The key is kept from My Store so that customised production roles need no change. |
| `virtual_store.view_all` | See in the overview what each person did (managers and up, supervisor). Without it a person sees their own numbers, and everyone else's as one total. The key is also kept from My Store. |
| `catalog.view` | See which lists a part is in |
| `ebay.publish` | With `pim.claim`: set prices and the price rule, check, publish and send prices; import and undo an import. Exporting needs `pim.claim` only |
| `teams.manage` | Set a team's stores (with rule 4) |

## API

All routes take `organizationId` (query for GET, body for POST).

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/store-lists/stores` | The user's stores with teams, stage counts, `canEdit` and `connected` |
| GET | `/api/store-lists/products?ids=a,b` | Lists each part is in, its stock and why it is blocked (at most 200 ids) |
| GET | `/api/store-lists/:storeId/items` | 50 parts per page; `stage`, `source`, `q`, `offset` |
| POST | `/api/store-lists/:storeId/items` | Exactly one of `catalogProductIds`, `listingIds` (at most 1,000) or `filter` (the PIM page's filters, at most 5,000 matches) |
| POST | `/api/store-lists/:storeId/items/remove` | `{ catalogProductIds }`; returns `removed` and `stillLive` |
| POST | `/api/store-lists/:storeId/sync` | Bring in live parts, in the background |
| GET, PUT, DELETE | `/api/store-lists/:storeId/price-rule` | The store's price rule: `percent`, `amount`, `rounding` (`none`, `0.99`, `0.95`, `whole`), `minimum` |
| POST | `/api/store-lists/:storeId/prices` | `{ catalogProductIds (≤1,000), action: set, percent, amount or reset, value, confirmLow }`; returns `needsConfirmation` with the low prices instead of saving |
| POST | `/api/store-lists/:storeId/prices/send` | `{ items: [{ catalogProductId, price }] }` (≤200) |
| POST | `/api/store-lists/:storeId/check` | `{ catalogProductIds }` (≤100): `ready`, `held` with reasons, `alreadyLive`, `publishing`, `soldOut` |
| POST | `/api/store-lists/:storeId/publish` | Same body; also `queued` and `jobId` |
| POST | `/api/store-lists/:storeId/export` | `{ catalogProductIds (≤200) }` or `{ stage, q, offset }`; 200 parts per call: values now, reference data and version |
| POST | `/api/store-lists/:storeId/imports` | `{ fileName, rows (≤200), importId? }`: checks rows and keeps a preview; later calls add to `importId` (≤2,000 parts) |
| GET | `/api/store-lists/:storeId/imports` | The latest 20 saved imports |
| GET | `/api/store-lists/:storeId/imports/:importId` | Its parts, 50 per page, with before and after; `status` = `ok`, `conflict`, `refused`, `unchanged` |
| POST | `/api/store-lists/:storeId/imports/:importId/apply` | `{ includeConflicts, confirmLow, leaveOut }` |
| POST | `/api/store-lists/:storeId/imports/:importId/undo` | Puts the parts back |
| PUT | `/api/teams/:id/stores` | `{ storeIds }`; replaces a team's stores |

`GET /api/teams` now also returns each team's `stores`. List items now also carry `pimPrice`, `storePrice`, `priceSource` (`typed`, `rule` or `pim`), `pimPriceMoved`, `checkErrors`, `publishError`, `priceSendStatus`, `priceSendError`, `ownTitle` and `ownFields`.

## Data

- `team_stores`: team and store, unique together.
- `store_list_items`: one row per store and product, with `source` (`picked` or `existing`), `added_by` and a copy of the eBay state (`live_status`, `ebay_item_id`, `live_price`, `live_currency`, `live_quantity`, `live_checked_at`).
- `store_list_events`: who added or removed what.
- `idx_epl_store_sku_active` on `ebay_published_listings`: partial index over active listings. Without it, matching the largest store passed 45 seconds on production; with it, 240,000 listings against 50,000 products took 2 seconds locally.

Migrations `1794300000000-CreateStoreLists` (new tables only) and `1794300000001-PublishedListingsStoreSkuIndex` (built concurrently, so it doesn't block writes).

Release 2, migration `1794410000000-StoreListPricesAndPublish`: new table `store_price_rules` (one row per store) and new columns on `store_list_items`: `price_set_against` (the PIM price a typed price was set against), `check_status`, `check_errors`, `checked_at`, `publish_status` (`none`, `queued`, `failed`), `publish_job_id`, `publish_error`, `publish_at`, `price_send_status`, `price_send_error`, `price_send_at`.

Release 3, migration `1794800000000-StoreListEnrichFiles`: `listing_store_overrides.aspect_overrides` (the store's own specifics by name) and `.condition_note_override`; `store_list_imports` (file, who, preview / applied / undone) and `store_list_import_rows` (result, messages, before and after, new values, what the part had before). Previews nobody saved are deleted after a week, at the store's next import.

## With Claude or another assistant (release 5)

People who connected Claude to Omni Core can work on a store's list from the chat. The assistant sees only the stores that person can open.

| Ask for | What happens |
|---|---|
| "What is in our store list?" | Reads the stores, their stages, and the parts with their problems and prices. Nothing changes. |
| "Improve these parts" | It reads each part as this store would list it, with photos and the specifics eBay asks for, and proposes values. They are checked like an imported file. |
| "Add these parts" | It prepares the additions; parts that cannot be sold or are already listed are left out with the reason. |
| "Publish the ready ones" | It runs the ready check and prepares only the parts that pass, at most 100 at a time. |

- **Every change waits for approval** in Omni Core (AI approvals), by the same person, within 30 minutes. The page shows each old and new value, or each part to be published.
- **Text and prices are saved for that store only**, as an import named "AI assistant". Undo is under Import → Earlier imports. Listings already on eBay do not change.
- **Changing needs three things:** the role may let assistants make changes (`mcp.write`: super admin, admin, fashion admin, manager, listing manager), "Also allow changes" was ticked when connecting, and the person may edit the store. Reading needs only access to store lists.
- Not available through the assistant: ending or editing live listings, sending a price to a live listing, price rules, designs, photo templates, and taking parts off a list.

## Not in this release

Updating the text of a listing that is already live, sending a correction from a file to the PIM ("Suggest to PIM" in the design). See the build order in the design. Also not yet: a filter for live parts whose eBay price differs from the store price, and checks on more than 100 parts at once.
