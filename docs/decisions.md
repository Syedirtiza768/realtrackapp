# Decision log

**Last reviewed:** 2026-12-24

Running log of non-obvious decisions, workarounds, and their reasons. Newest first.

## 2027-01-01: Listing detail reads get their own, higher throttle (live 05:41 UTC)

**Decision:** `GET /api/listings/:id` (`ListingsController.findOne`) allows 50/s, 600/min and 10,000/hour per user. The rest of the app keeps 10/s, 100/min and 1,000/hour.
**Why:** Nest throttler keys limits by controller, handler and user, so each route has its own bucket. The catalogue opens one listing per row and hit the default on 2026-12-31 (65 HTTP 429s).
**Name every throttler:** an unnamed one falls back to the default, so a route that sets only `medium` still has the 10/s and 1,000/hour limits.

## 2026-12-31: Image Drive photos are dated by their Google Drive upload, in a column of its own

**Decision:** `image_drive_assets.google_uploaded_at` holds Google Drive's `createdTime`; the page and the pipeline sheet use it, or `created_at` without one. Owner's choice over the studio's day folder.
**Why not overwrite `created_at`:** sticker reading compares it with the last reading. A photo uploaded on Monday and copied on Wednesday would count as already read.
**No one-off script for older photos:** the sync already lists every photo once a day, so it saves the dates too.

## 2026-12-26 — Warehouse sheets: "reserved" and "sent" are worked out from orders, not stored (live 2026-12-26 19:05 UTC)

**Decision:** an imported sheet gives warehouse, box and pieces. Whether an item is free, reserved or sent is calculated from Omni's orders each time it is read; there is no job or event that changes it.
**Why:** cancellations, late refunds and re-imports then need no repair code, and nothing can run twice. The sheets keep listing sold items (224 of PrebBiz's), so a stored count from the sheet would be wrong from the first day.
**No stock ledger and no listing quantity:** same reason as for the SellerPundit locations (2026-12-19). A wrong box must never end a listing.
**Two places, one sold:** shown as "check" instead of guessing. It concerns 2 items today.
**Order tabs are not read at all.** They hold buyers' names and addresses, and Omni has the same orders from eBay.

## 2026-12-26: Date Added and Date Published are separate catalog filters

Date Added stays on `listing_records.importedAt`. Date Published filters `publishedAt` (`publishedFrom`/`publishedTo` on `/api/listings/search` and `/facets`); it was added rather than changing what Date Added means. CSV export applies neither.

## 2026-12-26 — Reply drafts: the server decides who answers, not the model (live 2026-12-26 18:15 UTC, drafts off)

**Decision:** returns, refunds, cancellations, address changes, authenticity and complaints go to a person by rule. Clear words decide before Claude is asked; if Claude names such a topic later, the server drops its text. A draft only fills the answer box.
**Why:** a wrong promise about money or authenticity costs more than a slow answer, and a prompt alone is no guarantee.
**The question is read from eBay by the server**, not taken from the page, so nobody can have a draft written for a text the buyer never sent.
**Unknown means a person.** In the first trial Claude told a buyer to "message us and we will check" when a measurement was missing; the rule is now no draft and a note on what to look up.
**Drafts are kept next to what was sent** to decide later, from numbers, which topics could be answered automatically.

## 2026-12-26 — Automatic buyer messages are planned when due, not in advance (live 2026-12-26, every store off)

**Decision:** every minute one query finds orders whose message is due now and writes one row per order and message; the row is claimed before eBay is called. There is no queue of future messages.
**Why:** an order can be cancelled or a message changed between the sale and the send; a job queued days ahead would go out stale. The unique row also makes a second send impossible after a restart.
**No answer from eBay** ends as "not certain" and is never repeated by itself: a missing message is better than a double one.
**Parcel facts** are written straight to the order. `recordShipment` was not used because its event moves stock.

## 2026-12-25 — One store workspace for every vertical, opened by the vertical's own rights (not live yet)

**Found:** after a listing went live, only Auto Parts could manage it. The three Fashion stores had 26,755 live listings and 400 orders in 90 days with no screen for them. Every store's login could already reach eBay's messages, offers, feedback, promotions and payouts; none was used.
**Decision:** not a copy per vertical. The existing live-listing, order and return services run inside a vertical scope (`inStoreVertical`); outside one they mean auto parts, exactly as before. A second address, `/api/store-workspace/:workspace`, checks per vertical what the user may do. New views are built once and shown in all three.
**Why not give Fashion roles `orders.*`:** `/api/orders` is not scoped by workspace, so those keys would show them Auto Parts orders. Five `store_workspace.*` keys instead.
**Store health:** advice only, counted from real data; a finding eBay could not confirm is named, not guessed. Duplicates are ended only after eBay confirmed each listing within a day, because the local copy can show an ended listing as live.
**Fashion floor:** enforced where the change is sent (live price, sale, offer to watchers), not in each screen.
**Still open:** KNOWN_ISSUES R41 to R43.

## 2026-12-24 — A PartsBazar360 publish never guesses stock, condition or authenticity (not live yet)

**Found:** a listing with no quantity went out as 1, one with no condition as Used, and any status that was not ended as active, so drafts could go on sale. A new part with an OE number was labelled OEM.
**Change:** the mapper refuses to publish a listing with no quantity, no condition, or a status other than `published` or `ready`. Ended listings always go through with quantity 0. A new part is sent as aftermarket; its OE number is a cross-reference.
**Effect:** some listings that published before are now refused, with the reason on the instance. Genuine new parts are labelled aftermarket until the product record can state who made the part.
**Still open:** the channel reads `listing_records`, not the PIM, and there is no approval check.

## 2026-12-22 — Site versions are written from the product record, on request (not live yet)

**Found:** publishing sends the stored title and description of the target site's listing row, and falls back to the US text when there is none. No normal flow produced a correct DE, AU or UK row: upload jobs and inline enrich write US only, and optimising for DE put German in the product's title.
**Change:** one step per site (`listing-localisation`), with the site rules in `common/marketplaces/listing-locale.ts`. It never translates an existing listing: it writes from the product's facts. Failed checks store nothing, so no site gets text that did not pass.
**Still open:** a store on a site with no version still gets the US text (publish is not blocked). Category IDs are copied from the US row. Item specific values other than Type are not translated. The product editor step covers one SKU at a time.

## 2026-12-22 — PIM replaces SalvageOS as the stock master (not live yet)

**Decision (owner):** Omni Core's PIM becomes the central inventory and SalvageOS retires at cutover. This supersedes the 2026-12-18 decision in the PartsBazar360 repo ("SalvageOS decides sellable stock; Omnicore mirrors it") from the cutover on, not before.
**Decision (owner):** an order created anywhere takes the part off the eBay stores.
**Found:** eBay sales already did this. PartsBazar360 orders never reached Omni Core, and both the sale sync and `PimSaleStockService` ignored every channel but eBay.
**Change:** `POST /api/partsbazar/orders` receives PartsBazar360 orders on the same paths and body as SalvageOS's order API, so PartsBazar360 switches by configuration. The order is imported as channel `partsbazar360`, lowers `catalog_products.quantity`, and ends or lowers every live eBay listing of the SKU. `external_listing_id` stays empty: it names the eBay listing that sold, which the sync leaves alone, and here no eBay listing sold. The ending is queued inside the request, not by the `order.new` listener, so a queue failure returns an error and PartsBazar360 sends the order again.
**Stock link:** `inventory_items.pim_product_id` and `/api/stock/pim-link` link existing items by SKU. No items are created: an item without counted stock turns each sale into a backorder, and makes `PimSaleStockService` skip the part.
**Limits:** a listing with the same SKU but a different title is not ended; for a PartsBazar360 sale a warning asks a person to check it. More than 40 listings with one SKU, and listings on disconnected eBay accounts, are not ended either. A cancelled order neither restores the PIM quantity nor relists on eBay, as with eBay sales.
**Before cutover:** a verified physical count, warehouse and supplier stock loaded separately, and an owner's go-ahead.

## 2026-12-21 — A sale takes stock off the shared PIM quantity, once per order line
**Decision (owner):** the PIM stock is shared by every store's list; when a part sells in one store it is removed from the others and ended there.
**Found:** ending other listings already worked (`CrossStoreSaleSyncService`, 177 ended on prod in 7 days) but nothing lowered `catalog_products.quantity`: 10 of 10 recent sold SKUs still showed quantity 1, so store lists would show them as ready, not sold out, and a team could publish them again. Store list items also kept `live_status = 'live'` until the 04:25 nightly refresh.
**Change:** `PimSaleStockService` (on `order.new`, eBay, automotive/no-vertical, one matching part) subtracts the line's quantity, floor 0, idempotent through `catalog_sale_deductions`; the sale sync copies each end/lower to `store_list_items`. Parts with a stocked inventory item are skipped because the stock ledger rewrites `catalog_products.quantity` from warehouse stock. (A second skip, for parts listed from My Store, went with My Store itself in store lists release 6, the same day.)
**Not done:** multi-unit parts are lowered, not ended, until the last unit sells; cancelled orders do not restore quantity; sales before this release are not back-filled.
Add an entry whenever a change is driven by something that isn't obvious from the
code alone (a past incident, an external constraint, a workaround for a broken
dependency).

This is a lightweight, chronological companion to the older ADR-style records in
[docs/decisions/](decisions/) (currently just `0001-documentation-as-project-memory.md`)
and the narrative log in [docs/context/DECISION_LOG.md](context/DECISION_LOG.md). Use
this file for quick day-to-day entries; promote something to a full ADR only if it
needs that level of ceremony.

## 2026-12-21 — Orders and returns: a missing answer from eBay is "unknown", never "failed"

- **Why:** a refund request can time out after eBay has already paid. Calling that a failure invites a second refund. Timeouts and 5xx answers are stored as `unknown`, and a new refund for the same order is refused for 5 minutes.
- **Against paying twice:** one running action per order or return (unique index), the page sends the refund total it showed and the server refuses if eBay shows another, and eBay's own remaining amount is the limit.
- **eBay first, then Omni.** If the read-back afterwards fails, the action still counts as done; the one-minute order poll catches up.
- **Returns are read live and not stored.** They are few, change on eBay's side all the time, and a stale deadline is worse than a one-second wait.
- **"Waiting for us" comes from eBay's own filter.** Every open return carries a "seller response due" date, also while the buyer has to act, so the date alone would raise false alarms.
- **One file for the Post-Order API:** eBay switches the cancellation, inquiry and case calls off on 2027-06-30 (KNOWN_ISSUES R39).

## 2026-12-21 — A store's eBay read keeps its place in the queue job

- **Why:** a large store takes hours and production is restarted many times a day. The read now stores its next page in the job's data after every page. BullMQ hands the job to the new process within about 10 minutes (the lock was 2 hours, and a second restart dropped the job).
- **"Seen" is a time, not a list:** every row found is saved with a new `last_synced_at`; rows older than the start of the read were not found. That survives a restart and needs no memory.
- **Old copies are `superseded`, not deleted or `ended`:** they would otherwise show as ended listings with a Relist button. To undo: set `listing_status` back to `active`.
- **It waits instead of failing** when the shared daily allowance is low, because the order and sale syncs use the same pool.

## 2026-12-21 — A store's price rule is applied in the listing builder; only store-set prices are sent to live listings

- **What:** the store price rule is applied by `ListingBuilderService`, after the marketplace conversion and only when no price was typed for the store. Sending a price to live listings is limited to parts whose store price was typed or set by the rule.
- **Why:**
  - In the builder, every publish route (store list, Catalog, product page, MCP) gives the same price for the same store; a rule kept only in the list would have been skipped by a Catalog publish.
  - 160,375 parts are already live, many at prices set on eBay. Sending the PIM price to a page of them at once would quietly undo those prices.
- **Typed prices** reuse `listing_store_overrides.price_override`, which publishing has read since 2026-11; no second price store.


## 2026-12-21 — Photo listings: AI on the owner's PC, writing on the server, conflicts never overwritten

- **What:** a scheduled worker on the PC enriches new photo folders with Claude Code; the server decides what is written.
- **Why:**
  - The owner wants enrichment done locally, not on server AI keys. A PC cannot be called from outside, so it asks for work every five minutes; the upload event only fills the queue.
  - The sticker's SKU, not the folder's part number, names the listing: 1,142 part numbers in the catalogue belong to several SKUs, and one folder can hold two items.
  - Spot checks found live SKUs whose catalogue part differs from the part on the shelf (BU1-17425, BU1-17673). Which one is right needs a person, so nothing is overwritten.
  - The market may raise the house price but not lower it: used parts sell for less in the US, and ours ship worldwide from Dubai for free.
## 2026-12-21 — A store's design uses only the product text of a stored description

- **Why not wrap the stored description as it is:** 85% of the auto-parts descriptions already contain an older design, often another store's, with fixed return terms. Wrapping them would show two designs and could contradict the return policy.
- **Why not clean the catalogue instead:** stores without a design still publish those descriptions, and they are the only copy of some texts. The text is taken out when a design is rendered; the stored one stays.
- **Two fields to eBay:** the design goes on the listing (`offer.listingDescription`, Trading `Description`). The inventory item keeps the plain text, because eBay limits that field to 4,000 characters and the publish check compares it.

## 2026-12-21 — Photo templates are applied at publish, and the plain gallery is kept

- **Where:** in `EbayPublishService.publishToStore`, the one step every publish passes, not in the store page. Otherwise a part published from the Catalog would miss the store's design.
- **Never twice:** a listing's photos on eBay already carry the design, so applying it again would frame a framed photo. The gallery from before is kept in `store_photo_originals`, and every later change starts from it.
- **Live listings page reads the synced copy**, filtered only on columns in one covering index. On production, reading full rows took 19 to 25+ seconds for the largest store.
- **Offers:** a change that needs `PUT /offer` is refused when the offer's stored price differs from the live one, because it would move the price (R36).

## 2026-12-21 — Store lists reserve nothing; a team's stores give real store access

- **What:** a store list is a set of parts per eBay store. The same part can be in many lists (owner's decision). `team_stores` rows count as `operate` access in `StoreAccessService`, so they apply to publishing, listings, orders and dashboards too.
- **Why:**
  - 43,989 of 50,924 auto parts have one unit, and 29,629 of those are already live in two or more stores. My Store's exclusive units contradicted that and had no users.
  - One access rule in one place keeps the list, the Publish dialog and the API in agreement. Copying team stores into `user_store_assignments` would have left stale rows when someone leaves a team.
- **Consequence:** adding someone to a team that has stores grants access, so it needs admin access to those stores.
- **Kept:** the permission key `pim.claim`, so customised production roles need no grant.

## 2026-12-21 — Google Drive sync signs in as a service account and never deletes

- **What:** the Image Drive sync reads the studio's Drive folder as a Google service account with read-only access, and only adds photos.
- **Why:**
  - The folder is private, so the public-folder API key used by the B&I intake cannot read it. A person's OAuth sign-in would end with that person's access or password.
  - Deleting is left out because a listing may already use the photo. Tidying up in Google Drive must not empty a live part.
- **Also:** date and `New folder (2)` names no longer count as part numbers, in direct folder uploads too, so both paths file photos the same way.

## 2026-12-21 — eBay price updates are read back as StartPrice; a refused price is set back on the offer

- **What:**
  - The R36 read-back now covers price updates: the published-listing edit and `PATCH /channels/ebay/offers/price-quantity`.
  - Price is compared as GetItem `StartPrice`, not `CurrentPrice`.
  - A re-save that changes price sends the offer's own quantity, or the live available quantity, so it cannot move stock.
  - When the price still doesn't show, the offer is set back to the live price with a price-only bulk call.
- **Why:**
  - A markdown sale lowers `CurrentPrice`, so comparing that would turn every sale listing into a false miss.
  - A published offer usually has no `availableQuantity`, and re-saving without one is not shown to keep the listing's quantity.
  - The 25019 refusals of 2026-12-16 left offers holding a price their listings never took. That drift is what R36 then found on Primewardrobeusa, and setting the offer back prevents more of it.
- **Trade-off:**
  - One or two GetItem calls per price edit (three with a re-save), from the shared Trading pool.
  - The endpoint now answers 502 instead of a 200 that hid the miss.

## 2026-12-20 — eBay offer quantity updates are read back; the fallback never copies the live price

- **What:** after `bulk_update_price_quantity`, the sale sync and the stock push read each listing back with GetItem. If the quantity did not land, they re-save the offer with `PUT /offer`. The re-save runs only when the offer's price already equals the live price; otherwise the update fails for a person (`channels/ebay/ebay-offer-quantity.util.ts`).
- **Why:** on 2026-12-20 the bulk call answered 200 for 101 BLACKLINE Motors offers but left the listings unchanged, and a `PUT /offer` re-save fixed them (KNOWN_ISSUES R36). A re-save sends the offer's stored price, and price changes need the owner. The proposal was to copy the live price into the offer first. That was dropped: under a markdown sale, GetItem's price may already be discounted, so copying it could stack the discount.
- **Trade-off:** one or two extra Trading GetItem calls per offer update, from the shared 5,000/day pool. A listing whose offer and live prices differ needs a person to lower its quantity.

## 2026-12-20 — eBay AU fitment: translate US rows to AU variants by engine size and fuel

- **What:** for EBAY_AU publishes, each stored US fitment row becomes the eBay AU variants of the same make, model and year whose engine size and fuel match; a row without engine detail becomes every variant of that year. Rows eBay AU cannot place are dropped, never guessed.
- **Why:** owner chose "Start AU fitment fix" (2026-12-20) after eBay AU rejected all 82 rows of the Southern Cross test listing for lacking a Variant. Engine size and fuel are the fields both catalogues share; AU variants also carry kW and engine codes, which US rows do not.
- **Trade-off:** a US 3.0L petrol row maps to every AU 3.0L petrol variant of that year (e.g. both 168 kW and 170 kW M54), slightly broader than the US trim. GB and DE keep publishing without fitment until their own field sets are mapped.

## 2026-12-20 — A search that is exactly a SKU skips the fuzzy match

- **What:** if the Catalog search text is one token (4–100 characters, no spaces) and some non-deleted listing has exactly that SKU (case-insensitive), the list, its filter counts and the suggestions match that SKU and SKUs starting with it only. Otherwise search behaves as before.
- **Why:** owner chose this fix ("Fast SKU search", 2026-12-20) after a 42 s search for BMW-X5-4619-EN-H. The fuzzy title/SKU similarity cannot use an index at its 0.15 threshold (tried 2026-12-19), so the cheap win is to not run it when the user typed a whole SKU.
- **Trade-off:** a whole-SKU search no longer also lists look-alike parts (similar titles or SKUs); type part of the SKU or words to get those. The existence check is not scoped to the user's stores: a SKU that exists only outside them gives an empty list instead of look-alikes.

## 2026-12-20 — Parts filed under 33626 "Vacuum Pumps" recategorised by title rules, then eBay's suggestion

- **What:** the 496 non-vacuum-pump automotive products in 33626 (and their listing rows) were recategorised: keyword rules on the title first, else eBay's Taxonomy category suggestion when it is a real leaf on eBay AU and not a catch-all, else 61304 "Other Engine Parts" (the leaf under the "Engines & Components" they were meant to be in). 33626 is no longer treated as an engine category anywhere in code.
- **Why:** owner chose "Fix categories first" (2026-12-20) after a Southern Cross AU test listing went to the catch-all 9886 because its stored 33626 was swapped. eBay's own suggestions were about 80% right on a sample and skewed by mis-filed listings (45 titles only got "Vacuum Pumps"), so explicit rules come first.
- **Trade-off:** some rows land in a near category (e.g. an engine cover under "Rocker & Valve Covers"); backups allow undoing per row. Listings already live on eBay keep their old category until revised, which needs a separate yes.

## 2026-12-20 — The store's default return policy wins over the builder's own pick

- **What:** `ListingBuilderService.build` keeps the marketplace row's `defaultReturnPolicyId` when no return policy was requested and that default is usable: in the local policy cache, on the target marketplace and, where eBay's US P&A rule applies, compliant (`pickReturnPolicyIdForListing` run on the default alone). Otherwise it picks one from all the account's return policies, as before.
- **Why:** the picker ran even over a usable default and took eBay's default or the first-listed policy. Southern Cross AU would have published with a temporary seller-paid policy instead of the owner's "30-day, buyer pays" default (owner: "Fix it first", 2026-12-20).
- **Trade-off:** a store default that is valid but not the one eBay marks as default is now used as is; change the store's default to change it.

## 2026-12-20 — Publish dialog policies start on "Automatic"

- **What:** the Auto Parts Publish dialog (`src/components/channels/PublishModal.tsx`) no longer pre-fills shipping, return and payment names. They start on **Automatic** and nothing is sent; each store's publish uses the part's own profile, else the nearest weight band (shipping), else the store's default. A name picked by hand is still sent to every selected store. "Check before publishing" now lists the policies each store would get (`policies` on `POST /api/ebay/listings/check`, from `ListingBuilderResult.policyNames`).
- **Why:** the dialog filled the selectors from the part's profile, else the store's "default" name, else the first policy in the list, and sent the result as an explicit choice. The store "default" came from `StoresService.getStoresByChannel`, which kept whichever policy of each type was listed last, not the marketplace row's default ids. On K. Southern Cross Auto Parts - AU that pre-selected "GearBox BLAP 800$" shipping (AUD 1,237.97) and "Auction Style Listing" payment, overriding both the store defaults and the nearest-weight-band rule. `getStoresByChannel` now returns the names of the default ids.
- **Trade-off:** the dialog no longer shows a policy before the check runs; the store's default shipping is shown under the selectors, and the check shows the rest.

## 2026-12-20 — Shipping policy falls to the nearest weight band up; heavier parts are blocked

- **What:** when a part's shipping profile name is not on the target eBay account, `ListingBuilderService` uses the account's smallest weight band at or above the part's weight (`shipping-weight-band.util.ts`). Weights are read from policy names. Parts heavier than every band are blocked.
- **Why:** K. Southern Cross Auto Parts - AU had only 2, 3, 9, 15, 25 and 30 KG bands under eBay-renamed names, while parts carry many bands (1–70 KG). Falling back to one default policy would charge the wrong postage. The owner chose "nearest band up, over the heaviest fails" over a single default rate or creating the missing bands on eBay.
- **Trade-off:** if a store's local policy cache is behind eBay (a policy created since the last sync), the band pick wins over the old "refresh from eBay by name" path. Policy sync runs daily.
- **Amended 2026-12-20 (afternoon):** the band is chosen across all of the account's weight-banded policies; the part's own name family (e.g. "BLAP shipping policy") only breaks a tie between equal bands. Limiting the search to the family blocked every part over 9 KG once Southern Cross kept only its 9 KG BLAP band.

## 2026-12-20 — Publishing picks each store's own marketplace version (Phase 3 slice 4)

- **Owner decisions (2026-12-20):**
  - **D6:** when an Auto Parts SKU is published to a store on another marketplace, send that SKU's row for the store's marketplace (its title, description and price in that currency). Without one, use the selected row and convert the price through the US-dollar base.
  - **D7:** drop the per-store price / quantity / title overrides from the Publish dialog.
  - **D8:** retire the eBay wizard page and move its pre-publish check into the dialog.
- **Why D6:** the durable job copied the selected row to every store. Prod (60 days to 2026-12-20): 591 US rows published to eBay AU and 1,416 to eBay DE at the US-dollar number (AU ~35% under the ×1.55 rule, DE ~9% over ×0.92), and 288 AU rows to eBay US.
  - The swap lives in `CatalogPublishResolverService.resolveForMarketplace`, so the worker's validation, the build and the dialog's check all use the same row.
  - The item id is then recorded on the row that was published (the R31 class of error).
- **Why D7:** price and quantity are shared per SKU (D1) and titles are per marketplace (D2), so a per-store override had no consistent place to live. Prod logs showed 0 calls to the direct single-item publish that carried them in the 14 days before.
- **Scope:** Fashion and B&I keep their own source choice and pricing; their rows carry no marketplace.
- **Left for later:** the `/api/channels/ebay/publish*` endpoints stay until their callers outside the app are checked (KNOWN_ISSUES R34). Listings already published at the wrong currency are R35.

## 2026-12-19 — One list: the Catalog search takes over the workbench columns; trigram indexes not added

- **What:** Phase 3 slice 3f, step 1 (backend only).
  - `GET /api/listings/search` gains the Inventory workbench's filters, sorts and per-row fields: origin, missing photos, weight, enrichment, location, validation and fitments.
  - The rules (missing fields, enrichment status, photo count) moved to `listings/utils/intake-fields.ts`. Both lists use that one definition, and its SQL mirror matched the JS on every live row of a prod copy.
- **Faster grouped list:** the SKU-grouped query now picks the page on narrow rows first.
  - **Before:** it sorted all ~48k automotive rows with descriptions and ran three status sub-queries per row, spilling 43 MB to disk: 4.7 s per Catalog page view on prod.
  - **Now:** the narrow first step takes ~0.9 s, and the per-row checks run for the 25 rows shown.
  - Output compared identical on 24 request shapes.
- **Not done, on purpose:** trigram GIN indexes on title and SKU (planned in the slice 3 design).
  - **Tested on a prod copy:** at the 0.15 title-similarity threshold the index hands ~25k candidate rows to recheck, so a typed search was no faster (~1.4 s vs ~0.9 s).
  - **What it would take:** a search behaviour change (raise the threshold or use word similarity). That is for a later decision, not this slice.
  - **Migrations:** concurrent-index migrations (`transaction = false`) also only work through the entrypoint's CLI run; the app's own boot-time run uses one transaction for all migrations and refuses them.

## 2026-12-19 — AU/DE versions never hold the raw US price

- **Rule:** every AU/DE `listing_records` row made from a US row stores the US-dollar base converted (AU ×1.55, DE ×0.92, `marketplacePriceFields` in `backend/src/listings/utils/marketplace-price.ts`). With no base price or no known rate the price is left empty, not copied: an empty price blocks publishing, a US number in AUD would publish 35 % too cheap.
- **Why:** inline enrichment (`InventoryWorkbenchService.inlineEnrichListing`) copied the US number. 590 prod AU rows from July 2026 were born that way, plus 34 Audi drafts from the 2026-07-01 Category-Listings files. They were repaired on prod on 2026-12-19 (backup `price_fix_backup_20261219`); the shared-price sync had only carried the wrong value along.
- **Not solved:** the rate is per marketplace, not per store. K. Southern Cross Auto Parts - AU sells in USD on eBay AU, so ×1.55 is wrong for that store. AU/DE generation in inline enrichment is still off (`MARKETPLACES = ['US']`).

## 2026-12-19 — Slice 3 design: field ownership decides where each product field is saved

The design is in `docs/audits/2026-12-19-phase3-slice3-design.md`.

- **Why:** today one save can send the same field to two endpoints. A title edit then overwrites localised AU/DE titles, photos land on one marketplace row only, and fitment is read from two tables.
- **Rule:**
  - Shared product fields live on `catalog_products` and sync to every SKU row.
  - Marketplace fields live on their own row.
  - One save API applies the rule on the server.
- **Owner decisions (2026-12-19/20):** all five are taken; details are in the design doc.
  - **D1:** price and quantity are shared per SKU, as a US-dollar base converted per currency.
  - **D2:** titles and descriptions are kept per marketplace.
  - **D3:** Catalog photo uploads do not start enrichment.
  - **D4:** both old editors are retired, with redirects to the Catalog product editor.
  - **D5:** in stock means quantity > 0. Quantities 1–2 are also tagged "low stock".

## 2026-12-19 — Bulk edits behave like single edits; they never touch live eBay listings

- **What changed:** the bulk price/category/status edit moved into Catalog (Phase 3 slice 1). It now uses the same helpers as a single `PUT /api/listings/:id`: `applyDerivedNumericFields` and `syncSharedPriceQuantityToCatalogAndSiblings`.
- **Why:** catalogue price, listing price and the US/AU/DE siblings must not drift apart depending on which screen was used.
- **Kept on purpose:** nothing here calls eBay. Live listings change through Published Listings or a new publish, and the UI says so next to the buttons.

## 2026-12-19 — VIN lookup shows eBay marketplace items but never stores them

- **Why:** when no listing of ours fits a VIN, the lookup falls back to an eBay Browse search. Its results used to be upserted into `listing_records` "for future lookups". That mixed other sellers' items into our catalogue with no organization and status `draft`.
- **Now:** results stay in a 24 h in-memory cache (per backend process, max 500 VINs), which is enough to avoid repeat Browse calls. Nothing is written.
- **Old rows:** the 50 old `EBAY-*` rows are removed at release with a backup table.
- **Same principle elsewhere:** eBay Preview's background PATCH of `catalog_products` was removed. A preview tool must not change the product master.

## 2026-12-19 — Auto Parts menu grouped by job; module keys kept

The flat 32-item sidebar is grouped into Products / Add products / Selling / Stock / Tools / Assistants / Other workspaces / Admin.

- **Keys kept:** each item keeps its path and sidebar module key, so existing role sidebar configs and bookmarks keep working. Renaming or merging pages (for example Catalog with Inventory) waits for Phase 3, which merges the screens themselves; the menu does not hide that they are separate.
- **Fitment page out of the menu:** it is broken without a listing id. Its route stays.
- **eBay Preview and Bulk Actions** stay under Tools until Phase 3.
- **B&I link** stays in the sidebar at the owner's request.

See `docs/audits/2026-12-19-app-coherence-audit.md`.

## 2026-12-19 — Removed features that were never used in production (Phase 0 cleanup)
**Decision (owner-approved):** removed Motors Intelligence with its Review Queue (`/api/motors-intelligence/*`, queue `motors-pipeline`, `/auto-parts/motors*`), the legacy Ingestion jobs (`/api/ingestion/*`, `/api/ingestion/review/*`, queue `ingestion`, `ingestion/ai/`; the `/auto-parts/ingestion` page was a client-side mock), Automation rules (`/api/automation-rules`), Listing templates (`/api/templates`; `/api/listings/generate*` no longer takes `templateId`) and CSV Import "Delete everything" (`POST /api/catalog-import/clear-all`; `catalog.clear` still guards the other catalog-product maintenance endpoints). Their permissions (`ingestion.*`, `motors.*`, `automation.*`, `templates.*`) left the registry; migration `1794000000000-RemoveUnusedFeatures` deletes those permission rows and drops the 13 tables only if every one is empty. `ebay_category_mappings` is kept (publishing reads it); its entity moved to `channels/ebay/entities/`. Dead code went too: `EbayTradingPublishService` (never registered), `OpenAiQueueService` + queue `openai`, `CrossReferencePipeline`, unused queues `ebay-listing-validation` / `ebay-listing-revision`, `ExportRuleController` (`ExportRuleService` kept), and the no-op crons `listing-refresh-48h` / `channel-inventory-sync`. `FeatureFlagController` now serves `/api/feature-flags` (was `/api/api/...`), and JWTs are read from the `Authorization` header only (the `?token=` exception existed only for the Motors SSE route).
**Why:** every one of these had 0 rows on production and no traffic, yet each added routes, permissions, queues and sidebar items that confused users and agents and widened the attack surface. The table drop is guarded so a table that unexpectedly gained rows is kept rather than lost. Full evidence: [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md).
**Revisit when:** one of these features is wanted again — revert the code and recreate the tables from the original migrations (`1709164800000-Phase2AutomationAndTemplates`, `1709769600000-MotorsIntelligenceSystem`, initial schema for `ingestion_jobs` / `ai_results`); `down()` of the removal migration restores only the permission rows.

## 2026-12-19 — Item locations live in their own table, not in the stock ledger
**Decision (user asked Omni Core to hold the SellerPundit / SalvageOS inventory locations and to edit them independently):** locations are stored in `item_locations` (SKU text × warehouse × optional bin, with SellerPundit's mapping id) and `item_location_events`, not as `stock_levels` rows. The SellerPundit quantity is kept only as a read-only `source_quantity`. Imports upsert by the SellerPundit id; a location a person changed in Omni Core is kept on re-import unless the import is told to overwrite, and is flagged `needs_push` for a later sync back.
**Why:** SalvageOS is the stock source of truth (its PartsBazar360 API spec). Posting 148k SellerPundit rows through the ledger would create stock items and opening balances, and the ledger's legacy projection would rewrite `catalog_products.quantity` and `listing_records.quantity` for ~47k products, changing publish quantities and channel-sync input. SellerPundit itself only uses the warehouse level today (rack/shelf/bin on 1 of 148,276 rows), so a separate SKU-keyed table loses nothing. Keying by SKU text (not `inventory_items`) also keeps the import from filling the Stock tab with 146k zero-stock items.
**Revisit when:** Omni Core becomes the stock master for the auto-parts warehouses (then locations should move to `stock_levels.location_id` with real quantities), or SellerPundit API access allows a two-way sync.

## 2026-12-19 — Catalogue → PIM sync: catalogue products follow the catalogue, file products keep the file
**Decision (user asked for a sync):** a daily run adds automotive catalogue SKUs missing from PIM and rewrites PIM products that came from the catalogue when their catalogue row changes; products of the PIM export file are not rewritten (their title and price stay the file's), they get catalogue photos, condition, specifics, description and fitment through the source refresh as before. Values marked in `enriched` and an existing stock bucket are never overwritten. A full file import with `--prune` keeps catalogue products. The source refresh now runs in 10,000-product slices, outside the analysis transaction, with a free-disk check and a 5 GB temp-file cap.
**Why:** the whole-table refresh in one transaction failed three times on production (15–16 Dec) with "No space left on device", leaving PIM's catalogue data stuck at 13 Dec; new catalogue SKUs never reached PIM because only the 2026-12-14 one-off copy had added any. The file is the master for its own products, the catalogue for the rest, so neither side overwrites the other's.
**Revisit when:** the catalogue should also be the master for file products (titles, prices), or the export file is replaced by the catalogue altogether.

## 2026-12-19 — MCP changes need approval in the web app; enrichment is the assistant's own work
**Decision (user):** the assistant may enrich and publish any set of items, but every change is approved by the user in the Omni Core web app (`/ai-approvals`), never inside the chat; changes are off unless the role has `mcp.write`, the connection was approved with "Also allow changes", and `MCP_ACTIONS_ENABLED=true`. Enrichment uses the connected assistant's intelligence (it looks at photos and writes the values), not the server's AI API keys. Images the assistant adds get the same WebP variants as uploads.
**Why:** text in listings, imports and orders reaches the model, so a prompt-injected instruction could call a tool; an approval secret the model holds (an in-chat confirmation code) would not stop that, but a web approval the assistant's tokens cannot reach does. Runs are paced in their own rate-limit bucket so a long run cannot lock the user out of the web app.
**Revisit when:** the user wants small, low-risk edits to run without approval, or auto-parts fitment to be proposed by the assistant.

## 2026-12-19 — MCP access follows the user's login; store scope enforced in the API, not the MCP layer
**Decision:** "access according to the user login" is enforced where the data is read: the orders and dashboard read routes now apply the user's store assignments, for the web app and the MCP connector alike, instead of filtering only inside the MCP tools. The MCP layer adds a per-user description (instructions, `whoami` access, permission-filtered prompts) but grants nothing itself. `mcp.connect` now defaults to every built-in role, because a connection can only read what that user already can.
**Why:** the MCP tools call the regular API as the user, so a filter only in MCP would leave the same leak in the web app and could drift from it. A prod `viewer` limited to stores could read every order with buyer details. Orders with no `store_id` cannot be tied to a store, so only all-stores users see them.
**Revisit when:** order write routes or the remaining dashboard routes get store scope, or the business wants a store-limited user to see unassigned orders.

## 2026-12-18 — WhatsApp assistant never states prices; agents quote
**Decision (user):** the human agent quotes the price. The assistant hides prices from Claude entirely, asks at most two questions after a price question, then hands off. The listed prices go into the agent's summary only.
**Why:** price quoting is the sales team's job (margins, shipping, negotiation). Instructions alone are not reliable, so the code removes prices from Claude's input, caps the number of replies, and blocks any reply that still looks like a price.
**Revisit when:** the business wants the assistant to quote fixed list prices.

## 2026-12-18 — WhatsApp assistant: public part data only, test numbers first, every silence ends with a person
**Decision:** the WATI assistant searches the public PartsBazar360 endpoint even when the internal key is set. WATI accounts live in the database (`wati_accounts`, token encrypted, one webhook secret each) so any WATI workspace can be connected from the page without a deploy (user: "connect it to any WATI account later"). Each account starts `off`, goes to `test` (only its test numbers) and to `all` only after live testing (user rule). Any failure path (Claude error or no credit, refusal, out of rounds, a message unanswered for 180 s, 40 replies a day) sends a holding reply and assigns the chat to a human in WATI.
**Why:** the internal search returns seller names and base prices that must never reach a customer. The user asked that "no query is missed", so the fallback is a person, never silence. Anthropic credit ran out once (2026-12-05).
**Revisit when:** the assistant should read photos or voice notes, or send WhatsApp templates outside the 24 h window.

## 2026-12-17 — Trading item location comes from the address, never the marketplace
**Decision:** a new Trading listing's `<Location>` is the warehouse city and `<Country>` its country, taken from the eBay inventory location's address only when that address is complete and in the UAE; otherwise from the store's ship-from address and env defaults (Dubai, AE). The location's *name* and the listing's marketplace are never used.
**Why:** the location name is "<store> - Dubai" (that is how Omni provisions it), and eBay shows `<Location>` to buyers as the city. The marketplace fallback turned every unreadable location into "Dubai, United States" on eBay US/Motors. All auto-parts stores ship from the UAE, the same rule `ensureMerchantLocation` already applies to Inventory offers.

## 2026-12-16 — Trading-only liveness: SKU batches, exact ItemID, its own early-day slot
**Decision:** Trading-only listings are checked with `GetSellerList` + `SKUArray` (50 SKUs per call) instead of one `GetItem` per listing, and a row is ended only when eBay returns that exact ItemID with an ended status in the past 119 days. The pass runs at 08:30 UTC, after eBay's 08:00 reset of the shared Trading pool, with an 800-call cap and a 2,000-call floor.
**Why:** ~24,000 Trading-only rows would need 24,000 `GetItem` calls against a 5,000/day pool that also serves the order poll, publishing and the cross-store sale sync; SKU batches did all of them in 586 calls on 2026-12-16. The Browse API is not used: it kept answering HTTP 200 for items ended weeks earlier. Exact-ItemID matching means a SKU relisted under a new item still ends the old row, while a SKU eBay does not return at all (changed SKU, ended over 119 days ago) is left alone rather than guessed. The 05:30 UTC slot of the main run would draw on the end of the previous day's pool.

## 2026-12-16 — Daily publish cap is 20,000 listing/store targets
**Decision (user):** `MAX_DAILY_PUBLISH_TARGETS` and the `EBAY_DAILY_PUBLISH_TARGET_LIMIT` default go from 5,000 to 20,000.
**Why:** the 5,000 cap matched the shared Trading pool that `AddFixedPriceItem` used. New listings now use `AddItem` (100,000/day), and the publish gate checks that pool directly, so the cap no longer protects an eBay limit. It still bounds one day's queue; eBay's account selling limits are unchanged.

## 2026-12-16 — New Trading listings are created with AddItem, not AddFixedPriceItem
**Decision:** `EbayTradingApiService.addFixedPriceItem` (car-parts and every other non-fashion new listing, plus the Published Listings "publish to another store" action) now sends Trading `AddItem` with the same single-SKU `FixedPriceItem` body. The publish gate checks new listings against the `AddItem` pool and revisions of Trading-only listings against the shared pool.
**Why:** eBay's Analytics API reports `AddItem` with its own 100,000/day limit, while `AddFixedPriceItem` sits in the one 5,000/day pool shared by GetItem, ReviseItem, GetSellerList, EndItem and the cross-store sale sync. Bulk publishing used most of that pool on 2026-12-11 and stopped sale syncs. Before switching, one deliberately invalid `AddItem` request (no currency, nothing listed) was sent on prod on 2026-12-16 from the Artistic Haul token: the AddItem count went 100,000 → 99,999 and the shared pool did not move for it.
**Limits:** `AddItem` cannot send variations (this path never does) and rejects `InventoryTrackingMethod`; ItemID tracking is its default, which is what we set before. Revisions (`ReviseFixedPriceItem`/`ReviseItem`), relists (`RelistFixedPriceItem`), reads and ends still use the shared pool. The 5,000 listing/store targets per day cap in `ebay-multi-store-listing.service.ts` is Omni's own and was left unchanged.

## 2026-12-16 — Store templates stay location-neutral; Omni writes the location into the description
**Decision:** The MergeKart description templates of the fashion stores carry no location, handling time, return period or customs promise. Omni fills those lines per listing from the offer's merchant location and its fulfillment / return policy (`fashion-shipping-text.ts`), when it updates a listing and in the 2026-12-16 bulk pass over all published fashion offers.
**Why:** MergeKart applies one template per store and passes only title, photos, specifics, type and condition into it, so a template cannot know where an item is. Stock of one store sits in Dallas, Dubai and Karachi under different policies; the Texas template on Karachi listings misstated the origin, handling and customs. Earlier per-listing fixes (2026-12-07 Dubai wording) were overwritten within about 40 minutes when MergeKart re-applied its template, so the template itself had to stop making location claims; whatever MergeKart pushes now is still true, and Omni's location-specific text is a refinement on top.
**Scope (same day):** all 13 MergeKart templates of the account are neutral now, including the older Dubai ones (which also promised free domestic and worldwide shipping that the $29.99 policies do not give) and `artistic_UK`.
**Also:** MergeKart's `GET /templates/get-all?userId=…` answers without a login. Saving a hand-written EJS template through MergeKart's visual editor would rebuild it from an empty block document, so these templates were updated through `POST /templates/update` with the edited EJS.

## 2026-12-15 — Virtual stores claim units, not SKUs; once claimed, a product publishes only from My Store
**Decision:** A claim holds N units of a catalog product. Several people may hold the same SKU, but the total held never exceeds `catalog_products.quantity`. Once any units of an auto-parts product are claimed, the older publish routes refuse that product, so a claim's per-store split is never overwritten with the full catalog quantity. Users limited to assigned stores always publish auto-parts stock from My Store.
**Why:** The user chose the default "exclusive on units" over "first person locks the SKU". The listing builder uses `quantity_override ?? catalog quantity`, so a publish outside My Store would advertise units that someone else holds.
**Also:** On PostgreSQL, TypeORM's raw `query()` returns `[rows, count]` for `UPDATE … RETURNING`. Virtual-store code goes through `updateReturning()` (`virtual-store-sql.ts`); the integration test caught `const [row] = …` reading the wrong value.

## 2026-12-14 — Studio bulk jobs are queued with a priority so result-recording jobs go first
**Decision:** Fashion batch `process` jobs added in bulk (new run, next batch of a run) carry `priority: BULK_PROCESS_PRIORITY` (10). `sync` jobs, which record an eBay result, and single-item retries are queued without a priority.
**Why:** BullMQ takes the plain wait list before prioritized jobs and runs each list oldest first. With every job unprioritized, a delayed `sync` job re-entered the wait list behind the whole run. Run group 374217a9 (2,913 rows, 2026-12-14) showed 718 listings that were live on eBay as "Publishing" for hours. Raising concurrency was not an option: the 2-CPU host was already at load 6.5.

## 2026-12-14 — The Source picker filters a business bucket; the feed name becomes "Feed"
**Decision:** The Source picker filters `pim_products.stock_source`, with four buckets and Not assigned: New vendor (FEBEST, new products from other vendors and the superior_600 batch), AKAA Own Stock (NAPA new), Blackline Owned Used (used), and 600-car inventory (no products yet). The feed names (csku, vendor, catalog-db, febest-folder) stay in the `source` column and show as "Feed" in the table and the CSV.
**Why:** The picker showed feed names, which say where a row came from, not who owns the stock. The buckets are the owner's own categories. The `source` values stay because the importer and the analysis group by them. The column is stored, not computed, so the buckets follow the rule used on 2026-12-14; a later rule change needs a new fill. `catalog_products.pim_stock_source` already exists with coded values (blackline, owned_new, donor_600, new_vendor, used_vendor) and is empty, so it is not used.

## 2026-12-14 — Category names come from the US eBay Motors tree for the same id, not from the stored name
**Decision:** A product's category name is the eBay Motors US name for its category id: the name other products already use for that id, or eBay's own US Motors taxonomy when none does. The id itself is kept. Products whose id is not in the US Motors tree keep their stored name and wait for a decision.
**Why:** The category filter listed German and Italian names because the stored name came from whichever eBay site the listing was first filed on. The same id has an English name on the US site. The peer names agreed with eBay's taxonomy for all 483 ids where both were available, so the taxonomy is a safe fallback. Ids outside the tree (Baby, Home & Garden, Sporting Goods) could be misfiled, and relabelling them would hide that.

## 2026-12-14 — Optimize fixes use the catalogue's own data, not AI; duplicate titles wait for a decision
**Decision:** Optimize fixes are data-only. A product's category takes the eBay Motors category its part type uses elsewhere in the catalogue, when at least 80% of at least 2 products agree. A year range with a lost dash is restored from the digits on either side. A missing make and year come from the fitment, when it names one make. Duplicate titles are not changed by the part number, because the part number alone does not separate most groups; they wait for a decision on merging SKUs.
**Why:** The AI key is not used for catalogue changes. The part-type consensus is the same evidence the catalogue already uses, and it is reversible from `optimize_fix_backup_20261214`. Adding part numbers to duplicate titles would leave 5,419 of 5,631 groups still duplicated.

## 2026-12-14 — New FEBEST products get AI descriptions; prices and stock come from the supplier, not the rules
**Decision:** The 7,591 new FEBEST products get an AI description (`claude-haiku-5-5`, reasoning off, 1,500-token cap), kept only if it is 150–700 characters, names FEBEST and has no price, shipping, stock or warranty wording. Existing products are not rewritten by AI. Prices are the supplier's USD price with no markup. Quantity is the supplier's stock from Sharjah and Jebel Ali; a product with no stock figure stays at 0.
**Why:** The new products had no description, and the supplier text carries the OEM numbers and fitment that the model can state faithfully, so AI was the quickest route to a publishable description. Reasoning is off because with the default setting, 4 of 5 test outputs came back empty when the token cap was reached during reasoning. The price and stock rules are the owner's: no markup, prices in USD.

## 2026-12-14 — Supplier photos win over the Omni photo rule for FEBEST

Decision: products whose photos came from the FEBEST supplier files keep them. The `images_from_omni` rule skips products marked `enriched.images = 'febest-s3'`. Why: the owner chose these photos for FEBEST, and the Omni photos would replace them on the next apply or analysis. Products without a supplier photo still use the rule.

## 2026-12-13 — PIM takes vehicle fitment from the MVL only when the title names one model
**Decision:** For a product with no fitment from another source, the title is matched against the active US MVL release (`ebay_mvl_releases`, status active). Only a title naming exactly one model gets fitment: that model's years inside the title's years, with no trim or engine. A title naming two or more models gets none.
**Why:** The catalogue's fitment is often a whole model range, and the title is the only source for the vehicle on the remaining products. A title naming two models is ambiguous, so it stays out for review. Numeric and generic one-word model names are skipped because they match ordinary title text. The active release only avoids superseded or interrupted imports.

## 2026-12-13 — PIM appends the part number to a title only when it fits in 80 characters
**Decision:** Titles are changed only by appending the primary part number (as written in the export), and only when the result stays within 80 characters. Titles that lack a year or make are not rewritten.
**Why:** Appending a number is deterministic and reversible (the previous title is kept). Rewriting titles needs a person or AI, and a changed year or make would also have to be re-derived in the product's fields, which the analysis does not do.

## 2026-12-13 — PIM fitment: one source per product, held to the title years
**Decision:** A product's fitment comes from one source, the best that has rows: the live eBay compatibility list, then catalogue `fitment_rows`, then listing-record `part_fitments`, then another PIM product with the same primary part number and brand. Catalogue, record and same-part rows are trimmed to the years in the title when the title has them; the live eBay list is kept as it is.
**Why:** Mixing sources added broad rows to good ones. In a 4,000-SKU sample, 1,184 of 2,106 products with title years had catalogue fitment wider than the title, often a whole model range (a 2010–2016 Audi A4 wiper blade listed for 1996–2025). The title states the donor or application years the lister checked. What eBay already shows is what buyers see, so it wins when present.

## 2026-12-13 — PIM rewrites photo links on the old storage buckets to the app's image route
**Decision:** Links on `solarrisebackupbucket.s3.amazonaws.com` (bucket deleted, `NoSuchBucket`) and on the private `solarrisebackupbucket-530142863136` bucket (403) become `<FRONTEND_BASE_URL>/api/storage/serve/<key>`, as suggestions ("Working links for photos on app storage") for PIM products and directly in `pim_product_sources`.
**Why:** 51,849 export URLs, and every photo of 2,389 products, pointed at the deleted bucket, but the app still serves 21 of 22 sampled files under the same key. Catalogue and listing-record photos are on the private bucket. The links are suggestions so a person can still decide; the live eBay photo set is preferred when there is one ("Photos from the eBay listing or catalogue" is applied first).

## 2026-12-13 — PIM stores the part-specific description text, not the HTML; analysis is SQL, not AI
**Decision:** The PIM import keeps `description_text` (what is said about this part), a template fingerprint, the original length and policy flags. It does not store the description HTML. Findings, scores, eBay status and enrichment suggestions come from set-based SQL rules (`backend/src/pim/pim-rules.ts`), and the overview and AI tools read a stored digest (`pim_analysis_runs.summary`).
**Why:** 2.5 GB of the 2.8 GB export is listing HTML, almost all of it 92 store templates; the part-specific text is about 23 MB. Production's disk was 86% full in November 2026. Rules in SQL run over 103,469 products in about 75 seconds, give the same answer every time and cost nothing per run, so AI is left for the work rules cannot do (rewriting a thin title or description), on the products the findings point to.
**Also decided:**
- The import is a script, not an upload. A 2.8 GB request body does not fit the backend's memory limit (the catalog CSV import has run out of heap on far smaller files).
- The product master is one data set per installation, gated by `pim.view` / `pim.manage`, not scoped per workspace. It comes from one export that spans stores.
- Template text is found by repetition across products, not by parsing each template. A template change needs no code change.
- `<input type="radio">` in a description is not active content (CSS-only galleries). Treating it as such blocked 39,183 products in the first run. Only `<script>`, frames, a `<form action>` and inline event handlers block.
- The primary part number is the MPN item specific when present. Vendor feeds put OE cross-references with the car maker's name in `mpn` ("TOYOTA 04465-02061").
- Suggestions keep their id across analysis runs (merge, not delete-and-insert), because the page holds ids while a run is in progress.
- eBay readiness is judged from rules and the cached taxonomy (`ebay_categories`), with Brand + Manufacturer Part Number as the baseline when a category is not cached. It does not call eBay.

## 2026-12-12 — The publish dialog shows stores it cannot publish to, with the reason

**Problem.** The user asked to see all auto-parts stores in the catalogue publish dialog. `getStoresByChannel('ebay')` drops a store when its eBay account is not `active`, the store's marketplace has no row on the account, or a native-OAuth marketplace lacks a default shipping, payment or return policy. The dialog showed 10-11 of 15 active Super Admin stores and gave no hint why the rest were missing.

**Decision.**
- Keep the eligibility rules (publishing to those stores would fail), but make them visible: `?includeUnavailable=1` returns the dropped active stores with `publishable: false` and a plain-language `unavailableReason`. Archived/paused stores stay hidden.
- Only `PublishModal` passes the flag; the other callers (pipeline, settings) get the old list, so nothing else can pick an unpublishable store.
- The fix for each store is outside the code: reconnect the account (OAuth), create the missing eBay policy and sync, or correct the store's marketplace (Heritage uk / outback are GB / AU stores saved as EBAY_MOTORS_US).
- The user approved the marketplace correction the same day: Heritage uk → EBAY_GB, outbackprecisionspecialists AUS → EBAY_AU (backup table `store_marketplace_backup_20261212`). Superior Auto Parts and K. Euro Japan still need a reconnect, and K. Brit Auto Depot is disabled.

## 2026-12-11 — The Trading allowance check counts only targets that will call Trading (fashion uses Inventory)

**Problem.** Publish Studio run `7ff84792` (228 fashion SKUs, Primewardrobeusa, EBAY_US) failed 135 new listings with "eBay Trading API allowance is low (0 call(s) remaining…)". Fashion has published through the Inventory API since 2026-11-23 (`shouldUseTradingApi`), but `assertTradingCapacity` (added 2026-10-07 for the 518 incidents) still counted every native-OAuth target as one AddFixedPriceItem call, whatever its vertical. Once other work used up the shared Trading allowance, fashion publishes that needed no Trading call were refused.

**Decision.**
- `EbayMultiStoreListingService.countTradingTargets` counts non-fashion native targets as before, and a fashion target only when `ebay_listing_channels` already has a Trading-only listing for that account and marketplace (listing ID, no offer ID, matched by catalog product or internal SKU), because the publisher revises those through Trading.
- When no target needs Trading, the allowance is not fetched at all, so an unreachable Analytics API no longer blocks fashion publishing either.
- Queued fashion targets no longer count as in-flight Trading calls. A rare Inventory-path Trading read (GetItem when an offer has vanished) is covered by the 100-call reserve.
- The Studio's own live check still does a Trading SKU lookup. When that fails, it already treats the SKU as new after the Inventory API found no offer, and records a note.

## 2026-12-11 — Bulk publish fails fast per eBay account on the monthly selling limit

**Problem.** On 2026-12-10 two bulk runs (jobs `4e67023d`, `94265ad1`) sent the same 500 listings to VW & RR (`vwfamily_rollsroyce`, EBAY_MOTORS_US). All 1,000 AddFixedPriceItem calls failed with 21919188: the account had reached its USD 4,000,000 monthly selling limit. That limit is per eBay account and holds until eBay raises it or the month rolls over, so every call after the first was wasted Trading quota.

**Decision.**
- `isEbaySellingLimitError` matches `(21919188)` or "reached the amount / number of items you can list". Such failures get `errorPayload.reason = 'ebay_selling_limit'`. They were already permanent (no retry) through the `selling limit` marker.
- Before validating and again right before the eBay call, a target looks for a failed `ebay_selling_limit` target of the same job and the same eBay account (any marketplace, since eBay limits are per account). If there is one, it fails with a "not sent to eBay" message and makes no eBay call.
- Scoped to the job, not a time window: a new run after eBay raises the limit tries again, and costs at most about the processor concurrency (5) calls if the limit still holds.
- The catalog publish panel shows one banner naming the stores at their limit instead of 500 truncated row errors.

## 2026-12-10 — Full sync checks unseen listings on eBay before ending them; one EndTime window per run

**Problem.** After the heap fix, Blackline's full sync completed (GetSellerList 120,630 live) and ended 15,967 unseen listings. A sample on eBay showed about 6 of 16 still live (for example item 306733943487). GetSellerList took about 3 hours over ~600 pages, and every page sent `EndTimeFrom = now`. Listings that ended meanwhile left the result set, later pages shifted, and live listings fell between pages. A single missed page is enough to end a live listing. Salvage's shorter run checked out: 6 of 6 sampled hides were really ended.

**Decision.**
- `getAllSellerListListings` computes one EndTime window (`liveEndTimeWindow`, now .. +119 days) and sends it on every page of the run.
- The prune asks eBay before it ends anything. Unseen active listings are looked up by SKU (`findLiveItemIdsBySku`: GetSellerList + SKUArray, 50 SKUs per call). Still live → kept. Confirmed gone → ended. No SKU, failed batch or over the cap → left as they were and reported as a sync warning.
- The same lookup covers listings ended in the last `PUBLISHED_LISTINGS_PRUNE_REVIVE_DAYS` days (default 8). Live ones go back to `active`, which repairs the 2026-12-10 false prunes on the next full run.
- The "hard-gate" second prune is gone: it re-ran the same unseen set and would end what the check had just kept.
- `PUBLISHED_LISTINGS_PRUNE_VERIFY=off` restores the plain prune. `PUBLISHED_LISTINGS_PRUNE_VERIFY_MAX` (default 60,000 rows) caps the lookup; active rows are checked first.

**Cost.** About one Trading call per 50 distinct SKUs among unseen and recently ended rows: Blackline 14,042 SKUs ≈ 281 calls; Salvage 29,428 ≈ 589 calls.

## 2026-12-10 — Trading list parsing copies its strings (Blackline full sync ran out of heap)

**Problem.** The first full sync after the scheduler fix crashed the backend twice with "JavaScript heap out of memory" (1,280 MB `--max-old-space-size`) while it was still paging GetSellerList for BLACKLINEAUTOPARTS (about 120k live listings, about 600 pages). Salvage (90k) completed. `parseItems` builds every field from regex captures, and V8 keeps captures as *sliced strings* that hold the whole response alive. With `DetailLevel=ReturnAll`, each page carries item descriptions (about 2 MB). Every page fetched so far therefore stayed reachable. A probe over 60 synthetic 2 MB pages retained 126 MB.

**Decision.** `parseItems` returns `detachStrings(items)`, a JSON round-trip that makes fresh strings, so each page's XML can be collected. The same probe retains 9 MB, which is about 90 MB projected for Blackline. We chose this over streaming pages through the upsert because it is a one-line, behaviour-neutral fix. The collected live set (120k small items) fits easily.

## 2026-12-10 — Published-listings sync: separate locks per mode, no ModTime GetSellerList, prune only on a complete live set

**Problem.** The listing mirror had not marked anything ended since late October. 45,966 of the 51,058 "active" rows that PartsBazar360 uses had not synced in over a week, and on eBay those listings had sold or been ended ("item is no longer available"). Three causes:
1. Production sets `PUBLISHED_LISTINGS_SYNC_CRON=0 3 * * 0` (the delta schedule, slowed for usage limits), which is the same minute as the full-sync default. Both schedules took the one leader lock `published-listings-sync`. The delta won, and the full sync was skipped every week. The BullMQ jobs from 2026-12-06 are all `syncMode: delta`.
2. Delta mode sent `GetSellerList` with only `ModTimeFrom`. GetSellerList has no modification-time filter: every request needs an EndTime or StartTime window under 120 days. The call failed and fell back to `ActiveList`, which stops at 25,000 items, so runs "completed" with exactly 25,000. A delta never prunes and never advances `lastSuccessfulSyncAt`, so the mirror kept every ended row as active.
3. In a full sync the same fallback counted as a trustworthy live set (`liveFetchOk = true`). If GetSellerList failed, a store over 25,000 would have had everything past the ActiveList cap pruned as ended.

**Decision.**
- One lock per mode (`published-listings-sync-delta` / `-full`). The lock TTL is 720 s; the old `12 * 60_000` was passed as seconds (8.3 days).
- `getSellerList` always sends the EndTime window. A delta is now the same fetch as a full sync without the prune.
- `getAllLiveListings` returns `{ items, complete }`. `complete` is true only when GetSellerList paged to the end. Only a complete set may prune or advance the watermark. ActiveList is merged only for stores under its 25k cap, because on bigger stores it adds nothing and costs about 125 calls.
- Either cron may be set to `off`.

**Production config (2026-12-10).** `PUBLISHED_LISTINGS_SYNC_CRON=off`: the delta cannot see ended listings, and it only spent quota. `PUBLISHED_LISTINGS_FULL_SYNC_CRON` keeps the weekly Sunday 03:00 default until Trading API headroom is known.

## 2026-12-08 — Bulk publish progress: a lost poll is "not confirmed", never "failed"

The publish itself runs server-side in BullMQ; the panel only reads progress. A read failure
therefore says nothing about the listings, and calling them failed invites the user to publish
them again. The panel retries for up to 15 minutes and then labels unfinished rows "Not
confirmed". The item-id write onto `catalog_products` is bookkeeping: its unique index can
collide when two catalog rows describe the same eBay item, and that must not flip a live
listing to failed (2026-12-08: 9 targets).

## 2026-12-08 — Host nginx: 8,192 connections per worker, 15 s keep-alive (eBay image fetchers)

On 2026-12-08 the app went down again: "Failed to fetch" on every page (first report: Fashion
Sales insights). The host nginx logged "768 worker_connections are not enough": 255 alerts at
03:05 UTC, then nonstop 10:56–11:34 UTC (about 470,000 lines). The backend kept answering
`/api/health` in a few ms.

**What filled nginx.** Two things together:

1. **Idle eBay keep-alives.** About 1,375 of the ~1,390 client connections on :443 came from eBay's
   image fetchers (216.113.184.x, 66.135.223.x, 66.211.183.x, 66.135.202.x). Most were idle
   (median 10 s since their last request) and nginx kept them for its default 75 s. With
   2 workers × 768 = 1,536 slots, that left about 150 free.
2. **Slow image proxy during bursts.** `/api/storage/serve` requests took about 5 s each, because the
   backend's S3 client hit its 5 s `connectionTimeout` before getting a socket. 759 requests were in
   flight at once, each holding an nginx client slot and an upstream slot. The failures came in
   bursts (03:06, 10:56–10:59, 11:14–11:34) that lined up with publishing, when eBay pulls the new
   listings' photos.

**S3 pool, still not fully explained.** During the 11:2x burst, only about 13 established and
55 CLOSE-WAIT TCP sockets to S3 existed (pool limit 200), and the backend opened just 11 new TCP
connections in 10 s with no SYN retries. A separate Node process in the same container, with
the same client settings, did 250 parallel GETs of the failing keys in under 3 s. DNS lookups
took 1–14 ms. So S3, the network and DNS were all healthy, but the running backend's pool behaved
as if it were full. 2026-12-07 showed the same signature: "capacity=50" with 3 TCP sockets.
That suggests slots held by something with no TCP socket yet, such as a connect waiting on a DNS
lookup in libuv's 4-thread pool behind image work. This is unproven: attaching the inspector to
the live process was not allowed. A backend restart (11:33:47 UTC, same image) cleared it at once:
images took 30–75 ms again.

**Fix (host config, `/etc/nginx/nginx.conf`, reloaded 11:39 UTC).** `worker_connections 768` →
`8192`, `worker_rlimit_nofile 32768` (workers had a soft limit of 1,024 files), and
`keepalive_timeout 15s` in `http {}`. Client connections dropped from ~1,390 to ~600 within a
minute, with no new alerts. Backup: `/etc/nginx/nginx.conf.bak-20261208-conn-exhaustion`.
Rollback: copy the backup back, then `sudo nginx -t && sudo systemctl reload nginx`.

**Code fix (backend `s3-pools-*-20261208`, see CHANGELOG).**

- `serve()` used to turn any non-404 S3 error into a 404, and nginx caches 404s for 1 min
  (`proxy_cache_valid 404 1m`). So eBay was told that photos which exist were gone. It now
  answers 503 with `Retry-After: 10` and `Cache-Control: no-store`, which nginx does not cache.
- Over 300 open image requests, `serve()` answers 503 at once instead of queueing, so a burst
  can't hold thousands of nginx slots again.
- `getObjectStream` (public images, parts-search downloads) uses its own S3 client and pool with
  `maxAttempts: 1`, so an eBay photo burst can't starve publish jobs, and a stalled GET fails after
  5 s instead of ~15 s with SDK retries.
- Both pools use `TrackedHttpsAgent` (`storage/s3-pool.ts`). Every 15 s it logs `S3 <pool> pool
  under pressure: inUse= connecting= waitingForDns= free= queued=` when anything queues or the
  pool is 80% used. The next stall will show whether the slots sit in DNS lookups (the libuv
  theory) or elsewhere. A test with a lookup that never answers shows such a socket taking a slot
  and queueing the next request.
- A body that receives nothing for 30 s is destroyed. The SDK's own `socketTimeout` is armed only
  until the response headers arrive (smithy defers it 3 s and clears it on resolve), so it never
  covered an unread body.
- Failure logs are batched to one line per 10 s with a count (there were 25,000+ lines an hour).

## 2026-12-07 — Image proxy must release S3 sockets when the client leaves

From about 20:48 UTC on 2026-12-07 the whole app answered 500s. The first report was the Publish Studio
tracking page. The host nginx was logging "768 worker_connections are not enough", and 1,500+
connections sat open to the backend while its CPU stayed idle. The backend's S3 client logged
"socket usage at capacity=50 and 9685 additional requests are enqueued", yet only 3 TCP sockets to
S3 existed. eBay's image fetchers (216.113.184.x, 66.211.183.x, 66.135.223.x) were pulling BLA-*
auto-parts photos through `/api/storage/serve` in bulk. Many of them dropped the connection
mid-image. `streamObject` used a bare `body.pipe(res)`, which leaves the S3 body unread and never
destroyed when the response closes. So each dropped request kept one of the SDK's 50 pooled sockets
forever. After 50 drops every later image request waited in the SDK queue, nginx held each one until
its 60 s timeout, and nginx ran out of connections for every route. Earlier that evening the same
queue had also driven the backend into a heap OOM restart (20:55 UTC).

**Fix.** `streamObject` uses `stream.pipeline` (destroys the S3 body when the response closes or
errors) and aborts the S3 `GetObject` if the client leaves before S3 answers. The S3 client now has
`connectionTimeout` 5 s, `socketTimeout` 30 s (an idle socket, such as an unread body, is destroyed
and its slot returned) and `maxSockets` 200. A local test (slow fake S3, pool of 2, clients that
leave after 300 ms) hangs every later request with the old code and serves them with the new code.

**Not changed:** the host nginx `worker_connections 768` (2 workers) is still low for public image
traffic. Raising it is a host config change, not part of this release. *(Outdated 2026-12-08: raised
to 8,192. See the 2026-12-08 entry, which also shows the pool stalled again with this fix live.)*

## 2026-12-07 — MCP server: own OAuth server, tools call the existing API in-process

The user asked for an MCP server for this app that Claude or ChatGPT can connect to after
authenticating.

**OAuth server inside the backend.** Both assistants' connector flows expect OAuth 2.1 with
dynamic client registration and PKCE, and the app has no external identity provider. Users
therefore sign in with their Omni Core password on a server-rendered page, with no SPA change.
The MCP tokens are separate opaque tokens, not app JWTs: a long-lived token sitting at OpenAI
or Anthropic must not unlock the whole `/api`, and it has to be revocable per connection.

**Tools mirror the REST API.** Every tool makes an in-process GET to the existing API with a
two-minute JWT for the user, rather than reimplementing queries. That keeps RBAC, workspace
and store scoping, throttling and DTO validation identical to the web app, so tools cannot
drift from it.

**Read-only in v1, by choice.** Publishing and price changes hit live eBay accounts.

**Hand-written protocol.** The stateless JSON-RPC subset (`initialize`, `ping`, `tools/list`,
`tools/call`) is written by hand instead of adding `@modelcontextprotocol/sdk`. A new runtime
dependency breaks the prod overlay-image recipe (see the 2026-11-29 release notes). The
official SDK client was used to verify compatibility instead.

**Redirect-host allowlist.** Open registration with any redirect would let anyone phish a
code; the consent page still shows the return host.

**Root issuer.** Clients look for `/.well-known/oauth-authorization-server` at the root. With
the issuer at the root, that path is the right one without any path-insertion rules, but it
needs the nginx `/.well-known/oauth-*` forward.

## 2026-12-06 — Fashion sales insights: 3Dsellers baseline, kept live from the stores

- **User, 2026-12-06:** build the Fashion dashboard in Omni (prod) from the 3Dsellers export, "use this as baseline and then use the connected stores to sync the latest from ebay so that the dashboard always shows updated information".
- **Own tables, not the listing mirror.** Prod runs the mirror weekly on purpose (quota; see the 2026-11-24 note) and its delta path sends `ModTimeFrom` to GetSellerList, which that call does not take. The insights sync uses **GetSellerEvents** (eBay's "changed since" call) plus **GetSellerList by start time** for new listings' specifics: ~2 Trading calls per seller per hour, and leaves the mirror schedule alone.
- **Orders come from Omni's order poll**, not eBay again: the 1-minute poll already holds every Fashion store's orders (user rule: no compromise on order polling, and no second poller).
- **One order-line key for both sources** (`<eBay order id>:<item id>`): the live poll wins on status/shipping/refunds, the export keeps fee and profit (Omni records no eBay fee for most orders).
- **Seller login links store ↔ baseline.** Most prod accounts store an `unknown_<ts>` username, so the sync asks eBay once (GetUser) and remembers it in `fashion_market_sellers`.
- **No buyer PII stored**; the upload is deleted after loading. Ship-to state/country and a salted-by-seller hash of the login only.
- **Streamed import, one file per request**: a whole-CSV-in-heap import OOM-crashed prod before (2026-11 catalogue import); 25 MB listing files load in < 10 s with < 160 MB RSS.

## 2026-12-05 — Past orders are imported for the record, without sale sync

- The 37 missing orders were all placed before their store was added to Omni; the first poll's one-hour look-back is the cause, not the poll itself.
- **Imported as history, not as sales.** `order.new` drives stock allocation and the cross-store sale sync, which ends or lowers other listings. Doing that now for a September sale could end parts that were restocked or relisted since, so past orders (older than an hour at import) emit nothing. Recent sales still found that way (e.g. `BLA-04369`, sold Dec 1, still live on 9 listings) are reported to a person instead.
- **Once per store**, marked in `stores.config.orderHistoryBackfilledAt` (no migration). Stores with an expired eBay login are retried on the next boot.
- **Compare eBay status field by field, not as JSON text.** Postgres returns jsonb keys in its own order (shorter keys first), so a JSON-string comparison saw every re-read order as changed and rewrote it on every poll.

## 2026-12-05 — Store performance is per vertical, and orders carry eBay's status

- **Per vertical (user, 2026-12-05: "show it separately on every vertical for its own").** One page component, mounted in each workspace with its vertical; the API filters stores by `vertical_config.defaultVertical` and stock by `inventory_items.vertical`. Each page is gated by that vertical's dashboard permission, because Fashion and B&I roles have no `orders.view`.
- **Marketplace = the eBay site the listing is live on**, read from the listing URL domain, then the currency. The mirror's `marketplace_id` is the account default, so it put GBP/EUR/AUD/CAD listings under EBAY_MOTORS_US. Euro listings with an `ebay.com` URL are "EUR site (not recorded)" rather than a guess.
- **Order status lives in new `channel_status` columns, not `status`.** `status` is the app's own lifecycle (state machine, stock reservations on transitions); writing eBay's state into it would bypass those transitions.
- **Order poll filter changed from `creationdate` to `lastmodifieddate`.** Same one call per store per minute (the order-poll rule stands), but status changes now arrive too. A failed order holds the watermark at its lastModifiedDate.
- **Listing figures are an hourly snapshot** in `dashboard_metrics_cache`, because the aggregation over ~1.5M mirror rows takes ~30 s on production; a read older than 2 h triggers a background recompute.

## 2026-12-05 — eBay quota: what was cut and what was kept

- eBay's Application Growth Check needs real daily volumes; the audit found Trading 518s and Taxonomy 429s, mostly from calls repeated for no reason. Record: `docs/operations/EBAY_API_QUOTA_2026-12-05.md`.
- **Order polling stays every minute for every store** (user, 2026-12-05: "no compromise on order polling"), although it is ~20,000 of the ~33,000 daily calls. Do not slow it to save quota.
- **Image uploads stay per seller account** even though ~40% re-upload an image another store already hosts: `ebay_hosted_images` is account-scoped on purpose.
- **Caches are in memory, per process.** Lists of policies (10 min), item aspects (24 h), the tree id, the app token and the Trading allowance (60 s) are safe to lose on restart; a restart only costs one fresh fetch each.
- **The generic channel inventory sync skips eBay.** It sent a placeholder quantity 1 and refreshed tokens with only the `sell.inventory` scope into the row `EbayAuthService` reads; eBay stock belongs to the StockModule.

## 2026-12-03 — Publish Studio can skip the AI check

- The user stopped a 1,999-listing live run (17 of the first 21 rows came back for review, mostly low AI confidence) and asked for a way past the AI check.
- **The person confirms authenticity.** With no AI and no reviewer, nothing would stand behind the approval that publishing needs, so a live run uses the existing rule of "Publish next N": explicit confirmation plus the reviewer permissions, recorded as a human approval.
- **Earlier block verdicts stay** (same photos and data). Skipping the check should not undo a "looks counterfeit" finding already on file. Doubts and low confidence are skipped; that is what the option is for.

## 2026-12-03 — A picked policy or location also updates live listings

- The first version had a "Policies and location" checkbox, off by default. A policy picked in step 1 was then silently ignored for live listings (and the tracking page had no checkbox at all), while the page said it applied to every listing. With the box ticked, "Default" overwrote live policies with the store default.
- **Decision (user, 2026-12-03):** picking one is the choice. Picked = sent everywhere; "Default" = live listings keep theirs. The checkbox is gone.

## 2026-12-03 — Publish Studio creates or updates, Inventory API first

- **User rule:** "If listing doesn't exist create, otherwise update", and use the Inventory API unless the update cannot be done without the Trading API. Replaces the 2026-11-29 rule that live listings are left alone unless ticked one by one.
- **eBay decides what is live.** Omni's published state and weekly mirror are stale (on 2026-11-21 most "published" rows were ended on eBay), so each SKU is looked up on eBay. Otherwise ended listings would never be relisted and unknown ones would be listed twice.
- **Price, quantity and policies are off by default.** Sellers run sales and store-specific settings on eBay; a text update must not undo them. This is also why `LIVE_PRICE_DIFFERS` is gone.
- **Full live bodies are the base of an update.** Inventory PUT replaces the whole item and offer, so sending only our fields would erase the rest. `live_snapshot` is saved first.
- **`onExisting` defaults to `skip` in the API**, so an old browser tab or script cannot start changing live listings.

## 2026-12-01 — eBay NUMBER aspects get a number or are left off

- `buildPublishProjection` sends an aspect that eBay types `aspectDataType: NUMBER` (e.g. Fabric Weight) as its first number with at most one decimal (`numericAspectValue`); a value with no number ("Heavy", "Medium") is left off with a warning, and becomes the usual blocking error only if eBay requires the aspect. Why: imported Fashion rows carry words there and eBay rejected the whole listing ("Fabric weight must be greater than 0"); AVP-5663 and AVP-5128-L failed this way on 2026-12-01 after the AI fixer cleared everything else. Leaving an optional aspect off is safer than guessing a number.

## 2026-12-01 — Publish Studio issues are answered by an AI fixer, not a person

- The user asked for the AI to fix a run's issues instead of human input. A second Claude call per row answers each open issue; answers with high confidence are written on live runs and re-checked (and published) by an automatic follow-up run, at most 2 rounds. Why: on run 2bb56185 73 of 97 rows needing a person had no suggested fix although the first check usually named the answer in its message.
- Authenticity, counterfeit and logo/brand-mismatch issues are still never settled by the AI: it adds a note, a person decides. Why: photos cannot prove an item genuine (2026-11-09 rule), and a counterfeit listing risks the eBay account; the 2026-11-30 session also declined to accept these by automation.
- A row the fixer changed never publishes in the same pass. Why: a new category changes the allowed aspects and the store-readiness result; the follow-up runs the whole check again.
- Every value is validated in code (allowed values, Size Type pairing, price range, units) before it is written, the same writer as a person's fix is used, and the audit keeps the before values. Why: the model's answers are evidence, not trusted input.

## 2026-11-30 — An unchanged imported value is one eBay value, commas included

- The app uses ", " as its own list separator (AI-written custom aspects, Features typed in the editor), so commas cannot simply stop meaning "several values". What marks a value as single is that it came that way from the import: `fashionAspectsFromAttributes` sends a custom aspect whole when it still equals its value in `_sourceItemSpecifics`. Why not a stored flag or a migration: the import record already exists on every imported listing (12,990+), and an edited value correctly falls back to the list rule.
- `fingerprint()` passes `legacyCommaSplit: true`. Why: the fingerprint hashes the aspects; a new shape would make every affected listing's stored Claude check unusable and charge a new call.

## 2026-11-30 — The Studio AI check compares against the current listing; the first import is history

- `listingDataForPrompt` sends the current title, brand, category and item specifics, `personCorrected` (`_studioFixedFields` + `_confirmedKeys`) and the import as `originalImportItemSpecifics`. Why: the first import is frozen in `_sourceItemSpecifics`; comparing against it re-raised issues a person had fixed, each time a fix triggered a fresh check.
- `ENRICHMENT_PROMPT_VERSION` was not bumped. Why: bumping invalidates every stored check and charges a new Claude call (~$0.02) per listing on its next run; listings whose data did not change do not need one.

## 2026-11-30 — A catalogue-started Fashion publish ignores the legacy listing record

- `VerticalsService.buildPublishProjection` preferred `listing_records` for title, description, category and condition, while `CatalogPublishResolverService` prefers the catalogue product unless the reference ID was a listing record. For Fashion, `ListingBuilderService` now passes the listing record to the projection only when `resolve` reports `fromListingRecord`. Why: the catalogue product is what the Publish Studio, the AI enrichment and the editor change; the record is an older import. Scoped to Fashion so automotive and Business & Industrial behaviour is unchanged.
- SINGLE-cardinality aspects get one value (`singleAspectValue`), because stored custom values are split at commas.

## 2026-11-30 — Studio fix state lives on the server; data-checked issues cannot be accepted

- **Fix state:** the report derives "done" from `fashion_enrichments.output.resolvedCodes` (already written by every fix and accept) instead of browser state, and marks it per issue code, not per listing. Hold is read from `catalog_products.manual_review` and can be released from the report. Rows a later Studio run re-checked leave the old report's groups.
- **Data-checked codes** (`MISSING_REQUIRED_ASPECT`, `PRICE_MISSING`, `QUANTITY_ZERO`) are computed from the listing data on every check, so `resolvedCodes` never hides them and "Mark as checked" is refused. Why: eBay rejects the listing while they hold, and one code can stand for several values (two missing item specifics), so marking the code resolved after fixing one value hid the other.
- **Apply** writes all suggested fixes of a code on the row, for the same reason.
- **Internal attributes:** keys starting with `_` are metadata, never item specifics, so `validateVerticalAttributes` keeps any JSON value for them. Why: the `_sellerpundit` import record is an object on 12,990 Fashion listings and made every one fail the listing build.

## 2026-11-30 — Publish Studio runs several stores in sequence, with policies chosen per store

- **Asked by the operator:** select all stores, all marketplaces, and the payment, return and shipping policy in Publish Studio.
- **Decision:** one Studio batch per store + marketplace target, chained with `next_batch_id` and run one after another; each target carries its own policy IDs in `policy_overrides`.
- **Why sequential, not parallel:** a listing has one `fashion_listing_pipeline` row and may be in only one active batch; parallel targets would overwrite each other's state, live snapshot and publish job. The Claude result is per canonical and reused by fingerprint, so later stores cost no new AI call.
- **Why policy IDs, not names:** the Studio lists the store's synced policies per marketplace, and the builder takes explicit IDs; names can repeat across marketplaces. "Store default" sends nothing, so per-listing store overrides keep working.

## 2026-11-29 — Fashion Publish Studio: AI-checked listings publish without a human approval

- **Decision (operator, 2026-11-29):** In the new Publish Studio, a live run started by a Fashion admin
  (`fashion.publish.ai_auto`) publishes every listing that passes the Claude check and enrichment
  gate, with **no human authenticity approval**. This supersedes, for Studio runs only, the
  2026-11-09 rule that a live batch needs a reviewer's authenticity confirmation. "Publish next N"
  and the other publish paths keep the old rule.
- **Why:** the operator wants a fast, user-friendly path from a list of SKUs to live listings, with
  people spending time only on the rows the AI flags.
- **Guard rails chosen to make that safe enough:** high overall confidence and low authenticity risk
  are required; counterfeit signs, the wrong item in photos, placeholder-only photos and content risk
  always block; team/player jerseys, artist tees and luxury brands default to medium risk (held). AI
  approvals are written as `fashion_reviews.approval_source = 'ai_auto'` with a `[ai_auto_approved]`
  note, so they stay distinguishable from human ones.
- **Model:** `claude-haiku-5-5` at effort `medium`, pinned in code. That is the operator's rule for the
  Anthropic key (2026-11-27); it was not benchmarked or put to Jev. The OpenRouter Gemini vision check
  stays on "Publish next N".
- **One enrichment per canonical:** the result is stored in `fashion_enrichments` and reused while the
  canonical's fingerprint matches its source or applied state, so a second store costs nothing.
- **Already-live listings:** left alone unless the operator ticks "Update live listing" per row
  (operator decision 2026-11-29). An update keeps a rollback copy and never silently changes the live
  price.
- **Web search:** on (operator decision 2026-11-29). A fact found only on the web is never written.

## 2026-12-14 — One vehicle set pasted onto a mixed-brand batch is held, not validated

**Decision:** A title's year/make/model is a donor hint and stays `needs_review` even when MVL confirms the vehicle (`title_parse` is a review-only source in `FitmentDiscoveryService`). In the pipeline, a batch where at least 20 products (80% of the fitted ones) share one make/model set, and the batch names at least 4 vehicle brands most of which differ from that make, has its compatibility tagged `MvlStatus: needs_review` with `HeldReason: templated_batch_compatibility`. `EbayPublishService.compatibilityFromCatalog` never publishes or re-promotes held rows.
**Why:** One upload carried a single Volkswagen Transporter set on all 143 of its rows, while the brands were Audi, Mercedes-Benz, BMW and others. MVL accepted the vehicle because it exists, so the wrong fit became `valid` and was published. The same pattern appeared in 22 pipeline batches: 1,287 products were held, and 1,246 of them have a live EBAY_MOTORS_US listing. Live listings are not changed by the hold; they keep their eBay fitment until they are revised or ended.
**Revisit when:** The held batches are re-uploaded with correct fitment, or the upload template stops pasting one vehicle. The detector is batch-level: it does not prove a single SKU's fitment is wrong, and a legitimate single-model set from several vehicle brands would also be held.

## 2026-11-28 — Whole-organisation counts are cached 60 s; the Primemotive cursor is not

Published-listings totals and summaries are full passes over `ebay_published_listings` (1.39M rows; one organisation holds about 90 % of them), and each page view or window focus repeated them. The service now caches those reads for 60 seconds, keyed by the SQL text and its bound parameters. The parameters carry the organisation and store scope, so two scopes never share an entry.

The `afterId` cursor used by the Primemotive feed is deliberately not cached. That feed derives `hasMore` from the same count, and a stale total would end a page run early. The cost is that totals can lag by up to a minute after a sync. The UI accepts that, and the sync itself runs every 15 minutes.

## 2026-11-28 — Route screens are lazy chunks; the shell and auth guard stay eager

The entry bundle carried every screen, so each visit downloaded 2.53 MB of JavaScript (648 KB gzip) before rendering. Each route screen is now a `React.lazy` chunk in `src/App.tsx`. Nested `Suspense` boundaries sit inside the Auto Parts, Fashion, Business & Industrial and Parts Search shells, so the sidebar stays on screen while a page loads. The shell, providers, `ProtectedRoute` and the landing page stay eager, so the guard and the first screen need no extra request. Route paths and permissions are unchanged.

Accepted cost: the first visit to a screen downloads its chunk (typically 5–60 KB gzip plus shared chunks). Chunks are content-hashed and cached for a year by the frontend container.

## 2026-11-27 — Inventory listing text lives on the offer; a 25019 retry must not drop price
**Decision:** To change the description of a live Inventory-API listing, write both the inventory item (`PUT /sell/inventory/v1/inventory_item/{sku}`) and the offer's `listingDescription` (`PUT /sell/inventory/v1/offer/{offerId}`). Verify on the public Browse API, not on the inventory read-back.
**Why:** A new inventory-item description was accepted (204) but the live text did not change; the offer's `listingDescription` is what eBay shows. An offer PUT on a listing in a markdown sale fails with 25019; the retry without `pricingSummary` succeeded but cleared the offer's stored price on 142 Primewardrobeusa offers (the live price was unchanged). Restore those prices after the markdown ends (list in `docs/operations/SKU_ENRICHMENT_2026-11-27.md`).
**Revisit when:** eBay changes which field drives the listing text, or the markdown on those listings ends (restore the prices then).

## 2026-11-26 — A store's vertical config is checked before an upload, not just in the picker

Store `vertical_config` decides which product verticals a store sells. Stores with no config are automotive-only (legacy). Fashion-only stores have `enabledVerticals = ["fashion"]`. The Pipeline store picker and the upload endpoint now both check the selected vertical against that config (`storeSupportsVertical` in `backend/src/verticals/vertical.config.ts`). The server check is the one that matters, because the picker can be stale. The stores endpoint also drops stores whose eBay login is not active, so after the filter the automotive list is empty until those accounts are reconnected. That is expected, not a bug. The record is in the 2026-11-26 "Pipeline shows only the eBay stores" entry in `CHANGELOG.md`.

## 2026-11-24 — The shared New-condition photos (F1 to F3) are automotive-only

F1 to F3 are auto-parts promo cards ("Quality Car Parts & Accessories"), not neutral condition photos. They were added for the auto-parts stores, and the publish code appended them to every `NEW` listing because, at the time, only auto parts were published. When fashion publishing started and the 2026-11-24 WebP repair made the upload work, they appeared on fashion listings on Primewardrobeusa and The Fashion Story, where they are wrong and misleading. The rule is now: append them only to automotive New listings (vertical from the request, catalog product or listing record, defaulting to automotive for legacy publishes), never on a fashion-only store, and strip any copy, including eBay-hosted ones, from every other gallery before publish. The gate lives in `shouldAppendNewConditionImages` in `backend/src/channels/ebay/ebay-publish.service.ts`; the backfill script follows the same rule. Business & Industrial is excluded for the same reason. The 17 affected live listings were cleaned up by hand on 2026-11-24 (see `CHANGELOG.md`).

## 2026-11-24 — Fashion publishes use the Inventory API; a Trading publish leaves the draft offer behind

A Trading publish (`AddFixedPriceItem`) creates a listing without an offer. If the SKU already has an unpublished draft offer, the draft keeps its old category and stays behind as a second record. The Inventory path updates that same offer and publishes it, so one offer carries the category and the listing. Fashion publishes therefore use the Inventory API (`shouldUseTradingApi(req, existingChannel)` in `backend/src/channels/ebay/ebay-publish.service.ts`). A fashion listing that exists only on Trading keeps the Trading path, so no second listing is created. Non-fashion listings always use the Trading API. *(Corrected 2026-11-24: this entry first said that `EBAY_LISTING_API_MODE` and a FEBEST rule decide for non-fashion listings. That switch had been retired on 2026-10-06, see the 2026-11-11 workspace reconciliation record; it was brought back by mistake from a stale working copy and is removed again.)* Deployed on 2026-11-23 as a one-file patch on the running image; this commit is its source.

## 2026-11-24 — Fashion retry runs in groups of at most five, each checked on eBay before the next

The failed rows of batch `999ba901` were retried through new `--ids` batches, not `--resume-batch`. Both are flags of the operations publish runner, which is not in the repository. `--resume-batch` selects only the unfinished rows of a batch and does not check holds. The failed rows were already finished, and after the pause the batch had no unfinished rows, so it would have retried nothing; if paused rows are reopened later, it would publish them without a hold check. `--ids` creates a new batch with exactly the listed rows and refuses any row that is on hold. Each group was launched detached in the backend container and checked on eBay (offer, listing, location, policies, quantity, size, photos, and the Browse buyer view). The next group started only after every row of the previous group had passed that check.

Two rules applied to rows that still looked wrong. A size label was changed only to a value the category's Taxonomy accepts for Size Type Regular: to the regional label in the title where the title had one, and otherwise to an EU label with the operator's approval. A row whose offer category contradicts its title (`AV21-5538`: the offer was in Shorts, 11555, but the title is a skirt) was held out of the retry until the operator approved moving it to Skirts (63864). The row-level record is the 2026-11-24 "Fashion retry" entry in `CHANGELOG.md`.

## 2026-11-22 — Typed catalog search keeps its exact results; only the speed changes

The typed catalog search took about 12 s (search page) and 17 s (facets) on Fashion. The cheaper fixes changed what users see:
- ranking on title or SKU only would reorder every typed search;
- dropping `vertical_attributes` from the document would drop matches.

Instead, the document and its trigram count are stored by a trigger and indexed (migration `1792000000002`). Two pieces of arithmetic keep results byte-identical:
- the fuzzy match only checks rows whose trigram count can still reach 0.15;
- the relevance page only scores rows whose score upper bound can still reach the page.

Both bounds come from pg_trgm's formula c / (|q| + |doc| − c). Adversarial review checked them by exhaustive float4 enumeration. They were also compared against the old SQL on a production copy (760 page checks, 0 differences).

Accepted costs:
- About 0.6 ms of trigger work per insert or document-changing update (unchanged documents skip it).
- About 50 MB of GIN index per 22k Fashion rows.
- One- or two-character queries still scan, about 1.5 s.

Operational rules: never disable `catalog_products` triggers; revert with `migration:revert -t none`.

## 2026-11-22 — Production is rebuilt from `main`; overlay-only hotfixes are ported first

Production had become a stack of overlay images (each release `FROM` the previous live image
plus a few compiled files), several built from uncommitted code. A compiled-file comparison of
the live backend with a build of `main` 550ababd found 623 identical files, 8 that differ only in
compile noise, 68 where `main` is the newer version of the same code, and 2 behaviours that
existed only in production: the USD→GBP price conversion for UK listings (`EBAY_FX_USD_GBP`,
hotfix `fx-rate-20261117`, never committed) and the per-run AI usage fields on Business &
Industrial image-intake jobs (dropped from `main` by the 2026-11-11 workspace reconcile
`cffc56d2`). Both were ported into `main`; the live frontend had no UI text or route that `main`
lacks. From this release on, production images are built from a `main` commit: the whole
compiled backend `dist/` and the whole frontend `dist/` are replaced, not single files. Why: an
overlay that copies a few files from a newer tree silently keeps or drops other behaviour, and
drift made every later release harder to reason about.

Consequence to know: deploying `main` brings `main`'s newer catalog publication rules to
production. A catalog product now also counts as published when it has an eBay item ID, an
active `ebay_published_listings` row, or an eBay-linked `listing_records` row (automotive
example on 2026-11-22: 831 published instead of 622). The rule needs the partial index
`idx_epl_catalog_product_id`, without which its per-row check ran for over two minutes.

## 2026-11-20 — Cross-store sale sync works on listings, not on warehouse stock

- **Why:** A part sold on one eBay store stayed live on the others. The StockModule's channel push could only fix that for SKUs that have a warehouse stock item, linked warehouses and push enabled per store: 1,860 SKUs against ~1.36 M mirrored listings, push off, and every recent order line `unmatched`.
- **Decision:** On each new eBay order, end or lower every other live listing of the same SKU directly, from the listing mirror. No stock items are needed. Stores whose stock the StockModule pushes are skipped, so the two never fight over one listing.
- **Decision:** Act on live eBay quantities, not the mirror. The mirror is days old for many stores, so each listing is read with `GetItem` (or the offer) first, and the new quantity is `live available − sold`. One-off parts (quantity 1) end; stocked parts drop by the sold quantity. Trading revise takes the listing total (sold + available), so the result is read back and corrected if eBay applied it as the available quantity.
- **Decision:** Match across all workspaces. The same auto parts sit in Super Admin stores and in the B&I "prime motive" store, and the fashion stores share SKUs too. All workspaces on this deployment belong to one business.
- **Decision:** SKU equality is necessary but not sufficient. Production reuses labels for different items (`Custom-Listing-ABD`, `GLB-001`, some fashion SKUs). The title must also describe the same item, using signals that survive translation: part numbers, car makes, brand/model words and clothing sizes. When unsure, it leaves the listing alone (it records the reason, e.g. `different_part_number`) rather than end the wrong item. A few translated clothing titles with only the brand in common are skipped for this reason.
- **Decision:** One row per (order line, listing) in `ebay_cross_store_sale_syncs` makes retries safe. Only failed pairs are retried. Pairs skipped because the account was disconnected are retried on a manual re-run, so they can be finished after reconnecting.
- **Decision:** The feature flag `ebay_cross_store_sale_sync` is an off switch, seeded enabled. The user asked for this behaviour on every connected store.
- **Decision:** A listing eBay no longer knows ("deleted or you are not the seller") is skipped as `listing_not_found`, not failed. The production dry run hit 20 such stale mirror rows in one week; as failures they would make the order job retry 4 times and then send a "gave up" notification for listings that are already gone. The mirror row is left as it is, because "not the seller" can also mean the row is filed under the wrong store.
- **Rollout (2026-11-20):** deployed with the flag off, then a read-only dry run over the last 7 days (76 orders, 434 pairs: 39 to end, 10 to lower, 171 already at 0, 118 already ended, 55 on disconnected accounts, 17 refused by the title check, 20 stale). The flag is turned on only with the operator's go-ahead, and past sales are applied (`POST /api/inventory-sync/ebay/sales/run` with `since`) only on a separate go-ahead, because that ends live listings. Both were approved and done on 2026-11-20 (40 ended, 9 lowered, 0 failed). Queue a backfill at least 60 s after switching the flag on: the flag cache otherwise makes the worker complete the jobs as no-ops, and their job ids then block re-queueing.

- **Update 2026-11-24 — the mirror is not enough to find targets.** Production refreshes the mirror only weekly (`PUBLISHED_LISTINGS_SYNC_CRON=0 3 * * 0`), so listings made since the last Sunday were missing and stayed live after a sale (`AV17-4437`: The Fashion Story 206652901264). **Decision:** at sale time, each active connected store is asked on eBay for its live listings of the SKU (`GetSellerList` + `SKUArray`). This was chosen over refreshing the mirror more often for two reasons. It does not depend on the refresh schedule, which someone deliberately set to weekly, and on accounts with no watermark (the delta path) a refresh enumerates every listing, up to 250k on BLACKLINEAUTOPARTS. `GetItem` by `SKU` does not work for these listings ("no active item matching the specified SKU"); `GetSellerList` with `SKUArray` found the listing on both stores tested. Off switch: `CROSS_STORE_SALE_SYNC_LIVE_LOOKUP=0`.

- **Update 2026-11-24 — the 2026-11-21 sale-notification path does not work.** eBay sent 0 notifications for all 12 accounts in 60 hours. Platform Notifications go only to the app whose `AppId` is on the listing (AddItem/RelistItem/ReviseItem), and most listings were created by other tools. The poll is the only working path. **Decision pending (operator):** build the Commerce Notification API `ORDER_CONFIRMATION` webhook (each account reconnects once for the `commerce.notification.subscription` scope; keep the poll as a safety net), or shorten the poll to 1 minute.

## 2026-11-21 — Cross-store sale sync is driven by eBay sale notifications

- **Why:** the user wants a sold part off the other stores the moment it sells. Through the 5-minute poll it took up to ~5 minutes.
- **Decision:** subscribe every active native eBay account to the sale notifications built on 2026-11-18, instead of polling faster (a 1-minute poll is 12 accounts × `getOrders` every minute and is still slower).
- **Decision:** treat `GetNotificationPreferences` error 12209 as "nothing set yet". It is eBay's normal answer for a new app or seller, and the subscribe pre-check (which protects another deployment's delivery URL) could not run past it.
- **Decision:** a notification queues two import passes (end of window + 3 s, and 30 s later). eBay may notify before `getOrders` shows the order; the second pass bounds that case at about a minute instead of the next poll.
- **Not done:** the cross-store sync still waits for the order import; it does not act on the notification payload (item id, quantity) directly. That would save ~10 s more but needs a second, order-less sync path.

## 2026-11-18 — eBay sale notifications trigger the existing import instead of becoming orders

- **Why:** Sales only reached Omni through the order poll (every 5 minutes). eBay can push a SOAP notification per sale once a seller is subscribed through Trading `SetNotificationPreferences`.
- **Decision:** A notification is only a signal. The endpoint verifies the signature, finds the account by the seller's eBay username (`RecipientUserID`, falling back to `Item.Seller.UserID`; case-insensitive, against `ebay_username` then `ebay_user_id`) and queues the same Fulfillment API import the poll runs. Order data is never built from the SOAP payload, so there is one import path, one watermark and one idempotency check (`channel`, `external_order_id`).
- **Decision:** Jobs go on the existing `ebay-order-sync` queue with job id `ebay-notify-orders-<accountId>-<10s window>` and run when the window closes plus 3 seconds. A multi-item checkout sends several notifications; this makes it one `getOrders` pass, and the short wait gives eBay time to show the order to `getOrders`. A notification that arrives after a job started falls in the next window, so it is not lost.
- **Decision:** Reject signatures whose `Timestamp` is more than 10 minutes from now (eBay's guidance), in either direction for clock skew, and compare in constant time. With `EBAY_DEV_ID` unset the endpoint answers 503 rather than accept unverified posts.
- **Decision:** eBay keeps one `ApplicationURL` per eBay app for all its sellers. Subscribing reads it first and refuses (409) to move a URL that points elsewhere unless the admin sends `replaceApplicationUrl: true`, so another deployment on the same eBay keys is not silently cut off. Unsubscribe disables only that seller's events.
- **Decision:** Subscribing first calls Trading `GetUser` with the seller's token and stores the login in `ebay_username`. On production, 12 of 14 active accounts were connected while the eBay identity lookup failed and hold only `unknown_<timestamp>` in `ebay_user_id` with no username, so their notifications would otherwise be dropped as "unknown seller". Only accounts we subscribe send notifications, so recording the login at subscribe time covers exactly the accounts that need it. If eBay returns no login and none is stored, subscribing stops before touching eBay settings.
- **Decision:** SellerPundit-connected accounts are refused: their token belongs to SellerPundit's eBay app, so the call would move SellerPundit's delivery URL and their notifications would be signed with keys we do not have.
- **Decision:** The webhook skips throttling. eBay sends bursts from a few IPs, and the per-IP limit (10/s) would drop sales notifications; the signature check is cheap.
- **Not done (at the time):** no live account was subscribed — that changes the seller's eBay settings and is the operator's call. The poll stays at 5 minutes until accounts are subscribed and pushes are seen arriving. *Update 2026-11-21: all 12 active native accounts subscribed at the user's request (see the 2026-11-21 entry).*
- **Revisit when:** all native production accounts are subscribed and pushes are confirmed; then `ORDER_IMPORT_CRON` can slow down.

## 2026-11-18 — eBay order lines keep lineItemId and gain the item number; the import watermark only passes saved orders

- **Why:** Order lines stored eBay's `lineItemId` in `external_item_id`, so a sale could not be joined to the listing we published (`ebay_published_listings.ebay_item_id`) and matched our stock by SKU alone. Separately, `stores.last_sync_at` was set to "now" after every run, so an order that failed to import was never fetched again.
- **Decision:** Add `order_items.external_listing_id` for the eBay item number instead of repurposing `external_item_id` — `OrderFulfillmentService` sends `external_item_id` back to eBay as `lineItemId` when uploading tracking.
- **Decision:** `last_sync_at` is now the import watermark: the run's start time on a clean run, else the earliest failed order's creation time, but never more than 7 days back so one broken order cannot pin the window. Each run re-reads 10 minutes before it, which is safe because import is idempotent on `(channel, external_order_id)`.
- **Decision:** Active connected eBay accounts are polled even if their Omni store row is paused/suspended: pausing a store in Omni does not stop sales on eBay. Archived stores stay excluded.
- **Decision:** Shorten the poll to 5 minutes (`ORDER_IMPORT_CRON`) rather than build eBay Platform Notifications now — push needs a live per-account subscription and a signed SOAP endpoint.
- **Revisit when:** eBay sale notifications are subscribed; then the poll can go back to a slower safety-net schedule.

## 2026-11-18 — "Sign in with eBay" re-authorizes a seller the workspace already has

- **Why:** The 2026-11-12 fix only reused the store when the OAuth flow carried `reconnectAccountId` (the Fashion Reconnect button). The Auto Parts stores page had no Reconnect button, so operators fixed `reconnect_required` and disconnected sellers with Sign in with eBay, which always created a new connection, store and account. Because eBay's Identity API had been called on the wrong host, every one of those was saved as `unknown_<ms>`, so the duplicate-seller guard (a store with the same `ebay_user_id`) never matched. Production ended up with duplicate stores for Superior Auto Parts, K. Salvage Auto Parts, Business & Industrial and Primemotive.
- **Decision:** Every OAuth callback first looks for the seller in the workspace (same environment, native OAuth): by Identity user ID or username, then by the token seeing a cached business-policy ID of an account that only has a placeholder ID. A match is re-authorized in place; nothing new is created. The previous behaviour for a matched seller ID was a 409 "cannot be reused across verticals"; re-authorizing in place keeps the same one-seller-one-store rule without blocking the reconnect, and the store keeps its existing vertical.
- **Decision:** Never save a new store with a placeholder seller ID. If the Identity API returns nothing and no account matches, the callback refuses the connection and asks the user to try again.
- **Decision:** When a seller already has duplicates, re-authorize the active one (then the most recently refreshed, then the oldest) and log the others. Merging duplicates is a data clean-up, not part of the callback.
- **Revisit when:** the duplicate stores are merged, or a seller legitimately needs two Omni stores (e.g. one per vertical) — the callback would then need an explicit target.

## 2026-11-13 — The catalog Publish dialog offers PartsBazar360 sellers next to eBay stores

- **Why:** The catalog row's Publish button opened an eBay-only dialog ("Publish to eBay Stores"), so operators publishing a Blackline part to partsbazar360.com saw only eBay stores and an "eBay Category" warning, with no way to pick a PartsBazar360 seller there. Production had three linked sellers (Salvage, AKAA, Blackline) the dialog never showed.
- **Decision:** `PublishModal.tsx` lists active linked PartsBazar360 sellers (from `GET /channels/partsbazar360/status`) as their own section. PartsBazar360 is queued from the dialog through `POST /channels/bulk-publish` with the seller's `storeId`; eBay stores still go to `PublishProgressPanel`. PartsBazar360 runs first because it only enqueues; a queue failure stops the eBay hand-off so the error stays visible.
- **Decision:** The eBay-category warning is eBay-only. PartsBazar360 is blocked in the dialog only for what its mapper rejects (title, price > 0, an image).
- **Revisit when:** PartsBazar360 needs per-seller overrides (price/title) in the dialog — `bulk-publish` sends none today.

## 2026-11-13 — Catalog "Newest" means date added; Fashion shows "Date updated"

- **Why:** `applySort` in `catalog-workspace.service.ts` had no `newest` branch, so the default catalog order, the "Newest" Sort option and "Date added" all fell through to `updatedAt DESC`. After the 2026-11-13 Fashion export merge touched ~5,400 rows, "Newest" showed old items that had just been updated, and there was no way to see when a row last changed.
- **Decision:** `newest` orders by `createdAt DESC`; `updated` keeps `updatedAt DESC`. This changes the default order of every vertical's catalog, which now matches its "Newest" label.
- **Decision:** Only the Fashion catalog gets a "Date updated" column (`showUpdatedColumn` in `CatalogResultsTable.tsx`); other verticals were not asked for it. The API already returned `updatedAt`, so no backend change was needed for the column.
- **Note:** neither `created_at` nor `updated_at` is indexed on `catalog_products`; the new sort costs the same as the old one.

## 2026-11-12 — eBay reconnect updates the existing connection; seller identity is proven, not assumed

- **Why:** Reconnecting Artistic Haul would have created a second "Artistic Haul" store, orphaning the old account's 43,388 listing mirrors, warehouse link and policies. Every native connection also had an `unknown_<ms>` seller ID because the Identity API was called on the wrong host, so nothing could tell whether the eBay login was the right seller.
- **Decision:** Reconnect re-authorizes the same `connected_ebay_accounts` row (and its store/connection) in place. "Connect a seller" still creates a new store.
- **Decision:** The callback refuses to attach tokens unless the login is provably the same seller: equal real seller IDs, or (placeholder ID) at least one cached business-policy ID visible to the new token. With neither available it fails closed; the operator can connect a new store instead. Policy IDs are seller-unique, which is why they are an acceptable proof.
- **Revisit when:** all connections carry real seller IDs, at which point the policy fallback can go.

## 2026-11-11 — Fashion re-imports enrich, never erase; publish-ready data stays human-approved

- **Why:** Two thin re-imports of the Fashion Story winter export (`e9c9a227`, `ab949120`) mapped only 9 columns. Every row matched an existing product by SKU, and the update wrote `null`/`[]`/`{categoryFamily}` over images, brand, category, condition, description and the source-export attributes saved a day earlier.
- **Decision:** For the Fashion vertical, import updates drop empty values and merge `vertical_attributes` over the existing object (`importUpdateWithoutBlankOverwrites`, `csv-import.processor.ts`). Clearing a field is an editor action. Other verticals keep their old behaviour until someone decides it for them.
- **Decision:** A re-import that must refresh Fashion photos uses the Artistic Server export columns (`Channel Id`, `Marketplace Id`, `Item Specifics`, `Measurements` + source ID/account). Only `_sourceFormat = 'artisticserver-fashion-export'` products get their images re-copied on *update*; generic rows are mirrored only on insert.
- **Decision:** Apparel pre-owned grades (2990 Excellent / 3010 Fair) have no support in `mapCondition`/`pickSupportedConditionId`, and a bare `2990` would fall through to `condition ?? 'NEW'`. Imports map every pre-owned grade to `3000` ("Pre-owned - Good" in apparel), which never overstates condition. Adding 2990/3010 is open.
- **Decision:** Imports never set authenticity approval (`fashion_reviews.authenticity_confirmed`); data preparation stops at "draft with no other blockers".
- **Exception, operator-directed:** For the 557 Fashion Story items the operator explicitly instructed Claude to sign off authenticity itself without human review. Claude reviewed every item's photos, approved 537 and held 20 (one confirmed counterfeit). Each approval is marked in `fashion_reviews.notes` as a remote AI photo review without physical inspection, so it can be told apart from a human review. See `docs/operations/FASHIONSTORY_WINTER_PHOTO_REVIEW_2026-11-11.md`. This does not change the default.

## 2026-11-11 — Fashion re-imports enrich, never erase; publish-ready data stays human-approved

- **Why:** Two thin re-imports of the Fashion Story winter export (`e9c9a227`, `ab949120`) mapped only 9 columns. Every row matched an existing product by SKU, and the update wrote `null`/`[]`/`{categoryFamily}` over images, brand, category, condition, description and the source-export attributes saved a day earlier.
- **Decision:** For the Fashion vertical, import updates drop empty values and merge `vertical_attributes` over the existing object (`importUpdateWithoutBlankOverwrites`, `csv-import.processor.ts`). Clearing a field is an editor action. Other verticals keep their old behaviour until someone decides it for them.
- **Decision:** A re-import that must refresh Fashion photos uses the Artistic Server export columns (`Channel Id`, `Marketplace Id`, `Item Specifics`, `Measurements` + source ID/account). Only `_sourceFormat = 'artisticserver-fashion-export'` products get their images re-copied on *update*; generic rows are mirrored only on insert.
- **Decision:** Apparel pre-owned grades (2990 Excellent / 3010 Fair) have no support in `mapCondition`/`pickSupportedConditionId`, and a bare `2990` would fall through to `condition ?? 'NEW'`. Imports map every pre-owned grade to `3000` ("Pre-owned - Good" in apparel), which never overstates condition. Adding 2990/3010 is open.
- **Decision:** Imports never set authenticity approval (`fashion_reviews.authenticity_confirmed`); data preparation stops at "draft with no other blockers".
- **Exception, operator-directed:** For the 557 Fashion Story items the operator explicitly instructed Claude to sign off authenticity itself without human review. Claude reviewed every item's photos, approved 537 and held 20 (one confirmed counterfeit). Each approval is marked in `fashion_reviews.notes` as a remote AI photo review without physical inspection, so it can be told apart from a human review. See `docs/operations/FASHIONSTORY_WINTER_PHOTO_REVIEW_2026-11-11.md`. This does not change the default.

## 2026-11-09 — READY means publish-ready: the listing builder's checks run in dry runs too

- **Decision:** a listing reaches READY only when it passes the photo and text checks and the listing builder's publish checks (condition, measurement units, store policies). The builder runs read-only, so dry runs never write to eBay.
- **Why:** the first 200-listing dry run reported 153 READY. A live attempt on 8 of them failed in the builder. All 153 lacked a condition and 152 needed a measurement-unit check. The dry run never ran those checks, so READY overstated what could publish.
- **Rejected:** treating the builder's errors as a live-only problem. Dry runs then keep reporting listings that can't publish.

## 2026-11-09 — Batch publish keeps the human authenticity gate; a reviewer confirms once per batch

- **Decision (user, 2026-11-09):** a live "Publish next N" batch must be started by a user with `fashion.review` + `fashion.authenticity.review` who ticks one confirmation. Listings in that batch that pass compliance (PASS/AUTO_FIXED) are approved in `fashion_reviews` under that reviewer's ID. NEEDS_REVIEW items need individual approval; BLOCKED items cannot be approved.
- **Rejected:** treating a compliance PASS as approval with no human (removes the documented gate in `SECURITY.md`); per-listing approval for every item (defeats the single-click batch).
- **Fix policy:** auto-fixes only make a listing more accurate: removing filler words, removing extra brand names when the real brand is in the title, filling an obvious Brand specific, and dropping watermarked or off-product photos. Phrases like "inspired by" or "dupe" are never auto-removed, because removing them would disguise a possible dupe; they go to review. Replica wording, a logo mismatch and below-floor prices on protected brands block publishing.
- **Images:** the eBay master is a JPEG for the widest compatibility; eBay also accepts WEBP, PNG and others. Masters are uploaded to EPS from S3 bytes, so the bucket stays private. Production has no CloudFront.
- **Vision model:** reuses the Jev-chosen Fashion models (2026-10-07) as defaults; `FASHION_COMPLIANCE_MODEL` overrides. Not yet benchmarked for counterfeit signals.

## 2026-11-07 — Auto Parts catalog filters by vertical on the server, not in the page

- **Why:** The Auto Parts catalog reads `/listings/search` and `/listings/summary`, which were not filtered by vertical. Fashion and Business & Industrial listing records appeared under Auto Parts, and in its totals. The earlier vertical scope existed only in uncommitted work.
- **Decision:** Listing search, facets and summary take an optional `vertical`, applied through `listingVerticalFilter()`. `automotive` also matches NULL-vertical legacy rows, the same rule as the automotive scope. Only the Auto Parts catalog sends it. Pages that omit it see unchanged results, so Business & Industrial, pipeline and stock keep working.
- **Revisit when:** Each vertical gets its own listing endpoint. Then the parameter can be removed.

## 2026-11-07 — Placeholder UPCs are not identifiers; UPC matching is global

- **Why:** Fashion import `8ea9d3f4` (eBay active-listings export, 5,465 rows) failed on its first batch with `idx_catalog_upc`. The export puts `Does not apply` in `P:UPC`, and production `catalog_products` already held a legacy row with `upc = 'Does not apply'` (no org or vertical). The unique index is global, not scoped by organization/vertical, but the batch duplicate check only scoped SKU/MPN/title and had no UPC layer.
- **Decision:** `normalizeCatalogUpc()` (`backend/src/catalog-import/utils/catalog-identifiers.ts`) maps blank and placeholder values (`does not apply`, `n/a`, `na`, `none`, `null`, `-`) to null. Duplicate keys and `catalog_products.upc` use the normalized value. `ListingRecord.pUpc` keeps the raw value because eBay expects `Does not apply` there.
- **Decision:** UPC is checked first in `checkDuplicateBatch`, without org/vertical scope. An in-scope match updates the owning product. An out-of-scope match is skipped as `duplicate_skipped` (`upc_outside_scope`), because neither insert nor update can write a UPC the index already holds.
- **Not done:** The legacy production row `catalog_products` with `upc = 'Does not apply'` (sku `BLA-00021`) was left unchanged. Nulling it is a data change and needs approval.
## 2026-10-27 — Parts Search: a picked part opens its option list; details are a modal, not a route
**Decision:** Choosing a part in the typeahead runs the options search for that part's number (`?q=<MPN>&focus=<id>`) and highlights the part, rather than navigating to `/parts-search/parts/:id`. Clicking an option opens `PartDetailDialog` (component state, not a URL) over the list; the part page remains for deep links and ctrl/cmd-click.
**Why:** Staff sell whatever is available, not one listing. A single part page hid the exact duplicates, superseded and equivalent parts, and the stock of each. Keeping the modal out of the URL means opening and closing it never refetches the options (the query key is built from the search params without `focus`), so the list, its scroll position and expanded groups survive.
**Revisit when:** staff need to share a link to "this list with this part open"; then add a `part` param that is excluded from the query key.

## 2026-10-27 — Part image downloads go through the API, addressed by part + index
**Decision:** Portal image downloads are served by Omni Core (`/api/parts-search/parts/:id/images/:index/download`, `…/images/zip`) rather than by linking the browser to image URLs. The request names only a part and an index; the server takes the URL from part data and picks the best copy:
- **Our S3 bucket:** the original object, read with `StorageService`.
- **eBay:** the 1600 px rendition, or the stored size on 404.
- **Other hosts:** the stored URL, with the remote-fetch controls described in RBAC_AND_SECURITY.

**Why:** Our bucket is private, browsers ignore `download` on cross-origin links, and accepting arbitrary URLs would turn the endpoint into an open proxy into the server's network. `StorageService` was not modified because production's compiled copy may differ from `main` (layered images).

**Revisit when:** images move to a public CDN, or bulk exports beyond 30 images per part are needed.

## 2026-10-27 — "Every sellable option": our stock is its own entry; demand = nothing sellable
**Decision:**
1. **Omni Core stock** (automotive `inventory_items` with a catalogue product) is matched to results by normalized MPN/OEM number. It is shown as its own "In our warehouse" group, plus a badge on PartsBazar360 rows with the same number. It never changes a PartsBazar360 row's availability or visibility.
2. **Visibility:** Omni Core always asks PartsBazar360 for unavailable parts and hides them itself after the merge.
3. **Demand:** a search is logged as demand when it has no results, or no in-stock option from either source.
4. **Fallback:** without the internal key, `/parts-search/results` falls back to the buyer view rather than failing.

**Why:**
- *Separate entry:* a first version attached our single GM hinge to all 20 exact listings, making 16 ended listings from other sellers look sellable.
- *Demand definition:* "no stock" (not just "no results") is what loses a sale.
- *Fallback:* the Omni Core release can precede key setup.

**Revisit when:** Omni Core stock gains part-number links to PartsBazar360 parts (then attach precisely instead of by number), or procurement needs notifications instead of the demand page.

## 2026-10-26 — Parts Search portal: own route, Auto Parts permission, server-side proxy, separate read key
**Decision:** (1) The portal lives inside Omni Core at `/parts-search`, a sibling of the
workspaces with its own shell, instead of a separate app with SSO — same origin means the
existing `localStorage` JWT already is the single sign-on. (2) It is gated on
`dashboard.view`, not a new permission. (3) The browser never calls PartsBazar360; the
`parts-search` backend module proxies it, validates params against PartsBazar360's bounds,
caches in Redis and rate-limits per user. (4) Internal data (every offer, seller, source,
stock) comes from a new key-guarded PartsBazar360 endpoint
(`/api/integrations/realtrack/search`) with its own secret
(`PARTSBAZAR360_SEARCH_API_KEY` ↔ `REALTRACK_SEARCH_API_KEY`), not the publish key.
(5) If the internal endpoint answers 401/403/404/503 the portal falls back to public
search and says so (`meta.internalUnavailableReason`); timeouts and 5xx are a 503.
**Why:** (2) `RbacService.syncFromRegistry` never updates roles with `isCustomized = true`,
so a new permission would silently lock edited roles out while they keep Auto Parts.
(4) The read key exposes data the public search hides; keeping it separate lets it be
rotated or revoked without touching publishing. (5) The Omni Core change can ship before
the PartsBazar360 deploy without a blank portal, while a real outage still reads as one.
**Revisit when:** the portal needs to differ from Auto Parts access (then add
`parts_search.access` plus a migration granting it to every role that holds
`dashboard.view`), supplier identity must be hidden from `viewer`-type roles, or Omni
Core's own catalogue/stock is merged into the results (org scoping via
`AutomotiveAccessScopeService` then applies).

## 2026-10-07 — Fashion vision model chosen by Jev from a labelled benchmark; aspects use eBay names only

**Model.** Fashion identification now defaults to `google/gemini-3.1-flash-lite`, with
`google/gemma-4-31b-it` as an automatic fallback (`FASHION_AI_MODEL` /
`FASHION_AI_FALLBACK_MODEL`, `none` disables the fallback). Previously Fashion fell
through to the shared vision route (`OPENAI_VISION_MODEL`).

- Benchmark: 5 real garments with known ground truth (Hugo Boss knit polo L; Hugo Boss
  merino polo L; Patagonia women's 100% merino cardigan L; Lacoste sweater size "4" with
  no composition label; L.L.Bean women's 100% wool cardigan with a rotated "LG" label).
  20 OpenRouter vision models, the production prompt, 2048px WebP like the upload
  pipeline, up to 3 runs each, scored on brand/size/department/colour/type/material plus
  "did not invent" checks (composition, care, country).
- Decision made by **Jev** (`~typesafe/jev-latest` via OpenRouter `/alpha/decisions`, the
  same contract as `scripts/image-source-ebay.mjs`) from the aggregated evidence:
  primary gemini-3.1-flash-lite at probability 0.96 (no misses in 5 runs, 100% strict
  JSON, ~$1.2-1.7 per 1,000 items, 4-10 s). Fallback gemma-4-31b-it was a low-confidence
  pick (0.29): it omits fields (department once) rather than misreading labels.
- Rejected: gemini-2.5-flash (read Patagonia "L" as "S" on prompt v2, ~44 s p50 on v1);
  gpt-4.1-mini (read "LG" as "O LONG"); gpt-6-luna (read "LG" as "L/G" in 2 of 3 runs);
  gpt-6-luna-pro (read "100% WOOL" as "100% Acrylic" in 2 of 3 runs on prompt v2);
  qwen3-vl-32b and qwen3.7-flash (invented composition); gpt-5-nano and
  `typesafe/jev-router` (reasoning exhausted the 2,500-token budget, truncated JSON);
  claude-haiku-4.5 (never strict JSON, 5x cost).
- Re-run the benchmark before changing the default; models that rank higher on general
  leaderboards misread labels here.

**Pipeline gaps fixed in the same change.**
- A non-JSON or token-truncated reply used to be reported as `status: suggested` with
  every field empty. Replies are now parsed leniently (`sanitizeJson`); empty or
  `finish_reason=length` replies count as failures and trigger the fallback.
- `reviewPhotoSet` comes only from `multipleDifferentItems`. The primary model set it on
  5 of 15 single-garment sets, which showed the "more than one garment" alert.
- AI titles are capped at 80 characters on a word boundary at analysis time (models
  returned up to 106). Before, eBay publish silently cut the approved title.
- `fashionAspectsFromAttributes` publishes eBay item-specific names only. It previously
  also sent every unmapped attribute under its raw key (`itemType`, `chestMeasurement`,
  `categoryFamily`, `stains`, `conditionDetails`...), duplicating Type and pushing
  measurements and defect notes into specifics, where values over 65 characters fail the
  publish. Defects stay in the description.
- Autofill: new "Listing details" fields (country of manufacture, features, season,
  occasion, theme, vintage, garment care) and prompt rules for `sizeType`, department
  values and condition. Average autofilled fields per item rose from 16.6 to 21.0 on the
  benchmark set with no invented materials or care.

## 2026-10-07 — eBay publish safety gates relaxed earlier and found by stale tests

Realigning `ebay-publish.service.spec.ts` turned up two deliberate relaxations
that were in the code but not in the docs:

- **Motors fitment gate (`a7b1b9f0`, 2026-07-12).** A fitment-capable Motors category
  with no structured compatibility rows now publishes with description-only
  fitment and a warning ("Run optimization to add structured compatibility").
  Before this, publish was blocked. Any stale structured rows are still cleared
  through `EbayCompatibilityReconciliationService.syncInventory`.
- **Named policy profiles (`e7de0fed`, 2026-08-08).** If a requested
  shipping, payment or return profile name doesn't exist on the target store,
  publish uses that marketplace's default policy (with a warning). This lets
  cross-store publishes to another account, such as `EBAY_DE`, use that account's
  own policies. Publish is still blocked when no default policy is set.

Unchanged and still fail-closed: SKU ownership, where the conflict-safe alternate
must also pass `assertRemoteSkuOwnership`; compatibility readback; UAE-only
merchant locations; and the 25713 recovery. Since 2026-09-30, 25713 is recovered
only on the mapped-channel revise path, after eBay confirms the listing ended.
**Revisit when:** listing quality or shipping-cost complaints point at
description-only fitment or default-policy fallbacks. Both are product decisions,
not bugs.

## 2026-10-07 — Fashion vision model chosen by Jev from a labelled benchmark; aspects use eBay names only

**Model.** Fashion identification now defaults to `google/gemini-3.1-flash-lite`, with
`google/gemma-4-31b-it` as an automatic fallback (`FASHION_AI_MODEL` /
`FASHION_AI_FALLBACK_MODEL`, `none` disables the fallback). Previously Fashion fell
through to the shared `OPENAI_VISION_MODEL` (`google/gemini-2.5-flash`).

- Benchmark: 5 real garments with known ground truth (Hugo Boss knit polo L; Hugo Boss
  merino polo L; Patagonia women's 100% merino cardigan L; Lacoste sweater size "4" with
  no composition label; L.L.Bean women's 100% wool cardigan with a rotated "LG" label).
  20 OpenRouter vision models, production prompt, 2048px WebP like the upload pipeline,
  up to 3 runs each, scored on brand/size/department/colour/type/material plus
  "did not invent" checks (composition, care, country).
- Decision made by **Jev** (`~typesafe/jev-latest` via OpenRouter `/alpha/decisions`, the
  same contract as `scripts/image-source-ebay.mjs`) from the aggregated evidence:
  primary gemini-3.1-flash-lite at probability 0.96 (no misses in 5 runs, 100% strict
  JSON, ~$1.2-1.7 per 1,000 items, 4-10 s). Fallback gemma-4-31b-it was a low-confidence
  pick (0.29): it omits fields (department once) rather than misreading labels.
- Rejected: gemini-2.5-flash (read Patagonia "L" as "S" on prompt v2, ~44 s p50 on v1);
  gpt-4.1-mini (read "LG" as "O LONG"); gpt-6-luna (read "LG" as "L/G" in 2 of 3 runs);
  gpt-6-luna-pro (read "100% WOOL" as "100% Acrylic" in 2 of 3 runs on prompt v2);
  qwen3-vl-32b and qwen3.7-flash (invented composition); gpt-5-nano and
  `typesafe/jev-router` (reasoning exhausted the 2,500-token budget, truncated JSON);
  claude-haiku-4.5 (never strict JSON, 5x cost).
- Re-run the benchmark before changing the default; models that rank higher on general
  leaderboards misread labels here.

**Pipeline gaps fixed in the same change.**
- A non-JSON or token-truncated reply used to be reported as `status: suggested` with
  every field empty. Replies are now parsed leniently (`sanitizeJson`); empty or
  `finish_reason=length` replies count as failures and trigger the fallback.
- `reviewPhotoSet` comes only from `multipleDifferentItems`. The primary model set it on
  5 of 15 single-garment sets, which showed the "more than one garment" alert.
- AI titles are capped at 80 characters on a word boundary at analysis time (models
  returned up to 106). Before, eBay publish silently cut the approved title.
- `fashionAspectsFromAttributes` publishes eBay item-specific names only. It previously
  also sent every unmapped attribute under its raw key (`itemType`, `stains`,
  `conditionDetails`...), duplicating Type and pushing defect notes into specifics, where
  values over 65 characters fail the publish. Defects stay in the description.
- Autofill: new "Listing details" fields (country of manufacture, features, season,
  occasion, theme, vintage, garment care) and prompt rules for `sizeType`, department
  values and condition. Average autofilled fields per item rose from 16.6 to 21.0 on the
  benchmark set with no invented materials or care.

## 2026-10-05 — Warehouse stock: one ledger, absolute channel pushes, shadow mode, sell-before-you-own
**Decision:**
1. A new `stock` module and `/api/stock` prefix were added, rather than extending `inventory/`.
2. `stock_movements` (append-only) is the source of truth, and `stock_levels` is a projection that `StockLedgerService` alone writes, using READ COMMITTED plus ordered `FOR UPDATE`.
3. Channels are always sent the absolute computed quantity. Pushes are gated by a global flag and a per-store switch, both off by default.
4. SKUs have a `sourcing_mode`. Order shortfalls become procurement requests instead of failing. Goods received against a PO are reserved for the waiting order.
5. Vertical modules talk to stock only through events.
6. Users with no warehouse assignments see every warehouse.

**Why:**
1. `inventory/` is the 2,900-line Auto Parts enrichment workbench; mixing stock into it would collide with the naming and the permissions.
2. Its old ledger was never written by imports or orders. SERIALIZABLE retries badly under bulk receiving, and ordered row locks were proven correct by a last-unit race test.
3. Deltas drift when eBay has already decremented a sale we have not imported yet. Live quantities must not change until shadow numbers have been reviewed.
4. Many Auto Parts listings (FEBEST/NAPA catalog parts) are sold before they are bought. "Not on hand" is a normal state, not an error.
5. This avoids circular Nest module imports and keeps intake working when stock is not set up.
6. This avoids repeating the 2026-09-15 B&I `AND 1 = 0` empty-scope failure.

## 2026-09-29 — Publish to PartsBazar360 is a push channel with no adapter, and the receiver reuses the pull pipeline
**Decision:** (1) `partsbazar360` is a channel that *pushes* to PartsBazar360's authenticated
`/integrations/realtrack/listings` endpoint, authenticated by a server-side shared secret
(`PARTSBAZAR360_API_KEY`), not per-user OAuth tokens. (2) It is not registered as a
`ChannelAdapter`; `ChannelsService` routes it to `PartsBazar360Service` at the few places that
would need an adapter (test, end, inventory sync). (3) Channel demo mode does not apply to it.
(4) Bulk inventory sync is a no-op for this channel. (5) Only MVL-validated fitment is sent.
(6) `publish-multi`/`bulk-publish` accept an optional `storeId`, and the publish job now honors it.
**Why:** (1) There is one trust relationship (RealTrack → its own marketplace), and a per-user
token would just be a copy of a secret we already hold. (2) `syncConnectionInventory` sends a
placeholder quantity of 1 for every instance and `ChannelsService.publishListing` short-circuits
to a *simulated* publish while `CHANNEL_DEMO_MODE` is on (its default) — either would silently
corrupt or fake a real storefront. (4) Same reason. (5) Matches what eBay publish already refuses
to send; the receiver has its own lower-confidence title inference when we send `null`.
(6) Several PartsBazar sellers can be linked, and "latest connection wins" would publish to the
wrong one; the eBay branch of the job previously ignored any store choice, so the id is now
passed through for both.
Also: photos are resolved to RealTrack's public serve URL after an S3 existence check (exact key, else
`.webp`), and `temp/` keys are skipped — found when the first real listing had 12 photos that no longer
existed, and the rest stored `.jpg` names for objects that are `.webp`.
Later the same day: external photos are mirrored to S3 as WebP rather than hot-linked (NAPA Canada returned
403 to servers and hot-linked third-party URLs can vanish), and a listing with no obtainable photo is
taken off the storefront rather than shown imageless.
**Revisit when:** PartsBazar360 needs per-listing stock/price push on edit (currently re-publish),
or a second push destination appears — at that point extract a shared "push channel" base rather
than copying `PartsBazar360Service`.

## 2026-09-28 — Fashion quick capture: measurements stay out of item specifics; photo roles keyed by URL; warehouse is a label
**Decision:** (1) Garment measurements are published in the description and a generated
size-chart image, never as eBay item specifics; `categoryFamily` and chart metadata were also
removed from specifics. (2) `_photoRoles` stores `role:url` entries instead of a list parallel
to `imageUrls`. (3) Intake warehouses are recorded on the item only and do not change the eBay
merchant location at publish. (4) Background identification re-merges onto the latest saved
draft and treats the `Pending identification — <SKU>` placeholder as unconfirmed.
**Why:** (1) Every non-`_` attribute used to become a custom specific (`chestMeasurement: 38`),
which is noise to buyers and wastes the specifics limit. (2) The shared catalog quick view
reorders `imageUrls` without knowing about slots; a positional list would silently mislabel
photos. (3) Publish location logic in `integrations/ebay` is a risky area with live-API
consequences and a separate UAE location policy. (4) Operators may open and save a captured
draft before the job finishes; saving must not lock in the placeholder or lose AI suggestions.
**Revisit when:** A warehouse→merchant-location mapping is requested, or eBay adds structured
measurement aspects for apparel categories.

## 2026-09-24 — CSV-pipeline enrichment (fitment/images/price) requires a separate DB-persist step; price had never been wired up
**Decision:** Confirmed and documented that `pricing-retry-local.sh` and the CSV `--apply`
scripts (`napa-official-apply.mjs`, `seo-content-apply.mjs`, etc.) only ever update files under
`output/ebay-pipeline/` on the server — never the database. Getting the live app
(`catalog_products`, `listing_records`) to reflect a change requires running the matching
`persist-*-sql.mjs` script afterward. Added `scripts/persist-napa-official-sql.mjs` (fitment +
images sourced from NAPA's own site — `persist-fitment-sql.mjs` only accepts eBay-compatibility
provenance) and `scripts/persist-napa-pricing-sql.mjs` (price — no script wrote this before).
**Why:** A user report ("changes not visible on the live catalog page") traced back to this gap:
190 image/fitment rows and 7 NAPA-priced rows had been pushed to the server's CSV files and
looked complete in every pipeline report, but none of it — and, it turned out, no row's price at
all, from any source — had ever reached the database. `catalog_products.price` and
`listing_records.startPrice`/`startPriceNum` were unset for the whole catalog.
**Revisit when:** If a new enrichment field is added to the CSV pipeline (beyond fitment, title/
description, image, price), check whether it also needs a `persist-*-sql.mjs` counterpart before
assuming a CSV `--apply` run makes it live. Consider whether `pricing-retry-local.sh` should call
the relevant persist script automatically as its last step, now that this has bitten once.

## 2026-09-23 — NAPA-site CAD prices are converted with a cited live FX rate, never applied raw or silently dropped
**Decision:** `scripts/napa-price-apply.mjs` converts napacanada.com's displayed retail price
(CAD) to USD using a live rate fetched at apply time (never hard-coded), and records the exact
rate, source, and fetch time in `Pricing Notes` for every row. The result is written with
`Pricing Method: napa_official_site_cad_fx_converted`, `Pricing Confidence: low`, and
`Pricing Status: pricing_estimated_msrp` (reusing the existing status for a manufacturer-site
estimate rather than a direct market comparable) — additive only, never overwriting a row that
already has any pricing status besides `pricing_pending`.
**Why:** `price-web-research.test.mjs` already has a deliberate rule that a CAD price is not a
valid USD price (retail pricing doesn't track 1:1 with FX conversion), so writing the raw CAD
number into the USD-only `Recommended Price`/`List Price` columns would silently misprice
listings by ~30%. But NAPA's own product pages are the only source found (after Luna web search
and eBay Browse both failed, see `docs/operations/CATALOG_PIPELINE.md`) that carries a genuine
retail price for any of the 639 un-priced Napa rows — refusing to use it at all would throw away
real, if imperfect, evidence. A cited, live conversion with reduced confidence is the middle
ground: usable, but never mistaken for a native USD comparable.
**Revisit when:** If a Canadian-dollar eBay store or listing surface is ever added to this
pipeline, these rows' `Pricing Method` should be checked — they may need re-deriving without the
FX step. If `napa_pricing_evidence.json`'s schema changes, `pricingColumns()` in
`price-enrich-catalog.mjs` (reused directly by the applier, not reimplemented) is the single
place that shape is defined.

Format:
```
## YYYY-MM-DD — Short title
**Decision:** what was decided/done.
**Why:** the constraint or incident that drove it.
**Revisit when:** condition under which this should be reconsidered (optional).
```

---

## 2026-09-21 — Evidence must come from listings whose own specifics name our brand and part number
**Decision:** A comparable counts for pricing only if its title names the brand; a listing counts as
fitment evidence only if its item specifics (getItem) name our Brand AND Manufacturer Part Number.
**Why:** Part numbers collide across brands. Measured: 457 of 490 listing rejections were another brand's
product; 85 of 132 priced Napa rows had no NAPA-named comparable; with the guard, fitment accuracy against
validated data rose from 67% to 88.6% and two clearly cross-brand results (NAPA-CU2101, NAPA-37322) were
refused. The price of the guard is coverage: overall yield fell from 47 of 114 rows to 3 (Napa: 0 of 107).
**Revisit when:** a supplier catalog/ePID-level product match replaces title heuristics.

## 2026-09-21 — Use eBay's check_compatibility, not Trading GetItem, for fitment evidence
**Decision:** Fitment is verified through the Browse API `check_compatibility` with the application token.
**Why:** Trading `GetItem` (the full compatibility table) rejects application tokens and would require a
seller's stored OAuth token — a credential to extract, decrypt and move. `check_compatibility` answers the
question we actually need (does this listing fit this vehicle?) with no seller credential.
**Revisit when:** a seller-token workflow already exists for other reasons.

## 2026-09-21 — A part number is necessary but not sufficient evidence of the right product
**Decision:** A Browse comparable counts only if its title also names the brand or enough of the
part type (OE/interchange matches: the part type). Stored results are re-derived offline with
`--refilter`; nothing is re-queried.
**Why:** Substring matching on numeric part numbers priced NAPA parts from LEGO tiles, torque rods and
diecast cars, and 8 of the original 44 "postable" prices were wrong. It was found only because the
newly priced rows were read before being pushed; the earlier 223 had been reported without that check.
**Revisit when:** eBay catalog/ePID matching or Marketplace Insights is available — a structured
product match would replace title heuristics.

## 2026-09-21 — Run pipeline stages off the production host; only copy results onto it
**Decision:** Batch stages (pricing retry, exports) run on another machine against a synced copy
and upload results with `scp` + `docker cp`. The server-side watcher that ran Node inside the
backend container was stopped and deprecated.
**Why:** The host has 3.8 GB and no swap and was already OOM-killing processes on 2026-09-20; two
more kills on 2026-09-21 hit the backend container while ad-hoc `docker exec` jobs (100-250 MB
each) were running. A watcher that would have fired unattended at ~13:30 UTC was a latent
production outage.
**Revisit when:** the host has swap or more RAM and container memory limits, so batch jobs cannot
starve the backend.

## 2026-09-21 — Do not spend credits on web-search fitment/pricing for Napa house-brand parts
**Decision:** Stopped the paid web-research passes after measuring them. Pricing: 0 verified
prices in 143 rows ($3.73). Fitment pilot: 3/10 rows found page-verified applications, all
Mevotech; 0/6 Napa. Captured eBay listing text yielded candidates for 2 of 41 priced rows.
**Why:** The rows nearest to postable are almost all Napa, and NAPA's US pages carry neither
price nor reachable fitment while retailers block scripts. At ~$0.024-0.04/row it would have
spent the shared production credit balance for roughly nothing. Verification (never trusting a
model-quoted number) is what exposed this; without it the same spend would have produced
plausible-looking but unverified data.
**Revisit when:** a supplier ACES/PIES fitment feed or NAPA catalog export is available, or the
Trading-API item-compatibility route (see CATALOG_PIPELINE, "Fitment for the remaining rows") is
built.

## 2026-09-21 — SEO titles: position only when consistent; chassis codes only when real
**Decision:** The title shows a position only if every validated application agrees on it,
and appends only genuine chassis codes (2-4 capitals, or a code with a digit).
**Why:** The previous builder used the first fitment record's position, so SKF BR930071
(Rear on Honda/Acura, Front on Chrysler/Dodge) was titled "Rear". A wrong position in a title is
a fitment claim.

## 2026-09-21 — Web-search pricing treats the model as a page finder and re-verifies every source
**Decision:** `scripts/price-web-research.mjs` asks GPT-5.6 Luna (web search on) to find
priced pages, then re-fetches each cited page and only counts a source whose page shows
the brand + MPN (or UPC) and the price; when the quoted price is absent but the page's
JSON-LD declares one unambiguous USD price, the page's price is used. Statistics and
statuses are computed in code. Unverifiable sources (bot-protected retailers) go to
`manual_pricing_review` with a price hint and are never postable. Rows whose only exact
page is remanufactured become condition conflicts instead of New prices.
**Why:** The provider returns no citations for this model, and the model's quoted prices
were measurably unreliable (SKF GRW25: $97.43 in one run, $94.88 in the next; the page
says $97.43). "Never invent a price without evidence" therefore rules out trusting the
quoted number. Bot protection (403 / Cloudflare challenge) blocks a large share of
retailer pages; bypassing that was rejected, so coverage is bounded by what a script can
legitimately read and the rest is routed to a human with the URLs to click.
**Revisit when:** Marketplace Insights access is granted, or a licensed parts-pricing
feed replaces page scraping — either supplies structured data and makes most of this
verification unnecessary.

## 2026-09-20 — Pipeline pricing uses ACTIVE eBay comparables, and says so
**Decision:** `scripts/price-enrich-catalog.mjs` prices listings from eBay Browse
*active* fixed-price new listings (shipping-inclusive, outlier-trimmed median less
3%), records the method on every row, and never emits
`pricing_verified_exact_match`. Rows without a defensible price stay in the audit
export as `pricing_pending`/`manual_pricing_review` and are blocked from
`partsbazar360-postable-listings.csv`.
**Why:** The pricing methodology asks for sold/completed comparables first, but the
eBay OAuth grant is `buy.browse` only (`ebay-auth.service.ts`); sold comparables
need the Marketplace Insights API, which eBay grants by application and this
account does not hold. Scraping completed-listing pages was rejected — it breaks
eBay's terms with the same credentials the pipeline publishes through. Labelling
active-listing medians as sold-verified would have been the quiet failure mode, so
the status vocabulary makes the gap explicit instead.
**Revisit when:** Marketplace Insights access is granted — then sold comparables
replace the active ones in `buildAttempts`/`browseSearch` and
`pricing_verified_exact_match` becomes emittable without reworking the stage.

## 2026-08-17 — Make eBay publish retries duplicate-aware and source-fallback-safe
**Decision:** Treat an explicit existing-eBay-listing response as a skipped duplicate
when the matching published channel is already recorded, and fall back from a removed
historical source listing to the canonical catalog product when building a job.
**Why:** Durable publish jobs can outlive source-row cleanup, and retrying a listing
that eBay already accepted can create misleading failures or duplicate work.
**Revisit when:** The publish job model gains a first-class idempotency key shared with eBay.

## 2026-08-10 — Published-listings prune uses index-only scan + per-txn timeout (not a global timeout bump)
**Decision:** The `markUnseenActiveAsEnded` prune step runs in its own
transaction with `SET LOCAL statement_timeout = 300s` + `SET LOCAL work_mem = 64MB`,
selects only index-covered columns (`ebay_item_id`) from the new partial index
`idx_epl_active_acct_mp_item (ebay_account_id, marketplace_id, ebay_item_id)
WHERE listing_status = 'active'`, and batch-UPDATEs unseen rows by `ebay_item_id`
via the `uq_epl_account_item` unique index. The global pool `statement_timeout`
stays at 30s (`app.module.ts` `extra.statement_timeout`).
**Why:** On large bloated mirrors (Blackline: 150k active rows across a 1.5GB /
78k-block heap with only the single-column `idx_epl_account`), the old prune
`find()` degenerated into a lossy bitmap heap scan reading 88k blocks (~690MB,
~58s) — exceeding the 30s timeout and aborting the whole sync *after* the 124k-row
upsert loop had finished (every Blackline sync since 2026-08-07 failed at the very
end). Bumping the global timeout was rejected (it would hide slow API queries);
the partial index + index-only scan + transaction-scoped timeout fixes the prune
without weakening the global guard. Production also got a one-off
`VACUUM (ANALYZE, PARALLEL 0)` (reclaimed 86,917 dead tuples; `PARALLEL 0` because
the postgres container has only 64MB shm).
**Revisit when:** If the mirror grows past ~500k active rows and the index-only
scan fallback (visibility-map-stale → ~24s heap fetches) approaches the 300s txn
timeout, either schedule a periodic `VACUUM` of `ebay_published_listings` or
consider `pg_repack` to compact the heap (VACUUM FULL needs an exclusive lock).

## 2026-08-04 — `EbayMvlService` injection made optional in `EbayPublishService`
**Decision:** `backend/src/channels/ebay/ebay-publish.service.ts` injects
`EbayMvlService` as an optional dependency instead of a hard constructor dependency.
**Why:** The two modules (`channels`/eBay and `fitment`/MVL) had a circular
dependency; making the injection optional was the fix (commit `39683f3`).
**Revisit when:** If the `channels` ↔ `fitment` module boundary is ever restructured,
re-check whether this workaround is still needed or can be replaced with a proper
module restructure (e.g. extracting a shared interface).

## 2026-07-23 — Non-Trading writers must never touch `lastSuccessfulSyncAt`
**Decision:** Only the Trading-API sync path may update the published-listings
`lastSuccessfulSyncAt` watermark. Other writers (e.g. policy sync) are hard-gated
from touching it, and self-heal logic checks for watermark drift.
**Why:** Policy sync was stamping `lastSuccessfulSyncAt` ahead of every listing.
Since the reader API filters on that watermark, PartsBazar360's reader endpoints
returned `total: 0` even though the Blackline/SalvageA mirrors held 83,986 / 24,899
real rows — the data was fine, the watermark was lying. See
[docs/context/CURRENT_STATE.md](context/CURRENT_STATE.md) for the full incident
writeup.
**Revisit when:** If another writer needs to legitimately bump this watermark, give
it its own field rather than reusing the Trading-sync one.

---

*(These two entries were backfilled from recent commit history and
`docs/context/CURRENT_STATE.md` when this log was created on 2026-08-06. Keep adding
to it going forward — don't let it go stale.)*

## 2026-12-21 — Seller Hub item country comes from the Action header; location is the city only

- The Seller Hub Motors template's `Action` header sets the item country, not the Location column. `Country=US` listed Dubai items as "Dubai, United States". The US template now uses `Country=AE` and writes the city only (`Dubai`) in Location. Alternatives rejected: putting `AE` into the Location column (eBay reads it as the city).
- Owner decision 2026-12-21: all items are located in AE, Dubai, so the AU and DE templates use Country=AE too (the site stays Australia or Germany) and write the city only. The 2026-12-18 location fix had already revised the Omni-created listings to Country=AE on every site.

## 2026-12-22: listing text on Claude Haiku 5.5

Listing text enrichment (enrichment and listing-generation pipelines, part lookup, AU/UK/DE versions) uses Claude Haiku 5.5 at medium effort when `ANTHROPIC_API_KEY` is set; without it, OpenRouter as before. Photo reading and web-search lookups are unchanged. A Claude failure is not retried on another model. The model and effort are pinned in `anthropic.service.ts`; callers opt in with `listingText: true` on `OpenAiService.chat`.

## 2026-12-24 — A PIM product has a source price and, optionally, a selling price

The FEBEST list is in AED and is what the supplier charges. Writing our USD price over it would lose the supplier price, and anything that adds a markup to `price` would then add it twice. So `price` / `currency` stay as the source gives them and `selling_price` / `selling_currency` hold what we ask. The pricing rule is the owner's and is not in the code: selling prices are loaded as data.

## 2026-12-25: a sheet, not an upload, starts photo enrichment

Owner decision. The pipeline upload keeps its own run; the photo pass follows it and lets filled sheet cells win. Live eBay listings are not revised. See [PHOTO_LISTINGS](architecture/PHOTO_LISTINGS.md#sheets).

## 2026-12-29: publishing again updates the live listing

The owner expects a change made in Omni Core to reach eBay when it is published again. The publish dialog's skip-live choice is therefore off by default. A listing known only from the eBay mirror (no `ebay_listing_channels` record) is still skipped, because the Trading publish path would create a duplicate.

## 2026-12-30: one SKU, one record, whatever its letter case

The owner asked for no duplicate SKUs. Catalogue products and active listing records take unique indexes. PIM cannot yet: 98 pairs differ only in case and 82 of them have different titles (reused bin labels), so a trigger blocks new ones only. It skips the row instead of raising, so one variant cannot fail the daily catalogue sync. Duplicate SKUs on live eBay listings are a separate, unapproved cleanup.

## 2026-12-30: Postgres memory and planner settings on the 4 GB server

`shared_buffers` is 768 MB for a 17 GB database; the server has 2 vCPU and 3.7 GB, so a larger instance is the next step, not a larger cache. Three settings are **not** in the compose file: they were set with `ALTER SYSTEM` (stored in the data volume), so changing the command line would have forced another container recreate. A new database volume needs them again, see SETUP_AND_DEPLOYMENT.

## 2026-12-30: the sheet's Weight Major picks each row's shipping policy

Owner request. `policyNamesByKg` lists the upload store's policy for every whole kg (the family chosen for the upload first, else `BLAP shipping policy`), the pipeline script picks the row's (`scripts/lib/row-shipping-policy.mjs`). Names come from the store's synced eBay policies, so 31 kg becomes "35 KG". A weight above every band keeps its own name and publishing stops, as decided 2026-12-20. `Weight Major` is read as kg; `Weight Minor` is ignored because its unit is not known and the sheets leave it blank. A store without policies by weight keeps the upload's policy on every row.

## 2026-12-30: stickers are read while a folder is on hold

Since 2026-12-25 photos start no enrichment, and that also stopped the reading of stickers: 240 of 276 folders in one sheet had no sticker SKU although it was in the photos. Reading is now separate from enrichment, with its own table, because rows in `photo_listing_items` mean "processed" to reviews, the sheet status and the upload matching. Photos added more than six hours apart are read as separate units: 72 of those 276 folders hold several, and shown all photos at once Claude stopped at the older unit's sticker. Catalogue SKUs are no longer filled in: uploading the sheet would have overwritten the listing of another unit. See `docs/architecture/PHOTO_LISTINGS.md`.

## 2026-12-30: the pipeline sheet is filled on the server, and finished there after the upload

Owner request: the download holds everything photos, AI and eBay can tell, a person checks it, and the upload becomes a complete listing. This replaces, for sheets, the 2026-12-21 choice to run enrichment only on the PC.

- **Models** are the owner's choice: Haiku 5.5 medium for the download, Sonnet 5.6 medium for the upload (an exception to Haiku-only). No automatic fallback to another model; a refused row goes the old way.
- **Price** in the sheet is eBay's, also below the $93.99 house price, because a person sees every price before it is used. Flows without a person keep the house price as the lowest.
- **One Browse search per number** carries prices, descriptions, categories and item specifics.
- **Fitment** prefers a note over a guess: vehicles Claude is not sure of are listed as "May also fit", not written.
- **eBay quota** has its own page; the owner did not want it on Image Drive or the pipeline.

## 2026-12-30: pipeline sheets cover one or two sync dates, and no photo or row is paid for twice

Owner's rule. Reading by "photos newer than the last one read" could not do this: reading one day would have marked older unread photos as read, so read photos are kept by id. Only the current day is prepared by itself (evening runs), not the backlog. Rows a person uploaded come back as that person wrote them, because the next upload would otherwise undo their corrections. A repeated SKU is refused only for the Image Drive sheet; other upload formats keep their behaviour.

## 2027-01-02: the sheet corrects the catalogue, and a QR code does not outrank the print

Owner's rule: nothing in an Image Drive sheet comes from the catalogue; the sheet is made right and then updates it. This replaces the 2026-12-30 rule that left a SKU blank when the catalogue had another part under it. The risk, writing over another listing, is now named in Check instead.

- **QR against print:** a check of the December 2026 photos found stickers whose QR code holds another SKU than their print (BU1-17968 / BU1-17967, BU1-18157 / BU1-18150, BU1-17877 / BU1-178077), and print that Claude misread. Neither can win by itself, so a difference costs one more look at a close-up. The print wins when two looks agree on it, because people find the part by it, but not when only look-alike digits differ: BU1-18614 was read as 10614 twice. On 232 stickers checked this way the close-up agreed with the code on 223; five had a faulty code.
- **What counts as read** is decided per day of a folder, as the sheets are, not by the newest listing.
- **Overwritten photo files:** the original files of 2,314 photos hold a later upload's picture. They were left as they are; the WebP copies are right for 2,288 of them, and every reader should use those.
