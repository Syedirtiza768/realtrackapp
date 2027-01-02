# Changelog

## 2027-01-02: Rate limit per signed-in user

- **Fix:** signed-in requests were limited per IP address, not per user, so a busy run got 429s and everyone on that network shared them.
- Signed-in reads now allow 30/s, 600/min, 10,000/hour per endpoint (was 10, 100, 1,000). Writes and anonymous requests keep the old numbers.
- Backend only. **Deployed** 2027-01-02 13:52 UTC (PR #255): image `ratelimit-20270102`; roll back with `/home/ubuntu/realtrackapp-ratelimit-20270102/rollback.sh backend`.

## 2027-01-02: Review list photos and edit boxes

- Photos in the Review view load through the app (the files are private, so direct links were refused with 403).
- Editable values now have a visible box, and the list says "Click any box to edit it".
- Frontend only. **Deployed** 2027-01-02 03:11 UTC (PR #254): image `reviewphotos-20270102`; roll back with `/home/ubuntu/realtrackapp-reviewphotos-20270102/rollback.sh`.

## 2027-01-02: Catalogue review list

- **New:** Catalog has a **Review** view: every part matching the filters in one scrolling list (up to 10,000, one row per SKU), edited in place. It opens by default for a studio-day link.
- Inline editing of title, price, quantity, condition, brand, part number, OEM number, part type, eBay category and location; Enter, Tab and Esc; a pasted spreadsheet column fills down; undo.
- Reviewed and Needs follow-up marks; problem flags; bulk changes with a preview; a side panel with previous and next.
- Edits change Omni only; nothing is sent to eBay.
- **Fixed:** a date link such as `last_35` was read as the last 90 days. Any number of days now works.
- **Changed:** `PATCH /listings/:id/product` allows 600 requests a minute, as `GET /listings/:id` does.
- **Migration:** `1797000000000-ListingReviews` (new table `listing_reviews`).
- **Deployed** 2027-01-02 02:34 UTC, backend then frontend (PR #253): images `reviewdesk-20270102` = `studioday-20270102` plus the changed files. Release folder `/home/ubuntu/realtrackapp-reviewdesk-20270102/`; roll back with `rollback.sh frontend`, then `rollback.sh backend` (the new table can stay).

## 2027-01-02: Catalogue filter by studio day; correct Image Drive counts

- **New:** the Catalogue has a **Studio Day** filter (today, yesterday, last 7/30/90 days or a date range). It is the day Image Drive shows, taken from the Google Drive day folder, and it follows the SKU read from the sticker, not the part number. `GET /listings/search`, its facets and the CSV export take `studioFrom` and `studioTo`.
- **Fixed:** "Not in catalogue" counted folders whose name has the letter O or I where the part number has 0 or 1, or whose part number was corrected. For December 2026: 455 before, 3 now.
- **Fixed:** "Waiting for a sheet" counted folders whose units are all in the catalogue already, because no sheet was uploaded for them. For December 2026: 1,808 before, 9 now.
- **Deployed** 2027-01-02 00:48 UTC, backend then frontend (PR #251): images `studioday-20270102`; no migration. An older backend refuses the new parameters, so roll the frontend back first (`rollback.sh frontend`, then `backend`).

## 2027-01-02: Image Drive sheets: no skipped photos, SKUs checked against the QR code

- **Deployed** 2027-01-02 00:29 UTC, backend only (PR #249): image `realtrackapp-backend:sheetaccuracy-20270102`; no migration. Roll back with `rollback.sh` in the release folder on the server.
- **Fixed:** once one unit of a folder was a listing, the older photos of its other units counted as read. Their rows stayed blank ("no sticker found"); 132 rows in December 2026.
- **Fixed:** of more than 40 waiting photos only the newest 40 were read, and the others were marked as read too. They now follow in the next pass.
- **Fixed:** photos of different days that were copied in one go were read as one unit.
- **Fixed:** the reader opened the stored file of a photo, which is not always the photo people see. Until 2026-12-20 an upload whose file name was in use replaced the older file (2,314 photos), but not its WebP copy, which the public link shows. 88 folder days in December were described from another unit's photos. The reader now uses the WebP copy (`StorageService.getShownImage`).
- **New:** the SKU read from a sticker is checked against its QR code. When they differ, the sticker is read again from a close-up. Some stickers have one SKU in print and another in the code; Check then asks for a new sticker.
- **Changed (owner):** the sheet no longer takes prices, titles or categories from the catalogue, and no longer blanks a sticker SKU that the catalogue has for another part. Without an eBay price the row has the house price of $93.99.
- **Fixed:** 2,204 drafts had never been searched on eBay, and Check still said "No eBay price for this number". A draft is now kept only when it was searched; until then Check says "Not looked up on eBay yet".
- **Fixed:** a failed eBay search counted as "no listings". It is now tried again, and the folder waits when the day's searches are used up.
- **Fixed:** Vehicle Make is one of the makes in Fits Vehicles. "Mini Cooper" from an old upload came back on every sheet.
- **New:** rows of one part number in one condition have one price, the one most sellers stand behind, and fill each other's blank vehicles, brand, weight and category (`alikePerNumber`). A high price only one seller asks is named in Check.
- **Fixed:** the part name follows the part number: when two or more listings of the number agree, their name wins over what the photos look like. On the December sheets 400 numbers had conflicting names.
- **Fixed:** "4L0 857 818" is written 4L0857818, and a folder named after our sticker ("OOBU1-18639") is no part number.
- **Dependency:** `zxing-wasm` in the backend (the photo worker already uses it).

## 2027-01-02: the Drive sync follows renamed folders (not deployed)

- **New:** when a part folder is renamed in Google Drive, the photos already copied move to the new number in Image Drive. Catalogue records and listings are not changed; the Image Drive page lists the records still under an old number.
- **Fixed:** an upload could replace the stored file of a photo that had been moved to another folder (moved photos keep their storage keys). Such an upload now gets its own key.
- **Database:** migration `1796900000000` adds `image_drive_sync_renames` and an index on `image_drive_assets.s3_key`.

## 2027-01-01: Image Drive table names the parent folder (live 19:52 UTC)

- **Changed:** in the day summary, photos outside a shift folder show the Drive folder above their day folder (`ADIL`, `ODI`, `ZISHAN`) instead of "No shift folder". Photos uploaded by hand show "Uploaded by hand".

## 2027-01-01: Listing detail reads no longer hit 429 in the catalogue (live 05:41 UTC)

- **Fixed:** opening many listings in a row (the catalogue product page) returned HTTP 429 from `GET /api/listings/:id` after about 100 a minute or 1,000 an hour per user. The default limits are per route and per user, so that route alone ran out. 65 responses on 31 December 2026, 17:29-18:32 UTC.
- **Changed:** `ListingsController.findOne` is limited to 50 a second, 600 a minute and 10,000 an hour. Every throttler is named on the route, because an unnamed one falls back to the default.
- **Not changed:** the default limits for every other route, and the limits on the login and the bulk endpoints.

## 2027-01-01: Image Drive counts days by the Google Drive day folder (live 04:57 UTC)

- **Changed:** a photo counts on the day of its Google Drive day folder (`28 DEC 2026`), also when it was uploaded after midnight or days later. The date filter, the summary, "sort by date" and the pipeline sheet all use it. Photos in no day folder keep their upload date.
- **Changed:** the evening photo reading also covers the three days before, for photos that come into older day folders.
- **Database:** migration `1796800000000` adds `image_drive_assets.google_day`. The sync's first full list after the release (daily, or **Sync now**) fills it.

## 2027-01-01: pipeline photos are also found by the sticker SKU (live 03:16 UTC)

- **Fixed:** a pipeline row got no photos when its Image Drive folder had a misspelled name (`LO329002` for `L0329002`, a lost leading zero, a mould number). Rows that no folder name matches are now found by the SKU on the sticker in the photos. The part number must agree too; photos of another part are not used.
- **New:** stickers are often read after the pipeline ran. Once one is read, pipeline listings of that SKU that still have no photo get it, and the "no matching photos" message on the pipeline page drops that part. Listings on eBay and rows of an Image Drive sheet are left alone. The job's downloadable file is not rewritten.

## 2027-01-01: the photo reader no longer repeats a folder without end (live 03:07 UTC)

- **Fixed:** a folder that was waiting to be read, and was processed from an uploaded sheet first, was claimed by the photo reader again and again, and held up the folders after it. The same happened when its waiting photos were moved to another folder. It now leaves the queue after one pass; photos asked for while the folder is being read stay queued.
- **Fixed:** such a pass could replace the folder's prepared sheet rows with an empty list. They are kept now.
- **Fixed:** a folder without new photos is no longer marked as waiting for an eBay lookup when the day's searches are used up.

## 2027-01-01: Image Drive uses the Google Drive upload date (live 02:32 UTC)

- **Changed:** a photo on Image Drive is dated by when it was uploaded to Google Drive, not by when the sync copied it. The date filter, the summary, "sort by date" and the pipeline sheet all use it. Photos that are not from Google Drive keep the day they were uploaded to Image Drive.
- **Fixed:** 21 December 2026 showed 18,491 photos, most of them taken in the days and months before, because the first sync copied them all that day.
- **Database:** migration `1796700000000` adds `image_drive_assets.google_uploaded_at`. The sync's first full list after the release (daily, or **Sync now**) fills it for photos already copied.

## 2027-01-01: SKUs missing from the pipeline sheet although the sticker is in the photos (live)

- **Fixed:** a SKU was left out when the label printer's white line made an 8 look like a B. Only digits follow the hyphen, so it is read as 8.
- **Fixed:** a unit whose sticker was not clear disappeared from the sheet when its folder also held another unit with a SKU; the row was blank, without title, price or photos.
- **Changed:** a blurred sticker gets its SKU when only one possible number is left: the catalogue has it for the same part, or it fills a gap in the SKUs of the same days. Check says so. Otherwise Check names the possible SKUs.
- 30 December 2026: 11 of the 12 rows without a SKU are read now; the twelfth has no sticker photo. 40 folders that were right before gave the same SKUs.

## 2026-12-31: new column order for the pipeline sheet, complete listings in Salvage OS (live 2026-12-30 21:03 UTC)

- **Changed:** the Image Drive pipeline sheet has its columns in the owner's order: SKU, Part Number, Price, Quantity, Vehicle Make, Brand, Title, Weight Major, Description, Part Name, Position, Image URLs, Check and the rest. The headings are the same, and sheets in the older order still upload.
- **Changed:** the pipeline's sample sheet has the same order and all the columns a person can fill in.
- **Fixed:** listings of a pipeline run reach Salvage OS with all their item specifics, not only the eight with a column of their own, and only once the whole run is over.

## 2026-12-31: Image Drive dates include folders from before the sync (live 2026-12-30 20:46 UTC)

- **Fixed:** picking a date before 21 December 2026 on Image Drive showed no folders. The date is now the day a photo was added to Image Drive, not the time of its Google Drive sync record, so older folders and photos uploaded by hand are found. The folder list, the counts and the pipeline sheet use the same date.
- **Fixed:** 21 December counted 36,905 photos that were in Image Drive long before.

## 2026-12-30: an edited Image Drive sheet uploads as it was saved (live 20:24 UTC)

- **Fixed:** a sheet saved as CSV lost the leading zeros of part numbers, turned some numbers into dates and broke accents. CSV cells are now read as text.
- **Fixed:** the pipeline read its own CSV output as numbers, so a part number such as `0014051121` was saved as `14051121` in every pipeline upload.
- **Fixed:** prices typed as `$95`, `1,250.00` or `95,50` became 0 or a wrong amount in the pipeline.
- **Fixed:** of a folder with several items, each listing got the photos of all of them, and photos a person had removed came back. The photos in the sheet now count.
- **Fixed:** the sheet's photo links were ignored when the folder name has a space.
- **Fixed:** an item whose missing SKU a person had typed appeared again in the next sheet as a blank row.
- **Fixed:** a folder could not be saved when the description of an eBay listing was cut in the middle of a decorative letter.
- **Changed:** the upload names the rows that are not filled in, and refuses the sheet while a filter hides rows, which would be left out.

## Unreleased: pictures without a small version open faster

- **Fixed:** the first time a picture without a small version was opened, the app made and stored the full WebP and four sizes before showing anything (about 3.3 seconds for the pictures of one listing). It now makes only the size needed, shows it, and does the rest in the background.
- **Fixed:** when more than four such pictures were opened together, the others got "not found", which the web server remembered for a minute. They now wait their turn.

## 2026-12-30: faster Listings search and filters (live 15:16 UTC)

- **Fixed:** the Listings filter panel sent 16 queries that each read the whole table. One query now returns the same lists and counts. Simultaneous requests used up the database's shared memory on 2026-12-30 and one failed; that load is gone.
- **Fixed:** text search unpacked the stored search data of every listing. It now goes through the existing search index, with the same rows and order.
- **Changed:** the 30-second filter cache is shared by users with the same access, and paging or sorting no longer recomputes it. Values with equal counts are listed alphabetically.

## 2026-12-30: Image Drive search error (live 15:16 UTC)

- **Fixed:** `GET /api/image-drive/search` answered HTTP 500 for every search. It sorted by the database column name (`created_at`), which TypeORM rejects when a query has a join and paging; it now sorts by the property name (`createdAt`).

## 2026-12-30: Image Drive opens without freezing (live 16:43 UTC)

- **Fixed:** the Image Drive page drew every folder at once (7,613 on production, 30,436 thumbnails, each fetched through the backend). It now draws 60 at a time, adds more while scrolling, and loads a thumbnail only when it is near the screen. The sorted list is kept between redraws.
- **Changed:** `GET /api/image-drive/stats` reads the assets table once instead of twice.

## 2026-12-30: faster Fashion catalogue, Fashion insights and hourly overview (live 14:54 UTC)

- **Fixed:** the Fashion catalogue read a large JSON value for every row on each load (15-27 s from disk). Migration `1796500000000-PageLoadIndexes` adds partial indexes for it and for the intake batch list, and the catalogue now excludes its few hidden rows instead of checking every row.
- **Fixed:** the hourly all-verticals snapshot made about 530,000 single-page reads (about 3 minutes with the disk at its limit) after `random_page_cost` was lowered on 2026-12-30; the same migration adds a covering index.
- **Changed:** Fashion sales insights keeps its figures for a short time: up to 1 minute as is, then up to 10 minutes while new ones are computed. A sync or import from the page clears them.

## 2026-12-30: hourly listing overview in 2 seconds (live 16:54 UTC)

- **Fixed:** the hourly all-verticals listing snapshot kept the database busy for about 55 seconds. It worked out the eBay site of each of 730,000 listings with a text pattern, repeated for every country rule. It now groups listings by the start of their address first and does that work on about 50 groups; the figures are the same.

## 2026-12-30: the pipeline sheet arrives filled, and uploads become finished listings (live 19:06 UTC)

- **Added:** "Download pipeline sheet" first reads the photos (Claude Haiku 5.5) and looks each number up on eBay, then downloads with SKU, part number, price, title, vehicles, weight, category, description and more filled in. A **Check** column says what to look at.
- **Added:** uploaded rows are finished at the end of the pipeline run (Claude Sonnet 5.6): title, all item specifics, cross-fit checked against eBay's vehicle list, and the HTML description. Cells a person changed are kept.
- **Added:** all stored item specifics are sent when a listing is published on an English-language site.
- **Added:** the photos of each day are read and looked up in the evening (21:15 to 00:15 Pakistan time), so its sheet downloads without waiting.
- **Changed:** a pipeline sheet covers one or two sync dates and only the photos of those dates; dates also count together with a search.
- **Added:** photos, eBay results and finished listings are kept by SKU, so exporting or uploading the same item again costs nothing. **Exported Before** shows the dates.
- **Added:** each SKU is in the sheet once, and an upload of the sheet with a repeated SKU is refused.
- **Added:** page **eBay quota** (Tools) with the calls left today; `GET /api/ebay/quota`.
- **Changed:** the price in the sheet comes from eBay, also when it is below the house price.
- **Database:** migration `1796600100000-PhotoFolderDrafts`.

## 2026-12-30: stickers are read from the photos (live 19:06 UTC)

- **Fixed:** folders on hold were never read, so the pipeline sheet had no SKU for them. The PC worker now reads their stickers within minutes; listings still wait for an uploaded sheet. Migration `1796600000000-PhotoFolderStickers`.
- **Fixed:** the sheet filled in a catalogue SKU with the same part number, mostly of another unit. It now fills only SKUs read from a sticker and names the others in **Filled From**.
- **Changed:** QR codes that do not scan are tried again blurred and shrunk before Claude is asked.

## 2026-12-30: shipping policy from the sheet's weight (live 19:06 UTC)

- **Fixed:** the spreadsheet pipeline ignored `Weight Major` and gave every row the shipping policy chosen for the upload (3 KG on all of the last 12 uploads). Each row now gets the store's policy for its weight in kg, rounded up; rows without a weight keep the upload's policy.
- **Changed:** the photo step takes the sheet's weight instead of its own estimate.

## 2026-12-30: database performance (applied to production)

- **Changed:** production Postgres `shared_buffers` 256 MB to 768 MB, `effective_cache_size` 1 GB to 2 GB, `pg_stat_statements` preloaded.
- **Added:** migration `1796400000000-HostedImageNewConditionIndex`; the New-condition photo lookup went from 1.8 s to 1 ms.

## Unreleased: one SKU, one record

- **Fixed:** importing a SKU that already has a listing updates it instead of adding another listing record, and SKUs differing only in letter case are treated as the same.
- **Added:** database guards (migration `1796300000000-UniqueSkuGuards`) on catalogue products, active listing records and PIM products. The 98 existing case-only PIM pairs are left as they are.
- **Data (2026-12-30, production):** 21,834 extra unpublished listing records hidden (`sku_dedupe_retired_listings_20261230`); two SKUs renamed (`sku_dedupe_renames_20261230`). Live eBay listings were not touched.

## 2026-12-30: the pipeline sheet covers every filtered folder

- **Changed:** the sheet now has every folder the page's search or sync dates match, processed ones too, with a new **Status** column.
- **Fixed:** the sheet's search ignores spaces and dashes like the page's.

## 2026-12-30: pipeline sheet from Image Drive (PR #219, live 2026-12-30 09:10 UTC)

- **Added:** "Download pipeline sheet" on Image Drive: a spreadsheet-pipeline sheet with the part number and, where certain, the SKU of photo folders not yet processed.
- An upload of that sheet is refused while a row has no SKU, Price or Description, so blank rows cannot overwrite a listing.

## 2026-12-29: publishing again updates live listings (live 2026-12-29 11:04 UTC)

- **Fixed:** with two or more stores ticked, "Skip stores where the part is already live" was on by default, so publishing again after an edit sent nothing to eBay. Live listings are now updated by default; leaving them unchanged is opt-in.
- A live listing that was not published from Omni Core is left alone (it could be created a second time) and says so.
- The progress panel shows how many live listings were not changed.

## 2026-12-28: Image Drive sync date filter and production summary (PR #215, live 2026-12-28 23:46 UTC)

- `/auto-parts/image-drive` can be filtered by the date photos were synced from
  Google Drive, with counts of photos, part folders, catalogue matches and folders
  waiting for a sheet. New `GET /api/image-drive/google-sync/summary`. No migration.

## 2026-12-27: new Fashion orders on the warehouse sheets, tracking back to eBay (live 2026-12-26 19:47 UTC, every warehouse off)

- **New:** `/fashion/warehouse-orders`. Each new order is added to the Google Sheet of the warehouse that has the item, with its box number. The tracking number typed there comes back to the page; a person confirms it and Omni marks the order as sent on eBay. `docs/product/warehouse-orders.md`.
- Off for every warehouse until its sheet is connected and switched on; a test run only reads and compares. Sending tracking without asking is a separate switch, off by default.
- Orders without a clear warehouse, refused by the warehouse, or cancelled after the hand-over wait for a person.
- Omni sends no message to a warehouse; the page has a text to paste, without buyer details.
- Migration `1796200000000`: tables `warehouse_order_sheets`, `warehouse_order_lines`. New setting `WAREHOUSE_ORDERS=0` (stops the job). No new permission.

## 2026-12-26: item locations from the warehouses' own sheets, Fashion (live 2026-12-26 19:05 UTC)

- **New:** Fashion → Stock → Item locations imports a warehouse's Excel or CSV sheet: SKU, box and pieces, with a check before anything is saved. Tabs with orders or returns are never read. `docs/operations/WAREHOUSE_SHEETS_IMPORT.md`.
- **New:** an item is shown as reserved when it sells and as sent when it ships, from Omni's orders. A returned item can be put back. Nothing changes on eBay or in stock quantities.
- **New:** the orders of a store show the warehouse and box of each item to people with `stock.view`.
- Excel files that contain a table can now also be read in the store list import.
- Migration `1796100000000`: `item_locations.sales_from`, generated `sku_key` with an index. `POST /api/stock/item-locations/import/sheet`. No new permission.
- This also brought the Item locations tab itself live for the first time (built 2026-12-19), for every workspace.
- Imported on production at 19:06 UTC: 16,170 items in 5 Fashion warehouses. Numbers: `docs/operations/WAREHOUSE_SHEETS_IMPORT.md`.

## 2026-12-26: Date Published filter in the Auto Parts catalog (live 2026-12-26 18:36 UTC)

- **New:** a "Date Published" filter next to "Date Added", with the same options (Today, Yesterday, last 7/30/90 days, custom range). "Date Added" still means the day the item entered Omni, so parts published today but added earlier only show under "Date Published".
- `GET /api/listings/search` and `/search/facets` accept `publishedFrom` (inclusive) and `publishedTo` (exclusive), ISO-8601, against `listing_records.publishedAt`. CSV export does not apply them.
- The filter chips now read "Added: …" and "Published: …".

## 2026-12-26: one inbox for every Fashion store, with reply drafts by Claude (live 2026-12-26 18:15 UTC; drafts on for The Fashion Story since 18:25 UTC)

- **New:** `/fashion/inbox` lists the buyer questions of every Fashion store, the longest waiting first, with a store dropdown, earlier messages, the buyer's order, and questions that were already answered in eBay's own messages marked as such. `docs/product/store-inbox.md`.
- **New:** Claude drafts an answer from the listing, measurements, shipping terms and order status. A person checks and sends it. Off per store until switched on. Returns, refunds, cancellations, address changes, authenticity and complaints never get a draft.
- The question panel of the store's Messages view also shows the earlier messages (Fashion).
- Migration `1796000000000`: table `store_reply_drafts`, column `store_message_settings.reply_drafts`. No new permission or setting.

## 2026-12-26: publish to every ready auto parts store at once (live 2026-12-26 18:01 UTC)

- "Select all" in the Publish dialog no longer fails past 10 stores: `publish-bulk` and `listings/check` accept up to 50 (`MAX_PUBLISH_STORES`).
- The dialog lists auto parts stores only and shows each store's country and currency.
- With more than one store ticked, "Skip stores where the part is already live" (on by default, off when the dialog opens to push changes) sends `skipLive: true`. Those targets are saved as `skipped` with the existing eBay item id. It reads Omni's publish records and the listing mirror, so a listing made elsewhere since the last mirror sync is not seen.

## 2026-12-26: Salvage OS sync swaps one payment policy name (live 2026-12-26 17:48 UTC)

- **Rule (owner):** a product with "Salvage Auto Parts payment Policy" goes to Salvage OS with "BL Auto Payment Policy 1", because Blackline has no policy of the first name. The catalogue is unchanged. See `docs/architecture/SALVAGEOS_PRODUCT_SYNC.md`.

## 2026-12-26: automatic messages to buyers of Fashion stores (live 2026-12-26 17:09 UTC, every store off)

- **New:** the Fashion store workspace has **Automatic messages**: messages after an order is placed, shipped or delivered, with a delay and placeholders, per store. Off by default; a test run writes down what would be sent without sending. `docs/product/auto-messages.md`.
- **New:** the garment's measurements can go to the buyer by themselves. Orders whose measurements are incomplete wait in a list where they are filled in; they are saved on the catalogue item.
- **New:** tracking number, carrier, shipped and delivered dates of Fashion orders are read from eBay. Omni's own order status and stock do not change.
- New permission `store_workspace.messages.automate`; migration `1795900000000` (three tables, three columns). No message sent on real eBay yet (KNOWN_ISSUES R44); tracking, delivery dates and sale numbers do arrive from real orders.

## 2026-12-26: Salvage OS products carry their eBay policies (live 2026-12-26 11:16 UTC)

- **New:** the Salvage OS sync sends `shipping_policy`, `return_policy` and `payment_policy` with each product, using the Blackline policy names from the new `GET /irtza/seller-profiles`. A name Blackline does not have is left out and logged. See `docs/architecture/SALVAGEOS_PRODUCT_SYNC.md`.

## 2026-12-25: the listing page says when a saved edit is not on eBay (live 2026-12-25 17:58 UTC)

- **New:** saving a listing sends nothing to eBay. The auto parts listing page now shows **Saved, but not on eBay yet** when a version was edited by hand after its last publish and its title or price differs from a live listing, and **Publish changes** opens the publish dialog with those stores ticked. `GET /api/listings/:id/unsent-changes`.
- Covers title and price only, and stores on the same marketplace as the open tab (others get a converted price).

## 2026-12-25: photo enrichment starts from an uploaded sheet

- New Drive photos no longer start enrichment by themselves; a sheet uploaded in the pipeline does, for the SKUs it names, and updates listings already made. Nothing is sent to eBay. Migration `1795800000000`.

## 2026-12-25 — Volume pricing, order discounts and coupons; every store at a glance (live 2026-12-25 13:05 UTC)

- **New:** Sales & ads creates **volume pricing** (2, 3, 4 or more of an item), **order discounts** (buy or spend this much, save on the order) and **coupons**, for chosen listings or the whole store, and ends them. Before, these could only be paused. `POST /api/store-workspace/:workspace/:storeId/promotions/discounts`.
- **New:** the store page of every workspace opens with **what waits in each store**: orders late, due today and still to send, cancellation requests, changes eBay refused, and how old the copy of the store is. It uses Omni's own records, so it costs no eBay call; a store's health score is read on request. `GET /api/store-workspace/:workspace/attention`.
- **Rule:** for a fashion store, a promotion on the whole store says how many listings it would take under their MergeKart price before it is confirmed (eBay cannot leave listings out of a whole-store promotion). On chosen listings they are left out, as for sales.
- **Fix:** listing titles kept with their XML escapes (`Men&apos;s`) are shown as written in "Live on eBay", health findings and promotion lists. The stored titles are unchanged (KNOWN_ISSUES R41).
- MCP: `create_store_discount`; `list_store_workspaces` now returns what waits in each store.

## 2026-12-25 — Edit many published listings in the table (not deployed)

- **New:** Published Listings has **Edit in table**: change title, price and quantity of many listings, paste from Excel, or fill in one change for ticked rows, then review and save to eBay. Each row shows its result; **Edit history** keeps who changed what. API: `POST /api/published-listings/table-edits`, `GET …/history`, `GET …/batches/:batchId`. See `docs/product/published-listings-table.md`.
- A row that changed on eBay since the person saw it is held, not overwritten.
- **Fix:** live edits use the site the listing is on (`listing_site`), not the store's. A listing set to quantity 0 shows as out of stock.
- **Removed:** "Set price" and "Set quantity" from the Bulk box; they only worked for the few listings with an Inventory offer.

## 2026-12-25 — One store workspace for every vertical; messages, offers, feedback, sales, money, store health (live 2026-12-25 13:05 UTC)

- **New:** Fashion and Business & Industrial get the store workspace (`/fashion/store-workspace`, `/business-industrial/store-workspace`): live listings (edit, reprice, end, relist), orders (send, cancel, refund) and returns, as Auto Parts has. One API for all three: `/api/store-workspace/:workspace/…`. `/api/store-lists/…` is unchanged.
- **New views in all three workspaces:** Messages (buyer questions, the eBay inbox, a message to an order's buyer), Offers (best offers; offers to buyers who watch a listing), Feedback (read, reply, leave), Sales & ads (markdown sales, promoted-listing campaigns), Money (payouts, funds, fees, the selling limit; reading only).
- **New: Store health.** A score and findings from eBay's rules and good selling practice, each with its reason and, where one step fixes it, a one-click action that is confirmed once and worked out again on the server. It only advises.
- **New permissions:** `store_workspace.orders.view`, `.orders.manage`, `.orders.refund`, `.promotions.manage`, `.money.view`. Added to the default roles at start-up; a customised role must be given them by hand.
- **New MCP tools:** `list_store_workspaces`, `get_store_health`, `read_store_desk`, and seven actions approved in the web app.
- **Rule:** a fashion listing is never lowered, put on sale or offered under its MergeKart price, from any of these views.
- No migration. No change was made on eBay or to production data. Audit: `docs/audits/2026-12-25-vertical-parity-seller-hub-audit.md`.

## 2026-12-24 — PIM keeps a selling price apart from the supplier's price (not deployed)

- **New:** `pim_products.selling_price` / `selling_currency` (migration `1795700000000`). The eBay Seller Hub file uses them when set; otherwise nothing changes.
- **Fix:** the Seller Hub file no longer writes supplier details (list price, warehouse stock, the supplier's text) as item specifics.
- **Fix:** PIM screens showed `$` for every price; they now use the product's currency.

## 2026-12-24 — PartsBazar360 publish refuses incomplete listings (not deployed)

- **Fix:** publishing to PartsBazar360 no longer assumes quantity 1 or condition Used, and no longer sends drafts as active. The listing is refused with the reason. Sold, delisted and archived listings still come off sale.
- **Fix:** a new part is no longer labelled OEM because it carries an OE number.

## 2026-12-22 — AU, UK and German versions written from the product (not deployed)

- Listing text enrichment (enrichment and listing-generation pipelines, part lookup, AU/UK/DE versions) uses Claude Haiku 5.5 at medium effort when `ANTHROPIC_API_KEY` is set; without it, OpenRouter as before. Photo reading and web-search lookups are unchanged. A Claude failure is not retried on another model.

- **Write from the product for: AU / UK / DE** in the product editor writes that site's title, description and Type from the product record, in Australian English, British English or German. `POST /api/listing-localisation/:sku` (`catalog.update`). Only that site's listing row changes. Text that fails the checks (wrong language, lost or invented part number, invented or cut-down year, a side or a claim such as "tested" that the product does not state, shipping terms) is not stored. Vehicles held for review are left out.
- Optimising for DE or AU no longer replaces the product's own (US) title.
- `UK` listing rows are now found when publishing to an `EBAY_GB` store.
- The store-list export file and the AI assistant tools now say which language and spelling each store needs.
- The German fallback description and prompts no longer state that parts ship from the USA.

## 2026-12-22 — US listings apart from the other marketplaces (not deployed)

- **New:** Published Listings has US / Other marketplaces tabs, a country picker, and active counts for each. API: `site=us|other|GB|AU|DE|FR|IT|ES|CA` on `GET /api/published-listings`; `activeUs` and `activeOther` in the summary; an "eBay Site" column in the CSV.
- Why: `marketplace_id` is the store's marketplace and is the same for all its listings, so a US store's German listings counted as US. The new column `ebay_published_listings.listing_site` holds the listing's own site (eBay Motors counts as US). Migration `1795600000000`; the store read fills it.
- **Fix:** the store read saved XML codes in SKUs and titles (`Fuel &amp; Air`), so 2,404 active listings did not match their PIM product. They are decoded now.
- **Fix:** the page showed `$` for every price; it now uses the listing's currency.
- Release: on production, add the column and build `idx_epl_org_site_status_updated` with `CREATE INDEX CONCURRENTLY` before the new image starts, then backfill `listing_site`.

## SalvageOS product sync (2026-12-23)

- Auto parts that go through the pipeline / Studio are sent to Salvage OS every
  ten minutes (off until `SALVAGEOS_IRTZA_API_KEY` is set). New table
  `salvageos_sync`. See docs/architecture/SALVAGEOS_PRODUCT_SYNC.md.

## 2026-12-22 — PartsBazar360 orders end the eBay listings; PIM products link to warehouse items (not deployed)

- **New:** `POST /api/partsbazar/orders`, `POST …/:orderId/cancel`, `GET …/:orderId`. Closed until `PARTSBAZAR360_ORDERS_API_KEY` is set. An order received there is saved, lowers the PIM quantity, and ends the part on every eBay store (or lowers it if units remain). See `docs/integrations/partsbazar360-orders.md`.
- **New:** a warning when a listing has the sold SKU but another title, so was not ended (PartsBazar360 sales only).
- **New:** `GET` / `POST /api/stock/pim-link` reports and links warehouse items to PIM products by SKU. Dry run by default. Changes no quantity. Migration `1795400000000`.

## 2026-12-21 — Seller Hub templates list items in Dubai, AE

- Bug: the US Motors Seller Hub template had `Country=US` in its Action header, so eBay listed the items with country US, while the Location column said "Dubai, AE". The buyer sees "Dubai, United States".
- Fix: the header is `Country=AE`, and the Location column holds the city only (`Dubai`). A location that ends in a country code has the code stripped; an empty location is `Dubai`. The AU and DE templates get the same change: all stock is in Dubai, AE (the 2026-12-18 location fix already revised the live Omni listings to AE).
- Live listing 820509639047 (a Seller Hub upload, not an Omni listing) was revised to Location `Dubai`, Country `AE` on 2026-12-21 (price, quantity and photos unchanged).
- Not deployed. Not pushed.

## 2026-12-21 — Seller Hub template export hosts photos on eBay

- Bug: `POST /api/catalog-products/export-templates` wrote private S3 photo URLs into the eBay Motors / Seller Hub files. eBay fetches those URLs itself, gets 403 and shows a broken picture. Most photos in a 2026-12-21 Motors file had no eBay-hosted copy.
- Fix: each product's photos are copied to eBay Picture Services with `EbayMediaApiService.hostImages` before the file is written, and the file gets the hosted URLs. Products with no photo eBay can use are left out (SKUs in the `X-Excluded-Skus` header). The response is 422 if every product is left out.
- Store: the optional `storeId` in the body names the eBay store that hosts the photos. Without it, the first active eBay store the user can access is used. The export modal sends the store chosen in its picker.
- Helper: `backend/src/catalog-import/utils/export-photo-hosting.util.ts`, tests in `export-photo-hosting.util.spec.ts`.
- Not verified end-to-end on prod: the export modal's store picker ships with this change; the release is backend-only.

## 2026-12-21 — Store lists release 6: overview for managers, My Store removed (released 2026-12-21 15:31 UTC, PR #175; `stover-1b3ca586-20261221`)

- **Overview** in Store lists: parts per stage now, and what was added, published, sold, not published and handled in the last 24 hours, 7, 30 or 90 days, per store and per person. Numbers open the parts behind them.
- **Who sees what:** managers and up see each person; others see their own numbers and everyone else's as one total.
- **My Store is gone:** page, API (`/api/virtual-stores`), hourly job and the exception in the cross-store sale sync. It never had a user or a row on production. Its four empty tables are dropped later.
- **Unchanged:** people limited to assigned stores can publish only to those stores. The check moved to `StoreAccessService`.
- `virtual_store.manage` is no longer used.
- Rules: `docs/product/store-lists.md`.

## 2026-12-21 — A sale takes the part off shared PIM stock and out of every store list (not deployed yet)

- A live eBay sale now subtracts the sold quantity from the shared PIM quantity once per order line (new table `catalog_sale_deductions`, migration `1795300000000`; renamed from `1795000000000`, which clashed with StoreDesigns). The part shows *Sold out* in every store list and cannot be published again. Parts with warehouse stock, SKUs shared by two parts, other verticals and past imported orders are left alone.
- When the cross-store sale sync ends or lowers another store's listing, the store list item is updated at once instead of at the next 04:25 UTC refresh.

## 2026-12-21 — Managers and listing managers can let an assistant make changes (released 2026-12-21 13:54 UTC, PR #173; `mcpmgr-c766cb99-20261221`)

- `mcp.write` is now a default of the roles `manager` and `listing_manager` (owner's decision). They can tick "Also allow changes" when connecting Claude and approve their own prepared changes in AI approvals. The changes stay within what the role could already do.
- Applied by the permission sync when the backend starts.

## 2026-12-21 — Store lists release 5: work on a store's list from Claude (released 2026-12-21 13:44 UTC, PR #168 and #169; `stmcp-d0bb1f2c-20261221`)

- **Six new tools in the assistant connector:** read the store lists, search one, read parts in full; and, with approval in Omni Core, add parts, propose the store's own text, prices and vehicles, and publish ready parts. Prompt: "Improve and publish a store's parts".
- **Same rules as the page:** the assistant's values go through the import check, are saved for that store only, and can be undone under Earlier imports.
- **The approval page** shows every old and new value, and every part to add or publish.
- **Approving what you saw:** a proposal that grew after you opened it is refused until you reload the page. This covers all assistant proposals.
- The assistant's photo tool also opens parts from a store list.
- Adding parts works with and without "one part number once per store" (#167), which is released on its own.
- Rules: `docs/product/store-lists.md`; technical: `docs/architecture/MCP_SERVER.md`.

## 2026-12-21 — Store workspace, release B: orders and returns (released 2026-12-21 13:32 UTC, PR #165; `stborders-8ce2485a-20261221`)

- **Orders** (Store lists → a store): what has to be sent, most urgent first, with late ones marked. Send one order, part of it or several at once with tracking, print packing slips, cancel, and refund part or all. Store cards and the tab show how many orders wait.
- **Returns:** returns, cancellations, "item not received" requests and eBay cases in one list, the ones waiting for us first with their deadline. Accept, decline, offer part of the money, refund, give tracking or message the buyer, with the buyer's photos and the history on the same page.
- **Safety:** eBay first, then Omni; everything that gives money back needs the refund permission and a confirmation; a refund can't be paid twice by a double click, a colleague or a timeout; every action is logged with eBay's answer.
- **Still on eBay:** payment disputes, answering cases, shipping labels.
- **Fixed:** a part published from Omni Core did not show under "Live on eBay" or Published Listings until the next read of the whole store, days later. It now appears at once.
- **Database:** migration `1795200000000-StoreOrderActions`.
- **Not proven yet:** any change on real eBay. See `docs/product/store-workspace.md`.

## 2026-12-21 — Store lists: one part number once per store

- Adding parts to a store list from PIM or the Catalog skips a part whose part number the store's list already holds under another SKU, and cuts the same way among parts picked together. The drawer says which SKU matched. Several stores can still be ticked; each store is checked on its own.
- Existing lists are not changed (14,096 such rows on prod).
- Code: `store-lists.service.ts` `add()`, `same-part.util.ts`; tests in `same-part.util.spec.ts` and `store-lists.int.spec.ts`.

## 2026-12-21 — Listings from photos: "Continental GT" finds its vehicle-list rows

- A title or Claude naming a model with a trim word behind it ("Bentley Continental GT") got no fitment rows, because eBay's vehicle list has the model "Continental" and keeps GT as a trim. `listedSpelling` now drops trailing trim words (gt, gts, gtc, gti, gtd, gte, speed, s, v8, w12, azure, mulliner), one at a time, only when what is left is a model the list has. A listed model is never cut ("Mustang GT"), and nothing else changes name.
- Found on prod: BU1-21094 (2018-2024 Bentley Continental GT) had no rows for that reason. The Citroën Jumper (BU1-21042) stays empty: Citroën is only in the German list, not the US one.
- Code: `backend/src/photo-listings/photo-listings.rules.ts`, test in `photo-listings.rules.spec.ts`.

## 2026-12-21 — PIM: filter by Google Drive date; photos in folders with a space

- **Google Drive from / to** in PIM's product filters: the day the studio photographed an item, read from its Google Drive day folders ("14 DEC 2026"). Also a column (shown while the filter is on) and part of the CSV export. Migration `1795100000000`.
- **Photos** in folders whose name has a space or another special character open now. The address was never decoded, so the app looked for "P_N%20188237". 33 photos in 5 folders.
- The date boxes of PIM's filters stack in narrow windows instead of cutting off the year.

## 2026-12-21 — Store lists release 4: a listing design per store (released 2026-12-21 12:16 UTC, PR #158; `stdesign-2b6b4de8-20261221`)

- **Listing design** (Store lists → a store): the page buyers see under "Item description", built from blocks and filled from each part, with a live preview on a real part for desktop and phone. Three designs to start from, a default per store, other designs for chosen eBay categories, and copying to another store.
- **Applied to every publish to the store** (`EbayPublishService.publishToStore`). A store without a default design publishes exactly as before. Live listings do not change.
- **Older layouts are taken out:** 44,262 of 52,250 auto-parts descriptions carry one of four older designs with fixed shipping and return terms, 9,653 of them with Blackline's banner. A store's design uses only the product text. Checked on 5,800 real descriptions.
- **Return terms and handling time** come from the policy the listing is published with. eBay Germany gets German words.
- **Database:** migration `1795000000000-StoreDesigns`.
- **Fixed:** the nightly fetch of eBay's item specifics gave up after five numbers that are no Motors category.
- **Tried on eBay** the same day with one part (item 920278992376, Salvage Auto Parts): design, terms and 72 vehicles were right on the live page. The test listing was then ended.
- Rules: `docs/product/store-designs.md`.

## 2026-12-21 — Listings from photos: "Chevy" is not a model

- eBay's vehicle list has a model "Chevy" (a small car sold in Mexico). The word in sellers' titles was read as that model: seven unpublished listings, corrected the same day. Other models that are ordinary words in parts titles (Volt, Bolt, Spark, Classic, Premier, Limited, City, One) are no longer read from titles either; Claude can still find them.
- Vehicles for older listings (backend `photoold-1c7d1a51-20261221`, live 11:48 UTC): 228 of 242 filled, no title changed.

## 2026-12-21 — The weekly read of every eBay store finishes again (released 2026-12-21 12:01 UTC, PR #156; `storeread-d4beca2c-20261221`)

- **First real run:** VW & RR, 15,308 listings, finished at 12:22 UTC although the backend was replaced twice while it ran; it went on from listing 11,000.
- **What was wrong:** the read of BLACKLINE, GMCadi, Primemotive, VW & RR and Artistic Haul failed or never finished. It took many hours, every backend restart (15 on 2026-12-20) started the store again from page one, and the second restart dropped it while its log stayed on "running". A whole store was also held in memory, and one failed eBay call made it fall back to a list that eBay stops at 25,000 items.
- **Now:** one page (200 listings) is fetched and saved at a time, the job keeps its place and goes on after a restart, a failed page is tried again, and the read waits when fewer than 1,500 of the day's shared eBay calls are left (`PUBLISHED_LISTINGS_TRADING_RESERVE`).
- **Listings counted twice:** 226,921 "active" rows of BLACKLINE, Heritage uk and outback were copies from before their marketplace was corrected. After a complete read such a copy becomes `superseded` (a new status; nothing is deleted) and hands over its offer and part link; a row without a twin moves to the right marketplace and is checked on eBay.
- **Safety:** nothing is marked ended after an unfinished or empty read, and each unseen listing is still looked up by SKU first.
- A store that is already being read is not queued again. Logs left open by a restart are closed by the next read.

## 2026-12-21 — Store lists: first exports no longer wait for eBay (released 2026-12-21 11:55 UTC, PR #152; `stquick-42824502-20261221`)

- The specifics eBay asks for per category are kept in Redis for 30 to 40 days instead of in memory for a day, and a nightly run (04:50 UTC) fetches the ones the store lists need. A first export of 200 parts took about 30 s; it now waits at most 8 s, and usually not at all.
- When some categories are not ready, the page says so and fetches them behind the export. They are asked one at a time, so publishing keeps its share of eBay's limit.

## 2026-12-21 — Listings from photos: vehicles for older listings too

- Unpublished listings from older imports that turn up in a photo folder and have no vehicles get them by the same rule: vehicle list first, then Claude. Only the vehicles are written; title, price, description and photos stay as they are, and nothing on eBay is touched.

## 2026-12-21 — Store workspace, release A: manage a store's eBay listings and photo templates (released 2026-12-21 11:39 UTC, PR #149; `stmanage-6e299108-20261221`)

- **Connected stores only** on Store lists; stores with an expired eBay login are named below with a link to reconnect. Each card shows all active eBay listings beside those from our catalogue.
- **Photos:** thumbnails now load through the app's image proxy (`stockUi.Thumb`). The page opened private S3 links directly, which answer 403. This also fixes Warehouse and My Store thumbnails.
- **Not live yet:** every catalogue part without an active listing in the store, with publish from there.
- **Live on eBay:** every listing in the store, also those not in our catalogue, with edit, price, quantity, policies, photo template, end and relist. Each change is queued, read back from eBay and logged with the old values (`store_live_changes`).
- **Filters** of Catalog and PIM on both part views, kept in the page address.
- **Photo templates per store:** upload a sample, choose which photos carry it, and add closing photos to every listing. Applied in `EbayPublishService.publishToStore`, so to every publish to that store. Stores without a template publish exactly as before.
- **API change:** the `source` filter of `GET /api/store-lists/:storeId/items` is now PIM's stock source; the old meaning is `addedAs`.
- **Database:** migrations `1794900000000` (4 tables, 1 column) and `1794900000001` (covering index on `ebay_published_listings`, more frequent cleanup of that table).
- **Speed on production, BLACKLINE's 240,854 rows:** count 19 s → 0.4 s, title search 25+ s → 1.7 s, newest first 25+ s → 0.4 s.
- **Not proven yet:** any change on real eBay. See `docs/product/store-workspace.md`.

## 2026-12-21 — Store lists release 3: export parts, enrich them anywhere, import them back (released 2026-12-21, PR #147, main `bcddbd8b`; backend and frontend `stenrich-bcddbd8b-20261221`)

- **Export** chosen parts or the filtered list (2,000 per file) as Excel or CSV: each part as this store would publish it, with photo links, the specifics eBay asks for, empty "New" columns and instructions for AI tools.
- **Import** shows every change before saving: refused rows with reasons, parts changed since the export, prices far below the PIM price, vehicles eBay does not list, and part numbers that are not on the record. An empty cell means no change; `CLEAR` goes back to the PIM value.
- **Undo** puts a whole import back, except parts published or edited since.
- Saved content belongs to one store and is used by every publish to it. The PIM and live listings do not change.
- **Publishing** auto parts now also reads a store's own item specifics and condition note. **Fixed:** a store's own category was replaced by the generic one (9886) when the PIM's category name was "Engines & Components".
- **Database:** migration `1794800000000-StoreListEnrichFiles`.

## 2026-12-21 — Listings from photos: vehicles for listings that had none

- **More from the vehicle list:** part numbers that name their car (`4L0` Audi Q7, `7L0` Touareg, `C1BB` Fiesta and 18 more codes, checked against our own settled parts) get its vehicles without Claude. Names are matched whatever the spacing ("Sierra 2500HD" is "Sierra 2500 HD").
- **Then Claude:** a listing that still has none gets a search of its own on the PC, once per part number. Only vehicles eBay's list knows are written.
- **Listings already made** are done too, before new folders; those from before "vehicle list first" are looked at again. Published listings and titles a person changed are left alone.
- **Fixed:** titles written by this feature counted as a second, independent source for the next item with the same number.

## 2026-12-21 — Listings from photos: eight folders at a time (PC worker live 08:34 UTC)

- **Pace:** the PC worker keeps up to eight folders going instead of two in lockstep: about 600 an hour instead of about 100.
- **Shared Claude plan:** it pauses at 85% of the 5-hour or 90% of the weekly plan limit until the limit is renewed, so the owner's own Claude work goes on. Below 1.2 GB of free memory it starts nothing new.
- **eBay searches (backend `photopace-cb5410e2-20261221`, live 09:08 UTC):** 3,500 a day for this feature instead of 1,400, which would have lasted two hours at this pace.
- **Vehicle list:** new index `idx_ebay_mvl_entries_names` (migration `1794700000000`; on prod since 08:58 UTC, a check went from 547 ms to 4 ms). Every vehicle check in the app compared names without regard to case and read the whole list each time (380,000 rows for the US, about half a second on three processes).

## 2026-12-21 — Store lists release 2: each store's own prices, and publishing from the list (released 2026-12-21, PR #131, main `423270fd`; backend and frontend `stprice-a027fedc-20261221`)

- **Prices:** a store's price for a part can be typed, worked out by a store price rule (percent, amount, rounding, minimum), or left at the PIM price in the store's currency. Typed prices are saved in `listing_store_overrides`; the rule is applied by `ListingBuilderService`, so every publish to that store uses it. A price more than 30% under the PIM price needs confirming.
- **Publishing from the list:** Check only, and Publish, which checks each part and sends the ready ones through the usual durable publish job. New stages: Needs work, Ready, Publishing, Failed, each with its reason.
- **Sending prices to live listings:** only parts with a store price of their own; shown old and new, confirmed, then sent through a queue with an eBay read-back. Trading listings use `ReviseFixedPriceItem` (new `EbayTradingApiService.reviseListingPrice`), Inventory listings the verified offer update.
- **Database:** migration `1794410000000-StoreListPricesAndPublish` (`store_price_rules`, new `store_list_items` columns).
- **Tests:** `store-list-selling.int.spec.ts` (14 on PostgreSQL), `store-price.spec.ts` (8), 3 cases in `listing-builder.service.spec.ts`.

## 2026-12-21 — Listings from photos: Google Drive folders first, vehicles from the vehicle list (released 2026-12-21, main `7b4fba10`, backend `dfirst2-7b4fba10-20261221` 07:09 UTC)

- **Only folders from Google Drive** are enriched for now, latest first. The older ones are on hold (`held`, migration `1794600000000`); "Add older folders" releases them.
- **Vehicles** come from eBay's vehicle list when two independent sellers name the same model for the number. Claude researches them only when that settles nothing.
- **Price:** when every comparable listing is dearer than the $93.99 house price, the price follows them even with only one or two sellers. Used listings that show the same number count too.
- **Less repeated work:** one Claude run per new part instead of two, no web search when the vehicles are settled, and only new photos are downloaded when a folder changes.

## 2026-12-21 — Listings from photos: fixes from the first results (released 2026-12-21, PRs #133–#137)

- **Newest first:** folders are enriched by when their latest photo was added, or put in Google Drive.
- **Category:** when nobody else sells the exact number, the one most eBay sellers use for the part name. If they disagree, the listing stays a draft.
- **Vehicles:** eBay's plain model names and Audi's Quattro models are matched; the title shows only the years eBay lists.
- **Two items in one folder** keep their own SKU and photos; an item that was not described goes to review.
- **Limits:** 1,400 eBay searches a day, then the queue waits for the next day. The PC worker waits out a server restart.

## 2026-12-21 — Listings from photos (released 2026-12-21: main `a36830b6`; backend and frontend `photolst-a36830b6-20261221` 05:55 UTC)

- **New:** part folders in Image Drive become finished listings in the catalogue and PIM. The SKU comes from the sticker in the photos; part, vehicles, condition, category and price come from the photos, the part number and eBay. Unclear or conflicting items wait on the new page **Listings from photos**. Nothing is published to eBay. Rules: `docs/architecture/PHOTO_LISTINGS.md`.
- **PC worker:** `tools/photo-listings-worker`, scheduled every five minutes, uses Claude Code on the owner's PC.
- **Image Drive:** `.txt` files in a part folder are kept as notes, from uploads and from the Google Drive sync. The page header wraps on narrow screens.
- **PIM:** `PimService.syncCatalogProducts` brings chosen products in at once.
- **Migration** `1794400000000`; **env** `PHOTO_LISTINGS_WORKER_TOKEN`.
- **Tests:** `photo-listings.rules.spec.ts`, worker `lib.test.mjs`. Full local run with recorded Claude and eBay answers.
## 2026-12-21 — Store lists: each eBay store's team picks its parts from PIM (release 1; released 2026-12-21: PR #126, main `929b0927`; backend and frontend `stlists-c8e853da-20261221` 05:29 UTC)

- **New page** Selling → Store lists (`/auto-parts/store-lists`): one list per eBay store with stage counts, search, "Bring in live listings" and Remove. It replaces My Store (`/auto-parts/my-store` redirects).
- **Picking:** "Add to store list" in the Catalog's bulk bar and in Product data → Review & stock (one part, ticked parts, or everything a filter matches, up to 5,000). The same part can be in several lists; stock is shared.
- **Teams own stores:** Settings → Teams has a Stores button. Members of the team get `operate` access to those stores across the app (`StoreAccessService`, MCP profile included). Changing a team's stores or people needs admin access to the stores.
- **Publish rule relaxed:** people limited to assigned stores may publish auto parts from the Catalog to those stores; they no longer have to use My Store.
- **Database:** migrations `1794300000000-CreateStoreLists` (`team_stores`, `store_list_items`, `store_list_events`) and `1794300000001-PublishedListingsStoreSkuIndex`.
- **Tests:** `store-lists.int.spec.ts` (11 cases on PostgreSQL).
- Rules and API: `docs/product/store-lists.md`.

## 2026-12-21 — PIM catalogue: filter by date added

- The PIM catalogue has **Date added from** and **Date added through** filters. They match when a product entered the catalogue (`catalog_products.created_at`), with both ends inclusive by calendar day.
- `GET /api/pim-operations/products` takes `dateAddedFrom` and `dateAddedTo` (`YYYY-MM-DD`). A reversed range or a non-date value returns 400, as the stock-date filter does.
- Not deployed.

## 2026-12-21 — Google Drive photos are copied into Image Drive automatically (released 2026-12-21: main `acd935fa`, 04:39 UTC; copying since 06:20 UTC with backend `gdrivon-9c009b6e-20261221`)

- **New:** every 10 minutes, new photos in part-number folders of the studio's Google Drive folder are copied into Image Drive and handled like a folder upload (part link, thumbnails, auto-attach). Add-only and read-only on Google's side. Rules and set-up: `docs/architecture/IMAGE_DRIVE_GOOGLE_SYNC.md`.
- **Page:** Image Drive shows when the sync last ran, what is left or was not in a part folder, and a **Sync now** button. Hidden until the sync is set up.
- **Changed:** folder names that are dates, shifts or `New folder (2)` are no longer taken for part numbers in direct folder uploads either.
- **Code:** module `backend/src/image-drive-sync/`, `ImageDriveService.storeFolderFile` (shared with `POST /image-drive/upload-folder`), `GoogleDriveSyncBar.tsx`, migration `1794200000000` (new table `google_drive_sync_files`).
- **Env:** `GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY`, `GOOGLE_DRIVE_SYNC_FOLDER_ID`; off unless both are set.
- **Tests:** `google-drive-sync.spec.ts` (14 cases) and folder-name cases in `image-drive-folder-upload.util.spec.ts`. Run end to end locally with a fake Google Drive and S3.

## 2026-12-21 — Offer updates send the whole offer (description edit, auto-repricer) (released 2026-12-21: main `65d5f87b`; backend `offerbody-65d5f87b-20261221` 03:51 UTC)

- **Why:** eBay's `PUT /offer` replaces the whole offer. The published-listing description edit sent only `{ listingDescription }` and the auto-repricer only `{ pricingSummary }`, so eBay would reject the change on a live listing or clear the fields left out (KNOWN_ISSUES R36). No prod listing was affected: neither path has ever completed there.
- **Code:**
  - New `offerReplaceBody` (`backend/src/channels/ebay/ebay-offer-body.util.ts`) builds the body from the offer just read, minus eBay's read-only fields.
  - `PublishedListingsActionService.revise` uses it for description edits; `AutoRepriceService.repriceProduct` uses it for price.
  - The repricer skips an offer priced in a currency other than USD (result `skipped`), since its suggestion is in USD.
- **Tests:** a description-edit case in `published-listings.spec.ts`; the reprice case now checks the full body, plus a non-USD skip case in `auto-reprice.service.spec.ts`.

## 2026-12-21 — PIM page crash "sources.map is not a function" (released 2026-12-21: main `24c53067`; backend `pimsrc-24c53067-20261221` 03:37 UTC)

- **Bug:** `/auto-parts/pim` showed "Runtime Error: c.sources.map is not a function" after every daily or manual analysis run. Since the 2026-12-19 catalogue sync (`2b21d74a`), a run stored its refresh counts (`{catalog, listing, record, …}`) under `summary.sources`, over the "By source" list the page draws.
- **Fix (backend only):**
  - `withRefreshStats` (`backend/src/pim/pim-analysis.ts`) stores the counts as `summary.sourceRefresh`. The web runs and `pim:run --refresh` both use it.
  - `readPimSummary` returns an empty list for runs already stored the wrong way, so the page opens as soon as the backend is released. "By source" fills again with the next run.
- **Tests:** new `pim.service.summary.spec.ts` (3 cases).

## 2026-12-21 — R36: price updates on eBay offers are read back too; GetItem price no longer 0 (released 2026-12-20: main `48c53406`; backend `pricerb-48c53406-20261220` 19:24 UTC)

- **Code:**
  - The R36 helper becomes `updateOffersVerified` (`backend/src/channels/ebay/ebay-offer-quantity.util.ts`), which takes a price and/or quantity per offer.
  - It is now also used by the published-listing price/quantity edit (`PublishedListingsActionService.revise`) and `PATCH /api/channels/ebay/offers/price-quantity` (`EbayPublishService.updatePriceQuantity`).
  - Each listing is read back with GetItem. Price is compared as `StartPrice`, so a markdown sale isn't taken for a missed update.
  - Where the change did not land, the offer is re-saved with `PUT /offer`, keeping its quantity.
  - A price that still doesn't show is set back on the offer, so offer and listing agree, and the call answers 502.
- **Fix:** `parseTradingGetItemResponse` read eBay's `BuyItNowPrice 0.0` on fixed-price listings as the price (0).
  - The live quantity read-back could therefore never use its `PUT /offer` fallback (it failed safe).
  - The relist path would have used price 0.
  - The parser now skips a zero `BuyItNowPrice` and also returns `startPrice`.
- **API:** `PATCH /api/channels/ebay/offers/price-quantity` returns `{ results: [...] }` (one verified result per offer) or 502, instead of eBay's raw bulk response.
- **Tests:**
  - 7 price cases in `ebay-offer-quantity.util.spec.ts` and 2 parser cases.
  - New `ebay-publish-price-quantity.spec.ts`.
  - The published-listing revise test updated, plus two R36 cases.

## 2026-12-20 — R36: eBay offer quantity updates are read back from the listing (released 2026-12-20: main `f94d5c20`; backend `qtyrb-f94d5c20-20261220` 18:58 UTC)

- **Why:** `bulk_update_price_quantity` can answer 200, change the offer, and leave the live listing as it was (KNOWN_ISSUES R36). The cross-store sale sync and the stock push trusted the answer.
- **Code:** new `setOfferQuantitiesVerified` (`backend/src/channels/ebay/ebay-offer-quantity.util.ts`), used by `CrossStoreSaleSyncService.setQuantity` and `ChannelStockSyncService.push`:
  - It sends the bulk call (quantity only) and reads every listing back with Trading GetItem.
  - Where the quantity did not land, it re-saves the offer with `PUT /offer`, then reads the listing back again.
  - It never re-saves an offer whose price differs from the live price, because that would change the price. The update fails with a clear message instead.
- **Tests:** new `ebay-offer-quantity.util.spec.ts` and `channel-stock-sync.service.spec.ts`; three Inventory-offer cases added to `cross-store-sale-sync.service.spec.ts`.
- **Cost:** one or two Trading GetItem calls per offer update (three with a re-save). Stock push is still off.
- **Not changed:** the price paths still use the bulk call without a read-back.

## 2026-12-20 — eBay AU listings get fitment: US rows translated to AU vehicle variants (released 2026-12-20: main `eaf67a23`; backend `aufit-eaf67a23-20261220` 17:30 UTC)

- **Bug:** every Omni publish to an eBay AU store went up without vehicle fitment. Omni sends US Motors-style rows (Year, Make, Model, plus Trim/Engine; trimmed to Make/Model/Year by `toCoreCompatibilityPayload`), and eBay AU rejects them all: 21916723 "Specify, at least Make, Model, Variant for each compatibility", then 21917122 "All compatibilities are invalid"; AddItem then retries without fitment. Seen on the Southern Cross AU test listing 820505458013 (82 rows dropped).
- **Fix:** new `channels/ebay/au-fitment-translator.ts`. For EBAY_AU targets `EbayPublishService` turns each US row into eBay AU rows `Make / Model / Year / Variant`, using eBay AU's vehicle list (Taxonomy `get_compatibility_property_values`, tree 15, cached a day per process): makes matched by name, models by name or rule (BMW "328i" → "3 Series", Mercedes "C300" → "C-Class", longest AU prefix), variants by engine size and fuel ("3.0L … GAS" → "AWD Petrol 3.0L …"); a row with no engine detail maps to all variants of that year. Unmatched rows are dropped and logged; if nothing matches or the lookup fails, the listing goes up without fitment as before. `toCoreCompatibilityPayload` keeps a row's Variant. Max 3,000 rows.
- **Checked on prod data (read-only):** BMW-X5-4619-EN-H's 82 US rows → 79 AU variant rows, 0 unmatched; eBay `VerifyAddItem` on Southern Cross AU (category 179847) accepted them with no fitment error.
- **Not covered:** eBay UK (Car Make, Cars Year, Variant, Cars Type, BodyStyle, Engine) and Germany (Make, Model, Year, Platform, Type, Engine) use other vehicle fields; both still publish without structured fitment.
- **Tests:** `au-fitment-translator.spec.ts` (7, built on eBay AU's X5 list); `npx jest src/channels/ebay/au-fitment-translator src/fitment` 79/79. `ebay-publish.service.spec.ts` has 15 failures on main before this change too (unchanged).

## 2026-12-20 — Category 33626 is "Vacuum Pumps": 498 parts recategorised, three code paths fixed (released 2026-12-20: data 16:29 UTC; main `d2c39097`, backend `cat33626-d2c39097-20261220` 16:37 UTC)

- **Bug:** eBay category 33626 is "Vacuum Pumps" on eBay Motors and eBay AU, but Omni treated it as "Engines & Components". 503 automotive catalogue products (664 listing rows), stored with the name "Engines & Components", only 7 of them vacuum pumps: engine mounts, ECUs, wiring harnesses, complete engines, fuse boxes and more. `resolveSafePublishCategory` listed 33626 as a "generic engine" id and swapped non-engine parts to the catch-all 9886 (BMW-X5-4619-EN-H went to Southern Cross AU that way), while complete engines kept 33626 and would list as vacuum pumps. Outback AU's listing 206753803429 of the same harness is live under Vacuum Pumps.
- **Sources of the wrong id:** the AI category prompt in `EbayComplianceService.suggestCategory` ("33626: Engines & Components"; its other ids were wrong too: 33631, 174104 and 33611 do not exist on eBay Motors, 33612 is "Engines & Engine Parts", 33602 is "Radiators"), and the German listing mapper (`ebay-german-listing.util.ts`, any part type with "engine" → 33626).
- **Code fix:** 33626 removed from the generic-engine ids; the AI prompt lists eBay-verified leaf categories and forbids 33626 except for vacuum pumps; the German mapper sends complete engines to 33615 Engines, engine mounts to 50454, wiring harnesses to 179847 and other engine parts to 61304 Other Engine Parts.
- **Data fix (prod, done 16:29 UTC; backups `cat33626_cp_backup_20261220`, `cat33626_lr_backup_20261220`):** each title categorised by keyword rules first (engine mount, wiring harness, engine assembly, ECU, fuse box, water pump, …: 891 rows), else eBay's Taxonomy suggestion when it is a real leaf on eBay AU (213), else 61304 Other Engine Parts (63); every row of a SKU takes its catalogue product's category. 498 catalogue products and 654 listing rows changed; the 15 real vacuum-pump rows keep 33626. Mapping file kept with the session scratchpad. Live eBay listings were not changed.
- **Tests:** `ebay-publish-category.util.spec.ts` (33626 kept for a vacuum pump), `ebay-german-listing.util.spec.ts` (engine parts never map to 33626); `npx jest src/channels/ebay/ebay-german-listing src/channels/ebay/ebay-publish-category src/catalog-import` pass; `tsc` clean.

## 2026-12-20 — Catalog: Published rows get a visible Publish button (released 2026-12-20: main `d94b6aff`; frontend `pubbtn-d94b6aff-20261220` 16:18 UTC)

- **Problem:** after the "Published" panel went live (16:11 UTC) the user still could not see how to publish a part that is live elsewhere: the badge looked the same as before and nothing marked it as clickable.
- **Change:** published rows show a separate **Publish** button next to the badge that opens the Publish dialog directly; the badge gets a ▾ and still opens the "where it is live" panel (`ListingStatusCell`, `CatalogTable`).
- **Checks:** mock-API browser check (both buttons render; Publish opens the dialog); frontend `tsc` clean.

## 2026-12-20 — Catalog: a "Published" part shows where it is live and can go to more stores (released 2026-12-20: main `3b814a54`; backend + frontend `liveon-3b814a54-20261220`, 16:08 / 16:11 UTC)

- **Problem:** in the Auto Parts Catalog list the status badge was the row's Publish button only while it read "Ready to publish". Once a part was live on any store it read "Published" and the row offered no way to publish it elsewhere or see where it was live; the eBay column links only one item.
- **Change:** clicking a "Published" badge opens a small panel (`LiveStoresPopover`, drawn in a portal so the table's scroll box cannot clip it) listing every active eBay listing of the SKU in the stores the user can see — store, price, link to the item on its eBay site — and a **Publish to more stores** button that opens the Publish dialog for that row.
- **API:** `GET /api/published-listings` accepts `sku` (exact match on the stored SKU, served by `idx_epl_sku`). The panel calls it with `storeSlug=all&status=active`; without `storeSlug=all` the list is limited to Blackline + Salvage.
- **Limits:** the panel reads the published-listings mirror, which syncs weekly, so a listing made in the last few days may not be in it yet.
- **Checks:** browser check against a mock API (panel lists two stores with links on their own eBay sites; "Publish to more stores" opens the Publish dialog); `tsc` clean for frontend and backend.

## 2026-12-20 — Shipping weight band: the part's own policy family only breaks ties (released 2026-12-20: main `91b805b8`; backend `bandall-91b805b8-20261220` 15:44 UTC)

- **Bug:** `pickNearestWeightBandPolicy` searched only the requested profile's own name family ("BLAP shipping policy …") whenever the account had any policy of that family. K. Southern Cross Auto Parts - AU deleted all but one of its BLAP bands on eBay on 2026-12-20 (9 KG kept), so after a re-sync every part over 9 KG would have been blocked as too heavy and 2–3 KG parts sent on the 9 KG policy (AUD 153.70).
- **Fix:** the smallest band at or above the part's weight across all the account's weight-banded policies; the same family only wins between bands of equal weight. Too heavy now means heavier than every band on the account.
- **Data (prod, Southern Cross EBAY_AU, 15:38 UTC; backups `sc_au_policy_backup2_20261220`, `sc_au_mp_backup2_20261220`):** a test publish of BMW-X5-4619-EN-H at 15:28 UTC failed with eBay 21917327 because Omni's policy copy (synced 00:01 UTC) still held 17 shipping policies eBay no longer has, including the 15 KG band used and the 3 KG store default set at 07:49. Re-synced from eBay's Account API (39 → 22 shipping, 2 payment, 4 return unchanged) and default shipping set to 262105806017 "Salvage Speedpak shipping policy - 2.1 to 4KG" (AUD 70, owner choice).
- **Tests:** `shipping-weight-band.util.spec.ts` (3 new, on the account's real list; they fail on the old rule); `npx jest src/integrations/ebay` 223/223.

## 2026-12-20 — Catalog search: a whole SKU is looked up directly (released 2026-12-20: main `5f61a685`; backend `skufast-5f61a685-20261220` 15:16 UTC; index built 15:15 UTC)

- **Bug:** a typed Catalog search compares the text with every listing's title and SKU by fuzzy (trigram) similarity, which reads all ~102k `listing_records` rows, and the page sends three such requests per search (list, filter counts, suggestions). On 2026-12-20 a search for BMW-X5-4619-EN-H took 42 s (list), 41 s (counts) and 19 s (suggestions) while the server was short of CPU, so the list still showed the previous results when the user clicked Publish.
- **Fix:** when the query is one token that is exactly an existing SKU (any listing not deleted), `SearchService.search`, `dynamicFacets` and `suggest` match only that SKU and SKUs that start with it (`listings/utils/sku-fast-path.ts`). New index `idx_listing_records_lower_sku` on `lower("customLabelSku") text_pattern_ops` (migration `1794100000000-ListingRecordsLowerSkuIndex`, `CONCURRENTLY`) serves the check and the match. Free text and partial SKUs keep the fuzzy search.
- **Measured on prod data (read-only, before the index):** the list query for BMW-X5-4619-EN-H took 8.2 s on the fuzzy path and 0.14 s on the SKU path, returning the same listing.
- **Tests:** `sku-fast-path.spec.ts`; `npx jest src/listings` passes.

## 2026-12-20 — Publishing keeps the store's default return policy (released 2026-12-20: main `0bc0a9ca`; backend `retdef-0bc0a9ca-20261220` 13:30 UTC)

- **Bug:** when no return policy was asked for (no part profile, nothing picked in the Publish dialog), `ListingBuilderService` did not use the store's default return policy. It ran its own picker over all of the account's return policies and took eBay's default or the first one listed. On K. Southern Cross Auto Parts - AU the check showed "Salvage Auto Parts Return Policy (Free 4 Buyer - Temp- 1/5/26)" (seller pays return shipping) instead of the default set that morning, "(Free Domestic, Paid Intl)" (30 days, buyer pays). Every store and marketplace was affected where the default was not also the picker's first choice.
- **Fix:** the store's default return policy is used whenever it is in the policy cache, on that marketplace and, where eBay's US P&A rule applies (new / new other parts on eBay US / Motors), compliant with it. Only otherwise does the builder pick one, as before. A named or hand-picked policy is unchanged.
- **Tests:** `listing-builder.service.spec.ts` ("store default return policy": AU default kept, Motors used-part default kept, Motors new part still swapped to a compliant policy, picker used when the default is not cached).

## 2026-12-20 — Publish dialog: policies start on "Automatic"; store default names fixed (released 2026-12-20: main `2a563ace`; backend `polauto-2a563ace-20261220` 08:40 UTC, frontend `polauto-2a563ace-20261220` 08:43 UTC)

- **Bug:** the Auto Parts Publish dialog pre-selected shipping, return and payment policies and sent them as a fixed choice. When the part's own profile was not on the store, it used the store's "default" name, which `GET /api/stores/by-channel/ebay` took from whichever policy of each type was listed last. On K. Southern Cross Auto Parts - AU that meant "GearBox BLAP 800$" shipping (AUD 1,237.97) and "Auction Style Listing" payment, overriding the store defaults set that morning and the nearest-weight-band rule. Single-item publishes to any store were affected; bulk publishes send no names and were not.
- **Fix:**
  - `StoresService.getStoresByChannel` returns the names of the marketplace row's default policy ids.
  - The dialog's three selectors start on **Automatic** and send nothing; the backend then uses the part's own profile, its nearest weight band (shipping) or the store default. A policy picked by hand is still sent.
  - "Check before publishing" lists the shipping, return and payment policy each store would get (`policies` in the `POST /api/ebay/listings/check` result; `ListingBuilderResult.policyNames`).
- **Tests:** `stores.service.by-channel.spec.ts` (default names), `listing-builder.service.spec.ts`, `ebay-multi-store-listing.service.spec.ts`. `stores.service.spec.ts` fails 10/10 on main before this change too (not touched).

## 2026-12-20 — R36 investigation: bulk quantity updates vs live listings (docs only, no eBay writes)

- **Quantity:** the one prod use of `bulk_update_price_quantity` for quantity (2026-12-12 fashion takedown, 251 EBAY_US offers to 0) reached the live listings and they are still at 0. Omni's stock sync has never pushed (flag off) and the sale sync has only changed quantity through Trading so far. A bulk quantity change on an eBay Motors offer is untested.
- **Price drift found:** offers and live listings disagree on about half of sampled GMCadiFordRover and Salvage Auto Parts Inventory listings (live 93.99, offer lower), some Primemotive and some Primewardrobeusa listings (live = offer × 0.90). A bulk call that eBay refused with 25019 still changed the offer. Any later `PUT /offer` would push those offer prices live.
- Details, sample counts and the proposed read-back / `PUT /offer` fallback: KNOWN_ISSUES R36.
- **Later the same day (owner's yes):** 2,260 drifted Inventory offers were set to their live listing price:
  - Stores: GMCadiFordRover 416, Salvage Auto Parts 782, Primemotive 1,062.
  - The update was price-only `bulk_update_price_quantity`, 16:04–16:39 UTC, with every offer backed up first. All 2,260 offers now match the live price.
  - A GetSellerList rescan confirmed every live price unchanged.
  - Primewardrobeusa was left out because its running markdown explains the gap.
  - Nothing changed for buyers. A later `PUT /offer` re-save on these listings no longer changes their price.

## 2026-12-20 — Southern Cross AU publishes again; shipping falls to the nearest weight band (released 2026-12-20 07:47 UTC, backend `shipband-39d6929b-20261220`)

- **Cause:** every publish to K. Southern Cross Auto Parts - AU failed with eBay 21917327 "invalid shipping policy" (1,844 targets, 2026-12-12 to 12-14).
  - Its EBAY_AU default policies (`ebay_account_marketplaces`) were three ids copied from VW & RR's US account on 2026-07-20 (`250508275026` shipping, `245659297026` payment, `250507997026` return), which eBay rejects on that account.
  - Parts could not use their own shipping profile either: Omni matched names exactly, and Southern Cross only has eBay's renamed copies ("BLAP shipping policy 3 KG / 7DC5 / AE / Free/0d / A / 0F3FC0").
- **Code (`ListingBuilderService`, new `shipping-weight-band.util.ts`):** when a part's shipping profile is not on the account by name, the account's **nearest weight band at or above** the part's weight is used. The band is read from the policy name (e.g. "3 KG", "2.1 to 4 KG", "1-1.99kg"), preferring the same family ("BLAP shipping policy …"). The chosen policy's own name is passed to the eBay call.
  - A part heavier than every band on the account is **blocked** with a clear message instead of using a default (owner decision).
  - A profile with no weight in its name (e.g. "Flat: ExpeditedShippingFromOutsideUS $29.00") still uses the account default, as before.
  - Applies to every store; stores whose policy names match exactly are unchanged.
- **Data (prod, done 07:49 UTC; backup table `sc_au_policy_backup_20261220`):** Southern Cross's EBAY_AU defaults set to its own policies. Shipping becomes "BLAP shipping policy 3 KG / 7DC5 …" (AUD 70.79, the commonest band). Payment becomes "Salvage Auto Parts payment Policy". Return becomes "Salvage Auto Parts Return Policy (Free Domestic, Paid Intl)".

## 2026-12-20 — R35 data fix: AU / DE listings repriced on eBay (no code change)

- **What:** before slice 4, publishing sent a US row's US-dollar price to eBay AU and DE stores unconverted (KNOWN_ISSUES R35). With the owner's yes, the listings still live at the wrong price were revised on eBay to the shared USD base converted by the D1 rates (`listings/utils/marketplace-price.ts`).
- **Done:** 285 listings, each read live first and back afterwards: 199 on outbackprecisionspecialists AUS (×1.55), 83 on K. Salvage Dismantlers - DE (×0.92), 3 on Parts Bazar 360 eBay US (AU number back to the USD base). 1,083 of the affected listings had already ended on eBay and were not touched.
- **Backup:** prod table `r35_price_backup_20261220`.
- **Later the same day (owner's yes):** 178 older US listings on BLACKLINEAUTOPARTS and Salvage Auto Parts at a flat 93.99 were lowered to the USD base (USD 16,730.22 → 11,845.78), all verified live. 101 of them are Inventory API listings that only took the price when the offer was re-saved (`PUT /offer`); `bulk_update_price_quantity` left them unchanged (new KNOWN_ISSUES R36).
- **Also the same day (owner's yes):** the 231 K. Salvage Dismantlers - DE listings repriced by hand to 87.99 were lowered to the rule price 86.47 EUR (EUR 20,325.69 → 19,974.57), all verified live (backup group `C`).

## 2026-12-20 — Phase 3 slice 4: one Publish dialog for Auto Parts (released 2026-12-20: main `ce652323`; backend `p3s4-ce652323-20261220` 04:10 UTC, frontend `p3s4-ce652323-20261220` 04:14 UTC)

- **One dialog, one path:** Catalog's row and bulk Publish, the product editor and the old eBay wizard URL all open the same Publish dialog. Every eBay publish, for one listing or 500, runs as one durable job (`POST /api/ebay/listings/publish-bulk`).
  - The single-item direct path (`POST /api/channels/ebay/publish` from the browser) is no longer called by the app.
  - The wizard page (`/auto-parts/catalog/products/:id/publish/ebay`) is retired. Its URL, and PIM's "Validate for eBay" and the SKU page's "Publish to eBay" links, open the product editor with the dialog (`?publish=1`, keeping `?storeId=`).
- **Each store gets its own marketplace version (owner decision D6):** for Auto Parts, a store on another marketplace now gets that SKU's AU / DE / US row, with its own title and its price in that currency (`CatalogPublishResolverService.resolveForMarketplace`).
  - When the SKU has no row for that marketplace, the selected row is used and its price is converted through the US-dollar base (AU ×1.55, DE ×0.92; GB still uses `EBAY_FX_USD_GBP`).
  - **Before:** the selected row went out to every store unconverted. Over the 60 days to 2026-12-20, 591 US rows went to eBay AU and 1,416 to eBay DE at their US-dollar number, and 288 AU rows went to eBay US. See KNOWN_ISSUES R35.
  - Fashion and Business & Industrial pricing is unchanged.
- **R31 fixed:** the product editor publishes the version on the open tab, not the row the page was opened with.
- **Per-store price, quantity and title overrides removed from the dialog (D7):** they went against the shared price/quantity rule (D1) and were not used.
- **Check before publishing (D8):** for one listing, the dialog runs `POST /api/ebay/listings/check`. That is the publish worker's validation and a read-only listing build per store, and it shows what each store would get (version, title, price and currency) and any blockers. Nothing is sent to eBay.
- **Bug fix:** `publish-bulk` dropped the dialog's shipping / return / payment choices (`requested*PolicyName`, `storePolicies`). It now passes them to the job, as the Fashion and B&I endpoints already did. Bulk publishes from Catalog still send none, so each listing keeps its own policies.
- **Editor:** each version's eBay category is saved on that version (`PATCH /api/listings/:id/product` accepts `listing.categoryId`; the US version also sets the product master). Before, the editor's category box applied only to that one publish. The editor's store picker now only chooses which store's policy lists the edit form offers.

## 2026-12-19 — Phase 3 slice 3f-3: retire the workbench list and editor endpoints (released 2026-12-20 03:29 UTC: main `166bf847`, backend `p3s3f3-166bf847-20261220`)

- **Removed backend routes** (they now answer 404; `GET /api/inventory/listings` answers 400 because the path falls through to `GET :listingId`):
  - `GET /api/inventory/listings` and `/listings/facets`;
  - `GET /api/inventory/filters/{brands,makes,models,categories}`;
  - `DELETE /api/inventory/listings/:listingId` and `POST /api/inventory/listings/bulk-delete`;
  - `GET/PUT /api/inventory/:id/editor` and `POST /api/inventory/:id/publish`.
- **Removed backend code:**
  - `InventoryEditorController`, `InventoryEditorService` and `InventoryPublishService`;
  - the workbench service's list, facets, filter-value and delete methods with their helpers (the service is 1,029 lines shorter);
  - `InventoryListingsQueryDto` and its sort constants.
- **Removed frontend code:** the unused `src/lib/inventoryPublishApi.ts`. It had no importer, so the shipped bundle does not change.
- **Why it is safe:**
  - Catalog's Intake view (3f-2) replaced the list, and the 3e editor replaced the editor.
  - Prod logs over the 14 days before removal: list 93 and facets 94 calls, all from the old Workbench page and none after the Intake view went live. Every other removed route: 0.
  - Closes KNOWN_ISSUES R32.
- **Kept:** the detail, image, enrichment, part-lookup, send-to-catalog/pipeline and stock-ledger routes.
- **`inventory.delete`:** stays in the permission registry but no longer guards a route.
- **Checked:**
  - Backend typecheck and frontend typecheck.
  - Inventory and listings tests: 77 passed. Full backend jest: no new failures (the same 6 suites fail on main).
  - **Boot test against prod's schema:** the app starts and maps 27 inventory routes, none of the retired ones; each retired route answers 404/400; the detail route and `GET /api/listings/search?origin=add_part&include=intake` still answer.

## 2026-12-19 — Phase 3 slice 3f-2: Catalog's Intake view replaces the Workbench tab (released 20:26 UTC: main `4acb2d78`, frontend `p3s3f2-4acb2d78-20261219`)

- **One list:** Catalog has two views, **All products** and **Intake** (`/auto-parts/catalog?view=intake`). Intake lists parts entered with Add part, with the Workbench's columns:
  - storage location, editable inline (one save through `PATCH /api/listings/:id/product`);
  - validation (missing fields);
  - enrichment status;
  - fitments.

  It also has the Workbench's filters: fewer than 2 photos, enrichment status, weight range. **Send to catalog** is in the More menu (`inventory.enrich`). Photos uploaded from Intake still start enrichment.
- **Workbench retired:** `/auto-parts/inventory` redirects to the Intake view. The Workbench tab, its menu alternative and `InventoryManager` / `InventoryFilterBar` / `InventoryFilterSidebar` are removed, with the list hooks only they used. Add part and Fitment links point to Intake.
- **Access:** nobody loses access. On prod every role with `inventory.view` also has `catalog.view`, and no role's sidebar hides Catalog while showing Inventory.
- **Bug fix (URL filters):** `useUrlFilters` merges URL updates into the address bar's real query. Catalog's filter sync also writes the URL with `history.replaceState`, which the router does not see, so a second filter change could drop the first from a shareable link.
- **Frontend only.** It uses the search parameters released in 3f-1.
- **Checked:**
  - Typecheck and production build.
  - **Browser against a mock API:**
    - the old URL redirects to Intake;
    - the request carries `origin=add_part&include=intake` and each filter;
    - the location edit sends one save with the row version;
    - Send to catalog reports a partial failure;
    - switching back to All products resets an Intake-only sort and restores the normal columns;
    - no console errors.

## 2026-12-19 — Phase 3 slice 3f-1: the Catalog search takes over the workbench list's data (released 20:08 UTC: main `c641a785`, backend `p3s3f1-c641a785-20261219`)

- **New search parameters** (backend only; nothing on screen changes yet). `GET /api/listings/search` and its facets accept:
  - `origin`, `missingPhotos=1`, `minWeight` / `maxWeight` and `enrichment`;
  - the sorts `location_*`, `validation_*`, `enrichment_*` and `fitments_*`;
  - `include=intake`, which adds photo count, missing fields, enrichment status, fitment count, weight and version to each row.

  This is the data the Intake view (3f-2) needs to replace the Workbench tab.
- **One definition:** missing-field, enrichment-status and photo rules moved from the workbench service to `listings/utils/intake-fields.ts`, used by both lists. The workbench's own list output is unchanged (compared on a prod copy).
- **Faster Catalog list:** the SKU-grouped query picks the page on narrow rows, then loads full columns for that page only.
  - **On prod:** the default Auto Parts list query takes ~0.9 s instead of 4.7 s.
  - **On a local copy of prod data:** most sorts ran 2–3× faster.
  - **Results:** identical for 24 request shapes (totals, rows, order).
- **Not changed:** text search. Trigram indexes were tried and did not help; see KNOWN_ISSUES R33.
- **Checked:**
  - Typecheck.
  - New unit tests for the shared rules and the DTO.
  - Full backend jest: no new failures (the same 6 suites / 32 tests fail on main).
  - Main and this branch run side by side on a copy of prod listing data: list and facet output compared.
  - The Intake fields of 40 rows matched the workbench detail endpoint.
  - The SQL versions of the rules matched the JS versions on all 92,565 live rows.

## 2026-12-20 — Phase 3 slice 3e: one product editor (released 2026-12-19 19:23 UTC: main `ec342dd7`, frontend `p3s3e-ec342dd7-20261219`)

- **One editor:** `/auto-parts/catalog/products/:id` (`CatalogProductDetail`) is the only full product editor. Owner decision D4 (2026-12-20).
- **Retired, with redirects to it:**
  - `ListingEditor` (`/auto-parts/listings/:id/edit`): demo placeholder content and a broken AI generate.
  - `InventoryListingEditor` (`/auto-parts/inventory/:id/edit`): no traffic in 14 days, unlinked since 3d.
  - Their helpers: `MarketplaceVersionEditor`, `StorePolicySelector`, `PublishActionBar`, `lib/listingGenerationApi.ts`, and `useListingEditor` / `useSaveListingEditor` in `lib/inventoryApi.ts`.
- **Moved into the product editor:**
  - **One tab per marketplace version,** always shown (US/AU/DE); the Edit button names the version ("Edit AU version").
  - **Condition** is editable per version. It is sent as `listing.conditionId` in `PATCH /api/listings/:id/product`, and the preview shows it.
  - **History (US/AU/DE)** link to `/auto-parts/listings/:id/history` for the version shown.
  - **"Someone else saved this version" (409):** the message now has a **Reload latest** button. It fetches the latest version and keeps your edits in the form, so the next save uses the new version number.
- **Safer editing:**
  - **Tab lock:** while there are unsaved edits, the other marketplace tabs are locked. Before, switching tabs mid-edit sent the edits to the other version.
  - **Field-ownership hint:** a note in edit mode says which fields belong to this version and which are shared by every version (price typed in this version's currency).
  - **Permissions:** the Edit button needs `listings.update`. Without `catalog.update`, a change to brand, part numbers or other shared specifics is stopped before saving, with a message, instead of a server 403.
- **Frontend only.** The backend editor endpoints (`GET/PUT /api/inventory/:id/editor`, `POST /api/inventory/:id/publish`) have no UI caller any more and are listed in `docs/context/KNOWN_ISSUES.md` for removal with 3f.
- **Checked:**
  - Typecheck and production build.
  - **Browser against a mock API:**
    - both old URLs redirect;
    - an AU edit saves condition and title to the AU row only, with the US tab locked meanwhile;
    - a forced 409 shows Reload latest, and the retry goes out with the new version;
    - without `catalog.update`, a brand edit is stopped before any request.

## 2026-12-19 — AU/DE prices: inline-enrich converts, prod rows repaired (released 16:37 UTC: main `969787d7`, backend `aude-969787d7-20261219`)

- **Bug fix, inline enrichment (`InventoryWorkbenchService.inlineEnrichListing`):** an AU or DE version made from the US intake row copied the US price unconverted. It now stores the US-dollar base converted at the Seller Hub rates (AU ×1.55, DE ×0.92) through the new `marketplacePriceFields` helper in `backend/src/listings/utils/marketplace-price.ts`; with no base price or no known rate it leaves the price empty instead of copying the US number. AU/DE generation there is still switched off (`MARKETPLACES = ['US']`), so this only matters once it is switched back on.
- **Prod data repair (2026-12-19, approved by the owner):** the "Not repaired here" rows from slice 3c were traced. They were not overwritten by the price sync: 590 AU rows were created unconverted by inline enrichment in July 2026 (`sourceFileName = inline-enrich-au`), and 17 AU + 17 DE Audi drafts came unconverted from the 2026-07-01 Category-Listings files. All 624 rows whose price equalled a single US price were set to US ×1.55 / ×0.92 with `version` bumped; backup and undo source in prod table `price_fix_backup_20261219`. No eBay listing changed: none of these rows is linked to an eBay AU/DE listing. Left for review: 35 kit-variant rows (`MRC-C350-8867-*`, `TOY-CAM-9731-EL-*`) whose US prices look shuffled, 14 AU rows whose US SKU has a $100 placeholder twin, and rows with no US version. 339 of the repaired AU rows carry a US eBay item id (publish stamps it on the source row), so republishing from them would send the AU price to the US listing.

## 2026-12-19 — Phase 3 slice 3d: one part detail panel for Catalog and Workbench (released 19:04 UTC: main `1880a246`, frontend `p3s3d-1880a246-20261219`)

- **One panel:** Workbench rows now open the same part detail panel as Catalog (`CatalogInventoryDetailModal`, heading renamed "Part details"). The old Workbench panel (`inventory/InventoryDetailModal.tsx`, 1,109 lines) is removed.
- **New sections** in that panel (`catalog/ListingInsightsSection.tsx`), carried over from the Workbench panel:
  - **Part numbers & details:** MPN, OEM #, UPC, ePID, category ID, features; the description is collapsible.
  - **Readiness:** missing required fields, the AI enrichment status (polled while it runs) with **Run AI enrichment / Run enrichment again** (`inventory.enrich`; this is the on-request enrichment from decision D3), and the pipeline job link.
  - **Where it is listed:** the US/AU/DE versions, and the live eBay store listings with their price in each site's currency. The old panel showed `$` for AUD and EUR prices.
  - **Fitments found for this part** (`part_fitments`), only when the catalogue fitment is empty.
- **Enrichment on upload:** opened from Workbench, uploads still start AI enrichment; opened from Catalog, they do not.
- **Cache refresh:** saves and photo edits in the panel now also refresh the Workbench list and the panel's Workbench section (before, the two panels' caches never refreshed each other).
- **Not reachable from the UI any more:** `/auto-parts/inventory/:id/edit` (the Inventory editor, no traffic in 14 days). Retiring it is decision D4.
- **Frontend only.**
- **Checked:**
  - Typecheck and production build.
  - Browser against a mock API: the panel opens from Workbench and from Catalog; all new sections render (AU store price as A$155.00); Run AI enrichment switches to the running stage; Workbench rows no longer open the old panel.

## 2026-12-19 — Phase 3 slice 3c: one save for the detail panel and editor, per field ownership (released 16:28 UTC: main `009a120b`, backend and frontend `p3s3c-009a120b-20261219`)

- **New `PATCH /api/listings/:id/product`.** The Catalog detail panel and the full product editor each save through it with one request, in one transaction, with the guards of `PUT /api/listings/:id`.
  - **Before:** the panel sent a listing PUT and then a product PATCH. The editor sent them the other way round.
- **Field ownership** (owner decisions 2026-12-19):
  - **Title, description and policies** belong to each marketplace version (D2). The US version (or the only version) also updates the product master.
  - **Before, there were overwrites:** a title edit, from the panel or the editor's AU/DE tab, overwrote every version's title. On prod, 2,528 of the 2,812 SKUs with several versions have distinct localised titles, and 1,862 have per-marketplace policies.
  - **Brand, part numbers, part type, placement, material, features and country** are shared by the SKU's versions and need `catalog.update`. Without it, the panel shows them read-only.
  - **Price and quantity** are shared per SKU (D1). The price is entered in the version's own currency and converted for the others at the Seller Hub template rates (AU ×1.55, DE ×0.92); `catalog_products.price` is the US-dollar base.
- **Bug fix, price sync (also bulk edit and the PIM):** a price change used to copy the same number to the AU and DE versions, so a US $100 price became AU 100 instead of AU 155. On prod (2026-12-19), AU rows sit at a median 1.55 × US, but 621 of 1,825 AU rows equal the US number, probably from that copy. **Not repaired here.** (Traced and repaired the same day, see the entry above: they were created unconverted, not copied.)
- **Photos are shared:** saving or reordering photos (Catalog panel or Workbench) updates `catalog_products.imageUrls` and every version of the SKU. Before, only one row changed. Only 28 of the 2,812 multi-version SKUs had differing photos.
- **No automatic enrichment from the Catalog panel (D3):** uploads there send `autoEnrich: false`. The Workbench / Add Part intake still starts enrichment at 2+ photos.
- **Product editor:** save errors are shown (they were silently dropped), including the 409 "changed while you were editing".
- **Unchanged:** `PUT /api/listings/:id` and `PATCH /api/catalog-products/:id` remain for other callers (PIM, MCP tools). The latter follows the same ownership rules.
- **Checked:**
  - Backend production typecheck; related jest suites (112 tests, 6 new or rewritten for the new rules).
  - Frontend typecheck.
  - A local copy of the prod schema with US/AU/DE versions of one SKU:
    - an AU save of AUD 310 set US 200 and DE 184, changing only the AU title and policy;
    - a US save moved its title, description and policy to the product master;
    - a stale version returned 409, and an unknown field returned 400;
    - a photo reorder on DE reached every version and the master.
  - Browser against a mock API: the panel sends one request with the right split; brand, part type and country are read-only without `catalog.update`.

## 2026-12-19 — Phase 3 slice 3a/3b: Workbench access scope; PIM and My Store product links fixed (released 15:52 UTC: main `38164438`, backend and frontend `p3s3a-38164438-20261219`)

- **Security fix (3a):** every `/api/inventory` route now checks organization, vertical and store access, the same rules as the Catalog endpoints.
  - **Before:** the Workbench list, facets and filter lists checked team only. The detail, delete, bulk-delete, photo, donor-vehicle, enrichment, part-lookup, send-to-catalog/pipeline, stock-ledger, allocation and editor/publish routes checked nothing.
  - **Effect:** the Auto Parts Workbench showed fashion and Business & Industrial rows (prod: 66,130 SKUs listed, 43,587 after the fix for a legacy-organization user). Its delete routes could soft-delete other organizations' rows.
  - **Now:** a listing outside the user's scope answers 404, as Catalog does. A batch with any such listing is refused whole.
  - **Code:** new `backend/src/inventory/inventory-access.service.ts` (raw-SQL and query-builder forms, plus `assertAccessible`) and its spec. `InventoryModule` now imports `AuthModule`.
  - **Still open:** `GET /api/inventory/alerts/low-stock` and `GET /api/inventory/duplicates/scan` return whole-database lists. Neither had traffic in 14 days on prod.
- **Bug fix (3b):** `/auto-parts/catalog/products/:id` also accepts a catalog product id.
  - **Before:** the links from Review & stock, Part lookup, PIM draft batches, PIM product review and My Store passed a catalog product id to a page that only looked up listings, so they showed "Listing not found".
  - **Now:** the page resolves the product to its SKU's listing and opens it. A product with no listing says so.
- **Checked:**
  - Backend production typecheck; `src/inventory` jest suites (38 tests, 9 new).
  - Frontend typecheck.
  - The scoped Workbench SQL run on prod as prepared statements in a read-only transaction (about 230 ms).

## 2026-12-19 — Phase 3 slice 7: VIN lookup and Motors readiness move out of Tools (released 15:15 UTC: main `89b26e3a`, frontend `p3s7-89b26e3a-20261219`)

- **VIN Lookup** becomes the **VIN lookup** tab next to Catalog and Workbench.
- **Motors CSV filters** becomes the **Motors readiness** tab under Product data, next to the other readiness pages.
- **Tools menu:** it is down to Image Drive and eBay Preview.
- **Motors readiness page:**
  - It no longer draws its own full-page background, padding or breadcrumb inside the app.
  - **Fix:** its Refresh and Reset buttons were dark text on dark buttons in light mode.
- **Unchanged:** URLs and role sidebar module keys. Frontend only.
- **Checked:** in a browser against a mock API: tabs and menu highlight on `/fitment/vin`, `/catalog/motors-filters`, `/catalog` and `/pim`; the Tools contents; button contrast. The production build passes.

## 2026-12-19 — Phase 3 slice 6: Product data and Stock tabs (released 15:06 UTC: main `4fbe5f52`, frontend `p3s6-4fbe5f52-20261219`)

- **Product data:** "Product Info (PIM)" and "PIM Operations" become one **Product data** menu entry with two tabs:
  - **Quality & readiness** (`/pim`): readiness, findings and enrichment for the PIM master.
  - **Review & stock** (`/catalog/pim`): review, daily production, store reconciliation and store drafts. Its heading "Auto Parts PIM" is now "Review & stock".
- **Stock:** "Stock" and "Stock Lookup" become one **Stock** entry, in a menu group now titled **Warehouse**, with two tabs:
  - **Warehouse stock** (`/stock`).
  - **Part lookup** (`/pim-stock`, heading was "PIM Stock Lookup").
- **Scope:** Fashion and B&I stock pages are unchanged. Links that named "Stock lookup" or "PIM Operations" now use the new names.
- **Unchanged:** URLs and role sidebar module keys. Frontend only.
- **Checked:** in a browser against a mock API (tabs, active tab and menu highlight on all four pages; no tab bar on Fashion stock), and the production build.

## 2026-12-19 — Phase 3 slice 2: Catalog and the Inventory workbench under one entry (released 14:58 UTC: main `a0bbc868`, frontend `p3s2-a0bbc868-20261219`)

- **One menu entry with tabs:** Catalog and Inventory now share one **Catalog** menu entry and a tab bar: **Catalog** (search, bulk edit, policies, publish) and **Workbench** (photos, storage location, part lookup, enrichment, send to catalog). Each tab has a one-line hint.
- **Rename:** the Inventory page is renamed **Workbench**, so it is no longer confused with warehouse **Stock**.
- **Shared tab bar:** new `components/layout/PageTabsLayout.tsx` is used by this and by Add products (which was refactored onto it, with no visible change).
- **Unchanged:** URLs (`/catalog`, `/inventory`, `/inventory/:id/edit`) and role sidebar module keys. Frontend only.
- **Deferred:** making the two pages one list is moved into slice 3. They use different backend queries, columns and detail modals, and the shared detail panel has to come first.
- **Checked:** in a browser against a mock API: tabs and hints on both pages, the menu highlight (Catalog on both; Add products and PIM Operations still win on their own pages), Add products after the refactor, and the production build.

## 2026-12-19 — Phase 3 slice 5: one "Add products" entry for the three intake pages (released 14:44 UTC: main `49934c6f`, frontend `p3s5-49934c6f-20261219`)

- **Tab bar:** Add Part, Pipeline and CSV Import now share one tab bar: One part, Spreadsheet pipeline and Catalogue file import, each with a one-line hint on when to use it, plus a link to Image Drive. It is `components/add-products/AddProductsLayout.tsx`.
- **Menu:** the three menu entries became one **Add products** item in the Products group, and the separate "Add products" group is gone.
  - New `NavItem.alternatives` in `Shell.tsx`: an entry shows when any of its pages is allowed, links to the first allowed one, and is highlighted on all of them.
  - Role sidebar settings keep working through the existing module keys.
- **Unchanged:** the three pages keep their URLs, so `/pipeline?job=` and every existing link still work. Frontend only.
- **Checked:** in a browser against a mock API: the tabs, the active tab and its hint on all three pages, the menu highlight (including `?job=`), Catalog unaffected, and the production build.

## 2026-12-19 — Phase 3 slice 1: Bulk Actions folded into Catalog (released 14:34 UTC: main `a0f00491`, backend and frontend `p3s1-a0f00491-20261219`)

Plan: `docs/audits/2026-12-19-phase3-plan.md`.

- **Catalog › select rows › Bulk edit**: price (set, markup %, markdown %), category and status. It works on any selection, not just the first 100 rows the old page loaded.
- **`/auto-parts/bulk-actions` retired:** it redirects to Catalog and is gone from the menu and the role sidebar list.
- **Fix:** markup/markdown % never worked. The page sent `_priceAdjust`, which the DTO rejected. `POST /api/listings/bulk` now takes `priceAdjust: { mode, percentage }` and prices each listing from its own current price, rounded to cents. A listing with no price is reported as not changed.
- **Fix:** a bulk price or quantity change now behaves like a single edit. It updates `startPriceNum` in memory and copies the value to `catalog_products` and the SKU's US/AU/DE siblings. Bulk edits used to skip this, so the catalogue price and siblings fell behind.
- **Bulk bar labels:** the "Edit" button, which opened the export-template dialog, is now "Export selected". The panel says plainly that these edits change Omni's records, not live eBay listings.
- **Tests:** 3 new `bulkUpdate` tests and 4 price-maths tests. Listings and RBAC suites: 32/32. Both builds pass.
- **Checked:** in a browser against a mock API, the 10% markup sends `priceAdjust` and shows the result, and the old URL redirects.

## 2026-12-19 — Phase 2 bug fixes (released 13:56 UTC: main `83caf6e0`, backend and frontend `phase2-83caf6e0-20261219`; 50 `EBAY-*` rows deleted, backup `vin_ebay_rows_backup_20261219`)

From the audit's bug list (`docs/audits/2026-12-19-app-coherence-audit.md` §6):

- **VIN lookup no longer saves other sellers' eBay items into the catalogue.**
  - When none of our listings matched a VIN, `EbayVinSearchService` used to write up to 50 eBay Browse results into `listing_records` (SKU `EBAY-<itemId>`, origin `pipeline_import`, no organization). They then showed in Catalog and Inventory as our own drafts. 50 such rows exist on prod.
  - Results are now returned for display only, cached in memory for 24 h per VIN. The page shows an amber "not in your catalogue" notice and links each title to eBay.
  - The 50 rows are removed at release time, backed up first.
- **eBay Preview** no longer PATCHes `catalog_products` by SKU in the background on every edit. That call silently overwrote catalogue title, price, images and fitment with values from an uploaded file. Edits now stay in the file you download.
- **Bulk Actions:** the "Image Ops" action is removed. Its three operations called `POST /api/listings/bulk-image-ops`, which never existed, so every click failed.
- **Change-password page:**
  - One shared `ChangePasswordPage` (was `FashionPasswordPage`) with each workspace's label, colour and return path.
  - Parts Search users went to `/fashion` after saving. `ProtectedRoute` now sends them to `/parts-search/change-password`.
  - Auto Parts is no longer pink.
- **Fitment page** (`/auto-parts/fitment`) takes `?listing=<id>`. Without one it explains where fitment is set, instead of a form that posted to an empty listing id.
- **Tests:** new `ebay-vin-search.service.spec.ts` (4 tests); fitment suites 72/72. Backend and frontend builds pass.
- **Checked:** in the browser against a mock API (VIN results notice and link, Fitment page, Bulk Actions, password page on all three paths).

## 2026-12-19 — Auto Parts menu grouped by job (Phase 1; released 13:36 UTC: main `aa6f8a86`, frontend `nav-aa6f8a86-20261219`, built on the live frontend, so item locations are still off)

- **Groups:** the Auto Parts sidebar was one flat list of 32 items. It is now grouped: Products, Add products, Selling, Stock, Tools, Assistants, Other workspaces and Admin.
- **Collapsible groups:** Tools and Admin start closed and open on their own when the current page is in them. The open/closed choice is saved per browser.
- **Admin icons:** the 7 admin items that all used the same gear icon now have their own.
- **Active item:** only the most specific match is highlighted. CSV Import no longer lights up Catalog too.
- **Fitment page:** `/auto-parts/fitment` is out of the menu because it cannot load without a listing. The route still works.
- **Workspace switcher:** it lists Parts Search (needs `dashboard.view`).
- **Unchanged:** paths, module keys and role sidebar settings stay as they were. Frontend only: no backend, API or permission change.
- **Checked:** in the browser against a mock API, on desktop and mobile: groups, the active item, collapse state across a reload, the switcher, and Admin opening on admin pages.

## 2026-12-19 — Phase 0 cleanup: unused features removed, dead code and repo clutter out (released 13:21 UTC: main `caa1e521`, backend and frontend `phase0-caa1e521-20261219`, cleanup only — item locations and the Trading liveness pass still not live)

From the whole-app audit `docs/audits/2026-12-19-app-coherence-audit.md`. The owner chose the removals; each feature had 0 rows on production and no API traffic in 14 days.

- **Removed features** (backend module, routes, queues, permissions, pages):
  - Motors Intelligence and its Review Queue (`/api/motors-intelligence/*`, queue `motors-pipeline`, `/auto-parts/motors*`). The `ebay_category_mappings` entity, still used by publishing, moved to `channels/ebay/entities/`.
  - Legacy Ingestion (`/api/ingestion*`, queue `ingestion`, `ingestion_jobs` / `ai_results`, `ingestion/ai/`). Its screen was a client-side mock. The spreadsheet Pipeline in the same folder is unchanged.
  - Automation rules (`/api/automation-rules`). Rules could be saved but nothing ever ran them.
  - Listing templates (`/api/templates`). `/api/listings/generate*` no longer accepts `templateId`.
  - Old links to removed pages redirect to `/auto-parts`.
- **Migration `1794000000000-RemoveUnusedFeatures`:**
  - Deletes the 10 removed permissions (`ingestion.*`, `motors.*`, `automation.*`, `templates.*`) and their role assignments. The registry sync never deletes keys, and saving a role rejects unknown keys.
  - Drops the 13 tables of those features only if all are empty. Otherwise it keeps them all and logs a NOTICE.
  - Checked on production 2026-12-19: all 13 empty, and no other table references them.
- **CSV Import "Delete everything" removed:** `POST /api/catalog-import/clear-all` and its dialog. It deleted every `listing_records` row, not just imports. `catalog.clear` still guards the other catalogue maintenance endpoints.
- **Auto Parts header:**
  - The search box (no handler), the bell's always-on red dot and the hardcoded "Systems Operational" badge are gone.
  - The bell links to Notifications and shows the live unread count, and the Notifications sidebar item was dropped.
  - The sidebar has 32 items (was 38).
  - The Dashboard lost its "Ingestion Pipeline" and "Demo Mode Activity" cards.
  - The listing editor no longer shows a fake "AI Generated Content … Confidence Score: 94%" banner (94 was hardcoded).
- **Dead code removed:**
  - 18 unused frontend files (3,131 lines).
  - `EbayTradingPublishService` (never registered), `OpenAiQueueService` and queue `openai`, `CrossReferencePipeline`.
  - Queues `ebay-listing-validation` / `ebay-listing-revision` (no producer or consumer).
  - `ExportRuleController` (only reachable at `/api/api/export-rules`).
  - Crons `listing-refresh-48h` (enqueued a job nothing handled) and `channel-inventory-sync` (returned 0 for both channels).
- **Fix:** `FeatureFlagController` is served at `/api/feature-flags`. It declared `api/feature-flags` and so answered only at `/api/api/feature-flags`.
- **Security:** JWTs are read from the Authorization header only. The `?token=` exception existed for the removed Motors progress stream.
- **Repo:**
  - Committed build output `.rel/` (2,166 files, ~16 MB) removed and ignored.
  - Removed the empty shell-typo files `1`, `cd` and `{console.error(e)`, and `now()`, a psql dump of store names.
  - Removed one-off root files, `backend/backend/`, 4 copies of one CSV in `backend/uploads/`, and a committed `__pycache__`.
  - 46 unreferenced one-off scripts moved to `scripts/archive/`, and 24 backend-root SQL and `.cjs` one-offs to `backend/scripts/archive/` (READMEs explain).
  - `SellerPundit_API_Reference.docx` moved to `docs/reference/`.
  - The eBay template spreadsheets and the MVL folder stay; `docker-compose.yml` mounts them.
- **Tests:**
  - Backend build and frontend build pass.
  - Backend jest: 160 suites pass. The same 6 suites (32 tests) fail on untouched `main` 08fef6dc and on this branch: ebay-publish, stores, cleanup processor, image processor, fitment-discovery, single-listing-form.
  - UI checked against a mock API: sidebar, bell link and count, redirects, CSV Import without the delete dialog, listing editor without the template picker.

## 2026-12-19 — Item locations: where each part sits, imported from SellerPundit / SalvageOS (not released)

- New **Item locations** tab in Warehouse stock (`/auto-parts/stock?tab=locations`, also Fashion and B&I): search by SKU, part number, title, bin or batch; filter by warehouse, "no bin yet", "changed here"; open a row to move it (warehouse, bin, batch, note) with full history; add a location by hand. Works without stock setup.
- **Import from SellerPundit**: the location export CSV (and optional storage-structure JSON) is read in the browser and sent in 1,000-row batches; a dry-run check shows what will change before anything is saved. Upsert by SellerPundit mapping id; locations changed in Omni Core are kept unless the import is told to replace them. SellerPundit warehouses / racks / shelves / bins become Omni warehouses and bins, linked by SellerPundit id.
- New tables `item_locations`, `item_location_events`; `external_source` / `external_id` on `warehouses` and `warehouse_locations` (migration `1793900000000-CreateItemLocations`, additive). New routes `/api/stock/item-locations/*` (read `stock.view`, edit `stock.move`, import `stock.warehouses.manage`; import routes have their own rate limit). No new permission.
- **Never changes stock**: locations are not stock ledger rows, so importing or moving one changes no on-hand quantity, catalogue or listing quantity, or channel sync (decision in `docs/decisions.md`).
- PIM Stock Lookup shows each match's item locations (`POST /api/pim/lookup` → `locations[]`).
- Measured locally with the 2026-12-19 export (148,276 rows): full import ~25 s; a repeat import changes nothing. Production has not been touched.
- Tests: `item-locations.int.spec.ts` (7), `item-locations.service.spec.ts` (3), `pim.int.spec.ts` now checks locations; all stock and PIM suites pass; the migration ran in sequence after all 99 earlier migrations on an empty PostgreSQL 16.

## 2026-12-19 — PIM: daily catalogue sync and a disk-safe source refresh (released 11:01 UTC: main `2b21d74a`, backend and frontend `pimsync-2b21d74a-20261219`; fix `554087c2` as backend `pimsync2-554087c2-20261219` at 12:08)

- New `backend/src/pim/pim-catalog-sync.ts`: automotive `catalog_products` whose SKU is not in PIM are added (source `catalog-sync`, through the importer's normalizer, catalogue condition, stock bucket by the 2026-12-14 rule), and catalogue-origin PIM products (`catalog-sync`, `catalog-db-…`) are rewritten when their catalogue row changed. Enriched values and existing stock buckets are kept; export-file products are not touched.
- Daily at 01:30 UTC (`pim-daily-sync`, `PIM_DAILY_SYNC_CRON`): sync, source refresh, analysis, as one run with trigger `daily`. Manual "Re-run analysis" and `pim:run --refresh` do the same.
- Fix: the source refresh runs in 10,000-product slices, one transaction each, outside the analysis transaction, with a free-disk check (`PIM_MIN_FREE_DISK_GB`, 8) and `temp_file_limit` (`PIM_TEMP_FILE_LIMIT`, 5GB). The one-transaction rebuild failed on production on 15 and 16 Dec with "No space left on device", so PIM's catalogue data was stuck at 13 Dec. Same-part fitment is copied only from a donor's own sources, so slices give the same rows as one rebuild. The import script uses the slices too.
- Fix: `pim:import --prune` no longer deletes products that came from the catalogue (the risk noted on 2026-12-14).
- Fix (found on the first production run): the batch query looked up each row's PIM SKU by `upper(sku)`, which has no index, so every row scanned the PIM table (77 s per 300-product batch); the SKU now comes from the candidate query. Updated products keep their feed (`catalog-db-…` stayed `catalog-db-…`; the first run had relabelled 2,142 of them `catalog-sync`; they were set back by SQL the same hour).
- First production run (11:01–12:05 UTC): 343 added, 2,142 updated; sources refreshed in 13 slices with no disk error; catalogue data now covers 50,360 PIM products (was 34,343). eBay ready 30,350 (was 32,626): fresher eBay compatibility lists flag 5,573 more products whose fitment is wider than the title.
- Runs are taken as dead after 3 hours instead of 30 minutes. The PIM page header shows when the catalogue was last synced; "from <file>" names the last export file only.
- Measured on production before the change (read-only, 2026-12-19): 343 automotive catalogue SKUs created since 14 Dec are not in PIM; 2,239 catalogue rows of PIM SKUs changed since the last refresh; 409 catalogue rows have no SKU and are never synced.

## 2026-12-19 — `mcp.write` for fashion_admin (released 07:44 UTC: main `46802502`, backend `mcp7-46802502-20261219`)

- User request: fashion admins may let AI assistants make changes. Granted on prod by SQL (2 active users) and added to the registry defaults of `mcp.write`, because `fashion_admin` is not a customized role and the startup sync removes any permission that is not a default.

## 2026-12-19 — "AI approvals" in the menus (released 06:12 UTC: main `51ba9a8e`, backend and frontend `mcp6-51ba9a8e-20261219`)

- The auto-parts, fashion and Business & Industrial menus link to `/ai-approvals` for users with `mcp.write`. The auto-parts item uses sidebar module key `ai-approvals` (added to `SIDEBAR_MODULE_PERMISSIONS` and the Permissions page's per-role sidebar list). The approvals page has a "Back to Omni Core" link.

## 2026-12-19 — Live fitment revise: part-number check for synced listings (released 05:58 UTC: main `833a46c6`, backend and frontend `mcp5-833a46c6-20261219`)

- Synced eBay listings (not created by Omni) are matched to a product by SKU, and a SKU can be reused for a different part. They are now revised only when their title shows one of the product's part numbers (MPN or OEM list, any notation); others are skipped and reported in the run, and the approval page shows how many will be skipped. Omni channels (linked to the product) are unaffected. On prod 96% of synced listings show the part number.
- Tests: `live-fitment-revise.service.spec.ts` (7) and `mcp.spec.ts` (28) pass.

## 2026-12-19 — MCP: revise live eBay listings after fitment changes; fitmentRows fix (released 05:46 UTC: main `3dca173b`, backend and frontend `mcp4-3dca173b-20261219`)

- **Live revise:** new routes `GET /api/ebay-fitment/products/:id/targets` and `POST /api/ebay-fitment/products/:id/revise` (`LiveFitmentReviseService`). They find a product's live listings (Omni channels and synced listings with the same SKU) and revise their vehicle compatibility in place (Inventory offer update or Trading ReviseItem, then a GetItem check). Never re-creates a listing; refuses with no validated fitment, or when the shared Trading pool would fall below 1,500 calls; needs `listings.revise` and `operate` store access.
- **MCP:** `propose_fitment` takes `reviseLive: true` (live listings revised after the fitment is saved, one listing per call); new action tool `revise_live_fitment` for items changed earlier (≤ 300 listings per approval). The approval page lists the live listings to revise.
- **Bug fix:** approved fitment now goes to both `fitmentData` and `fitmentRows`. Publishing prefers MVL-valid `fitmentRows`, which 19,415 prod auto-parts products have, so before this the new rows were ignored for those products. `PATCH /api/catalog-products/:id` accepts `fitmentRows`.
- Tests: `live-fitment-revise.service.spec.ts` (6) and `mcp.spec.ts` (28) pass.

## 2026-12-19 — MCP: auto-parts fitment proposals by the assistant (released 05:20 UTC: main `140357da`, backend and frontend `mcp3-140357da-20261219`; `fitment.view` granted to `admin`)

- New action tool `propose_fitment`: the assistant stages the vehicles an auto part fits (from photos, OEM numbers and its own knowledge), up to 50 items per call. Each row is checked at once against the local eBay Master Vehicle List (US/GB/DE/AU); only accepted rows are staged and rejected ones are reported back. After approval at `/ai-approvals`, the rows are merged into (or replace) the linked catalogue product's `fitmentData`, which publish turns into eBay compatibility. Needs `listings.view` + `catalog.update` + `fitment.view` and the usual write grant.
- The approval page shows per-item vehicle counts and the first vehicles; the `enrich_items` prompt and the instructions mention fitment.
- Tests: `mcp.spec.ts` 26 pass.

## 2026-12-19 — MCP connector follows each user's access; per-user instructions and prompts (released 04:57 UTC: main `69bf4eb4`, backend and frontend `mcp2-69bf4eb4-20261219`; actions turned on 05:02 UTC: `MCP_ACTIONS_ENABLED=true`, `mcp.write` granted to `super_admin` and `admin`)

- **Actions with approval in the web app:** on connections approved with "Also allow changes" (scope `omni.write`, permission `mcp.write`, server switch `MCP_ACTIONS_ENABLED=true`) the assistant can select any number of items (`select_catalog_items`, up to 50,000), stage edits (`update_catalog_items`), its own per-item details (`propose_item_details`, up to 1,000 per approval, item specifics merged), photos (`propose_item_images`), PIM suggestion decisions and eBay publishing (`publish_catalog_items`: bulk publish queue for auto parts and B&I, Publish Studio with `skipAi` for fashion). Nothing changes until the user approves at `/ai-approvals` in the web app; assistant-minted tokens are refused there. Runs go through the BullMQ queue `mcp-actions` as the user, paced in their own rate-limit bucket, resumable, cancellable, with a per-item price-change guard and audit log entries.
- **Enrichment by the assistant, not server AI keys** (user decision): the assistant looks at photos (`get_item_images`, MCP image content) and writes the values; the server's AI enrichment paths are not used by MCP.
- **Photos:** proposed images are fetched SSRF-safely, checked (JPEG/PNG/WebP, ≥ 500 px), stored under `catalog-images/mcp/...`, previewed on the approval page, and after approval get the standard WebP variant job before they are attached.
- **Fix:** `POST /api/pim/suggestions/reject` always failed (literal number instead of a `$n` placeholder for `decided_by`).
- New prompts `enrich_items` and `publish_items`; the instructions explain the approval flow and treat tool data as data, not instructions.

- **Bug (data exposure):** `GET /api/orders`, `/orders/stats`, `/orders/:id` and the dashboard summary, sales and KPI routes ignored store assignments. A store-limited user (prod: one `viewer`) saw every order, buyer details included, in the web app and would have through the MCP connector. These routes now return only the user's stores for users without "all stores"; orders with no store are hidden from them and an out-of-scope order answers 404. Users with all stores see no change.
- **MCP instructions per user:** `initialize` now tells the assistant who is signed in, their role, workspaces (ids), stores (all, none, or the assigned ones), the data areas and tools they can read, the areas their role lacks (with the permission that would open them), and how to work (overview first, totals, currencies, read-only). Code: `backend/src/mcp/mcp-access.ts`.
- **whoami** returns `{account, access}` with the same access profile.
- **MCP prompts:** `prompts/list` / `prompts/get` with seven templates filtered by permission: `business_briefing`, `orders_needing_attention`, `find_product`, `ebay_listing_health`, `stock_reorder_check`, `catalog_import_review`, `pim_quality_review` (`mcp-prompts.ts`). `resources/list` answers empty.
- **`mcp.connect` default** is now every built-in role, so any user can connect and gets only their own access. Registry sync adds it to non-customized roles on start; prod `super_admin` and `admin` already have it.
- **PIM and catalogue read tools (24 new):** PIM facets, suggestions and export stores; PIM operations (workspaces, products, production, stock inquiries and matches, store draft batches and rows, draft sales history); the catalogue product master; catalogue imports, their rows and preview; eBay compliance audits (opened through the import or product first, so workspace access applies); catalogue summary, facets and suggestions per vertical; listing revision history; fashion / Business & Industrial workspace overview, recent listings, private reviews, B&I review queue, incidents and B&I categories (`mcp-catalog-tools.ts`). New prompt `catalog_import_review`. Writes and file exports are still not exposed.
- Tests: `mcp.spec.ts` (16), `orders.service.spec.ts`, `dashboard.service.spec.ts`: 65 pass. Production build type-checks; `src/mcp` lints clean.

## 2026-12-18 — WhatsApp assistant: options first; handoff falls back to the next agent

- User: the assistant should give options from Parts Search. It now always shows up to 4 numbered options (no prices, no internal ids) and asks which one. On a price question without options shown yet, it shows them first (counting as one of the two questions); once an option is picked it hands off.
- **Bug:** a handoff at 10:27 UTC went to nobody. The hashed agent `syedirtiza973@gmail.com` is not an agent in the WATI workspace ("Assignee Not Found"). The handoff now tries the next agent email and keeps the failure in `handoff_error`.
- **Deployed** 2026-12-18 12:59 UTC as backend `watiopts-20261218`.
- Tests 100 pass; three real dry runs (options listed, no price, no ids; handoff when picked); rolled-back prod-schema check 7/7.

## 2026-12-18 — WhatsApp assistant: agents quote prices, never the assistant

- User rule: the human agent quotes the price. The assistant no longer sees or states prices. It finds the exact part, says what we have, and on a price question asks at most two short questions (or none if the part is clear), then hands off with reason `price_or_discount`.
- Enforced in code, not only in the prompt:
  - prices are removed from the search and part-detail results given to Claude;
  - after two replies since a price question an agent takes over without calling Claude (`priceAskState`);
  - every reply passes a price check (`containsPrice`; one rewrite, then the reply is blocked and an agent takes over).
- The agent's handoff summary gets the listed Parts Search prices of the requested parts (`withPriceReference`). WATI also gets them as contact attribute `omni_listed_prices`.
- **Deployed** 2026-12-18 11:04 UTC as backend `watiprice-20261218`.
- Tests: `price-guard.spec.ts` (new) plus `wati-assistant.spec.ts`, 99 in total with parts-search. Two real dry runs gave no price. Rolled-back prod-schema check 7/7 (a first run failed only because one transaction gives every row the same `now()`; the check now uses `clock_timestamp()` inside its transaction).

## 2026-12-18 — WhatsApp assistant: faster replies, answer auto-assigned chats until an agent replies

- **Why replies looked late:** in the first live test, the third message got no reply at all. WATI had auto-assigned the chat to an agent, and the assistant stays silent on agent-owned chats. The replies that did go out took 7.8 s and 12.7 s (3 s debounce, several Claude rounds, part searches one after another).
- **Faster:** the debounce is 1.5 s; tool calls of one Claude round run in parallel; the prompt asks for search variants in one step. Timings are stored on each message (`webhookDelayMs`, `timings`, `sinceInboundMs`, `sendMs`) and shown as "replied in N s".
- **New per-account option** "Answer chats that WATI auto-assigns to an agent" (`wati_accounts.answer_assigned_chats`, migration `1793810000000`, default off). The webhook also handles WATI's Session Message Sent event: a reply by a human agent makes the chat human (`staff_replied`) in every mode. The assistant's own sends are recognised by `localMessageId`.
- Tests: `wati-assistant.spec.ts` (24). Checked against the prod schema in a rolled-back transaction (12/12).
- **Deployed** 2026-12-18 09:13 UTC as backend and frontend `watifast-20261218`.

## 2026-12-18 — WhatsApp assistant page: contrast and layout

- **Bug:** the `/auto-parts/whatsapp` page used dark-only colours (light grey text) on the app's light theme, so text and controls were hard or impossible to read.
- **Fix:** `WhatsAppAssistantPage.tsx` and `WatiAccountsPanel.tsx` are rebuilt on the shared `stock/stockUi` kit (light-first with dark variants): stat cards, sections, Off/Test/Live as a labelled segmented control with mode badges, the connect/edit form in a side drawer with labelled fields and hints, the app's ConfirmDialog for going Live and for a new webhook URL, copy-with-confirmation for the webhook URL, readable chat bubbles, a compact filter bar. Checked in a browser in light, dark and phone width.
- `/whatsapp` now redirects to `/auto-parts/whatsapp` (the page lives in the Auto Parts workspace; `/whatsapp` alone showed "Page not found").

## 2026-12-18 — WhatsApp sales assistant over WATI (Claude Haiku 5.5)

- New module `backend/src/wati-assistant/`. Any number of WATI accounts are connected from `/whatsapp` (table `wati_accounts`: endpoint, encrypted token, per-account webhook URL, mode, test numbers, handoff agents); nothing WATI-specific is in env. WATI webhook `POST /api/wati/webhook/<account secret>`, queue `wati-inbound`, Claude Haiku 5.5 (pinned, medium effort) with tools `search_parts`, `get_part_details`, `decode_vin`, `save_customer_details` and `handoff_to_human`. Replies through WATI `sendSessionMessage`. Near-close buyers are assigned to one of the account's WATI operators with a summary.
- No query missed: Claude failure, refusal, no reply within 180 s (sweeper cron) or 40 replies in a day all send a holding reply and hand the chat to a person.
- Rollout per account: `off` (default) / `test` (only its test numbers) / `all`, switched on the page.
- Part data is buyer-facing only: new `PartsSearchService.searchPublic` / `partPublic` always use the public PartsBazar360 endpoint. `PartsSearchModule` now exports `PartsSearchService` and `PartsSearchOptionsService`.
- Staff page `/whatsapp` (permissions `whatsapp.view`, `whatsapp.manage`): connect/edit/test WATI accounts, copy or replace the webhook URL, chats per account, lead stage, handoff summary, hand back / take over, dry-run box.
- Migration `1793800000000-CreateWatiAssistant` (`wati_accounts`, `wati_conversations`, `wati_messages`). Guide: `docs/architecture/WATI_ASSISTANT.md`.
- **Deployed** 2026-12-18 07:36 UTC as backend and frontend `wati-4eeb41d5-20261218`, then backend `wati2-sweepfix-20261218` (07:41 UTC). See docs/architecture/deployment.md.
- **Bug fixed during release:** the unanswered-message sweeper joined `wati_accounts` by table name; TypeORM needs the entity (`databaseName` of undefined, every minute). The conversation list now orders by the `lastInboundAt` property. Checked against the prod schema in a rolled-back transaction.
- Tests: `wati-assistant.spec.ts` (19). Not yet run against a live WATI account or the live Anthropic API.

## 2026-12-18 — PIM Seller Hub export: catalogue policy names stored with an ID suffix

- **Bug:** the stored-policy lookup matched the catalogue profile name exactly, so names saved by older imports with the policy ID on the end (`BLAP shipping policy 1 KG - (ID: 257561429017)`) found no policy and the listing was left out of the file. On prod (2026-12-18, read-only) that was 815 PIM SKUs' shipping profile, and 2,599 return / 1,583 payment profile values in the catalogue.
- **Fix:** `pim-export-policies.ts` (`splitPolicyIdSuffix`): such a name matches the store's policy with that ID, else the store's policy with the name without the suffix. The file still gets the real policy name, never the ID. Tests in `pim-export-policies.spec.ts` (+2).
- **Deployed** together with the 2026-12-17 store/stored-policies change as backend and frontend `pimpol-7183102a-20261218` (2026-12-17 20:41 UTC); see docs/architecture/deployment.md.

## 2026-12-17 — PIM Seller Hub export: choose a store, use each listing's stored policies

- The PIM **Export for eBay Seller Hub** dialog now takes a connected eBay store (`GET /api/pim/export/stores`) instead of typed policy names, like the catalogue publish dialog. Only EBAY_MOTORS_US stores can be exported (the Motors template).
- Each listing's shipping, return and payment policy is the one already stored for it on that store: the store override (`listing_store_overrides`), then the catalogue profile name (`catalog_products`) if the store has that policy. An optional fallback uses the store's default policy. Listings with none are left out and reported.
- `GET /api/pim/products/export-ebay.zip` accepts `storeId` and `policyFallback`; the typed policy fields still work without a store. Rules in `pim-export-policies.ts`, tests in `pim-export-policies.spec.ts`.
- Deployed 2026-12-17 20:41 UTC as `pimpol-7183102a-20261218` (see the 2026-12-18 entry). Read-only smoke on prod data passed; the `int.spec` suite was not run.

## 2026-12-17 — PIM Seller Hub export: compatibility cap 2,999

- **Bug:** eBay Seller Hub rejected any listing with exactly 3,000 compatibility rows (`BAF.Error.3`, "exceeds the maximum limit of 3000"), and that error aborted the rest of the upload file. Seller Hub counts the listing row together with its compatibility rows, so the limit is effectively 2,999 per listing.
- **Fix:** `EBAY_MAX_COMPATIBILITY` is 2,999 (`backend/src/pim/pim-ebay-export.ts`); the UI label and the README text say 2,999. Tests in `pim-ebay-export.spec.ts` assert the value.
- Not yet deployed to production. The export code has been released as `pimhub-58aabe19-20261215`, so the next release is needed for downloads to pick this up.
## 2026-12-17 — Fashion catalog page crash and Artistic Haul insights sync stuck on the 3000-listing cap

- **Insights sync, third release:** a Trading call that timed out (60 s, on a 24-hour window of bulk revises at 2026-12-17 17:20 UTC) failed the whole run the same way as the cap. Timeouts now also halve the window (`isSplittableWindowError`).
- **Catalog crash (`/fashion/catalog`):** a fashion product with a JSON-null attribute (`AVP-15113-M`, `size: null`) made the facet query return a bucket with no value and no label. `CatalogQuickFilterBar` then called `formatLabel(null)` inside the Array.sort comparator and the page threw "Cannot read properties of null (reading 'replace')". Fix: `catalog-workspace.service.ts` drops null/blank attribute facet values; the quick filter bar and `CatalogFilterControls` skip valueless buckets and `formatLabel` accepts null. Affected product not yet changed in the data (the row has `size` JSON null; fix it in the catalog, the code now ignores it).
- **Insights sync (`artistichaulusa`, Sales insights "Sync failed"):** `GetSellerList` refuses a window with more than 3000 listings ("only 3000 results are supported at a time"). `applyChanges` split only on the events cap, so the 24-hour window from 2026-12-15 16:20 UTC failed on every run and the listings watermark never moved (stuck since 2026-12-15, so the dashboard showed 13,428 stale listings). Fix: `applyChanges` now wraps `applyWindow` and halves a window that eBay refuses for this reason, down to about 15 seconds (depth 14). Other errors still throw without splitting. Each split costs Trading calls from the shared daily pool, so a two-day backlog can use several hundred calls. The first deploy (depth 8, no split of windows of 10 minutes or less) did not clear the backlog: GetSellerEvents refused the 2026-12-15 20:40 and 2026-12-16 15:20 UTC bursts (more than 3000 modified items in 10 minutes; one minute holds up to 2,324).
- Tests: `fashion-insights-sync.record-cap.spec.ts` (2, new); `catalog-workspace.service.spec.ts` (+1 null attribute bucket case).

## 2026-12-17 — Auto-parts Trading listings: item location is always the city and country of the UAE warehouse

- **Bug:** `EbayPublishService.publishViaTradingApi` (every new non-fashion listing: car parts, FEBEST, PIM, My Store, publish to another store) built the Trading `<Location>`/`<Country>` itself. It sent the eBay inventory location's *name* as the city, so recent Parts Bazar 360 and outbackprecisionspecialists listings show "Parts Bazar 360 - Dubai" / "outbackprecisionspecialists AUS - Dubai" as the item location. When the location could not be read (missing key, token or API error), the country fell back to the marketplace's country, `US` for eBay US/Motors, giving "Dubai, United States"; and a legacy key such as `default` was passed through unread.
- **Fix:** new `resolveTradingItemLocation` in `ebay-inventory-location.util.ts`: city and country come from the location's address when it is complete and in the UAE, otherwise from the store's ship-from address and the env defaults (Dubai, AE). The marketplace never sets the item's country, and no postal code is sent for AE. The key is resolved with `resolvePreferredMerchantLocationKey` (legacy keys become `AE_Dubai`), and an unreadable location is logged instead of silently swallowed.
- **Relist:** relisting a listing through Trading copies its old location; `correctUaeCityCountry` now moves a Dubai/Sharjah/… city stored with a non-AE country to AE.
- **Data (prod, 2026-12-17):** 14 `ebay_account_marketplaces` rows (Parts Bazar 360 and inactive accounts) had the legacy key `default`; all now `AE_Dubai` (backup table `location_key_backup_20261217`). All 150 marketplace rows read `AE_Dubai`.
- **Live listings not created by Omni** (Seller Hub / third-party uploads) also show "Dubai, US": a Browse sample on 2026-12-17 found them on K. Southern Cross Auto Parts - AU (~50 % of live listings, started Sept–Nov), VW & RR (~20 %, 8 Dec), K. TOYOTA LEXUS NISSAN (~12 %, 7 Dec), Salvage Auto Parts (~7 %, 8 Dec) and BLACKLINEAUTOPARTS (~3 %, 8 Dec). Every Omni-published listing sampled read Dubai, AE. Those listings need a revise; see `docs/context/KNOWN_ISSUES.md`.
- Tests: `ebay-inventory-location.util.spec.ts` (+7), `ebay-publish.service.spec.ts` (+2; the 15 failures already on main are unchanged).

## 2026-12-16 — Listing liveness covers Trading-only listings

- `ListingLivenessService` only read Inventory offers; listings with no offer (Trading-only) relied on the weekly mirror, which misses listings ended outside Omni, so 3,905 ended listings still showed as published (122 fashion, 3,783 auto-parts; corrected by hand the same day, see `docs/context/KNOWN_ISSUES.md`).
- New Trading pass, daily at 08:30 UTC (`LISTING_LIVENESS_TRADING_CRON`) and on demand with `POST /api/published-listings/liveness/reconcile` body `{ trading: true }`: per store, `GetSellerList` + `SKUArray` (50 SKUs per call; new `EbayTradingApiService.findItemsBySkuInWindow`) finds the items ending from now on (live); for rows not found live, the same SKUs over the past 119 days give the ended items. Only a row whose exact ItemID comes back ended is marked ended (channel + mirror row), then the usual product pass runs. Rows found live get `last_synced_at = now()`, and stores are taken oldest-checked first.
- Guards: at most `LISTING_LIVENESS_TRADING_MAX_CALLS` (800) Trading calls per run, and it does not start or stops when the shared Trading pool has fewer than `LISTING_LIVENESS_TRADING_MIN_REMAINING` (2,000) calls left or the allowance cannot be read. A store whose login fails is skipped. `EbayTradingQuotaService` is now exported by `EbayIntegrationsModule`.
- Tests: `listing-liveness.service.spec.ts` (12, 5 new).

## 2026-12-16 — Daily eBay publish cap raised to 20,000 listing/store targets

- Omni's own cap on publish targets per organization per UTC day went from 5,000 to 20,000 (`MAX_DAILY_PUBLISH_TARGETS` and the `EBAY_DAILY_PUBLISH_TARGET_LIMIT` default in code and `docker-compose.yml`). Prod sets the env value in its release override. A job over the cap is still refused with "Daily eBay publish limit exceeded".
- Why now: new Trading listings use AddItem's 100,000/day eBay pool since the same day, so the old 5,000 cap (sized for the shared Trading pool) was the tighter limit. eBay's per-account selling limits (e.g. the USD 4M monthly limit, error 21919188) still apply.

## 2026-12-16 — New eBay Trading listings use AddItem, outside the shared 5,000/day pool

- New non-fashion listings (car parts, FEBEST, PIM, My Store, "publish to another store") are created with Trading `AddItem` instead of `AddFixedPriceItem`. The listing is the same single-SKU fixed-price listing (SKU, fitment with the same no-fitment retry, business policies, photos, specifics). eBay meters `AddItem` in its own 100,000/day pool; `AddFixedPriceItem` shared the 5,000/day Trading pool with reads, revisions and the cross-store sale sync. Error messages now read `AddItem failed (<code>): …`.
- Publish submission checks the `AddItem` pool for new listings and keeps 100 calls in the shared pool only when the job revises existing Trading listings. A new-listing job is no longer refused because the shared pool is low.
- Checked on prod before the change (2026-12-16 ~09:20 UTC): one deliberately invalid `AddItem` request moved only the AddItem count (100,000 → 99,999).
- Tests: `ebay-trading-api.service.spec.ts` (+2), `ebay-trading-quota.service.spec.ts` (+1), `ebay-multi-store-listing.service.spec.ts` (+2, 2 updated).

## 2026-12-16 — Fashion descriptions: shipping and returns text follows the listing's location and policies

- **All MergeKart templates neutral (2026-12-16 ~08:45 UTC, user-approved):** the eight older templates (`Artistic Haul Template`, `Artistic_Haul_Modevera`, `ArtisticHaulTemplateNew`, `FashionStoryNew`, `ModeveraNew`, `PrimeWardrobeNew`, `StyleCartelNew`, `Style Cartel Template`) no longer say "dispatched from Dubai, UAE within 1 business day", "Free Shipping" domestic / worldwide with fixed delivery times, "1 Business Day" handling, "Returns within 30 days" or "buyer pays return shipping"; `artistic_UK` no longer names Buckinghamshire, a UK warehouse or "no customs for UK buyers"; and the "Returns & Exchanges" card of `FashionStoryNewUpdated` (missed in the morning pass) no longer fixes 30 days / buyer pays. Each now points to the listing's Shipping section and return policy. Backups of the versions before this pass: `outputs/mergekart-template-backup-20261216/templates_all_before_dubai_uk.json` (not committed). Live Fashion Story listings were already right: all its return policies are 30 days, buyer pays.
- **Thin descriptions rebuilt (2026-12-16 08:15 UTC):** 635 live fashion offers whose description was only Omni's closing line "Details not listed were not confirmed…" (the builder had no attributes), that line plus one or two facts, "Please review photos…", or a "Description for <SKU>" placeholder got their store's MergeKart template filled from the listing's own title, photos, specifics and condition, with location-correct shipping text (backups in `/home/ubuntu/descfix-20261216/rebuild/backup/`). Live updates now also treat those thin texts as "nothing of its own" and keep the live template.

- The fashion stores' descriptions come from MergeKart (SellerPundit) EJS templates, one per store. MergeKart does not pass the item location or the business policies into a template, so `artistic_USA`, `PrimeWardrobe_New` and `FashionStoryNewUpdated` printed a fixed origin ("Ships from Texas, USA", "warehouse in Farmers Branch", "No customs or import fees for US buyers", "returns within 30 days", "Free shipping across USA") on every listing, including the thousands located in Karachi or Dubai under the PK / UAE policies.
- **MergeKart templates (changed 2026-12-16 06:25 UTC, user-approved wording):** those three templates now say only things that are true for every listing: "Ships with tracking", "The item location, delivery time and shipping cost are shown in this listing's Shipping section", "Import duties and taxes may apply to international shipments", "Returns are accepted as shown in this listing's return policy". The originals are backed up in `outputs/mergekart-template-backup-20261216/` (not committed).
- **Omni:** new `fashion-batch-publish/fashion-shipping-text.ts` rewrites those template lines (and the older Texas / UK / Dubai wording) from the listing's merchant location address and its fulfillment and return policy, e.g. "Ships from Karachi, Pakistan", handling "within 1 business day", "Returns are accepted within 30 days (free return shipping)" (the policy's international override is used for items outside the marketplace's country, as eBay does); customs "No customs or import fees" only when the item is in the marketplace's own country. `FashionLiveUpdateService.update` applies it to Inventory listings whenever the description is updated, and keeps a live MergeKart template instead of replacing it with a "Description for <SKU>" catalogue placeholder. Tests: `fashion-shipping-text.spec.ts` (15). Templates are recognised by the MergeKart footer, the artistic/PrimeWardrobe panes, and the Fashion Story title or its "Shipping Details" heading (the Fashion Story template has no TITLE & SUBTITLE marker).
- **Live listings:** every published fashion Inventory offer was rewritten with the same module (see `docs/operations/` run notes and the decision log).

## 2026-12-15 — PIM: export for eBay Seller Hub

- The PIM Products tab has **Export for eBay Seller Hub**. It downloads a zip of upload-ready listing files (Action=Add, eBay Motors, USD) for the current filters or the selected rows. Each listing carries every item specific as a `C:` column, full-size photo URLs (up to 24) and one vehicle compatibility row per year (up to eBay's 3,000). The zip also holds a per-SKU report and a README.
- Files stay under eBay's upload limits, and a listing's rows are never split. By default, products Seller Hub would reject are left out (no category, price, stock, condition, photo or Brand), with reasons in the report.
- New route `GET /api/pim/products/export-ebay.zip`. Rules in `docs/product/pim.md`. Tests: `pim-ebay-export.spec.ts` (11), `pim-ebay-export.int.spec.ts` (3, PostgreSQL).
- **Live on production 2026-12-15 10:58 UTC** (backend and frontend `pimhub-58aabe19-20261215`; see `docs/architecture/deployment.md`).

## 2026-12-15 — Personal virtual stores ("My Store") and server-side store access on publish

- **Live on production 2026-12-15 10:29 UTC** (backend and frontend `vstores-67d60580-20261215`, migration `1793700000000-CreateVirtualStores` ran on boot, permissions granted to the customised roles; see `docs/architecture/deployment.md`).
- People pick units of PIM products into their own virtual store (`/auto-parts/my-store`) and publish them to the eBay stores assigned to them, split across stores. Units held are exclusive (row lock on the product). Unlisted items return to PIM after 14 days. Sales on those listings reduce the holder's units and `catalog_products.quantity`. A drop in PIM stock takes units back newest-first. Managers get Team and All items views and can release or move items. Rules: `docs/product/virtual-stores.md`.
- PIM Operations shows free / held / mine units and an **Add to my store** button, disabled with the reason for blocked stock.
- **Security fix:** eBay publish, bulk publish, price/quantity and end routes (`/api/ebay/listings/publish*`, `/api/channels/ebay/*`, `/api/stores/publish-multi-store`) now check on the server that a user limited to assigned stores operates the target store. Before, only the UI hid other stores.
- An auto-parts product with units in any virtual store can only be published from My Store; the catalog dialog and bulk publish refuse it.
- Cross-store sale sync skips listings that belong to a virtual store.
- New permissions `pim.claim`, `virtual_store.view_all`, `virtual_store.manage` (sidebar module `my-store`). Production roles customised by SQL need them granted.
- Tests: `virtual-store-rules.spec.ts` (11), `virtual-stores.int.spec.ts` (9, PostgreSQL).

## 2026-12-14 — Publish Studio: listings live on eBay no longer stay "Publishing"

- A Studio run records each eBay result with a delayed `sync` job on the same BullMQ queue as the `process` jobs. BullMQ runs a queue first-in-first-out, so on large runs every sync job waited behind all the queued `process` jobs. Run 511310f9 (group 374217a9, 2,913 Artistic Haul SKUs, 2026-12-14) showed 718 listings as "Publishing" for hours, although eBay already had them.
- Bulk `process` jobs are now queued with `priority: BULK_PROCESS_PRIORITY` (10). BullMQ takes jobs without a priority first, so `sync` jobs and single-item retries run as soon as a slot is free. Test: `fashion-batch-queue-priority.spec.ts`.
- Same run: 259 rows failed with eBay errors because of Size / Size Type values eBay does not accept ("no longer support custom values"). The Studio's checks do not compare these against eBay's value lists. 1,269 rows of the run were fixed on production from eBay's Taxonomy lists (backup `studio_size_fix_backup_20261214`) and the failed rows re-queued. The fixes: men's Size Type set to Regular or Big & Tall to match the size, sizes normalised to eBay's spellings, kids' and women's items moved out of men's T-shirts by their measurements, and Department set to an allowed value. Validating these values before publishing is still open.

## 2026-12-14 — Ended eBay listings no longer show as published

- Listings ended outside Omni (Seller Hub, another tool, eBay) kept counting as published. Nothing cleared `ebay_listing_channels.listing_status`, `catalog_products.ebay_item_id`, a `published` review status or the PUBLISHED Fashion pipeline state, and the weekly listing mirror kept such items `active`. In the 2026-12-14 Karachi check, 786 of 868 "published" SKUs were in fact ended on eBay.
- New `ListingLivenessService` runs daily at 05:30 UTC (`LISTING_LIVENESS_CRON`; `off` disables it) and on demand through `POST /api/published-listings/liveness/reconcile`. It has three passes:
  1. Channel rows whose item the mirror reports `ended` (and no live mirror row) become `ended`.
  2. Every remaining live channel row with an Inventory offer is checked with `getOffer` (read-only). Rows eBay reports as UNPUBLISHED/ENDED become `ended`, along with that item's mirror row. A store is skipped after 5 errors in a row.
  3. A product with no live channel and no live mirror row stops counting as published: `ebay_item_id` moves to `vertical_attributes._endedEbayItemId`, review status `published` becomes `approved`, and a PUBLISHED Fashion pipeline row becomes UNPUBLISHED.
- Nothing on eBay is changed. Publish Studio already re-checks offers before publishing, so ended items can be relisted as usual.
- Fixed `EbaySyncService.syncListingsFromEbay`: it marked a channel ended only for offer status ENDED/WITHDRAWN, which eBay never sends. It now uses the same rule (`offerLiveness` next to `isLiveOffer` in `fashion-live-update.rules.ts`).
- Limit: listings created through the Trading API have no Inventory offer, so only the mirror pass covers them. Checking each one would use the shared 5,000-call daily Trading allowance.
- Tests: `listing-liveness.service.spec.ts` (7).

## 2026-12-14 - PIM Operations workspace selection

- **Live on production 2026-12-14 10:15 UTC** (backend and frontend `pim-auto-bf105c0-20261214`; see `docs/architecture/deployment.md`).
- Fixed the empty PIM Operations catalog when the session was in a workspace without automotive records. PIM now opens an authorized workspace with records and lets operators switch workspaces.

## 2026-12-14 — Catalogue: filter by a pasted or uploaded SKU list (Fashion and B&I)

- **Live on production 2026-12-14 09:59 UTC** (backend and frontend `skulist-c00fd477-20261214`; index built with `ANALYZE` afterwards; see `docs/architecture/deployment.md`).

- The Fashion and Business & Industrial catalogues have a **SKU list** button. Paste SKUs (one per line or comma-separated) or upload a CSV/Excel file (the SKU column is detected, or picked from a list), then press Show. The page shows only those SKUs and works with the search box, every other filter, paging and Export CSV. A banner shows how many of the listed SKUs are in the catalogue and names the missing ones, with a Copy button. Matching is exact and not case-sensitive; SKUs with spaces (e.g. `AVP-7184- XL`) work.
- Backend: an optional `skus` array on `CatalogQueryDto` (at most 20,000 SKUs). `POST .../catalog/search` and `POST .../catalog/search/facets` take the query as a body, because long lists do not fit in a URL. The search response adds `skuMatch { requested, found, missing }`. Migration `1793610000000-CatalogProductsLowerSkuIndex` creates `idx_catalog_products_org_vertical_lower_sku` concurrently. Without the index, a 5,848-SKU list took 8.4 s on production.
- Frontend: `CatalogSkuListPanel.tsx`, plus the paste and file parsing moved from Publish Studio to `src/lib/skuList.ts`, which both pages now use.
- Tests: 4 new cases in `catalog-workspace.service.spec.ts` (16 passing). Checked in a browser against a local backend with migrations applied: paste, file upload, combining with search, reload, export, and a 6,001-SKU POST.

## 2026-12-14 — Fitment gate: one vehicle set pasted onto a mixed-brand batch is held

- A title's year/make/model no longer validates as part fitment. `title_parse` rows stay `needs_review` in `FitmentDiscoveryService`, even when MVL confirms the vehicle.
- The pipeline holds compatibility for a batch where one make/model set covers at least 80% of fitted products (at least 20 products) and the batch names at least 4 vehicle brands, most of which differ from that make (`findTemplatedCompatibilityIndexes` in `fitment-mvl.util.ts`). Held rows are tagged `needs_review` with `HeldReason: templated_batch_compatibility`.
- `EbayPublishService` does not publish or MVL-re-promote held compatibility.
- Already-saved rows were repaired once on production: 1,287 products in 22 pipeline batches were tagged held (backup table `fitment_gate_backup_20261214`). 1,246 of them still have a live eBay listing; live listings were not changed.
- Tests: `fitment-mvl.util.spec.ts` (gate cases) and `fitment-discovery.service.spec.ts` (title-derived fitment stays review-only). The `ebay-publish.service.spec.ts` cases and one `fitment-discovery` case that fail on main are unchanged by this work.

## 2026-12-14 — PIM: Source picker shows business stock buckets (not yet deployed)

- The Source picker on the products list now filters `pim_products.stock_source`: New vendor, AKAA Own Stock, Blackline Owned Used, 600-car inventory, and Not assigned. Every bucket is always listed; a bucket with no products shows 0.
- The old feed names (csku, vendor, catalog-db, febest-folder) moved to a column called Feed, in the table and in the CSV export. The export also gains a Stock source column. The API still accepts the `source` filter.
- `stock_source` was added to production on 2026-12-14 and filled by rule (83,907 Blackline Owned Used, 31,465 New vendor, 737 AKAA Own Stock, 7,165 not assigned). Migration `1793500000000-AddPimStockSource` records the column; it is a no-op on production.
- Backend: `PIM_STOCK_SOURCES` and the `stockSource` filter in `PimFilterDto` and `PimService.where()`, with a facet and an export column. Tests: `pim.service.filters.spec.ts` and `pim.service.export.spec.ts` (38 PIM tests passing). Frontend: `PimProductsTab.tsx` (`STOCK_SOURCE_OPTIONS`, `bucketsFor`) and `pimApi.ts`.
- Not deployed. The live Source picker still shows feed names until a backend and frontend release.

## 2026-12-14 — Auto Parts PIM Operations

- Added catalog stock-source and production tracking, owner inspection review, offline lookup with VIN fitment, and vendor discounts.
- Added a connector inbox, exact-SKU store reconciliation, and local draft review with selected-store sales evidence. See [PIM Operations](docs/product/AUTOMOTIVE_PIM.md).
## 2026-12-14 — PIM: Omni photo rule keeps FEBEST supplier photos

- `images_from_omni` proposed the eBay and catalogue photos again for FEBEST products whose photos came from the supplier files (`enriched.images = 'febest-s3'`). Applying those would have replaced the new S3 photos. The rule now skips products marked `febest-s3`.
- 13,172 proposals were re-created by the 2026-12-13 22:01 UTC analysis and rejected by hand. An "Apply all" on 2026-12-13 21:57 UTC had already applied the first set; the 13,172 products were restored to the S3 photos at 22:00 UTC.

## 2026-12-14 — PIM: Columns menu closes on outside click; copy failures are reported

- The Columns menu covered the table headings until its button was pressed again. It now closes on a click outside it, or on Escape.
- When the browser refuses the clipboard, Copy SKU and Copy SKUs show "Copy failed" for a few seconds, instead of doing nothing.
- Found while verifying the list controls in production (see the entry below).

## 2026-12-14 — PIM: list controls (column chooser, sorting, selection, CSV export, paging, Listing view)

- Column chooser (per view, kept in the browser), sortable headings for SKU, Product, Price, Qty, Quality, Created and Updated, row selection with copy SKUs and export of the selection, a copy-SKU button, rows per page (25 to 200) and page numbers.
- Export: `GET /api/pim/products/export.csv` streams every product matching the filters (at most 100,000 rows) with a byte-order mark and formula protection. Backend: `PimService.exportRows` and `csvCell`, with tests in `backend/src/pim/pim.service.export.spec.ts` (7 passing with the filter tests).
- New sorts: SKU Z-A, Title Z-A, Least stock first, Least recently updated, Newest and Oldest imported.
- Listing view: a preset of columns, selected with `view=listing`.
- Deployed 2026-12-14 06:01 UTC as backend and frontend `pim10-108730bc-20261214` (main `108730bc`). Checked on production: Columns, Export CSV, Catalogue and Listing views, exact SKU filter, export with a byte-order mark. Record: `docs/architecture/DEPLOYMENT.md`.

## 2026-12-14 — PIM: SellerPundit filters on the products list

- Added filters: title (every word), SKU and part number (exact, case-sensitive), brand and category (contains), price from and to (existing backend bounds, now in the UI), quantity from and to, created from and to (import day, `imported_at`), and "not listed on any eBay account" (`live_listings = 0`).
- Backend: `PimFilterDto` and `PimService.where()`, with unit tests in `backend/src/pim/pim.service.filters.spec.ts` (10 passing). Frontend: `PimProductsTab.tsx` (`FilterInput`) and `pimApi.ts`.
- Deployed 2026-12-14 06:01 UTC with the list controls (next entry).

## 2026-12-14 — PIM: category names relabelled to eBay Motors; 12,214 automotive canonicals added

- 6,590 products whose category name came from a non-US eBay tree (German, Italian, French or "Vehicle Parts & Accessories") now carry the eBay Motors name for their category id. The id does not change. Names come from products that already use the id (483 ids, all agreeing with eBay's US Motors taxonomy) or from that taxonomy (490 products). Marked `enriched.category_name = relabel-20261214-peer|taxonomy`.
- Not changed: 1,512 products whose category id is not in the US Motors tree (312 ids), including Baby, Home & Garden and Sporting Goods categories. They look misfiled and need a decision. Backup: `category_relabel_backup_20261214` (6,590 rows).
- Added 12,214 automotive `catalog_products` (vertical null or automotive) whose SKU, trimmed and upper-cased, was not in PIM. Source `catalog-db-20261214`, batch `33d52206-a34f-4a21-ae10-f37c2ec681ac`. Photos on the private bucket point to the app's image route; "New Aftermarket" is stored as new; the description is plain text from the catalogue HTML with style and script blocks removed. Not added: 409 catalogue rows without a SKU.
- Risk: a full PIM file import deletes products outside its own batch, so these rows are removed by the next full import unless that file includes them. Not handled yet.
- Analysis `added-analyze` (2026-12-14 05:23 UTC): ready 25,092, optimize 87,713, blocked 10,469; 3,523 new suggestions not applied.
- 97 SKUs in PIM differ only by case or spaces. Not merged.

## 2026-12-14 — PIM: categories, titles and make fixed on optimize products

- 7,949 products filed under a catch-all "Other" category or a non-US category moved to the eBay Motors category that other products of the same part type use (at least 80% agreement across at least 2 products). Marked `enriched.category_id = fix-consensus-20261214`.
- 805 titles had a lost dash between two digits, shown as the replacement character in year ranges (for example "2006�2015"). They now read "2006-2015". Marked `enriched.title_encoding`.
- 1,172 products with no make or year take the make and the year range from their fitment, where the fitment names one make. Marked `enriched.make`.
- Not changed: 5,631 duplicate-title groups (11,387 products; the part number makes only 212 groups unique, so the rest need an SKU merge decision), 38 titles with other damaged characters, 5,158 products with unknown condition (no source), brand mismatches and products without a part type.
- Backup: `optimize_fix_backup_20261214` (9,691 rows: previous title, category, make and years). Analysis run `fixes-analyze` on 2026-12-14 04:36 UTC.

## 2026-12-14 — FEBEST: condition, part type, price, stock and descriptions for new products

- Condition: all 7,591 new FEBEST products are `new` (`condition_unknown` 7,591 → 0). Backup `febest_condition_parttype_backup_20261214`.
- Part type: 742 new products got the `Type` specific, taken from the supplier description where it matched an existing FEBEST product's part type at 80% or more with at least 2 examples. Most of the rest could not be matched to one type and stay blank (`missing_part_type` 7,591 → 6,849).
- Price: 5,855 new products have the supplier price in USD, with no markup (`invalid_price` 7,591 → 1,756; 1,736 of those have no supplier price). Backup `febest_price_backup_20261214`.
- Stock: 4,590 new products have quantity from the supplier's Sharjah and Jebel Ali stock. The 3,001 with no stock in the sheet stay at 0 (`out_of_stock` 3,001). Backup `febest_quantity_backup_20261214`.
- Descriptions: 7,586 new products have an AI description (`description_kind` = `ai`, `enriched.description_text` = `febest-ai`). `claude-haiku-5-5` wrote each one from the title, part type, supplier description, OEM and cross-reference numbers, and fitted vehicles. Each is 150–700 characters, names FEBEST, has no price, shipping, stock or warranty wording, and ends with a full stop. Five outputs failed the length check and stay blank (`missing_description` 7,591 → 5). Backup `febest_description_backup_20261214`.
- All 7,591 remain blocked, because missing category and vehicle in the title apply to every one of them. Analysis `desc-analyze2` (2026-12-13 23:33 UTC): ready 21,312, optimize 81,499, blocked 8,249.
- Not yet done: categories (`missing_category`), titles (`title_missing_vehicle`, `title_missing_part_number`, `title_too_short`), and the remaining price, stock, OEM and image gaps.

## 2026-12-14 — FEBEST: PIM products, part numbers, fitment and S3 images

- Added 7,591 FEBEST articles to PIM from the supplier folder (photos, schemes, availability sheet, OEM, cross-reference and KTYPE files). FEBEST now has 21,803 products. New rows carry source `febest-folder-20261214`; 1,736 have SKU-only titles because the source has no description for them.
- Part numbers: 387,893 rows for FEBEST (`mpn` = OEM numbers, `interchange` = cross-references, `upc` = EAN). Specifics: 349,232 rows. Existing values were kept; new ones are EAN, weights and dimensions (units assumed kg and mm), supplier stock and supplier price.
- Fitment: `febest_ktype` 4,337,561 rows on 13,710 products. FEBEST products with fitment went from 6,711 to 20,421. The vehicles come from `pim_supplier_ktypes` (3,171,178 KTYPE pairs) through `ebay_mvl_entries.ktype`; 50,934 of 52,845 KTYPEs match.
- Images: 204,795 WebP objects in S3 under `mhn/febest/` (photo: canonical plus `_thumb`, `_sm`, `_medium`, `_lg`) and `mhn/febest/scheme/` (schemes). 20,769 FEBEST products now point at the new photo and scheme URLs. 1,034 products with no photo keep their old images.
- eBay listings are not changed by this. Published listings keep their current eBay photos until they are published again.
- Vendor rows `Cust_Offer`, `Customer-Listing` and `NOS-D40 (Shipping Adjustment)` are not part numbers; they received only the Brand Type specific.
- Backups: `febest_backup_20261214` (FEBEST product rows before the load) and `febest_images_backup_20261214` (image lists before the update).
- Code: FEBEST KTYPE source in the PIM sync and migration `1793300000000-AddPimSupplierKtypes` (main `a5ec958b`). Production backend `pim7-a5ec958b-20261214`, switched 21:18 UTC.
- The PIM refresh has not been run since this release. It rebuilds the same fitment from the code source.

## 2026-12-13 — PIM: vehicle fitment from the MVL title match

- Products with no fitment from any other source now take vehicles from the US MVL (eBay Motor Vehicle List, active release) when their title names exactly one model. Source tag `mvl` in `pim_product_fitments`.
- Fitment is the model's years that fall inside the title's years, for the product's make. Trim and engine are left empty.
- Skipped: numeric models, generic one-word models (fit, edge, escape, express, matrix, soul, sport, base, limited, elite, trim, cover, bumper, panel, body, wheel, engine, door) and word-parts of a longer named model. Products whose title names two or more models are left for review.
- 44,894 products received MVL fitment; 46,543 fitment rows have source `mvl`. Released 2026-12-13 18:55 UTC as backend `pim6-d2741a5d-20261213` (frontend unchanged). The one-off refresh ran 18:56–19:10 UTC: fitment-less products 74,146 → 29,237; ready 9,887 → 21,483; findings 309,966 → 265,093. Checks: no MVL range outside the title years, no MVL row beside another source, no product with two models. The run did not apply suggestions, so no product field was changed.

## 2026-12-13 — PIM: category paths only from eBay Motors

- The category rules (`category_path_from_peers`, `category_from_omni`, `category_name_from_omni`) now copy only names whose root is "eBay Motors". Before, a category id with no eBay Motors path took the path from another tree (UK, German or Italian).
- Production: the 85 applied foreign category names (81 paths, 4 names) were reverted to the values the suggestions stored (`docs/operations/revert-foreign-categories.sql`, guarded to commit only on the expected count). Those suggestions are now `rejected`. Products with a non-eBay-Motors root: 10,405 → 10,322; the rest were already in the export under those roots (8,484 under "Vehicle Parts & Accessories" originally).
- Released 2026-12-13 17:44 UTC as backend `pim5-8947ce32-20261213` (frontend unchanged, still `pim4-02cfa446-20261213`). Rollback tag `rollback-pim5-8947ce32-20261213`. Analysis with the new image: 0 foreign category suggestions pending or applied.

## 2026-12-13 — PIM: part number added to titles that lack it

- Released to production 17:27 UTC as `pim4-02cfa446-20261213`: 6,383 titles on production had the part number appended. Rollback tag `rollback-pim4-02cfa446-20261213`.

- New suggestion rule `title_append_part_number`: appends the product's primary part number (as written in the export) to the title when the title does not already name it and the result stays within 80 characters. Locally this clears 6,358 of 7,916 "Title does not contain the part number" findings. Title is now an enrichable field; a re-import keeps an applied title.

## 2026-12-13 — PIM: fitment, condition, photos and specifics from Omni Core data; photo-link repairs

- New source sync (`backend/src/pim/pim-sources.ts`, migration `1793200000000-PimProductSources`): matches PIM SKUs to `ebay_published_listings` (102,447 of 103,469), `catalog_products` (34,343) and `listing_records` (30,891) and stores what they hold in `pim_product_sources` and `pim_product_fitments`. Runs on import and on a manual re-run.
- Fitment: one source per product (live eBay compatibility, else catalogue, else listing records, else another SKU with the same part number and brand), held to the years in the title for catalogue and record rows. New findings: "No vehicle fitment", "Fitment reaches beyond the years in the title", "Fitment years do not include the year in the title". The product drawer lists the fitment and the matching Omni Core records; the year filter also matches fitment years.
- New suggestions from the same SKU in Omni Core: condition, photos, item specifics, brand, part number, category (id with name), catalogue description.
- Photos: links on the deleted bucket `solarrisebackupbucket` (51,849 URLs; 2,389 products had no working photo) and on the private bucket are rewritten to the app's image route; new findings "No photo loads" (blocker) and "Some photos do not load". 48 products had two links glued into one; the importer splits them and a finding plus suggestion repair existing rows. New env `PIM_IMAGE_BASE_URL` (optional).
- Fixes: applying a suggestion marks competing pending ones for the same field `superseded` (a later photo rule overwrote listing photos in testing); an apply during a running analysis now queues a second analysis (on 2026-12-13 thirteen "Apply all" clicks got one run, which read some values only partly); `mpn_mismatch` rewritten and statistics refreshed before the findings (one rule took 106 s instead of under 1 s); a re-import keeps enriched photos, condition, description and category.
- New command `npm run pim:run -- [--refresh] [--apply=rules] [--analyze]`.
- Gap report against the production database: docs/operations/PIM_GAP_REPORT_2026-12-13.md.
- Production (2026-12-13): migration `1793200000000` run by hand 15:40 UTC; source sync and applies run with image `pim3-38569c9f-20261213` in one-off containers (dir `/home/ubuntu/realtrackapp-pim3-38569c9f-20261213/`). eBay status went from 8,009 / 94,483 / 977 (ready / optimize / blocked) to 9,847 / 92,962 / 660; 29,284 products have fitment. Backend and frontend `pim3-38569c9f-20261213` live 16:57 UTC (user-approved switch during the weekly listing sync); rollback tags `rollback-pim3-38569c9f-20261213`.

## 2026-12-13 — New: Product Information Management (PIM) page for Auto Parts

- New page `/auto-parts/pim` ("Product Info (PIM)" in the Auto Parts sidebar) with four views: Overview (eBay readiness, quality, field coverage), Products (search, filters, detail drawer), Findings and Enrichment. Frontend: `src/components/pim/`, `src/lib/pimApi.ts`.
- New backend module `backend/src/pim/` and API `/api/pim` (overview, products, facets, product detail, aggregate, suggestions, apply, reject, analysis run).
- Migration `1793100000000-CreatePimTables`: seven new `pim_*` tables. Nothing existing is altered.
- New script `npm run pim:import -- <file>`: streams a PIM export (`pim_products.json`, 2.8 GB, 103,469 products) into the tables in about 5 minutes, then runs the analysis. It also reads a `.json.gz` file directly. The 2.5 GB of description HTML is reduced to the part-specific text (about 23 MB); the HTML is not stored.
- Analysis: 46 SQL rules for gaps, anomalies and eBay checks give every product a quality score and an eBay status (ready / optimize / blocked). 12 enrichment rules propose values from data already present; they are applied only on request and never touch eBay. No AI is used.
- New permissions `pim.view` (super admin, admin, manager) and `pim.manage` (super admin, admin).
- MCP connector: four read-only tools (`pim_overview`, `pim_aggregate`, `pim_search`, `pim_get_product`).
- Release (main `c6e76fe5`, 2026-12-13): dir `/home/ubuntu/realtrackapp-pim-c6e76fe5-20261213/` (`stage.sh`, `switch-*.sh`, `rollback-*.sh`, `migrate.sh`, `run-import.sh`, `auto-switch-30h.sh`, `grant-after-switch-32h.sh`). Images = live image + whole new dist; overrides replace the previous release's in the `-f` chain (compose config diff = image line only). Checks against live: a rebuild of the live commit was byte-identical to the live frontend (0 of 215 files differ), so the 40 changed frontend chunks come from this change alone (the new lazy chunk re-splits shared modules); the backend differs in 13 files (`pim/*`, the migration, the import script, `app.module`, `mcp-tools.service`, `permission-registry`).
- Frontend `realtrackapp-frontend:pim-c6e76fe5-20261213` live 13:43 UTC (keeps the `/.well-known/oauth-*` forward). Migration `1793100000000` run by hand with the new image at 13:47 UTC, straight to Postgres. Export uploaded as `pim_products.json.gz` (425 MB, sha256 `eeaab751…`) and imported 13:47–13:54 UTC in a one-off container with a 640 MB heap: 103,469 products, 329,603 findings, 185,802 suggestions, 880 MB; 6,415 ready, 79,172 optimize, 17,882 blocked (9 products are judged by the cached eBay category instead of the baseline, hence 6 more findings than locally).
- Backend `realtrackapp-backend:pim-c6e76fe5-20261213` live 14:01 UTC. It was staged behind a watcher that waits for BullMQ to be idle, because the weekly published-listings sync was running (1 account active, 8 queued). The owner then chose to switch at once (`switch-backend-now.sh`: only the listing-sync queue may be active, publish queues empty). The account sync in progress (`3ac5ba32`, started 11:13 UTC) was interrupted and is retried by BullMQ when its lock expires (about 15:20 UTC); the next account started on the new backend at 14:01. No migration was pending on boot, 0 errors in the boot log, `ORDER_IMPORT_CRON`, `ANTHROPIC_API_KEY` and `EBAY_VERIFICATION_TOKEN` are still set. `grant-after-switch-32h.sh` granted `pim.view` / `pim.manage` to `super_admin` and `admin` (customized on production, so the boot sync skips them) at 14:01:07; `manager` got `pim.view` from the registry sync. `/api/pim/*` answers 401 without a login. Rollback tags `rollback-pim-c6e76fe5-20261213`; the `pim_*` tables can stay, older code ignores them.
- Also on production, at the owner's request: a second super admin account, created as a copy of the existing one (same role, workspace and team memberships, same stored password hash). Details: docs/product/pim.md, docs/decisions.md 2026-12-13.

## 2026-12-12 — Fix: the catalogue publish dialog lists every active eBay store

- `stores.service.ts` / `stores.controller.ts`: `GET /stores/by-channel/ebay?includeUnavailable=1` also returns active stores that cannot be published to, with `publishable: false`, `unavailableReason` (eBay sign-in expired / account disabled, marketplace not set up on the account, or which default policy is missing) and `ownerOrganizationId`. Publishable stores carry `publishable: true`. Without the flag the response is unchanged.
- `PublishModal.tsx` asks with the flag and lists such stores greyed out under "Not available right now", with the reason and a Fix link to eBay Integrations. They cannot be selected and "Select all" skips them.
- On prod (2026-12-12) 5 of the 15 active auto-parts stores were hidden: Superior Auto Parts and K. Euro Japan Auto Parts (reconnect required), K. Brit Auto Depot - UK (account disabled), Heritage uk (no return policy on EBAY_MOTORS_US) and outbackprecisionspecialists AUS (store set to EBAY_MOTORS_US, its account only has EBAY_AU policies). See docs/decisions.md 2026-12-12.
- Prod data (2026-12-11 20:34 UTC, user-approved): Heritage uk `8f0522c2` → `EBAY_GB` and outbackprecisionspecialists AUS `7ee2853d` → `EBAY_AU` (`stores.ebay_marketplace_id` and `config.marketplace`), so both match the policies their accounts have and are publishable. Old rows in `store_marketplace_backup_20261212`. No publish jobs had targeted either account in 30 days. A reconnect re-authorizes the account in place and leaves the store's marketplace alone (only a new connection sets it).
- Release (main `46b5d218`): dir `/home/ubuntu/realtrackapp-publish-stores-46b5d218-20261212/` (`stage.sh`, `switch-*.sh`, `rollback-*.sh`, `auto-switch.sh`). Images = live image + whole new dist; overrides replace the previous release's in the `-f` chain (compose config diff = image line only). Dist checks against live: backend differs only in `stores.controller.js` / `stores.service.js`; frontend in `CatalogManager` and `multiStoreApi` (plus import-alias shifts in `PublishedListingsPage` and `SkuDetailPage`). Frontend `realtrackapp-frontend:publish-stores-46b5d218-20261212` live 2026-12-11 20:31 UTC (keeps the `/.well-known/oauth-*` forward; with the old backend it shows the same list as before). Backend `realtrackapp-backend:publish-stores-46b5d218-20261212` live 2026-12-11 20:49 UTC, switched by the detached `auto-switch.sh` once BullMQ was idle (898 publish jobs were queued at release time). Rollback tags `rollback-publish-stores-46b5d218-20261212`.

## 2026-12-11 — Fix: fashion publishes no longer wait for the Trading API allowance

- `ebay-multi-store-listing.service.ts`: the Trading allowance check counts only targets that will call Trading. Fashion targets publish through the Inventory API and count only when the listing already exists on that store as a Trading-only listing. Queued fashion targets no longer count as in-flight Trading calls.
- Publish Studio run `7ff84792` lost 135 of 228 new fashion listings to "eBay Trading API allowance is low (0 call(s) remaining…)" although none of them needed Trading. See docs/decisions.md 2026-12-11.
- Release (main `1d4efeff`): backend `realtrackapp-backend:trading-gate-1d4efeff-20261211` = `FROM sell-limit-d35bf381-20261211` + whole new dist (only `ebay-multi-store-listing.service.*` differ from live, 2,355 files compared). Its override is the sell-limit one with only the image line changed and replaces it in the `-f` chain (compose config diff = image line only). Live 2026-12-11 16:45 UTC through `auto-switch.sh` once BullMQ was idle. Dir `/home/ubuntu/realtrackapp-trading-gate-1d4efeff-20261211/`, rollback tag `rollback-trading-gate-1d4efeff-20261211`. Frontend unchanged. The 135 rows were retried as Studio run `0d5de157` (re-check, skip-AI, same policies).

## 2026-12-11 — Fix: bulk publish stops a store's remaining listings after eBay's selling-limit error

- `ebay-listing-publish.processor.ts`: a target that fails with eBay 21919188 ("reached the amount you can list", or the item-count variant) is saved with `errorPayload.reason = 'ebay_selling_limit'`. Other targets of the same job for that eBay account then fail without calling eBay (checked before validation and again right before the eBay call). On 2026-12-10 two 500-listing runs to VW & RR spent 1,000 AddFixedPriceItem calls on the same error.
- `PublishProgressPanel.tsx`: a banner names the stores at their limit and links eBay's selling-limits page.
- Scoped to one job, so publishing again after eBay raises the limit spends at most a few calls. No migration. See docs/decisions.md 2026-12-11.
- Release (main `d35bf381`): dir `/home/ubuntu/realtrackapp-sell-limit-d35bf381-20261211/` (`stage.sh`, `switch-*.sh`, `rollback-*.sh`, `auto-switch.sh`). Images = live image + whole new dist; overrides = previous ones with only the image line changed (compose config diff = image line only). Dist checks against live: backend differs only in the publish processor and `sellerpundit.types.d.ts`; frontend only in `CatalogManager` after hash normalisation. Rollback tags `rollback-sell-limit-d35bf381-20261211`.
- Frontend `realtrackapp-frontend:sell-limit-d35bf381-20261211` live 2026-12-11 09:31 UTC (FROM `publish-poll-d73d6f9f-20261208`, keeps the `/.well-known/oauth-*` forward). Backend `realtrackapp-backend:sell-limit-d35bf381-20261211` (FROM `sync-verify-c3199142-20261210`) switches through a detached `auto-switch.sh` once BullMQ is idle; a 700-target bulk run and Studio publishes were running at release time.

## 2026-12-10 — Fix: full listing sync no longer ends listings that are still live on eBay

- `published-listings-sync.service.ts`: before ending an unseen listing, the prune looks it up on eBay by SKU. Live listings stay active, unverifiable ones are left alone, and listings ended in the last 8 days that are live again are set back to active. Blackline's 2026-12-10 run had ended about 37% of 15,967 listings wrongly.
- `ebay-trading-api.service.ts`: one EndTime window for all pages of a GetSellerList run (`liveEndTimeWindow`), and `findLiveItemIdsBySku` for the check.
- New env: `PUBLISHED_LISTINGS_PRUNE_VERIFY`, `PUBLISHED_LISTINGS_PRUNE_VERIFY_MAX`, `PUBLISHED_LISTINGS_PRUNE_REVIVE_DAYS`. See docs/decisions.md 2026-12-10.

## 2026-12-10 — Fix: full listing sync of a large store (Blackline) no longer runs the backend out of memory

- `ebay-trading-api.service.ts`: `parseItems` (GetSellerList / ActiveList) copies parsed values into fresh strings (`detachStrings`). Regex captures kept every ~2 MB `ReturnAll` page alive, and a 600-page Blackline walk exceeded the 1,280 MB heap. It crashed the backend twice on 2026-12-10. Probe: 126 MB retained per 60 pages before, 9 MB after. See docs/decisions.md 2026-12-10.

## 2026-12-10 — Fix: the listing mirror marks ended listings again (full sync was starved by the delta schedule)

- `published-listings-scheduler.service.ts`: the delta and full schedules each take their own leader lock. Before, production's delta cron (`0 3 * * 0`) fired in the same minute as the full sync and won the shared lock, so only deltas ran from 2026-10-25. Either cron accepts `off`. The lock TTL is 720 s (it was 720,000 s).
- `ebay-trading-api.service.ts`: `getSellerList` always sends the EndTime window, because GetSellerList has no ModTime filter and the delta's `ModTimeFrom`-only request failed. `getAllLiveListings` returns `{ items, complete }`, and ActiveList is merged only for stores under its 25k cap.
- `published-listings-sync.service.ts`: it prunes unseen rows as ended, and advances `lastSuccessfulSyncAt`, only when the live set is complete. An ActiveList-only fallback (25k cap) no longer prunes.
- Production: `PUBLISHED_LISTINGS_SYNC_CRON=off`; the full sync stays weekly (Sunday 03:00). See docs/decisions.md 2026-12-10.

## 2026-12-08 — Fix: catalog bulk publish showed listings as failed that the server published (main `d73d6f9f`; frontend released 15:14 UTC, backend 15:28 UTC)

- Release dir `/home/ubuntu/realtrackapp-publish-poll-d73d6f9f-20261208/` (`switch-*.sh`, `rollback-*.sh`, args and
  rollback args built from each container's own `-f` list, backend override = previous with only the image line changed,
  so ANTHROPIC_API_KEY / EBAY_VERIFICATION_TOKEN / order-poll-1min are kept). Images = live image + whole new dist.
  Rollback tags `rollback-publish-poll-d73d6f9f-20261208`. No migration.
- Frontend `realtrackapp-frontend:publish-poll-d73d6f9f-20261208` (FROM `mcp-82e42dc3-20261207`, keeps its nginx.conf)
  live 15:14 UTC. After hash normalisation, 205 of 206 assets match the previous live bundle; only `CatalogManager`
  (holds the panel) differs. `/.well-known/oauth-*` still answers 200.
- Backend `realtrackapp-backend:publish-poll-d73d6f9f-20261208` (FROM `s3-pools-c20448b3-20261208`); a dist md5 diff
  shows only `ebay-listing-publish.processor.js` changed. Not switched at release time because the Artistic Haul Studio
  run was draining `fashion-batch-publish` (3 active, ~200 waiting). `auto-switch.sh` in the release dir switches it once
  that queue is empty and no BullMQ job is active (gives up after 4 h); outcome in `auto-switch.log`.
  It switched at 15:28:44 UTC once the queue drained. Checked after: healthy, `/api/health` 200, ANTHROPIC_API_KEY /
  EBAY_VERIFICATION_TOKEN / FASHION_STUDIO_WEB_SEARCH set, order import still every minute, no errors. Prod == main.

- Report: "Publishing complete (partial) — 41 published, 149 failed", every failed row reading
  "Could not read publish progress". Prod job `0c0e0a1f` (14:06 UTC, 190 listings × 2 stores) actually finished
  372 of 380 targets live; the earlier job `1598adee` (13:49 UTC) finished 184 of 190. The browser's progress
  read after 14:09:26 UTC never reached nginx (a client-side network drop), and the panel's poll loop treated
  that one failed read as the end: it stamped every unfinished listing "failed" while the BullMQ job kept running.
- `src/components/catalog/PublishProgressPanel.tsx`: a failed progress read is retried with backoff (3 s → 30 s)
  and shown as "Connection lost — retrying…". Only a permanent 4xx or 15 minutes without contact stops the loop,
  and then unfinished listings show **Not confirmed** (amber), never failed. A `skipped` target whose item was
  already live on that store (`resultPayload.duplicateExistingListingId`) now counts as published.
- `backend/src/integrations/ebay/processors/ebay-listing-publish.processor.ts`: saving the eBay item id onto
  `catalog_products.ebay_item_id` (unique index `idx_catalog_ebay_item_id`) is best-effort. When another catalog
  row already holds that item id, it logs a warning instead of marking a live listing "failed" with
  `duplicate key value violates unique constraint "idx_catalog_ebay_item_id"` (9 targets across the two jobs,
  all already live on eBay).
- Remaining genuine failure in those jobs: 1 × eBay 291 "You are not allowed to revise ended listings".

## 2026-12-08 — Fix: "Failed to fetch" on every page (Fashion Sales insights etc.) from host nginx connection exhaustion (host config only, 11:39 UTC; backend and frontend images unchanged)

- Host nginx ran out of `worker_connections` (2 × 768) again from 03:05 UTC, and nonstop 10:56–11:34 UTC.
  About 1,375 idle keep-alive connections from eBay's image fetchers, plus ~750 slow `/api/storage/serve`
  requests (5 s S3 connection timeouts in the backend), filled every slot.
- 11:33:47 UTC: `docker restart realtrackapp-backend-1` (same image `s3-leak-4903c0dc-20261207`, no recreate).
  Images went back to 30–75 ms. No Studio batch was running.
- 11:39 UTC: `/etc/nginx/nginx.conf` now has `worker_connections 8192`, `worker_rlimit_nofile 32768` and
  `keepalive_timeout 15s` (default was 75 s). Backup: `/etc/nginx/nginx.conf.bak-20261208-conn-exhaustion`.
  Client connections fell from ~1,390 to ~600, with no alerts since.
- The backend's S3 pool stalls under eBay image bursts with few real sockets. The cause is not proven.
  See docs/decisions.md (2026-12-08).

## 2026-12-08 — Fix: image proxy can no longer fill nginx; transient S3 errors are 503, not a cached 404 (released 11:51 UTC: `c20448b3`, backend `s3-pools-c20448b3-20261208`; frontend unchanged)

- Backend image = `FROM s3-leak-4903c0dc-20261207` + whole dist; only `storage/storage.{controller,service}.js`
  and the new `storage/s3-pool.js` differ. Override = previous with only the image line changed (ANTHROPIC_API_KEY,
  FASHION_STUDIO_WEB_SEARCH, EBAY_VERIFICATION_TOKEN kept); order poll still every minute. No migration, no BullMQ job
  active at the switch. Dir `/home/ubuntu/realtrackapp-s3-pools-c20448b3-20261208/`; rollback `./rollback-backend.sh`
  (tag `rollback-s3-pools-c20448b3-20261208`). Checked after the switch: images 200 in 0.07–0.08 s, a missing image 404,
  `/api/fashion/insights` reachable, no errors, pool warnings or nginx alerts.
- `backend/src/storage/storage.service.ts`: `getObjectStream` uses its own S3 client and pool (`maxAttempts: 1`), so
  public image bursts don't share slots with publish jobs. A body idle for 30 s is destroyed. Both pools log
  `S3 <pool> pool under pressure: inUse= connecting= waitingForDns= free= queued=` every 15 s while under pressure
  (`backend/src/storage/s3-pool.ts`).
- `backend/src/storage/storage.controller.ts` `serve()`: transient S3 errors answer 503 + `Retry-After: 10` +
  `Cache-Control: no-store` (was a 404 that nginx cached for 1 min). Past 300 open image requests, it answers 503 at
  once. Failure logs are batched to one line per 10 s.

## 2026-12-07 — Fix: app-wide 500s (Publish Studio tracking page etc.) from leaked S3 image sockets (released 21:31 UTC: branch `fix/s3-stream-leak` `4903c0dc`, backend `s3-leak-4903c0dc-20261207`; frontend unchanged)

- Backend image = `FROM json-limit-c5c441be-20261207` + whole dist; only `storage/storage.{controller,service}.js`
  differ. Same override env lines (ANTHROPIC_API_KEY, FASHION_STUDIO_WEB_SEARCH, EBAY_VERIFICATION_TOKEN); order poll
  still every minute. Dir `/home/ubuntu/realtrackapp-s3-leak-4903c0dc-20261207/`; rollback tag
  `rollback-s3-leak-4903c0dc-20261207`. No migration. Switched with 3 `fashion-batch-publish` jobs "active": all three
  had been stuck in IMAGES_PROCESSING on the same S3 pool since 21:11, and BullMQ re-ran them; they published at 21:33.
  Checked on prod after the switch: images 200 in 0.03–0.13 s (were hanging past 20 s), no nginx connection alerts or
  upstream timeouts, no SDK socket warnings, the tracking API returns 200, and the publish queue drains again.

- `GET /api/storage/serve/*` piped S3 bodies with `body.pipe(res)`. When a client (mostly eBay's image fetchers)
  disconnected mid-image, the S3 body was never destroyed and held one of the S3 client's 50 pooled sockets for
  good. Once all 50 leaked, image requests queued forever (9,685 queued at the worst point). nginx then ran out of
  `worker_connections` and returned 500 on every route, including
  `GET /api/fashion/publish-studio/runs/:id/tracking`.
- `backend/src/storage/storage.controller.ts` `streamObject`: `stream.pipeline` plus an abort of the S3 request
  when the client leaves first. `backend/src/storage/storage.service.ts`: the S3 client has `connectionTimeout`
  5 s, `socketTimeout` 30 s and `maxSockets` 200; `getObjectStream` takes an optional `abortSignal`.
  See docs/decisions.md (2026-12-07).

## 2026-12-07 — Fix: Publish Studio run start failed with "request entity too large" (released 18:25 UTC: main `c5c441be`, backend `json-limit-c5c441be-20261207`; frontend unchanged)

- Backend image = `FROM studio-5000-f45e0056-20261207` + whole dist; only `main.js` differs. Same override env lines;
  order poll still every minute. Checked on prod: a 200 KB body (5,000 UUIDs) to `POST …/publish-studio/runs` now
  reaches auth (401, was 413); a 6 MB body is still 413. Dir `/home/ubuntu/realtrackapp-json-limit-c5c441be-20261207/`;
  rollback tag `rollback-json-limit-c5c441be-20261207`. No migration.

- `POST /api/fashion/publish-studio/runs` with ~3,470 catalogue IDs (135 KB) hit Express's default 100 KB JSON
  body limit (413, `PayloadTooLargeError`). `backend/src/main.ts` now registers the JSON parser with `limit: '5mb'`
  (`app.useBodyParser('json', …)`; Nest skips its own default JSON parser, `rawBody` still kept). Applies to every
  JSON route. The entry below was wrong to cite a 2 MB JSON limit: that limit is only for the XML text parser.

## 2026-12-07 — Publish Studio takes up to 5,000 SKUs (released 18:01 UTC: main `f45e0056`, backend `studio-5000-f45e0056-20261207`; frontend unchanged)

- Backend image = `FROM track-group-486b7352-20261207` + whole dist of main `f45e0056`; only
  `fashion-publish-studio.{service,dto}.js` differ from the previous live dist. Override keeps `ANTHROPIC_API_KEY`,
  `FASHION_STUDIO_WEB_SEARCH`, `EBAY_VERIFICATION_TOKEN`; order poll still every minute. Release dir
  `/home/ubuntu/realtrackapp-studio-5000-f45e0056-20261207/` (`switch-backend.sh`, `rollback-backend.sh`); rollback tag
  `rollback-studio-5000-f45e0056-20261207`. No migration.

- `MAX_RESOLVE_SKUS` and the `StudioResolveDto.skus` / `StudioStartDto.catalogProductIds` caps go from 2,000 to 5,000
  (`backend/src/fashion-batch-publish/fashion-publish-studio.{service,dto}.ts`). The page reads the cap from
  `GET capabilities` (`maxSkus`), so the frontend needs no rebuild. Resolve and start use batched `ANY($n)` queries,
  and 5,000 SKUs stay well under the 2 MB JSON body limit. (Corrected 2026-12-07: JSON was capped at 100 KB, so
  starting a run with more than ~2,600 IDs failed until the fix above.)

## 2026-12-07 — Publish Studio tracking counts the whole run group (released: main `486b7352`, backend `track-group-486b7352-20261207`; frontend unchanged)

- **Fix:** the batch tracking page (`GET /api/fashion/publish-studio/runs/:id/tracking`) counted
  only batches created at or after the opened batch. A multi-store run creates its batches one
  after another, so a sibling batch can start a moment earlier; its rows showed **Not started**
  although they had been checked. Run d60a836b showed 19 such rows (14 needing a fix, 4 failed,
  1 already live), whose batches d324bfb5 and 64a61ef3 began 2.3 s and 0.5 s before it.
- The cutoff is now the earliest batch of the run group (`groupStart()` in
  `fashion-studio.rules.ts`), for both the per-listing state and the run history. No API shape
  change, except that run-group entries in the run report also carry `createdAt`.
- Release: image FROM `mcp-82e42dc3-20261207` + whole dist (only the 2 changed compiled files
  differ from live); override keeps the Anthropic and eBay env lines; release folder
  `/home/ubuntu/realtrackapp-track-group-486b7352-20261207/` (`switch-backend.sh`,
  `rollback-backend.sh`, RELEASE.md). Verified: run d60a836b now shows 1,094 published, 15 needs
  fix, 4 failed, 1 skipped and none "Not started".

## 2026-12-07 — MCP server for Claude and ChatGPT (released 15:57 UTC: main `82e42dc3`, backend and frontend `mcp-82e42dc3-20261207`)

- New **MCP server** at `POST /api/mcp`, Streamable HTTP with stateless JSON responses and
  protocol 2024-11-05 through 2025-11-25.
- Users add Omni Core as a connector in Claude (custom connector), Claude Code or ChatGPT
  (developer-mode connector), then sign in on an Omni Core sign-in and consent page.
- **OAuth 2.1:** RFC 9728 and RFC 8414 discovery at `/.well-known/oauth-*`, RFC 7591 dynamic
  registration limited to Claude, ChatGPT and loopback redirect hosts, PKCE S256, single-use
  codes in Redis, and opaque hashed tokens (1 hour access, 30 day refresh, rotated) that work
  only at `/api/mcp`.
- **16 read-only tools** acting as the signed-in user through the regular API, so permissions,
  workspaces and store access apply unchanged:
  - catalog search and items for automotive, fashion and B&I
  - orders and order stats
  - eBay listings and stores
  - stock summary, items and item detail
  - dashboard and sales report
  - `search` / `fetch` for ChatGPT
- Credential fields are stripped from tool output.
- New permission `mcp.connect` (default `super_admin`, `admin`; prod roles need a manual grant).
- Migration `1793000000000-McpOAuth` adds the tables `mcp_oauth_clients` and `mcp_oauth_tokens`.
- `docker/nginx.conf` now forwards `/.well-known/oauth-protected-resource*` and
  `/.well-known/oauth-authorization-server*` to the backend. A release needs both a backend
  and a frontend image.
- Guide: `docs/architecture/MCP_SERVER.md`.
- Release: `mcp.connect` was granted on prod to `super_admin` (1 user) and `admin` (15 users). The migration ran on boot.
  Release dir `/home/ubuntu/realtrackapp-mcp-82e42dc3-20261207/`; rollback tags `rollback-mcp-82e42dc3-20261207`.

## 2026-12-06 — Fashion menu without Overview and Store performance (released: main `afcb005d`, frontend `fashion-hide-overview-afcb005d-20261206`)

- The Fashion workspace no longer shows **Overview** or **Store performance** (owner's request). `/fashion` now opens the first Fashion page the user may see (Sales insights for most roles); `/fashion/store-overview` redirects there. Auto Parts and Business & Industrial are unchanged. Frontend only; no backend or permission change.
- Release: frontend image = `FROM fashion-insights-24aca70e-20261206` + new `dist/`; dir `/home/ubuntu/realtrackapp-fashion-hide-overview-afcb005d-20261206/` (`switch.sh`, `rollback.sh`, args); rollback tag `realtrackapp-frontend:rollback-fashion-hide-overview-afcb005d-20261206`. Prod frontend == main `afcb005d`; backend unchanged (`ebay-account-deletion-c180ddd8-20261206`).

## 2026-12-06 — eBay Marketplace Account Deletion endpoint (released 10:36 UTC: branch `feat/ebay-account-deletion` c180ddd8, backend `ebay-account-deletion-c180ddd8-20261206`; on `main` as `b535d1ba`, so prod backend == main)

- New public `GET`/`POST /api/ebay/account-deletion`. GET answers eBay's challenge (SHA-256 of challenge + `EBAY_VERIFICATION_TOKEN` + endpoint URL; 200 `application/json`). POST verifies `x-ebay-signature` against eBay's public key (412 if it does not verify, 500 if the key cannot be fetched) and queues `MARKETPLACE_ACCOUNT_DELETION` notifications once per notification id (204).
- Migration `1792900000000-EbayAccountDeletionRequests` (new table `ebay_account_deletion_requests`); feature flag `ebay_account_deletion_erasure` seeded off. No erasure runs.
- `EBAY_VERIFICATION_TOKEN` is passed to the backend container by the release's compose override; later backend recreates must keep it.
- Found: `POST /api/channels/webhooks/ebay` accepts unsigned requests (`docs/KNOWN_GAPS_AND_RISKS.md` R17).
- Record, buyer-data map and proposed erasure plan: `docs/operations/EBAY_ACCOUNT_DELETION.md`.

## 2026-12-06 — Fashion sales insights (released: main `23d93e8a`, backend and frontend `fashion-insights-23d93e8a-20261206`)

- New **Sales insights** page in the Fashion workspace (`/fashion/insights`, `fashion.dashboard.view`): sales, profit before cost of goods, eBay fees, sell-through, stores, what sells (brand / type / category / department / size / colour / condition), price bands, days since listed, order status, repeat buyers, ship-to states, stock location, listing health and latest sales, for 30 days to all time and per store.
- **Baseline from a 3Dsellers export**, uploaded on the page (`POST /api/fashion/insights/import`, `fashion.import`), streamed from disk; buyer names, addresses and phones are never stored.
- **Kept current from the connected Fashion stores:** orders from Omni's 1-minute eBay poll (no extra calls); listing changes hourly via eBay `GetSellerEvents` + `GetSellerList` (~2 Trading calls per seller per hour; weekly full pull). Manual `POST /api/fashion/insights/sync`. The shared listing mirror is untouched.
- **Fix (same day):** older Omni orders have no eBay item id, so their lines were keyed by SKU and counted twice next to the baseline line; the item id now comes from the baseline line or the seller's listing with that SKU.
- **Store by store (same day, user ask):** a panel per store with its own listings, unique SKUs, value, sales, fees, profit, top brands and item types, listing health, ships-from and latest sales, next to the consolidated view.
- **Profitability and unique SKUs (same day, user ask):** new Profitability section (fees, shipping/item cost, profit, margin, per store and per brand; live orders estimated from each store's recorded rates) and Unique SKUs section (SKUs listed on several stores counted once: stock, value, sell-through, price differences, sold-but-still-listed check). The headline Profit tile now includes those estimates. The page no longer names 3Dsellers, and the reload panel is hidden.
- **Polish (same day, after the first look in the browser):** the store and period controls sit on their own row (the title column was squeezed to a sliver beside them); the order-status bars were crushed to nothing in the narrow column and now get the room; "days since listed" uses 0–7 / 8–14 / 15–30 / 31–90 / over 90 days, because almost every active listing was (re)started in late November and the old 0–30 bucket held 23,272 of 23,299; more ship-to country names (Moldova, Norway, Spain, Mexico, Chile, South Africa, …).
- Migration `1792800000000-FashionMarketInsights` (4 new tables). Record: `docs/product/fashion-sales-insights.md`.

## 2026-12-05 — Orders from before a store joined Omni (released: main `f1e04e17`, backend `order-history-f1e04e17-20261205`)

- **Fix:** a store's first order poll only looked back one hour, so sales made before the store was added to Omni were never imported (37 eBay orders in the last 90 days: Salvage Auto Parts, Parts Bazar 360, Motor Supply Company, Artistic Haul, Primewardrobeusa). Each polled store now gets its last 90 days of eBay orders once — after boot for existing stores, on the first poll for new ones. Orders older than an hour are imported **for the record only**: no stock allocation and no cross-store sale sync for a sale that happened before Omni managed the store. Marker: `stores.config.orderHistoryBackfilledAt`.
- **Fix:** cross-store sale sync skipped cancelled/refunded orders by Omni's own `status`, which stays `pending` for imported eBay orders; it now also checks eBay's `channel_status`.
- Known orders are rewritten only when eBay's status really changed (the jsonb read back from Postgres has its keys in another order, so every re-read used to count as a change).
- The one-off "untracked status" boot refresh is replaced by this history backfill (it also refreshes known orders' eBay status). Off switch unchanged: `ORDER_STATUS_BACKFILL_ON_BOOT=0`.

## 2026-12-05 — Store performance in every vertical (released: main `4e470e18`, backend and frontend `store-overview-4e470e18-20261205`)

- New **Store performance** page in Automotive (`/auto-parts/store-overview`), Fashion (`/fashion/store-overview`) and Business & Industrial (`/business-industrial/store-overview`), each for its own stores: active listings per eBay marketplace, listed inventory value, warehouse stock, orders and revenue for 7/30/90/365 days with the previous-period trend, orders by eBay status, open orders to ship, and stores needing attention.
- `GET /api/dashboard/store-overview?vertical=&days=`, gated by the vertical's dashboard permission. Listing figures come from an hourly snapshot (no eBay calls, no 30-second query per page load).
- **Fix:** imported eBay orders stayed `pending` forever. Orders now record eBay's own status (`channel_status`, `channel_status_detail`, `channel_updated_at`; migration `1792700000000-OrderChannelStatus`). The one-minute order poll asks for orders *modified* since the watermark, so status changes come in the same single call per store. Older orders are filled in once after boot (and on demand with `POST /api/orders/import/ebay/refresh-status?days=90`); the refresh only updates orders Omni has and never imports missing ones.
- Record: `docs/product/all-verticals-overview.md`.

## 2026-12-05 — Fewer eBay API calls (released: main `6a254788`, backend `ebay-quota-6a254788-20261205`)

- The eBay application token (Browse, Taxonomy, Analytics) is cached until shortly before it expires instead of requested for every call.
- Taxonomy: the default category tree id is cached per marketplace, item aspects per category for 24 hours (`EBAY_TAXONOMY_ASPECTS_CACHE_HOURS`). After a 429, Taxonomy calls pause for 30 seconds instead of hitting eBay again.
- Publishing reuses a store's fulfillment, payment and return policy lists for 10 minutes instead of fetching all three for every listing.
- The Trading allowance check before a publish submission is reused for 60 seconds.
- Cross-store sale sync: a retry asks eBay again only for the stores whose SKU lookup failed.
- Queue retries wait (exponential, from 5 seconds) instead of running at once.
- The 2-hourly generic inventory sync no longer touches eBay connections (it only produced 401s and would have written quantity 1); eBay stock stays with the StockModule.
- Order polling is unchanged (every minute). Record: `docs/operations/EBAY_API_QUOTA_2026-12-05.md`.

## 2026-12-03 — Publish Studio: skip the AI check (released: main `fb59a577`)

- New option "Skip the AI check" on the Studio page and in "Publish to other stores", and "Run N without the AI check" on a run report. No Claude call, no AI changes; the basic and eBay checks stay.
- A live run without the AI check needs the person to confirm authenticity (`confirmAuthenticity`, `fashion.review`, `fashion.authenticity.review`). An earlier AI block on the same photos and data still counts.
- `POST runs` and `POST runs/:id/recheck` take `skipAi`. Migration `1792600000000-FashionStudioSkipAi`.
- A stopped run shows as stopped instead of running forever; "Paused (AI billing)" is now "Paused".
- Operations: live run `34cc5132` on The Fashion Story was stopped on the server (1,978 of 1,999 listings untouched).

## 2026-12-03 — Publish Studio: picked policies and location also update live listings (released: main `bcce13a2`)

- A shipping, payment or return policy or a location picked for a store is sent to new and live listings, from the Studio page and from "Publish to other stores". "Default" keeps what a live listing has on eBay (before, with the box ticked, it was replaced with the store default).
- The "Policies and location" checkbox is gone. A run can change only policies or location: untick every part and pick them.
- Listings made outside the Inventory API get picked policies through the Trading API (`reviseFixedPriceItem` takes `SellerProfiles`); their location stays.
- The report shows policy names instead of numbers.

## 2026-12-03 — Fashion Publish Studio: create or update (released: main `fe68f4d9`)

- A run creates the listings that are not on the store and updates the ones that are. Choose which parts an update sends; price, quantity and policies are sent only when ticked. "Leave it alone" creates only the missing ones.
- eBay is asked whether each SKU is live. Updates go through the Inventory API; the Trading API is used only for a listing with no Inventory offer.
- The report and CSV say what was created or updated and what changed. Check-only runs show the same and send nothing.
- `POST runs` takes `onExisting` and `updateFields`. Without `onExisting`, live listings are left alone as before.
- `LIVE_PRICE_DIFFERS` is no longer raised. New held codes: `LIVE_VARIATION`, `LIVE_CURRENCY`.
- Migration `1792500000000-FashionStudioUpsert`.

## 2026-12-01 — Released: origin/main `43f7c314` (NUMBER aspects) and frontend `dbcca073`

- Backend `number-aspects-43f7c314-20261201`, frontend `ai-fix-confirm-dbcca073-20261201` are live. AVP-5663 and AVP-5128-L published after the fix. Record: `docs/architecture/deployment.md`.

## 2026-12-01 — Fix: eBay rejected Fashion listings with a word in Fabric Weight

- Item specifics eBay types as NUMBER are now sent as a number (at most one decimal) or left off when the stored value has no number (`numericAspectValue` in `verticals.service.ts`). Fixes the eBay error "Fabric weight must be greater than 0" that failed AVP-5663 and AVP-5128-L.

## 2026-12-01 — Fix: "Fix N with AI" on the tracking page named the wrong mode

- The confirmation used the original run's mode, so a batch that started as a check and was then re-checked live said "nothing is written" although its live rows are fixed and published. It now counts the listings whose latest run is live (`FashionStudioTrackPage`).

## 2026-12-01 — Released: origin/main `877056a3` (Publish Studio AI fixer)

- Backend and frontend `ai-fix-877056a3-20261201` are live; migration `1792400000000-FashionStudioAiFix` ran on boot. Rollback images `track-fix-115bdbc2-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-12-01 — Publish Studio: the AI fixes the issues it finds

- New AI fixer: a second Claude call per row answers each open issue (sets item specifics, size and Size Type, department, category, measurement unit, price from web comparables, brand, title; or confirms a low-confidence check). Values are validated in code against eBay's allowed values before they are written. Quantity 0 becomes 1 without AI.
- Live runs write the high-confidence answers and re-check those rows automatically in a follow-up run (at most 2), publishing what passes. Check-only runs and lower-confidence answers become one-click fixes with the AI's reason shown.
- Authenticity, counterfeit and logo/brand-mismatch issues still wait for a person.
- "Let the AI fix the issues it finds" on new runs (on by default); "Fix N with AI" on the run report and the tracking page. `POST runs` / `POST runs/:id/recheck` take `aiFix`.
- Migration `1792400000000-FashionStudioAiFix` (`fashion_publish_batches.ai_fix`, `ai_fix_round`; `fashion_publish_batch_items.ai_fixed`). Spec: `docs/architecture/FASHION_PUBLISH_STUDIO.md` § AI fixer.

## 2026-11-30 — Released: origin/main `8874abaf` (batch tracking inline fixes)

- Backend and frontend `track-fix-115bdbc2-20261130` are live (one compiled backend file; frontend page and shared issue row; no migration). Rollback images `batch-tracking-ecdb8f1c-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Batch tracking: fix issues inline and re-check from the same page

- Each unfinished listing on `/fashion/publish-studio/runs/:id/track` has a "Fix N issue(s)" button that opens its issues under the row with the run report's own actions (Apply suggested fix, Edit, Mark as checked, Hold / Release hold, measurement unit). Fixes are saved against the listing's latest unfinished run, so the run report and the tracking page agree.
- A "fixed or checked, waiting for the re-check" bar offers Re-check and, for Fashion admins, Re-check and publish (with a confirmation); progress then shows on the same page.
- `GET runs/:id/tracking` rows now carry `groups` (the listing's issues grouped like the run report, empty once published everywhere), `resolvedCodes`, `quantity`, `measurements` and `measurementsUnit`. The issue row and Edit form moved from `FashionStudioRunPage` into the shared `StudioIssueFix.tsx`.

## 2026-11-30 — Released: origin/main `d97dd5ce` (Publish Studio batch tracking)

- Backend and frontend `batch-tracking-ecdb8f1c-20261130` are live (three compiled backend files; new frontend page; no migration). Rollback images `rule-accept-cf98cabf-20261130` / `studio-unit-dd1669cc-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio batch tracking and publish to other stores

- New page `/fashion/publish-studio/runs/:id/track` ("Track this batch" on each run report, "Track" in Recent runs) and `GET /api/fashion/publish-studio/runs/:id/tracking`. It follows a batch from its original run to the end across every later run, however it was started, and shows per store how many listings are published, in progress, need a fix, blocked or failed; per listing its status, eBay item link, last run, open issues and the other stores it is live on; and the full run history. It refreshes every 10 s while a run is going and exports CSV.
- "Publish to other stores" on the same page: select listings (or all published), choose stores and marketplaces with policies and location, and start a check-only (default) or check-and-publish run, which opens its own tracking page.

## 2026-11-30 — Released: origin/main `b9dd9bd0` (Studio Mark as checked for rule-check issues)

- Backend `rule-accept-cf98cabf-20261130` is live (one compiled file changed; frontend unchanged; no migration). Rollback image `import-commas-6f37b960-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio: "Mark as checked" works on rule-check issues

- Fix: issues raised by the app's own rule checks (brand and title text rules such as `BRAND_COLLAB_CHECK`, `BRAND_TITLE_MISMATCH`, `KEYWORD_SPAM`) ignored a person's fix or "Mark as checked": the report offered the button, but every re-check raised the issue again, so e.g. AVP-11039-xl ("Helena Christensen x H&M", label confirms the collaboration) could never pass. The rule-check issues now go through the same `withoutResolved` filter as Claude's issues; block issues and data-checked codes (price, quantity, missing item specifics, measurement unit) still stay until the data is right.

## 2026-11-30 — Released: origin/main `6cbd585a` (imported item specifics keep their commas)

- Backend `import-commas-6f37b960-20261130` is live (four compiled files changed, one new; frontend unchanged; no migration). Rollback image `studio-sellerdata-2400d915-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Imported Fashion item specifics keep their commas

- Fix: custom item specifics (Fabric Wash, Accents, Pocket Type…) are stored as text and were split at every comma when building the eBay listing, so an imported single value such as "Machine Wash Cold, With Like Colors" went out as two values. A custom value that is still exactly the value the import brought (`_sourceItemSpecifics`) is now sent as one value. Features and Season stay lists, and values a person or the AI wrote keep the comma-list behaviour (the app writes AI lists as "a, b"). Applies to every listing already imported, with no data migration. The stored-check fingerprint keeps the old shape (`legacyCommaSplit`), so no listing needs a new AI check because of this. The parser moved to `verticals/fashion-item-specifics.util.ts`, shared by the import and the aspect builder.

## 2026-11-30 — Released: origin/main `9d1aa3f0` (Studio AI check judges the current listing)

- Backend `studio-sellerdata-2400d915-20261130` is live (one compiled file changed; frontend unchanged; no migration). Rollback image `studio-notes-4986bda3-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio AI check judges the current listing, not the first import

- Fix: the AI check received the first import's item specifics as `sellerItemSpecifics` and the prompt called them "the seller's data", so a fresh check after a person's correction raised the same issues again (AVP-10212-XS: "Seller data lists the brand as Piku" after the brand was set to Victoria's Secret). The check now gets the current listing plus `personCorrected` (fields fixed or confirmed in the app) and the first import as `originalImportItemSpecifics`, history only; the prompt says never to raise an issue only because the import differs, and to question a person-corrected field only when a label clearly contradicts it. The prompt version stays `fashion-studio-v1`, so unchanged listings keep their stored check (no new AI cost); checks made after this release use the new framing.

## 2026-11-30 — Released: origin/main `928db713` (Studio notes clear after a fix)

- Backend `studio-notes-4986bda3-20261130` is live (two compiled files changed; frontend unchanged; no migration). Rollback image `publish-source-09f5bb35-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio: Claude's notes clear after a fix even for data-checked codes

- Fix: since the earlier change today, `MISSING_REQUIRED_ASPECT`, `PRICE_MISSING`, `QUANTITY_ZERO` and `MEASUREMENT_UNITS` were never hidden by a fix, including Claude's own notes with those codes. A stale note (e.g. "Department is required, but the allowed values (Men, Teens, Unisex Adults) do not fit" after the listing moved to Women's Jeans, or "Inseam is required…" after Inseam was set) kept the row in Needs fix with no way out. Now only the checks worked out from the listing data stay; Claude's notes clear once the code is fixed (`withoutResolved(..., { keepDataChecked: false })`).

## 2026-11-30 — Released: origin/main `dbc2064d` (Fashion publish source, single-value aspects)

- Backend `publish-source-09f5bb35-20261130` is live (three compiled files changed; frontend unchanged; no migration). Rollback image `studio-unit-dd1669cc-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Fashion publishes send the catalogue's title, description and category; single-value item specifics stay single

- Fix: a Fashion publish started from the catalogue listing (Publish Studio, batch publish) built its eBay title, description, category and readiness check from the legacy `listing_records` row found by SKU, while the rest of the publish used the catalogue. Studio and editor fixes to the title or category therefore never reached eBay (run `9d37675a` published old record titles such as "Authentic Boys … Youth Size M New"), and AVP-10194-L was checked against its old Women's Leggings category after it was moved to Girls' Leggings. About 6,900 Fashion title pairs and 8,500 category pairs differ between the two. The projection now uses the listing record only when the publish started from that record (`CatalogPublishResolverService.resolve` returns `fromListingRecord`). Nothing is lost: no Fashion listing has a brand, category or condition only on the record.
- Fix: custom item-specific text is split at commas, so a single free-text value like "Machine Wash Cold, With Like Colors" was sent as two values and eBay rejected the listing ("should contain only one value"). For aspects eBay marks `SINGLE`, the build now sends one value: the original text (up to 65 characters) for free-text aspects, or the first allowed value for selection-only ones.

## 2026-11-30 — Released: origin/main `0f94b7a6` (Studio measurement-unit control)

- Backend and frontend `studio-unit-dd1669cc-20261130` are live (two compiled backend files changed; no migration). Rollback images `studio-fixes-9d3d30c6-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio: confirm the measurement unit in the report

- Imported Fashion listings whose source measurements have no unit (11,823 listings) fail the build with "Confirm whether the imported source measurements are in cm or inches". The Studio had no way to answer it, so after the other issues of run `0ed4e9d6` were fixed, the live re-check `92087481` published nothing. The "Measurement units to confirm" group now shows each row's measurements and offers Inches / Centimetres per row and for the selected or all rows (`measurementsUnit` fix; same effect as the listing editor's confirm, without resetting approval). It cannot be marked as checked.

## 2026-11-30 — Released: origin/main `207dcfd7` (Publish Studio fix flow)

- Backend and frontend `studio-fixes-9d3d30c6-20261130` are live (four compiled backend files changed; no migration). Rollback images `main-8fcbe753-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio: fixing issues is consistent and survives a reload

- Found on run `0ed4e9d6` (100 SKUs, Artistic Haul): fixes were saved on the server but the report forgot them on reload (Quantity 0 showed "Apply fix to all 97" again after 96 were fixed), and fixing one issue showed the listing as done in every other group (78 of 100 listings had 2 to 8 issues).
- The report now reads the fix state from the server: each group shows "N done", rows show "Done · waiting for re-check", "On hold" and the listing's other open issues. Group and row offer the same actions (Apply suggested fix, Mark as checked, Hold / Release hold, Edit). A Next step box holds the re-check, and on check-only runs "Re-check and publish N…" with a confirmation.
- Apply writes **every** suggested fix of a code on the row; before, only the first was written and the rest were hidden on the re-check (25 row/issue pairs in that run).
- Edit opens on the field the issue is about, can set the price and any item specific by name (Inseam could not be set before).
- Mark as checked is refused for missing required item specifics, missing price and quantity 0, and those are re-checked from the data every time, so a listing eBay would reject no longer passes the check.
- Fix: internal underscore attributes with object values (the `_sellerpundit` import record on 12,990 Fashion listings, all 100 rows of that run) failed every listing build with "Invalid Fashion attributes". They are kept as metadata and no longer block publishing.

## 2026-11-30 — Released: origin/main `8fcbe753` (Studio compact picker, shared item locations)

- Backend and frontend `main-8fcbe753-20261130` are live (five Studio files changed; no migration). The deployed location list, checked read-only against eBay, offers 9 locations including `KARACHI_PK`. Rollback images `main-4a73c39a-20261130`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio: item location is shared across stores

- Location now means where the items are. Every store's row offers every enabled eBay location of all active Fashion stores, so Karachi (`KARACHI_PK`, on Artistic Haul's eBay account) can be picked for The Fashion Story or Primewardrobeusa too. When the store lacks the location, a live run copies it to that store's eBay account first (same key, address and name). Check-only runs never write to eBay.
- `GET /api/fashion/publish-studio/locations` no longer takes `ebayAccountId`; it returns the merged list with `accountIds`.

## 2026-11-30 — Publish Studio: compact store dropdown, active stores only, eBay location choice

- Step 1 is now one dropdown (active stores only, one entry per marketplace, eBay Motors left out) plus one compact row per chosen target with Shipping, Payment, Return and **Location** selects. The big per-store cards are gone.
- Location lists the seller's enabled eBay merchant locations read live from eBay (new `GET /api/fashion/publish-studio/locations`). Omni had only ever stored the default key (`AE_Dubai` on every Fashion store), which is why a Karachi location never appeared. A chosen location is checked on eBay when the run starts and is used for the preflight and the publish.

## 2026-11-30 — Released: origin/main `4a73c39a` (Publish Studio multi-store targets and policies)

- Backend and frontend `main-4a73c39a-20261130` are live. Migration `1792300000000` ran on boot. The compiled diff showed only the Studio files and the migration. Rollback images: backend `main-cbadd5c0-20261129`, frontend `main-2bc17792-20261129`. Record: `docs/architecture/deployment.md`.

## 2026-11-30 — Publish Studio: all stores, all marketplaces, chosen shipping/payment/return policies

- Step 1 of `/fashion/publish-studio` now lists every Fashion store once per enabled marketplace, with "Select all stores and marketplaces" and "Every store, home marketplace only". Each chosen target has Shipping, Payment and Return policy selects from the store's synced eBay policies ("Store default" keeps today's behaviour), and a "Sync this store's policies from eBay" link for store managers.
- A run creates one batch per target; targets run one after another (later ones wait with status `waiting`) and reuse the stored Claude check. The report shows every store of the run in order. Chosen policy IDs are validated against the store's synced policies and sent with the publish job and the readiness preflight.
- API: `POST /api/fashion/publish-studio/resolve` and `POST runs` take `targets[]` (the single-store form still works); `GET runs/:id` returns `group[]`; capabilities add `maxTargets` (20).
- Migration `1792300000000-FashionStudioMultiStore`: `fashion_publish_batches.run_group_id`, `next_batch_id`, `policy_overrides`, `requested_product_ids`.

## 2026-11-29 — Released: origin/main `cbadd5c0` backend (Publish Studio report grouping fix)

- Backend `main-cbadd5c0-20261129` is live (one compiled file changed; frontend unchanged). Verified on the canary run's data: each report group lists each row once.

## 2026-11-29 — Publish Studio report counts each row once per issue

- Fix: a row with two issues of the same code (for example `LOW_CONFIDENCE` from a field and from the gate) was listed twice in that report group and counted twice. Now it is one entry with both messages, and its fix is kept. Found on the first production check-only run.

## 2026-11-29 — Released: Fashion Publish Studio, origin/main `2bc17792` is live (backend and frontend `main-2bc17792-20261129`)

- Production runs origin/main `2bc17792`, built as overlays on the 2026-11-28 images. The backend image also adds the Anthropic SDK packages. Migration `1792200000000` ran on boot. `fashion_admin` has `fashion.publish.ai_auto`. The backend override maps `ANTHROPIC_API_KEY` and `FASHION_STUDIO_WEB_SEARCH`. Rollback images: `main-286f89a9-20261128`.
- Check-only canary on 10 Primewardrobeusa SKUs: 10/10 AI checks succeeded, 1 passed the gate, 9 flagged. About $0.018 per row. Nothing was written. Details: `docs/architecture/deployment.md`.

## 2026-11-29 — Fashion Publish Studio (built; released the same day, see above)

- New page `/fashion/publish-studio`. Pick SKUs by pasting them, uploading a CSV/Excel file, or searching and multi-selecting, then pick one eBay store. Claude (`claude-haiku-5-5`, medium effort, web search) checks the photos and listing of each canonical and enriches the title, item specifics (eBay-allowed values only) and description once. Live runs by a Fashion admin publish everything that passes the gate with no approval step. The rest come back in a report grouped by issue, with apply-fix, mark-as-checked, hold, inline edit and re-check. Rows already live on the store are skipped unless "Update live listing" is ticked; updates keep a rollback copy and hold price changes.
- Backend: `AnthropicService` (official SDK `@anthropic-ai/sdk@1.6.0`), `FashionEnrichmentService`, `FashionPublishStudioService` / controller `/api/fashion/publish-studio`, Studio worker path in `FashionBatchPublishService` (states `ENRICHING`, `SKIPPED`, `PAUSED`). New permission `fashion.publish.ai_auto` (fashion_admin). Migration `1792200000000-FashionPublishStudio` (table `fashion_enrichments`; columns on `fashion_publish_batches`, `fashion_listing_pipeline`, `fashion_reviews`). Compose maps `ANTHROPIC_API_KEY` and `FASHION_STUDIO_WEB_SEARCH` into the backend.
- `GET /api/fashion/batch-publish/batches` now lists only "Publish next N" batches; Studio runs have their own page.
- Verified locally: all migrations on an empty database, backend boot, RBAC sync, UI flow (paste, CSV, search, resolve, run, grouped report, fix, re-check), 20 new unit tests. Not yet run against the Anthropic API, S3 or eBay. Spec: `docs/architecture/FASHION_PUBLISH_STUDIO.md`.

## 2026-11-28 — Released: origin/main `286f89a9` is live (backend `main-286f89a9-20261128`, frontend `main-286f89a9-20261128`)

- Production now runs origin/main `286f89a9`. Both images are overlays on the previous live images, with the same compose file list plus one image override. Rollback images are kept: `realtrackapp-backend:token-keepalive-20261127` and `realtrackapp-frontend:pipeline-fix-20261126`. Details and verification: `docs/context/CURRENT_STATE.md`.
- Brought onto main as `286f89a9`: commit `2f862686` (eBay native OAuth access-token keepalive every 20 minutes). It had been live as an overlay since 2026-11-27 but was missing from main, so a deploy of main would have removed it.

## 2026-11-28 — Page load and data-fetch performance pass (frontend bundle, auth bootstrap, catalog search)

- Why: production timings were far too high. The main JavaScript bundle was 2.53 MB (648 KB gzip) and every visit downloaded all of it before the app rendered. From the server's 7-day slow-request log (requests of 2 s or more): Fashion catalog search averaged 54 s (max 154 s), its facets 54 s, its suggest 20 s (17 calls), its summary 7 s; `GET /api/published-listings` took 237 s once and its summary 50 s; `GET /api/listings/search` averaged 19 s; image-drive folders averaged 4.6 s. Measured from a workstation outside AWS at a round-trip time of about 0.28 s, a new HTTPS connection took about 0.6 s of TCP and TLS handshakes, 0.85 s to first byte.
- Frontend (`src/App.tsx`): every route screen is now a `React.lazy` chunk, with nested `Suspense` boundaries so the shell and sidebar stay mounted while a page loads. The shell, providers, auth guard and landing page stay in the entry bundle. Entry bundle: 2.53 MB → 330 KB raw, 648 KB → 99 KB gzip. The `xlsx` library (429 KB) loads only with the pages that use it. Route paths and permission checks are unchanged (the `Route` lines are identical to HEAD).
- Frontend (`src/components/auth/AuthContext.tsx`): the sidebar-visibility request is started with `/auth/me` instead of after it, so the two round trips overlap. `GET /api/rbac/roles/sidebar-config/me` is a read keyed by the caller's id, so starting it early has no side effect. Its failure still falls back to the empty list.
- Catalog typed search (`backend/src/catalog/catalog-workspace.service.ts`, `backend/src/catalog-import/entities/catalog-product.entity.ts`, `backend/src/catalog/catalog-workspace.service.spec.ts`): brought in unchanged from branch `perf/catalog-typed-search` (commit `199f4478`), which is not yet on `main`. The production database already has its schema: migration `1792000000002-CatalogProductsSearchText` is recorded in `typeorm_migrations`, both new indexes are valid, and all 71,714 rows have `search_text`. A deploy of this code is therefore code-only; it runs no migration.
- Tests: `npx jest src/catalog/catalog-workspace.service.spec.ts` 12/12 pass. `npm run build` passes for the backend (`nest build`) and the frontend (`tsc -b && vite build`).
- Documentation: the typed-search sections of `docs/architecture/CATALOG_WORKSPACE.md`, `docs/architecture/DATABASE_SCHEMA.md`, `docs/DATABASE_MAP.md`, `docs/KNOWN_GAPS_AND_RISKS.md` (R16) and the decision record came from that commit.
- Published listings (`backend/src/published-listings/services/published-listings.service.ts`, `src/lib/publishedListingsApi.ts`, `src/components/published-listings/PublishedListingsPage.tsx`): the list reads one page with `offset/limit` (no DISTINCT wrapper; the account join is many-to-one) and its total in parallel. The total is cached 60 s per SQL and scope, and the Primemotive `afterId` cursor is never cached. The summary was five full counts (7-day slow log: 237 s and 50 s); it is now one aggregate pass, cached 60 s. The page waits for the workspace lookup before its first request, so the request that ran without an organisation is gone. The page no longer refetches on window focus, the heavy calls do not retry, and the abort signal reaches `fetch`. Tests: `published-listings.spec.ts` (cursor test updated to the new calls, plus a count-cache test and a summary test).
- Image drive folder list (`backend/src/storage/image-drive.service.ts`): one statement with a lateral subquery instead of one asset query per folder (about 3,300 sequential round trips per request; production has 3,327 folders and 30,629 live assets). Same fields, ordering, soft-delete rule and thumbnail URLs.
- Listings summary (`backend/src/listings/listings.service.ts`): total, unique SKUs and files come from one scan of the scoped rows instead of three.
- Image drive search (`src/components/image-drive/ImageDrivePage.tsx`): the search runs 300 ms after typing pauses instead of on every keystroke.
- Production, 2026-11-28, after approval (no deploy; data changed only for the 11 orphaned publish targets and their 12 job rows, see `docs/context/CURRENT_STATE.md`): `ebay_published_listings` index `idx_epl_org_status_updated` built with CONCURRENTLY (valid, 91 MB), and the matching migration `1792100000000-EbayPublishedListingsOrgStatusIndex` added so the repo and production agree. The default-page index `idx_epl_org_updated` (migration `1792100000001`) was built the same way. Status-filtered published pages use it (verified with EXPLAIN). The unfiltered default page is served by `idx_epl_org_updated` (`(organization_id, updated_at DESC, id DESC)`, migration `1792100000001`), built on 2026-11-28 after approval. The partial index on warnings was left out, because the summary counts warnings in the same pass. Host nginx: `http2 on;` added to the `app.omnicoreholding.com` TLS server; the previous config is kept at `/home/ubuntu/nginx-backups/app.omnicoreholding.com.20261128T093007Z.bak`.
- Not changed yet. Each needs a production approval or a staging comparison first, see `docs/context/CURRENT_STATE.md`: the listing-search arms that cannot use the GIN index and the trigram indexes in `backend/setup_search.sql`; the facets cache key in `backend/src/listings/search.service.ts` (keys on page, sort and `groupBySku`); inventory facets; and the default-page index for `ebay_published_listings` is now built (see above), so nothing in this list needs production approval.

## 2026-11-26 — Pipeline shows only the eBay stores that sell the chosen vertical

- Why: on the Pipeline bulk upload, the eBay Store list ignored the Product vertical. An automotive upload could be pointed at The Fashion Story, Artistic Haul or Primewardrobeusa, which are fashion-only stores (`vertical_config.enabledVerticals = ["fashion"]`). Those are the only eBay stores with a live login right now, because the automotive stores are `reconnect_required` or `disabled`, and `GET /stores/by-channel/ebay` drops stores whose login is not active.
- Changed (`src/components/pipeline/PipelinePage.tsx`, `src/lib/verticalsApi.ts`, `src/types/multiStore.ts`): the store list shows only active stores that enable the selected vertical. A store with no config is automotive-only, the same rule as `normalizeVerticalConfig`. Changing the vertical clears the chosen store and its profiles. The empty list reads "No active eBay stores for this vertical".
- Changed (`backend/src/verticals/vertical.config.ts`, `backend/src/ingestion/pipeline.service.ts`): the upload rejects a store that does not enable the vertical with a 400, `Store "…" is not enabled for the <vertical> vertical`. This guard is server-side, so a stale page cannot bypass the filter.
- Tests: `vertical.config.spec.ts` (+3, `storeSupportsVertical`). `tsc -b` for the frontend and `tsc --noEmit` for the backend report no errors in the changed files.
- Not changed: the other eBay store pickers (publish modal, catalogue product detail, bulk policy edit, inventory detail) still list every active store. The publish path has no vertical check either.
- Deployed in part, 2026-11-26. Frontend `realtrackapp-frontend:pipeline-fix-20261126` (FROM `main-reconcile-20261122-f33bbcdf` + new `dist/`) is live from about 18:47 UTC. Rollback: `compose-args-frontend.rollback.list` in `/home/ubuntu/realtrackapp-pipeline-fix-20261126/`. The backend `realtrackapp-backend:pipeline-fix-20261126` (FROM `main-20261124-b1eec9fa` + new `dist/`) went live at about 18:55 UTC, the upload guard included. Recreated on the operator's "switch now" while live publish runner `fbp_pw488` was in the container. That runner was killed. Its batch lost one target: `AV11-2699` (`ebay_listing_job_targets` row `8a710709`) was left `processing` at 18:55:17. Checked read-only on 2026-11-26 (Primewardrobeusa, EBAY_US). The Inventory API has no offer and no inventory item for the SKU, so the interrupted Inventory publish created no offer. The catalogue row still points to item `377193792905`, which Browse shows as live at USD 69 (the weekly mirror says ended, but it is stale). Trading GetSellerList/GetItem could not confirm the item because the store's Trading usage limit was exceeded. On the operator's go-ahead, target `8a710709` and job `1b0f0434` were set to `failed` (one transaction, guarded on `processing`; `error_payload` records the interruption). The job had no other targets. Rollback for the backend: `compose-args-backend.rollback.list` in the release folder (image `main-20261124-b1eec9fa`). The container's `/tmp` was wiped by the recreate, so the runner's logs are gone.
- Source: origin/main `bf89ef4c` plus the six source files above. The change is not committed or pushed to main yet, so the next release from main would drop it unless it lands first.
- Automotive stores will not appear in the Pipeline dropdown until their eBay accounts are reconnected.

## 2026-11-24 — One-photo fashion listings given their full galleries (operations)

- 3,630 active listings on Primewardrobeusa and The Fashion Story had a single photo. Each got the rest of its SKU's gallery from the live Artistic Haul listing (the account SellerPundit manages; the logged-in SellerPundit catalogue only holds `AVP-` SKUs), only after a perceptual-hash check that the gallery contains the listing's current photo. Seller branding was removed: Artistic Haul company cards, "How we verify items" cards, size-guide charts, framed 800x800 badge photos and placeholders, by reference-hash matching plus two independent vision passes. The product's own logos and labels stay.
- Result: 3,630 listings revised with 0 failures, about 27,400 photos added; a fresh sweep of all 11,289 active listings found every planned gallery exactly as planned, no one-photo listing and no auto-parts card. Record: `docs/operations/FASHION_CARD_CLEANUP_AND_PHOTO_FILL_2026-11-24.md`. No code change.

## 2026-11-24 — Auto-parts New-condition photos kept off fashion listings

- Why: F1 to F3 in `backend/assets/new-condition-listing-images` are shared "Quality Car Parts & Accessories" promo cards. `EbayPublishService.publishToStore` appended them to every listing with condition `NEW`, whatever its vertical. Once the 2026-11-24 WebP repair let the upload succeed, fashion listings on Primewardrobeusa and The Fashion Story got them too: the cards were first hosted on 2026-11-23 20:11 UTC for Primewardrobeusa and on 2026-11-24 00:35 UTC for The Fashion Story.
- `ebay-publish.service.ts`: new `shouldAppendNewConditionImages(req, store, catalogVertical)`. The cards are appended only when the condition is `NEW` and the vertical is automotive. The vertical comes from the request, else the catalog product, else the listing record, and defaults to automotive (legacy publishes set none). A store whose only enabled vertical is fashion never gets them, whatever the request says.
- `ebay-media-api.service.ts`: new `removeNewConditionImages(imageUrls)` (and `ebayPictureKey`). For every listing that must not carry the cards, it strips their S3 source URLs and any eBay-hosted copy, matched by eBay Picture Services key through `ebay_hosted_images`, so a gallery copied from a listing that already had them does not send them again. A gallery left with no other photo fails the publish with a clear message.
- `scripts/backfill-new-condition-images.ts`: the backfill skips non-automotive catalog, listing and published-listing rows, and published listings on fashion-only stores.
- Tests: `ebay-publish.service.spec.ts` (New-condition cases).
- Live cleanup (operations, not code): on 2026-11-24 around 11:00 UTC the three cards were removed from the 17 live listings that carried them (8 on Primewardrobeusa, 9 on The Fashion Story) with an Inventory API inventory-item PUT, and each listing was checked afterwards through the Browse API.
- Deployed 2026-11-24 11:19 UTC (operator asked to push and deploy) as backend `realtrackapp-backend:main-20261124-b1eec9fa`, built the same way as `cdcfbe57`: the live image supplies `node_modules`, and `dist/`, `assets/` and `shared/` are replaced with main's whole build. Compared with the live image, exactly three compiled files differed: `ebay-publish.service.js`, `ebay-media-api.service.js` and `scripts/backfill-new-condition-images.js`. Dependencies, migrations and the frontend are unchanged, so only the backend was recreated, with its own compose files plus one image override (the every-minute order poll stays in). Before the switch: no runner processes, no active queue jobs, and the compose config differed only by the image. After: running with 0 restarts, "No migrations are pending", `/api/health` 200 directly and through the frontend, and the gate inside the live container returns false for fashion listings and fashion-only stores and true for an automotive New listing. The order poll ran at 11:20 UTC, the first minute after the switch, skipping the stores with expired logins as designed, with 0 ERROR lines. Rollback tag `rollback-main-20261124-b1eec9fa`.
- Full check after the cleanup: a Trading `GetSellerList` sweep of every active listing on Primewardrobeusa (4,058) and The Fashion Story (7,231) found no listing that still carries the cards.

## 2026-11-24 — Publish-mode switch retired again; bundled New-condition photos repaired in git

- `ebay-publish.service.ts`: the `EBAY_LISTING_API_MODE` switch and the FEBEST rule that `daba9296` brought back are removed again. `main` had retired them on 2026-10-06 (`6338a8f0`); the copy in the old working tree was stale code, not a new change. Every new non-fashion single-item listing uses the Trading API, and Fashion keeps its Inventory API rule. The deployed backend (`fashion-inventory-20261124` and later) already routes this way: its compiled routing has the Fashion rule and otherwise always chooses Trading. Production behaviour does not change. Tests updated.
- `backend/assets/new-condition-listing-images/F1.webp`, `F2.webp` and `F3.webp` were truncated in git: each had its CRLF byte pairs stripped (7, 6 and 2 bytes short of its RIFF length), which made eBay Picture Services reject them. They are now the valid files, byte-identical to the S3 objects `5d6fa7…-F1.webp`, `4dab3c…-F2.webp` and `088aad…-F3.webp`. An image built from this commit names its upload keys after those digests, finds the objects already in S3 and reuses them, so it no longer depends on the objects overwritten on 2026-11-23. A new `.gitattributes` marks image and other binary files as binary.
- Not deployed by this commit.
- Deployed 2026-11-24 00:13 UTC (operator asked to deploy main) as backend `realtrackapp-backend:main-20261124-cdcfbe57`, a whole-`dist/` build of main `cdcfbe57`, the same recipe as the 2026-11-22 main release: the live image supplies `node_modules`; `dist/`, `assets/` and `shared/` are replaced. Backend dependencies, migrations and the frontend are unchanged since `f33bbcdf`, so only the backend was recreated. Compared with the live image, the only compiled code difference was `ebay-publish.service.js` (`req?.vertical` became `req.vertical`, and comments). The bundled F1 to F3 photos now have digests `5d6fa7`, `4dab3c` and `088aad`. The backend was recreated with its own compose files plus one image override, so the every-minute order poll stays in. Before the switch: no runner processes, no active queue jobs, no pending migrations, and the compose config differed only by the image. After: healthy, "No migrations are pending", 0 ERROR lines, `/api/health` 200 through the frontend, and the order poll ran every minute: 00:15 UTC checked 19 stores, of which the 6 with expired logins failed once; 00:16 UTC checked 13 stores with 0 errors, the 6 being skipped as designed. Rollback tag `rollback-main-20261124-cdcfbe57`. From this release, production is main again with no overlays.

## 2026-11-24 — Order poll skips stores whose eBay login has expired

- Why: with the poll every minute, six stores with dead eBay logins failed on every pass: K. TOYOTA LEXUS NISSAN, K. Brit Auto Depot - UK, K. Euro Japan Auto Parts, K. Salvage Dismantlers - DE, VW & RR, Prime Wardrobe De. Each failure was a rejected token refresh against eBay plus an error log line, about 8,600 a day.
- Changed (`orders/order-import-ebay.service.ts`): when a store's import fails because its eBay login is gone (`UnauthorizedException`, "authorization expired", "token refresh failed", "rejected the access token"), the poll skips that store and retries it once an hour (`AUTH_RETRY_MS`). It retries at once when the store's connected eBay account is active again with a newer `updated_at`, i.e. after a reconnect. Other errors (eBay 5xx, timeouts) are still retried on every pass. The skip list is in memory, so after a restart each dead store is tried once more. One warning is logged when a store enters the skip, and one summary line whenever the skipped set changes.
- The rule follows the actual failure, not the account label. The Business & Industrial eBay store's account is `reconnect_required`, but its token still works and its orders still import, so it keeps being polled.
- Tests: `order-import-ebay.service.spec.ts` (+4).
- Deployed 2026-11-24 (operator go-ahead) as backend overlay `realtrackapp-backend:poll-skip-expired-20261124-f0daaf54` = `FROM fashion-inventory-20261124` + compiled `orders/order-import-ebay.service.js`. The live file differed from the new build only by this change. It was recreated with the container's own compose files plus `compose-backend-poll-skip.yml`, so the every-minute poll override stays in. Rollback tag `rollback-poll-skip-expired-20261124`; dir `/home/ubuntu/realtrackapp-poll-skip-expired-20261124-f0daaf54/`. Verified 22:09–22:12 UTC: the 6 stores failed once and were skipped after that; all 13 working stores (Business & Industrial included) were imported on every one-minute pass; no import or database errors.

## 2026-11-24 — eBay orders are checked every minute (was every 5 minutes)

- Why: eBay sale notifications never reach Omni (see the entry below), so the order poll is the only way a sale arrives. At `*/5` a sold part stayed live on the other stores for up to about 5 minutes (median about 140 s from sale to import).
- Changed (production config only, operator go-ahead): `ORDER_IMPORT_CRON=* * * * *` on the backend. It is set in the compose override `/home/ubuntu/realtrackapp-order-poll-1min-20261124/compose-backend-order-poll-1min.yml`, on top of the live `fashion-inventory-20261124` config (same image, only this setting added). Rollback: `compose-args-backend.rollback.txt` in that directory.
- Verified after the restart: one pass per minute (21:34–21:37 UTC), 4.0–5.1 s each, 13 connected stores, one Fulfillment `getOrders` request each. That is about 18,700 a day instead of about 3,700, outside the app's 5,000-a-day Trading allowance. Expected sale-to-takedown time is about 35 s on average and about 65 s at most. The code default stays `*/5`.
- The disconnected stores that failed on every pass are skipped since the next entry (retried hourly). The backend container's json-file log has no size cap.

## 2026-11-24 — Fashion publishes use the Inventory API; publish-mode switch with tests

- `ebay-publish.service.ts`: `shouldUseTradingApi(req, existingChannel)` sends `vertical === 'fashion'` to the Inventory API. A fashion listing that exists only as a Trading listing keeps the Trading path. Non-fashion routing reads `EBAY_LISTING_API_MODE` (default `trading`) and the FEBEST rule. *Outdated 2026-11-24: that switch had been retired on 2026-10-06 and is removed again; non-fashion listings always use Trading. See "Publish-mode switch retired again".*
- Tests: the routing cases are in `ebay-publish.service.spec.ts` ('Trading API selection').
- Deployed on 2026-11-23 21:29 UTC as `realtrackapp-backend:fashion-inventory-20261124`, a one-file patch on the running image; this commit is its source. Reason: a Trading publish leaves an unpublished draft offer behind (see the decision log).

## 2026-11-24 — Fashion retry: 25 failed rows published to Primewardrobeusa (production data)

- The failed rows of batch `999ba901` were retried through new `--ids` batches, never `--resume-batch`: a canary (`AV1-007-SU`), a five-row pilot, then groups C1 to C5 (5, 4, 3, 4 and 2 rows). Those 24 are live on Primewardrobeusa (EBAY_US) on the UAE terms (Dubai item location, $30 shipping, the UAE return policy). Each group was checked on eBay before the next one started.
- By cause: seven rows had failed on WebP photos (the canary, two pilot rows and the four rows of group C4; fixed in S3, see the entry below). Four had failed with "Availability not found" (two pilot rows and group C5). Thirteen had failed on size and had their labels corrected first (one pilot row and groups C1 to C3).
- `AV21-5538` is the 25th. Its offer was in Shorts (11555) although the item is a skirt, so it was held out of the groups. With the operator's go-ahead its category moved to Skirts (63864) in `catalog_products` and `listing_records`, and `Type` and `Skirt Length` were added to its attributes. Backup: `fashion_category_backup_20261124`. It was then published through the Inventory API on its existing offer, as listing `840159927706`.
- Not retried, pending decisions or checks: 19 size failures (11 held for a size or size-type decision, 8 not yet reviewed); eight of the nine interrupted rows (the ninth, `AV17-4388`, is held for a size-type decision) and four other failed rows, none of which has passed the AI photo check; and the rows held for a content review. `AV21-5636` was excluded because it already has an ended listing (`840159667104`).
- The runner's warning "no structured fitment rows found for Motors category 63863" is a false positive for these listings: 63863 is Women's Pants.
- Record: `output/lead-photo-ai-check-2026-11-23/README.md` on the operations machine, section "Retry, 2026-11-24". `output/` is gitignored, so this entry is the record in git.

## 2026-11-24 — Fashion publish: WebP photo fix, size labels, batch paused and held (production data and runner)

- Changed: the three shared New-condition photo objects in S3 (`mhn/shared/new-condition-listing-images/429603…-F1.webp`, `b94f59…-F2.webp`, `7fe18e…-F3.webp`) now hold the bytes of the valid copies of the same photos (`5d6fa7…-F1.webp`, `4dab3c…-F2.webp`, `088aad…-F3.webp`, created 2026-10-10). They had been written from CRLF-stripped bundled files, so eBay Picture Services rejected every NEW-condition Inventory publish. Corrupted bytes backed up to `mhn/backups/20261124-corrupted-webp/`. Confirmed: `FA15-2108` published with four photos.
- Changed: 15 Fashion catalogue products had `vertical_attributes.size` corrected so eBay accepts it: six to a regional label from the title, nine to an EU label (operator approved). Backup `fashion_fix_backup_20261124`. Approval status unchanged.
- Paused and held: batch `999ba901`. The backend container was replaced at 20:18 UTC on 2026-11-23, which ended the runner. 21 rows held for a content review (`manual_review = true`), 41 rows paused, 9 interrupted rows marked failed. `FA9-1089-SU` was live on eBay while recorded as publishing; reconciled to published. Backup `fashion_pause_backup_20261124`.
- Not changed: the code. Still open: the three bundled files in `backend/assets/new-condition-listing-images/` are truncated in git as well. Each is shorter than its RIFF header states (F1 by 7 bytes, F2 by 6, F3 by 2), so an image built from `main` bundles them again. Until they are replaced, NEW-condition publishes work only because the S3 objects under those keys were overwritten. Replace the three files with the valid copies and protect them from line-ending conversion (the repository has no `.gitattributes`), then rebuild the image. The runner scripts are not in the repository. *Update 2026-11-24: the three files are replaced in git and `.gitattributes` is added (see "Publish-mode switch retired again"); the image is not rebuilt yet.*
- Record: `output/lead-photo-ai-check-2026-11-23/README.md` on the operations machine. `output/` is gitignored, so this entry is the record in git.

## 2026-11-24 — eBay sale notifications never arrive; 30-day sweep ended 38 sold duplicates; read-only pool connections

- Found: the eBay sale notifications subscribed on 2026-11-21 have never fired. `GetNotificationsUsage` (60 h) shows 0 delivered, queued, expired or errored for all 12 subscribed accounts, although they had about 50 sales in that window. Host nginx logged no POST from eBay to `/api/integrations/ebay/platform-notifications`, only our own curl tests. Preferences still read back as enabled (application URL on, `FixedPriceTransaction` / `AuctionCheckoutComplete` / `ItemSold` on). eBay's Platform Notifications guide says it sends them for "listings that your application has submitted": the `AppId` is attached to the listing by AddItem/RelistItem/ReviseItem. Most listings were created by other tools or on eBay, so Omni's app is never notified. Sales therefore reach Omni only through the 5-minute order poll: since 2026-11-21 the median sale-to-import time is about 140 s and the maximum about 290 s. The cross-store takedown follows 5 s after import.
- Option (not built): the Commerce Notification API topic `ORDER_CONFIRMATION` (USER scope, ENABLED for this app, one notification per order line at checkout). It needs the OAuth scope `https://api.ebay.com/oauth/api_scope/commerce.notification.subscription`, which the connect flow does not request today, so each seller account must reconnect once. It also needs an alert email (`updateConfig`), a destination with challenge-response verification and `X-EBAY-SIGNATURE` checks. Whether it fires for listings created by other apps is not yet confirmed. Alternative: set `ORDER_IMPORT_CRON` to every minute. One pass over all stores takes about 5 s (p90 6.3 s, max 8.8 s over 105 passes).
- Sweep (2026-11-24, operator go-ahead): 317 eBay orders since 2026-10-24, live from eBay with `GetSellerList` + `SKUArray` batched 50 SKUs per call (84 Trading calls; per-order lookups would have cost about 3,800 of the app's 5,000 daily Trading calls). It found 81 live listings of sold SKUs on connected stores. **38 duplicates of sold one-off parts were ended** (each SKU sold once, quantity 1, every copy quantity 1, re-read with `GetItem` before ending): 24 BLACKLINEAUTOPARTS, 9 GMCadiFordRover4*4 Parts, 3 prime motive, 2 Heritage uk, 2 outbackprecisionspecialists AUS, 1 Primemotive, 1 Primewardrobeusa. They are recorded in `ebay_cross_store_sale_syncs` like the app's own sync. **Left for the operator:** 41 listings of 13 stocked or repeat-sold SKUs (`0387-CRV`, `0411-Z30`, `0620-001`, `0703-JB416F-KIT`, `2211-XM12RH`, `ADCB-Q7`, `CRAB-072`, `FDAB-EXPVSG-KIT`, `OPAB-MOKR-KIT`, `POR-CAY-9697-EL-E`, `SZAB-SX4R`, `SZCB-VTR`, `TAB-605`), because applying weeks-old sales could cut real restocked stock. Also left: 2 custom-offer labels (`Customer-Listing`, `Cust_Offer`). Scripts are `sweep.cjs` / `run-sweep.sh <days> [apply]` and `apply-oneoffs.cjs` in `/home/ubuntu/realtrackapp-xs-live-lookup-20261124-bc82e054/`.
- Also found: the weekly listing-mirror full refresh on 2026-11-22 failed for Artistic Haul, GMCadiFordRover4*4 Parts, Primewardrobeusa and Salvage Auto Parts ("Live Trading fetch failed"). It stopped at exactly 25,000 listings on BLACKLINEAUTOPARTS, Heritage uk, Primemotive, prime motive and outbackprecisionspecialists AUS, and read 0 for Superior Auto Parts. The mirror is incomplete for those stores, which is why the sweep read eBay live.
- Incident (2026-11-23 20:59–21:21 UTC): three pgbouncer server connections (transaction pooling) were in read-only mode, so some app writes failed with "cannot execute UPDATE in a read-only transaction". This hit 141 backend errors in 15 minutes, including the Primemotive change-sequence job, and the mirror updates of 10 of the 38 ends (those listings had already ended on eBay and were recorded on retry). The connections were opened at 20:42–20:46 by some client through pgbouncer, most likely one passing `-c default_transaction_read_only=on` as a startup option. pgbouncer then reused them for the app. Fixed by `pg_terminate_backend` on the three idle connections; pgbouncer opened fresh ones. Rule: read-only harnesses must connect to postgres directly (`DB_MIGRATION_HOST`), never through pgbouncer.

## 2026-11-24 — Cross-store sale sync finds listings Omni has not synced yet

- Fixed: a sold part could stay live on another store when Omni's listing mirror did not know that listing yet. Example: SKU `AV17-4437` (L.L.Bean denim pants) sold on Primewardrobeusa on 2026-11-21 (order 14-15451-61105). The sync ran within 5 s and ended the Artistic Haul copy, but The Fashion Story's copy 206652901264 (listed 2026-10-25) stayed live with quantity 1. That listing reached `ebay_published_listings` only at 03:18 on 2026-11-22.
- Cause: the mirror is refreshed weekly in production. `PUBLISHED_LISTINGS_SYNC_CRON=0 3 * * 0` replaces the 15-minute delta refresh, so it runs on Sunday at 03:00 like the full refresh. In the 20 days before, The Fashion Story had one refresh (2026-11-22), and it added 4,893 listings the mirror did not have. All 12 active accounts showed the same weekly pattern. The sync searched only the mirror, so anything listed since the last Sunday was invisible to it.
- Fix: at sale time, every active connected eBay store is also asked on eBay for its live listings of the sold SKU (Trading `GetSellerList` with `SKUArray`, EndTime window now to +119 days, which covers GTC; new `EbayTradingApiService.findLiveItemsBySku`). Results are filtered to exact SKU matches and `Active` listings, and exclude the item that sold and items the mirror already returned. Each one goes through the same checks and actions as a mirror listing: same-part title check, live `GetItem` quantity, then end or lower.
- Recording: a live-only listing is recorded with `target_key` `item:<itemId>` and no `target_published_listing_id`. Finished pairs are also matched by item number, so a listing first handled live is not lowered again once the mirror picks it up. A store whose lookup fails is recorded as `lookup:<storeId>` with status `failed`. The other stores still go ahead, and the job fails so it retries; a later successful lookup marks that row `done`.
- Off switch for the lookup alone: `CROSS_STORE_SALE_SYNC_LIVE_LOOKUP=0`. Cost: one `GetSellerList` call per active store per sold order line (12 stores today).
- Backend only: `orders/cross-store-sale-sync.{service,util}.ts`, `channels/ebay/ebay-trading-api.service.ts`, spec (+7 tests). The mirror refresh schedule is unchanged.
- Production dry run of the new code (read-only, 38 orders since 2026-11-19, 91 pairs): it found 24 listings the mirror did not have (e.g. GMCadiFordRover4*4 Parts, prime motive, Salvage). 22 were already at 0 and 4 failed the title check. One lookup timed out (prime motive / Primemotive, 60 s); it would retry. Two more sold fashion items were still live with quantity 1 on The Fashion Story, both mirrored only on 2026-11-22: `FA12-1522` (sold 2026-11-19, item 206615951508) and `FA10-1166` (sold 2026-11-20, item 206650732020). 206652901264 (`AV17-4437`) was already at 0 by then.
- Deployed 2026-11-24 (operator go-ahead) as backend overlay `realtrackapp-backend:xs-live-lookup-20261124-bc82e054` = `FROM main-reconcile-20261122-f33bbcdf` + the three compiled files. Their live versions differed from the new build only by this change. Rollback tag `rollback-xs-live-lookup-20261124`; release dir `/home/ubuntu/realtrackapp-xs-live-lookup-20261124-bc82e054/` (`run-dryrun.sh`, `apply-orders.cjs <eBay order no>…`, `sku-probe.cjs <storeId> <sku>`). The two orders above were re-run with the new code: both Fashion Story listings were ended (1 → 0), and eBay now lists neither SKU on that store. Their Prime Wardrobe De copies (account `reconnect_required`) remain and need ending by hand or a reconnect.

## 2026-11-22 — Typed catalog search is fast, with identical results

- Why: a typed search (`q`) on the Fashion catalog took about 12 s for the result page and 17 s for the filters. Every request rebuilt a 3.6 KB text per row and ran trigram `similarity()` on all 22k rows.
- Database (migration `1792000000002-CatalogProductsSearchText`): `catalog_products.search_text` and `search_trgm_count`, maintained by the trigger `trg_catalog_products_search_text`. Adds a GIN trigram index on `search_text` and a btree on `(organization_id, vertical, search_trgm_count)`. The migration backfills in batches and builds the indexes `CONCURRENTLY`.
- Search (`backend/src/catalog/catalog-workspace.service.ts`): the match uses the stored, indexed document. The fuzzy arm skips rows whose trigram count cannot reach the 0.15 threshold. The default relevance order is computed by `relevancePage()`, which scores only rows that can still reach the requested page. Results, totals, order and facet counts are unchanged: 760 page checks over 77 queries showed no difference against the old SQL. Measured on a production copy: "dress" 11 s → 72 ms, "black" (15k matches) 11 s → about 2 s. One- and two-character queries still take about 1.5 s.
- See `docs/architecture/CATALOG_WORKSPACE.md` ("Typed search") and `docs/decisions.md`.

## 2026-11-22 — Production rebuilt from `main` (deployed, f33bbcdf); Fashion catalog loads in seconds

- Why: the Fashion catalog was slow. On the live code, one Fashion facets request was about 25 s of database time and the summary about 9.5 s. Production had also drifted from `main` through overlay-only hotfixes.
- Catalog: `facets()` and `summary()` each run one statement instead of about 25 and 3, and the publication predicate is an uncorrelated subquery hashed once per statement (`backend/src/catalog/catalog-workspace.service.ts`). Measured on production data through the real driver, `main` before and after this change, Fashion organisation with 22k rows: default facets 8.4 s → 2.5 s, summary 1.8 s → 0.75 s, published filter 30 s → 1.9 s, text search facets 146 s → 17 s. Output was identical in all 18 variants (Fashion and B&I; store-restricted, non-admin, attribute, status, marketplace and search filters). The only exception is which equal-count value fills the last slot of a 100-row list, which is now ordered by value.
- Facet cache: bounded to 200 entries, and expired entries are dropped on write. It had no eviction before.
- Indexes, created on production with `CONCURRENTLY` (both valid), plus `IF NOT EXISTS` migrations: `1792000000000` `idx_catalog_products_org_vertical_created` on `catalog_products (organization_id, vertical, "createdAt" DESC, id)` (first search page 630 ms → 14 ms), and `1792000000001` partial `idx_epl_catalog_product_id` on `ebay_published_listings (catalog_product_id) WHERE catalog_product_id IS NOT NULL`. The second migration opts out of its transaction.
- Ported from production into `main` (they were never committed, or were lost): USD→GBP conversion of catalogue prices for GBP listings with `EBAY_FX_USD_GBP` (`ebay-fx-rate.util.ts`, `listing-builder.service.ts`; hotfix `fx-rate-20261117`), and the per-run AI usage fields `aiModel`, `aiInputTokens`, `aiOutputTokens`, `aiCostUsd` and `aiRuns` on Business & Industrial image-intake jobs (dropped by `cffc56d2`).
- Fixed: `docker/nginx.conf` on `main` defined `location ^~ /api/storage/napa-image/` twice (a duplicate from the 2026-11-11 reconcile `cffc56d2`), so `nginx -t` failed and a frontend image built from `main` would not start. The duplicate is removed, and the file now equals the production config.
- Reconciliation: a compiled-file comparison of the live backend with a build of `main` 550ababd found no other production-only behaviour. The live frontend had no UI text or route that `main` lacks. See `docs/decisions.md` (2026-11-22) and `docs/operations/MAIN_RECONCILE_RELEASE_2026-11-22.md`.

## 2026-11-21 — Sales reach Omni seconds after they happen (eBay sale notifications switched on)

- Why: the cross-store sale sync ran only after the 5-minute order poll imported the sale, so a sold part stayed live on the other stores for up to ~5 minutes. eBay can push a notification per sale (built 2026-11-18), but no account had been subscribed.
- Fixed: subscribing could never succeed. eBay answers `GetNotificationPreferences` with error 12209 ("There is no valid preference found for your request") until something has been set, and subscribe read that as a failure before setting anything — every production account returned it on 2026-11-21. 12209 now reads as "no preferences" (`isNoPreferencesError`), for both the status read and the subscribe pre-check; other errors still fail.
- Added: each sale notification now queues a second order-import pass 30 s after the first (job id `…-recheck`), so an order eBay had not yet published to `getOrders` when the first pass ran is picked up within a minute instead of at the next poll. Imports are idempotent.
- Path after a sale: eBay notification → order import at the end of the 10 s coalescing window + 3 s → `order.new` → cross-store sale sync job (5 s delay) → other listings ended or lowered. Typically under 30 s; the 5-minute poll stays as the safety net.
- Backend only: `integrations/ebay/services/ebay-platform-notifications.service.ts`, `ebay-platform-notification.util.ts` (+ spec).
- Deployed 2026-11-21 as backend overlay `realtrackapp-backend:sale-push-subscribe-20261121-0befd9ad` = `FROM cross-store-sync-20261120-fe3e21e5` + the two compiled files (live versions differed from the new build only by this change). Rollback tag `rollback-sale-push-subscribe-20261121`; release dir `/home/ubuntu/realtrackapp-sale-push-subscribe-20261121-0befd9ad/` (`ebay-notify.cjs status|subscribe [id8,…]` runs the service in a one-off container).
- Subscribed on 2026-11-21: all 12 active native eBay accounts now deliver `FixedPriceTransaction`, `AuctionCheckoutComplete` and `ItemSold` to `https://app.omnicoreholding.com/api/integrations/ebay/platform-notifications` (eBay status read back as subscribed for each). Subscribing also replaced 8 `unknown_<ts>` placeholders with the real eBay logins from `GetUser`. The 7 disconnected accounts stay on the 5-minute poll until reconnected and subscribed.

## 2026-11-20 — A part sold on one eBay store is removed from the other stores

- Fixed: nothing took a sold part off the other eBay stores. On production (checked 2026-11-20) 75 of 79 eBay order lines from the last 7 days had the same SKU still live on other stores (459 listings on connected accounts, 55 more on disconnected ones), e.g. BU2-6529 sold on BLACKLINEAUTOPARTS and stayed live on Heritage uk, outbackprecisionspecialists AUS and Primemotive. The warehouse stock push did not cover it: `stock_channel_push` is off, only 1,860 SKUs have stock items, and every recent order line was `unmatched`.
- Added: cross-store sale sync. Every newly imported eBay order (`order.new`, from the 5-minute poll or a sale notification) queues one job on `ebay-cross-store-sale-sync` (job id `cross-store-<orderId>`, 5 s delay, 4 attempts, concurrency 1). For each line it finds every other live listing with the same SKU in every non-archived eBay store, in any workspace (`ebay_published_listings`, one row per eBay item; the item that sold is excluded). For each one it reads the live quantity from eBay (Trading `GetItem`, or the Inventory API offer), then ends it (`EndFixedPriceItem`, or `withdrawOffer` for offer-backed listings) when the sale uses up what it offers, or lowers it by the sold quantity (`ReviseFixedPriceItem` with the listing total, read back and corrected; `bulkUpdatePriceQuantity` for offers). Listings already ended or at 0 are left alone. The mirror row is updated.
- Safety: a matching SKU is not enough. The listing's title must describe the same item: a shared part number (prefix match for cut titles), at least half the words, or two shared brand/model words plus the same size. A different part number, car make or clothing size means no. This keeps reused labels out (`Custom-Listing-ABD` is on 20 different Salvage Auto Parts listings, `GLB-001` on glove boxes for different cars). It still accepts translated copies (DE/FR/ES/IT titles): 753 of 843 real prod pairs were accepted, and the rejected pairs were checked by hand. SKUs under 3 characters, or matching more than 40 live listings, are not synced (the latter raises a notification). Listings on disconnected accounts are left alone and raise a "may still be listed" notification. Stores whose stock the StockModule pushes (`stock_channel_push` + store policy `push_enabled`) are left to it.
- Every (order line, listing) pair is recorded in the new table `ebay_cross_store_sale_syncs`, so a retried job never lowers a listing twice. An eBay error fails the job so it retries; after the last attempt a notification lists the listings still live.
- Added: `GET /api/inventory-sync/ebay/sales` (`orders.view`) lists recent actions, and `POST /api/inventory-sync/ebay/sales/run` (`orders.import`) re-runs past orders by `orderIds` or `since`. With `dryRun: true` it reads eBay and reports, changing nothing (at most 100 orders).
- Off switch: feature flag `ebay_cross_store_sale_sync`, seeded **enabled** by migration `1791900000000-CrossStoreSaleSync` (and the flag module's startup defaults).
- Backend only: `orders/cross-store-sale-sync.{service,util,controller}.ts`, `orders/processors/cross-store-sale-sync.processor.ts`, `orders/orders.module.ts`, `common/feature-flags/feature-flag.module.ts`, migration `1791900000000-CrossStoreSaleSync.ts`. Tests: `cross-store-sale-sync.service.spec.ts` (22, incl. real prod title pairs).
- Stale mirror rows: when eBay answers "listing has been deleted or you are not the seller" (Trading error 17) the pair is skipped as `listing_not_found` instead of failing, so old `ebay_published_listings` rows (many not refreshed since July 2026) do not make every order retry and end in a "gave up" notification. Found by the production dry run below (20 of 434 pairs).
- Deployed to production on 2026-11-20 with the flag **off**: backend overlay `realtrackapp-backend:cross-store-sync-20261120-ae6ef69a` = `FROM order-import-20261119-71fe0d42` + the new compiled files + main's `orders.module.js` (a main build of it differed from live only by the new lines) + live `feature-flag.module.js` with only the new default inserted (live lacks main's `multi_vertical_catalog` default). The flag row was inserted as disabled before migration `1791900000000` ran by hand (its `ON CONFLICT DO NOTHING` kept it off); `feature_flags` and `typeorm_migrations` were dumped first to `pre-deploy-flags-migrations.dump` (the migration only adds a table and a flag row). Rollback tag `realtrackapp-backend:rollback-cross-store-sync-20261120`; release files, `compose-args-backend.txt` and the dry-run script in `/home/ubuntu/realtrackapp-cross-store-sync-20261120-ae6ef69a/`. The `listing_not_found` fix followed as a second overlay on top (see the operations record in `docs/decisions.md`).
- Production dry run (2026-11-20, last 7 days: 76 eBay orders, 78 lines, 434 listing pairs, read live from eBay, nothing changed): 39 listings would be ended and 10 lowered; 171 were already at 0 and 118 already ended on eBay (the mirror is stale); 55 sit on disconnected accounts; 17 were refused by the same-part check (13 different car make, 4 different size); 20 were stale rows eBay no longer knows. The planned ends were checked by title: e.g. SKU `1192` ends 15 BLACKLINEAUTOPARTS copies of the A0025408417 Mercedes radar sensor, `BU1-6382` 7 copies of the 51166800913 Mini glove box. The script runs the service in a one-off container with no HTTP login (`dryrun-standalone.cjs`).
- Switched on in production on 2026-11-20 at 07:44 UTC (operator go-ahead), and the last 7 days of eBay sales were applied (75 orders queued on `ebay-cross-store-sale-sync`, the same jobs `POST /api/inventory-sync/ebay/sales/run` queues): **40 listings ended and 9 lowered on eBay, 0 failed**; 157 already at 0, 117 already ended, 20 no longer on eBay (`listing_not_found`), 17 refused by the title check, 55 on disconnected accounts (reported as in-app notifications for manual ending). Pitfall: the first queueing ran within the 60-second `FeatureFlagService` cache, so the worker still saw the flag off and completed all 75 jobs without doing anything (no rows, no eBay calls). Because completed jobs keep their `cross-store-<orderId>` job id, re-adding was a no-op until those jobs were removed. After turning the flag on, wait 60 s before queueing a backfill.

## 2026-11-19 — Auto Parts publish dialog lists stores from every workspace

- Fixed: the Auto Parts catalog publish dialog listed only the eBay stores of the selected workspace. The app picks the Business & Industrial workspace first for users who belong to it, so on production those users saw only that workspace's one active store ("prime motive") and none of the Super Admin auto-parts stores (Primemotive, BLACKLINEAUTOPARTS, GMCadiFordRover4*4 Parts, Salvage, Superior, Southern Cross AU, …).
- The dialog now loads the eBay accounts of every workspace the user belongs to and offers each active store the user can access (the existing `/api/stores/by-channel/ebay` list: store access, active account, default policies set). Stores of the selected workspace come first; when stores from more than one workspace are listed, each shows its workspace name. If one workspace's accounts fail to load, the others are still listed with a warning.
- Bulk publish creates one durable job per workspace (`POST /api/ebay/listings/publish-bulk` with that workspace's `organizationId`) and polls each job's targets with the same ID, because the API only accepts stores owned by the workspace it is called with. A job that fails to start counts as failed for its stores only; the other workspaces' jobs still run. Single-listing publish was not workspace-scoped and is unchanged.
- Frontend only (`src/components/channels/PublishModal.tsx`, `src/components/catalog/PublishProgressPanel.tsx`, `src/components/catalog/CatalogManager.tsx`). No backend change, no migration.
- Deployed to production on 2026-11-19 as frontend overlay `realtrackapp-frontend:publish-all-stores-20261119-b5dc7649` (bundle `index-DFsxB-xW.js`, CSS unchanged) = `FROM ebay-store-reuse-20261118-8611a1ac` + a new `dist/`. Built from the live frontend recipe (which reproduced the live `index-Dl7uTV6z.js` byte for byte) plus `PublishModal.tsx` and `PublishProgressPanel.tsx` from main `b5dc7649` and only the one added `storeOrganizationIds` line in `CatalogManager.tsx` (live `CatalogManager.tsx` is older than main's). Only the frontend container was recreated; the backend stayed on `order-import-20261119-71fe0d42`. Checked live: the site serves the new bundle, the bundle contains the new strings, `/api/health` returns 200. A signed-in browser check of the dialog was not done. Rollback tag `realtrackapp-frontend:rollback-publish-all-stores-20261119`; release files and `compose-args-frontend.txt` in `/home/ubuntu/realtrackapp-publish-all-stores-20261119-b5dc7649/`.

## 2026-11-18 — eBay sales can be pushed to Omni (Platform Notifications)

- Added: `POST /api/integrations/ebay/platform-notifications`, a public endpoint for eBay's SOAP Platform Notifications. It checks `NotificationSignature` (`Base64(MD5(Timestamp + DevId + AppId + CertId))`) and rejects notifications older than 10 minutes. For `FixedPriceTransaction`, `AuctionCheckoutComplete` and `ItemSold` it finds the connected account by the seller's eBay username and queues the existing Fulfillment API order import (`ebay-order-sync` queue). Notifications for one account inside 10 seconds share one job, so a sale shows up about 15 seconds after it happens. The 5-minute poll stays as the safety net; the import is idempotent.
- Added: admin endpoints `GET/POST/DELETE /api/integrations/ebay/accounts/:id/order-notifications` to read, subscribe and unsubscribe one account (Trading `GetNotificationPreferences` / `SetNotificationPreferences` with the seller's token), behind the new permission `ebay.notifications.manage` (super_admin, admin). Subscribing refuses to move the eBay app's shared delivery URL when it points elsewhere unless `replaceApplicationUrl: true` is sent; unsubscribing turns off only that seller's events. SellerPundit-connected accounts are refused.
- Added: before changing anything on eBay, subscribing calls Trading `GetUser` with the seller's token and saves the seller's eBay login in `connected_ebay_accounts.ebay_username` when it is missing or different. Notifications name the seller by that login. On production (checked 2026-11-18), 12 of the 14 active accounts store only an `unknown_<timestamp>` placeholder and no username, so without this their notifications could not be matched. The status response now includes `ebayUsername`, and `subscribed` is false while it is empty.
- Added: `main.ts` parses `text/xml`, `application/xml` and `application/soap+xml` bodies as text (with `rawBody`). New env var `EBAY_PLATFORM_NOTIFICATION_URL` (forwarded in `docker-compose.yml`); `EBAY_DEV_ID` is now required for this feature.
- Backend only: new `integrations/ebay/controllers/ebay-platform-notifications.controller.ts`, `services/ebay-platform-notifications.service.ts`, `services/ebay-platform-notification.util.ts`, `dto/ebay-order-notifications.dto.ts`; registered in `ebay-integrations.module.ts`; permission in `rbac/permission-registry.ts`. Tests: 45 in three new specs (signature, payload parsing, seller → account lookup, username recording, subscribe guards, and an HTTP test of the XML body parser). No migration. No eBay account has been subscribed.
- Deployed to production on 2026-11-18 (main `f99d6dd0`) as backend overlay `realtrackapp-backend:ebay-sale-push-20261118-f99d6dd0` = `FROM ebay-store-reuse-20261118-8611a1ac` + the four new compiled files + the live `main.js`, `ebay-integrations.module.js` and `permission-registry.js` with only this change's lines added (the live backend drifts from main, so its files were patched, not replaced). The override `compose-backend-sale-push.yml` also sets `EBAY_PLATFORM_NOTIFICATION_URL=https://app.omnicoreholding.com/api/integrations/ebay/platform-notifications`. Only the backend container was recreated; it came up healthy with the four routes mapped. Checked live: a forged signature gets 401, a JSON body 400, the admin route without a JWT 401, and a notification signed with the production keys for an unknown seller 200 `ignored` (nothing queued). Rollback tag `realtrackapp-backend:rollback-ebay-sale-push-20261118`; release files and `compose-args-backend.txt` in `/home/ubuntu/realtrackapp-ebay-sale-push-20261118-f99d6dd0/`. The production `super_admin` and `admin` roles are customized, so the registry sync did not grant them `ebay.notifications.manage`; on operator approval it was granted to both by a direct `role_permissions` insert on 2026-11-18 (15 users now hold it: 14 via `admin`, 1 via `super_admin`; `manager` does not). The live order poll is still the compiled `*/15` (main's 5-minute import is not deployed).

## 2026-11-18 — eBay sales: item number on order lines, no skipped orders, 5-minute import

- Added: `order_items.external_listing_id` stores the eBay item number (`legacyItemId`) each line sold from, so a sale can be joined to `ebay_published_listings.ebay_item_id`. `external_item_id` keeps eBay's `lineItemId` because shipping fulfillment sends it back to eBay. Migration `1791800000000-OrderItemExternalListingId` is additive (nullable column + partial index); older rows stay NULL.
- Changed: stock allocation (`OrderStockService.resolveItem`) falls back to that item number when the line's SKU is missing or not ours. It finds our published listing and matches the stock item by the listing's catalog product, then by the listing's SKU.
- Fixed: an order that failed to import was skipped forever, because `stores.last_sync_at` moved past it. The watermark now stays at the earliest failed order (for at most 7 days, then an error is logged). Each run also re-reads 10 minutes before the watermark. `OrdersService.importOrder` now saves the order and its lines in one transaction, so a failed line no longer leaves a half-saved order that later runs skip.
- Changed: the import also polls the primary store of every active connected eBay account, even when that store row is paused or suspended (archived stores are still skipped).
- Changed: the order import runs every 5 minutes instead of 15 (`ORDER_IMPORT_CRON`, forwarded in `docker-compose.yml`). eBay push notifications for sales are still not subscribed; see `docs/KNOWN_GAPS_AND_RISKS.md`.
- Backend only: `orders/order-import-ebay.service.ts`, `orders/orders.service.ts`, `orders/entities/order-item.entity.ts`, `stock/order-stock.service.ts`, `common/scheduler/scheduler.service.ts`. Tests: new `order-import-ebay.service.spec.ts` (7), two new cases in `orders.service.spec.ts`, and one new PostgreSQL case in `order-stock.flow.int.spec.ts`.
- Deployed to production 2026-11-19 (UTC) as backend `realtrackapp-backend:order-import-20261119-71fe0d42` = `FROM ebay-sale-push-20261118-f99d6dd0` + the six compiled modules above (a build of the pre-change source was byte-identical to the live files, apart from carriage returns inside SQL strings in `order-stock.service.js`). Full DB backup first (`/home/ubuntu/backups/order-import-pre-1791800000000-20261119T083635Z.dump`). Production does not set `DB_MIGRATIONS_RUN`, so the migration was run by hand with the new image's TypeORM CLI against `DB_MIGRATION_HOST` (typeorm_migrations id 76). Backend healthy after 25 s; the 08:50 run used the 5-minute schedule and the 10-minute lookback. Frontend unchanged. Rollback tag `rollback-order-import-20261119`; release notes and compose args in `/home/ubuntu/realtrackapp-order-import-20261119-71fe0d42/`.
- Found during the deploy, not caused by it: 9 eBay stores fail every import with "eBay authorization expired" because their accounts are `reconnect_required` or `disabled` while the store rows stay `active`. Their sales have not been imported since 2026-08-03 (K. Brit Auto Depot - UK), 2026-09-08 (VW & RR, K. Salvage Auto Parts ×2, K. Euro Japan Auto Parts, K. Salvage Dismantlers - DE, K. TOYOTA LEXUS NISSAN, eBay store) or 2026-11-05 (Prime Wardrobe De). Reconnecting a store resumes import from its last watermark.

## 2026-11-18 — Connecting an eBay seller again never creates a second store

- Fixed: on the Auto Parts eBay stores page (`/auto-parts/settings/integrations/ebay`) the only way to fix a `reconnect_required` or disconnected seller was **Sign in with eBay**, which always ran the new-store path. The 2026-11-12 in-place reconnect only covered the explicit Reconnect action (Fashion stores page). Production had 28 eBay accounts, 25 with placeholder `unknown_<ms>` seller IDs, and several sellers with two or three stores (Superior Auto Parts, K. Salvage Auto Parts, Business & Industrial eBay store, Primemotive).
- **Sign in with eBay** (`POST /api/integrations/ebay/oauth/start`, the Fashion and Business & Industrial connect buttons too) now looks for the seller in the workspace first (`EbayIntegrationsOAuthService.findExistingSellerAccount`): by eBay user ID or username, then, for accounts that only have a placeholder ID, by the new token seeing their cached business-policy IDs. A match is re-authorized in place (`reauthorizeInPlace`): same account, store, listing mirrors, policies and warehouse links; a disabled or `reconnect_required` account becomes `active`, and eBay's real seller ID replaces the placeholder. If one seller already has several accounts, the active one (then the most recently refreshed) is used. Audit action `ebay_account_reconnected` with `afterSnapshot.via = 'connect'`.
- The callback no longer saves a store under a placeholder seller ID. If eBay's Identity API returns no seller ID and no existing account matches, the connection is refused with "eBay did not return the seller account ID…" (shown on the page) instead of creating an `unknown_<ms>` store that could never be matched again.
- The explicit reconnect also accepts an account whose stored `ebay_user_id` is actually the eBay username (e.g. `blacklineautoparts`), and falls back to the cached-policy check before calling a real-ID mismatch a different seller.
- Auto Parts eBay stores page and store detail page: new **Reconnect** button per Direct OAuth seller (red when the seller is not `active`), calling `POST /api/integrations/ebay/accounts/:id/reconnect`. That endpoint's body is now optional (marketplace, environment and name default to the account) and it refuses SellerPundit accounts. OAuth errors now show the reason from `?message=`.
- Existing duplicate stores are not merged by this change.
- Covered by `ebay-integrations-oauth.service.spec.ts` (15 tests, 7 new).
- Deployed to production on 2026-11-17 ~20:57 UTC (2026-11-18 local) from `main` `8611a1ac` (PR #12) as overlays. Backend `realtrackapp-backend:ebay-store-reuse-20261118-8611a1ac` = `FROM fx-rate-20261117` + compiled `ebay-integrations-oauth.service.js` and `integrations-ebay.controller.js` (the pre-change main build of both was byte-identical to live) + the live `ebay-integrations.dto.js` with only the three `IsOptional` decorators added (main's copy also carries an undeployed `EbayBulkPublishStorePolicyDto.marketplaceId`). Frontend `realtrackapp-frontend:ebay-store-reuse-20261118-8611a1ac` = `FROM pb360-publish-dialog-20261113` + new `dist/` (`index-Dl7uTV6z.js`), built in an LF worktree from the live frontend source (`c7803e6d` + `FashionStoresPage.tsx`@`daa563fa` + `CatalogResultsTable.tsx`@`61ead14e` + `PublishModal.tsx`@`9142eaaa`, which rebuilt the live `index-B38fzm6O.js` byte-for-byte) with this PR's changes three-way merged into the two settings pages and `ebayIntegrationsApi.ts`; main's versions of those pages were not used because they also add `VerticalSettingsPanel`. Rollback tags `rollback-ebay-store-reuse-20261118` for both; release files and `compose-args-*.txt` in `/home/ubuntu/realtrackapp-ebay-store-reuse-20261118-8611a1ac/`. Health 200, reconnect route mapped, `EBAY_FX_USD_GBP` kept. No account has been reconnected through the new flow yet.

## 2026-11-13 — Catalog Publish dialog can publish to PartsBazar360

- Fixed: the catalog row's **Publish** button opened an eBay-only "Publish to eBay Stores" dialog, so a part could not be sent to partsbazar360.com from there (it showed only eBay stores and an "eBay Category" warning). The dialog (`src/components/channels/PublishModal.tsx`, single and bulk) now lists linked PartsBazar360 sellers under **PartsBazar360.com**; choosing one queues the listing on that seller via `POST /api/channels/bulk-publish` and shows the result in the dialog. eBay and PartsBazar360 can be picked together; if PartsBazar360 fails to queue, eBay is not started.
- The "Missing recommended fields" warning is now labelled "for eBay" and hidden when only PartsBazar360 is picked (PartsBazar360 needs no eBay category). The dialog blocks PartsBazar360 when the listing has no title, no price above zero or no image — the same rules the backend mapper rejects.
- Frontend only; no API change. Verified against mocked API responses in a local harness (PartsBazar360 only, failure, and PartsBazar360 + eBay).
- Deployed to production on 2026-11-13 as `realtrackapp-frontend:pb360-publish-dialog-20261113` = `FROM fashion-updated-col-20261113` + new `dist/` (bundle `index-B38fzm6O.js`). Built in LF worktree `F:\apps\realtrackapp-pb360-publish` from the live frontend's source (`c7803e6d` + `FashionStoresPage.tsx`@`daa563fa` + `CatalogResultsTable.tsx`@`61ead14e`, which rebuilt the live `index-DZXoqHBH.js` exactly) plus this `PublishModal.tsx`. Only the frontend container was recreated. Rollback tag `realtrackapp-frontend:rollback-pb360-publish-dialog-20261113`; release files and compose args in `/home/ubuntu/realtrackapp-pb360-publish-dialog-20261113/`.

## 2026-11-13 — Fashion catalog "Date updated" column; "Newest" sorts by date added

- The Fashion catalog table (`/fashion/catalog`) has a "Date updated" column after "Date added", showing each product's `updatedAt` (date in the cell, date and time on hover). On phones the card shows "Updated <date>". Other verticals are unchanged (`showUpdatedColumn = config.vertical === 'fashion'` in `CatalogResultsTable.tsx`). The catalog API already returned `updatedAt`; sort by it with Sort → "Updated".
- Fixed: the backend's `newest` sort (the default catalog order, the "Newest" Sort option and "Date added") fell through to `updatedAt DESC`, so it ordered by last update. `applySort` in `catalog-workspace.service.ts` now orders `newest` by `createdAt DESC`; `updated` keeps `updatedAt DESC`. This changes the default order of every vertical's catalog. Covered by a new `catalog-workspace.service.spec.ts` test.
- Deployed to production on 2026-11-13 before this commit as overlays `realtrackapp-frontend:fashion-updated-col-20261113` (rebuilt from the live frontend source, `c7803e6d` + `FashionStoresPage.tsx` from `daa563fa`, plus this change) and `realtrackapp-backend:newest-sort-20261113` (live compiled `catalog-workspace.service.js` with only the `newest` branch added). Rollback tags `rollback-fashion-updated-col-20261113` / `rollback-newest-sort-20261113`; release files in `/home/ubuntu/realtrackapp-fashion-updated-col-20261113/` and `/home/ubuntu/realtrackapp-newest-sort-20261113/`.

## 2026-11-12 — Reconnecting an eBay store refreshes it in place

- Every OAuth callback created a new channel connection, store and `connected_ebay_accounts` row, including the `POST /integrations/ebay/accounts/:id/reconnect` path, so a reconnect left the old account `reconnect_required` with its listing mirrors (Artistic Haul: 43,388) and made a duplicate store. A reconnect now carries `reconnectAccountId` in the OAuth state and the callback updates that account's tokens, channel connection and status in place (`EbayIntegrationsOAuthService.reconnectExistingAccount`).
- The callback fails closed unless the eBay login is the same seller: matching seller user ID, or, for accounts with a placeholder ID, the new token seeing at least one cached business-policy ID. A real seller ID then replaces the placeholder on the account, store and connection, unless another connection in the workspace already holds it.
- The Identity API is now called on `apiz.ebay.com` (was `api.ebay.com`), which is why native connections stored `unknown_<ms>` seller IDs.
- New `POST /api/fashion/ebay/accounts/:id/reconnect` and a "Reconnect to eBay" button per account on `/fashion/stores`. Callback failures now return to the page the flow started from with `?error=…&message=…`, and the Fashion stores page shows the result.
- Covered by `ebay-integrations-oauth.service.spec.ts` (8 tests).
- Deployed to production on 2026-11-12 (~18:14 UTC) from `main` `a754ec02` (PR #11) as overlays: `realtrackapp-backend:ebay-reconnect-20261112-a754ec02` (live `fashion-pa-return-20261111` + the 4 changed compiled files) and `realtrackapp-frontend:ebay-reconnect-20261112-a754ec02` (live frontend commit `c7803e6d` + the new stores page; the unpatched LF build was byte-identical to the live bundle). Rollback tags `rollback-ebay-reconnect-20261112` for both. Release dir `/home/ubuntu/realtrackapp-ebay-reconnect-20261112-a754ec02/` holds the Dockerfiles, overrides and the exact `-f` lists (`compose-args-backend.txt`, `compose-args-frontend.txt`); rollback is the same command without the reconnect override. Health 200; the reconnect route is mapped. Artistic Haul itself has not been reconnected yet.

## 2026-11-11 — Workspace reconciled into main

- Two months of uncommitted work from the development checkout was merged into main: 165 tracked and 82 untracked files taken as-is, 99 files merged three ways, and 109 conflicting hunks reviewed. Where both sides rewrote the same code, main's production version was kept; docs were combined. 410 one-off scripts (many holding live credentials) and generated output were left out. Backend and frontend build cleanly; no test fails that does not already fail on main, and 10 previously failing tests now pass. Details and the list of local variants preserved on `archive/workspace-snapshot-20261111`: [the reconciliation record](docs/operations/WORKSPACE_RECONCILIATION_2026-11-11.md).

## 2026-11-11 — Parts & Accessories return rule no longer applies to Fashion

- `marketplaceRequiresPartsAccessoriesReturnPolicy` classifies every EBAY_US category ID ≥ 33000 as Parts & Accessories, which includes apparel. New / New-with-tags Fashion listings were blocked at build ("require a return policy with at least 30 days and seller-paid return shipping"), and the publish service could have switched the seller to a free-returns policy. The builder and both publish-service checks now skip the rule for `vertical === 'fashion'`. Deployed to production on 2026-11-11 as overlay `realtrackapp-backend:fashion-pa-return-20261111` (healthy); 78 New-with-tags Fashion items then published to Primewardrobeusa with the store's existing return policy unchanged.

## 2026-11-11 — Fashion listings keep an explicitly chosen eBay location

- A Primewardrobeusa pilot publish asked for the store's enabled Dallas location (`US_Dallas_75234`), but production's UAE-only rule in `EbayInventoryApiService.ensureMerchantLocation` reconciled every listing to `AE_Dubai`. The workspace's Fashion branch (dedicated Fashion stores use the requested enabled location and fail closed when it is missing or disabled) was compiled and staged as overlay image `realtrackapp-backend:fashion-location-20261111` with rollback tag `rollback-fashion-location-20261111`. Non-Fashion stores keep the UAE rule. Deployed to production on 2026-11-11 (healthy); see [the operations record](docs/operations/FASHIONSTORY_WINTER_REIMPORT_2026-11-11.md).

## 2026-11-11 — Fashion re-imports no longer wipe images and attributes

- Production imports of `fashionstory_winter_listings_part1_detailed.csv` / `part2_remaining.csv` (`e9c9a227`, `ab949120`) auto-mapped only 9 columns; `all_image_urls`, `image_1..12`, `specific: *`, `description_html` and `category_*` were unmapped. Those 906 rows were updates, and the update path wrote the blank values over the earlier `winter_fashionstory_artisticserver_import.csv` data, so the products lost their images, brand, category, condition, description and Fashion attributes.
- `all_image_urls` / `image_urls` now auto-map to `imageUrls`; when no column maps to images, `image_url` and `image_1..image_N` are collected in column order (`imageUrlsFromNumberedColumns`).
- Fashion import updates now skip empty values and merge `vertical_attributes` over the existing ones (`importUpdateWithoutBlankOverwrites`); clearing a value is an editor action. Other verticals are unchanged.
- Workspace change pending deployment. Covered by `csv-import.processor.spec.ts` and `catalog-import.service.spec.ts`. The production data repair is recorded in [the operations record](docs/operations/FASHIONSTORY_WINTER_REIMPORT_2026-11-11.md).

## 2026-11-10 — Batch compliance: "Off White" colour no longer treated as the Off-White brand

- Fixed: the batch compliance rules matched "Off White" and "Off-White" as the protected brand Off-White. Titles describing a colour (for example a Columbia jacket "Off-White Grey") had that wording stripped as "other brand names", and the brand check then flagged them. Both spellings are now ambiguous aliases in `DEFAULT_FASHION_COMPLIANCE_CONFIG.ambiguousBrands`, so they count as the brand only when the listing's brand field says Off-White. A real Off-White listing still gets the protected-brand price-floor check.
- Tests: two cases in `fashion-compliance.rules.spec.ts`.
- Merged into main on 2026-11-11 during the workspace reconciliation. Not yet deployed to production.

## 2026-11-09 — Batch publish: flat master attributes and publish-readiness checks

- Fixed: the first live batch wrote `_ebayMasterImageSet` as an object onto each listing. The Fashion attribute validator rejects objects, so every save of those listings failed, and the builder failed the listings. The masters are now the `_ebayMasterUrls` and `_ebayMasterSourceUrls` string arrays. The 8 listings from that attempt were cleaned up: the old attribute was removed, with audit action `fashion.batch.repair`.
- Changed: READY now means the listing builder's publish checks pass as well as the photo and text checks. Dry runs and live batches run the builder read-only, so they never write to eBay. Blockers appear as review issues (`MEASUREMENT_UNITS`, `CONDITION_MISSING`, `POLICY_MISSING`, `RETURN_POLICY`, and others). Every batch now needs an eBay store.
- Added a `readOnly` option to `ListingBuilderService.build` (skips merchant-location creation) and exported the service from `EbayIntegrationsModule`.
- The builder's approval check ("authenticity/compliance review must be approved") is not a readiness blocker: the live batch records the reviewer's approval itself, just before publishing. Without this exclusion READY could never be reached in a dry run.
- Tests: `fashion-build-preflight.spec.ts`, plus a regression test that the stored masters pass `validateFashionAttributes`.
- Spec: `docs/architecture/FASHION_BATCH_PUBLISH.md`, section "Publish readiness".

## 2026-11-09 — Fashion "Publish next N" batch pipeline

- New Fashion Catalog action **Publish next...** runs the oldest N unpublished Fashion listings through photo processing, a counterfeit/VeRO compliance check and eBay publishing, with a dry-run mode. New pages: `/fashion/batches` (progress, CSV report, retry, audit log) and `/fashion/compliance-review` (issues, photo previews, AI fix diff, approve/reject).
- Photos are stored in S3 as `catalog/{listingId}/{sha256}/` original + thumb/small/large WebP + a JPEG eBay master of at most 2000px (sRGB, EXIF stripped, never upscaled). Fashion publishes use the masters via `verticalAttributes._ebayMasterImageSet`; other verticals are unchanged.
- Publishing still requires an approved authenticity review. A live batch is started by a Fashion reviewer who confirms authenticity once for listings that pass; each approval is recorded under that reviewer.
- Migration `1791700000000-CreateFashionBatchPublish` (additive: 4 new tables). No new permissions. Spec: `docs/architecture/FASHION_BATCH_PUBLISH.md`. Not yet deployed.

## 2026-11-07 — Auto Parts catalog shows only automotive listings

- Listing search (`GET /listings/search`, `/listings/search/facets`) and `GET /listings/summary` accept an optional `vertical` parameter. `automotive` matches `vertical = 'automotive'` and legacy NULL-vertical rows, the same rule the automotive scope uses. Other verticals and callers that omit the parameter are unchanged.
- The Auto Parts catalog page (`CatalogManager`) sends `vertical=automotive`. Before this, Fashion and Business & Industrial listing records appeared in the Auto Parts catalog and in its totals.
- Covered by `listing-vertical-filter.spec.ts`. Deploy as a layered backend image plus the frontend build; see the deployment record.

## 2026-11-08 — Re-list ended legacy eBay listings on publish
- Production logs for pipeline `946db3ea-4df2-4033-a99b-2c498ac2ccef` showed 99 legacy Trading API listings failing with eBay error 291 because their saved item IDs had ended. A publish retry now calls `RelistFixedPriceItem` only after that exact revise error, then saves the new eBay ItemID and URL in the channel mapping.
- A failed or uncertain relist result is not automatically retried, avoiding duplicate eBay listings when the request may have succeeded but the response or local mapping write was lost. The failed listing jobs have not been retried, and this fix has not been deployed.
- Added focused coverage for the relist request, item-ID replacement, and no automatic retry after an uncertain response.
## 2026-11-07 — Catalog import UPC unique-key failures

- Fixed catalog imports failing with `duplicate key value violates unique constraint "idx_catalog_upc"`. The batch duplicate check had no UPC layer, while `idx_catalog_upc` is a global unique index, so a UPC already stored on any product reached the insert and failed the whole batch. UPC is now matched first; an in-scope match updates that product, and a UPC owned outside the importing organization/vertical is skipped as `duplicate_skipped` (`upc_outside_scope`) instead of failing.
- Placeholder UPCs such as `Does not apply` are no longer stored as catalog identifiers or used as duplicate keys. Previously, one such row could block the import, and a legacy catalog row holding that placeholder made every later placeholder row fail. Listing-level `pUpc` still carries the raw eBay value. An update with a blank UPC no longer clears the UPC already on the product.
- Workspace change pending deployment. Covered by `catalog-identifiers.spec.ts` and `duplicate-detection.service.spec.ts`.
## 2026-11-04 — Fashion catalog filter dropdowns

- Replaced Fashion's left filter column with a horizontal dropdown row for brand, category, condition, catalog status, stock, Fashion category, department, item type, size, color, and material. Large facets remain searchable, and less-used filters open in an Advanced Filters drawer.
- Existing server-side filtering, facet counts, URL/session state, and active filter chips are preserved. Deployed from main commit `057cfb0f` as `realtrackapp-frontend:fashion-catalog-filters-20261104-057cfb0f`, based on the live `publish-workspace-20261104-7fb85299` image. Rollback image: `realtrackapp-frontend:rollback-fashion-catalog-filters-20261104-r1`. The public homepage, API health, and filter bundle checks passed; only the frontend was recreated, with backend and data containers unchanged.

## 2026-11-04 — Scope catalog eBay publishing to the active workspace

- The Auto Parts publish dialog now lists only active eBay stores in the selected workspace. Durable bulk-job creation and target polling both carry that workspace ID, preventing the API from checking a valid store against the user's default workspace.
- This is a frontend-only correction; no database migration or listing update is required.
- Deployed from main commit `7fb85299` as `realtrackapp-frontend:publish-workspace-20261104-7fb85299`; rollback image: `realtrackapp-frontend:rollback-publish-workspace-20261104-7fb85299`. HTTP bundle/root and API health checks passed; backend and data containers were unchanged.

## 2026-11-04 — Distinguish photo review from missing photos

- Enrichment failures that say photos could not confirm the part number now show `Needs review` when the listing has at least two saved photos. Listings below the two-photo requirement remain `Needs photo`.
- Deployed backend image `realtrackapp-backend:inventory-photo-review-20261104`, layered with the existing Motoark production features. Rollback image: `realtrackapp-backend:motoark-lifecycle-20261102-candidate`.
- This backend-only status correction changes no listing records, images, or marketplace records and requires no schema migration.

## 2026-10-30 — Prevent false eBay revision failures from stale readback

- An accepted Trading API `ReviseFixedPriceItem` response is treated as success without an immediate `GetItem` equality check. This avoids marking accepted listing changes as failed when eBay's read endpoint briefly returns stale data.
- Added a focused regression test for the existing-listing revision path.
- Deployed backend image `realtrackapp-backend:ebay-revise-00aad7cd` from main commit `00aad7cd`. Only the backend was recreated; PostgreSQL, Redis, PgBouncer, and the frontend remained running. `/api/health` returned HTTP 200 with database and heap up, and the backend healthcheck is healthy. No migration or listing retry was run.
- Rollback image: `realtrackapp-backend:parts-search-images-20261027-2f2d4755`. The clean source and Compose/rollback overrides are retained in `/home/ubuntu/realtrackapp-release-ebay-revise-00aad7cd/`.

## 2026-10-27 — Listing description fix deployed

- Production frontend: `parts-search-desc-20261027-2bfc2a5d` (main `2bfc2a5d`); rollback tag kept. See `docs/architecture/deployment.md`.

## 2026-10-27 — Parts Search: listing descriptions render as formatted HTML

- Part descriptions (mostly eBay listing HTML) showed as raw markup. They now render sanitized in a sandboxed frame with the listing's own styling, capped with **Show full description**; plain-text descriptions are unchanged.

## 2026-10-27 — Parts Search list-first + modal deployed

- Production frontend: `parts-search-modal-20261027-3f6e9f4c` (main `3f6e9f4c`), rollback tag kept; PartsBazar360 API with the cross-reference pass is live. See `docs/architecture/deployment.md`.

## 2026-10-27 — Parts Search: list first, part details in a modal, full cross-references

- Picking a part in the typeahead opens the list of every option for its number with that part highlighted, instead of a single part page.
- Clicking an option opens its description in a modal over the list (`PartDetailDialog`). The modal shows why the part is an option, cross-references by role (each searchable), a structured fitment table with evidence, item specifics, stock and images. ← / → step through options; the part page (`/parts-search/parts/:id`) stays for links and new tabs.
- Requires PartsBazar360 with the cross-reference pass:
  - item-specific interchange, superseded and OE numbers, read by role;
  - an indexed `pb_part_numbers()` lookup;
  - `Fitment` rows as compatibility data;
  - `crossReferences` / `fitments` on the internal part detail.

  Older PartsBazar360 still works; the new sections are then just absent.

## 2026-10-27 — Parts Search image downloads deployed

- Production backend and frontend: `parts-search-images-20261027-2f2d4755` (main `2f2d4755`); rollback tags kept. See `docs/architecture/deployment.md`.

## 2026-10-27 — Parts Search: download high-quality images

- Results open a gallery of every image of a part in high quality, with **Download full size** and **All N (.zip)**; rows get an **Image** quick download and the part page gets both buttons.
- Downloads come from new `/api/parts-search/parts/:id/images…` endpoints:
  - originals from Omni Core's private S3 (never the resized web variants);
  - eBay's 1600 px rendition, falling back to the stored size;
  - other hosts fetched server-side with remote-fetch controls.

## 2026-10-27 — Parts Search options deployed

- Production: backend and frontend `parts-search-options-20261027-22dc97da`, migration `CreatePartsSearchEvents1791600000000` applied, internal PartsBazar360 key configured. PartsBazar360 API deployed with the options endpoint (`cea9dbc`). See `docs/architecture/deployment.md`.

## 2026-10-27 — Parts Search: every sellable option, precisely

- `/parts-search/results` lists every option we can sell for a query, grouped:
  - **Number queries:** exact, superseded, OEM equivalent, aftermarket equivalent, and unverified cross-references (collapsed, with a "why this part?" trail).
  - **Text queries:** by fitment verdict, plus "other matches".
- **Availability** comes from PartsBazar360's database at query time, and ended listings are hidden but counted. Omni Core automotive warehouse stock is merged in by part number.
- **Vehicle:** picker (make/model/year/engine) or VIN decode (NHTSA), or parsed from the query. Verdicts are *Fits / Likely fits / Not confirmed / Does not fit*, based on the kind of evidence.
- **Demand:** searches with nothing sellable are logged to `parts_search_events`; sourcing requests and the `/parts-search/demand` report are new. Migration `1791600000000-CreatePartsSearchEvents`.
- **Requirements:** needs `PARTSBAZAR360_SEARCH_API_KEY` (and PartsBazar360 `cea9dbc` or later); without it the page shows the buyer view as before.

## 2026-10-27 — Parts Search portal deployed to production

- Backend `realtrackapp-backend:parts-search-20261027-4fc25e79` and frontend `realtrackapp-frontend:parts-search-20261027-49d1dfe7` (main `49d1dfe7`) are live; rollback tags are kept. `/parts-search` is available to Auto Parts users in buyer-view mode until `PARTSBAZAR360_SEARCH_API_KEY` is configured. Details in `docs/architecture/deployment.md`.

## 2026-10-27 — "Needs Review" listing status badge committed

- The Auto Parts catalog shows a `needs_review` listing status as an amber "Needs Review" badge (`ListingStatusCell`) and status dot (`CatalogInventoryDetailModal`); any status value the frontend does not recognise is shown the same way and never offers a Publish action.
- This was already live in production (frontend image `catalog-condition-icon-20261021-r1`, built from an uncommitted `dist/`). It is now in git so deploying `main` no longer removes it.

## 2026-10-26 — Parts Search portal (PartsBazar360 universal search)

- New portal at `/parts-search` with its own login (`/parts-search/login`) and shell. Anyone who can open Auto Parts (`dashboard.view`) can use it with the same session.
- Search box with typeahead understands OEM/part numbers in any separator format, partial numbers, typos and year/make/model phrases; results show the interpretation, match reason and filters (make, model, year, category, brand, part type, condition, stock, photos; seller and source in the internal view). Part pages show facts, offers, stock, source records and fitment.
- New backend module `parts-search` (`/api/parts-search/{query,suggest,parts/:id,status}`), a cached, rate-limited proxy to PartsBazar360. With `PARTSBAZAR360_SEARCH_API_KEY` it uses PartsBazar360's new internal endpoint (every offer with seller, store, source, SKU, base price and warehouse stock); otherwise the public buyer search. No migration.
- Auth fixes that benefit every workspace: sign-in now returns to the requested URL including its query string, and a 401 on a workspace page redirects to that workspace's login (logic consolidated in `authApi.ts`).
- Auto Parts sidebar gains a "Parts Search" link (module key `parts-search`).

## 2026-10-22 — Resumable Fashion catalogue imports

- Fashion imports checkpoint committed row results before the slower WebP/S3 mirror stage. BullMQ stalled-job recovery and bounded retries resume from saved row outcomes, retry transient database/network/image failures, and perform a final pass over incomplete Fashion image mirrors.
- Rows continue through permanent image-source failures with a clear per-row warning; those drafts remain blocked from publishing until their image requirements are resolved. No schema migration is required.
- Fashion import accepts source photos up to 25 MP and 25 MB, then keeps the existing maximum 2048-pixel WebP output at quality 85. The shared image conversion limit remains unchanged for all other workflows.
- Deployed backend-only image realtrackapp-backend:fashion-import-recovery-20261022-250b94f7 on 2026-10-22 from main commit 250b94f7. API health returned HTTP 200, and the active import resumed from 500 to 750 of 13,209 rows; frontend, PostgreSQL, Redis, and PgBouncer were left running. Backend rollback image: realtrackapp-backend:rollback-fashion-import-recovery-20261022-250b94f7.
- Deployed main commit 3b9247f2 as backend-only image realtrackapp-backend:fashion-import-recovery-20mp-20261022-3b9247f2. Twelve sampled source photos were 4,284 × 4,284 (18.35 MP), above the shared 16.7 MP limit; Fashion imports now accept up to 20 MP while retaining the same 2048-pixel WebP output and quality 85. The backend health endpoint returned HTTP 200, and the active import remained queued as a live worker job; frontend, PostgreSQL, Redis, and PgBouncer stayed running. Rollback image: realtrackapp-backend:rollback-fashion-import-recovery-20mp-20261022-3b9247f2.
- Follow-up inspection found seven unmirrored photos at 5,712 × 4,284 (24.46 MP) and under the 25 MB byte cap. Main commit 1c389779 raises the Fashion-only ceiling to 25 MP without changing WebP dimensions or quality; backend-only image realtrackapp-backend:fashion-import-recovery-25mp-20261022-1c389779 is healthy. After BullMQ reclaimed the job, the import advanced to 1,250 of 13,209 rows; it remains processing. Rollback image: realtrackapp-backend:rollback-fashion-import-recovery-25mp-20261022-1c389779.

## 2026-10-21 — Fashion source catalogue import

- Catalog Import can select Fashion and maps the Artistic Server workbook's category, item specifics, measurements, and provenance into editable drafts. Source photos are copied to application S3 as WebP; incomplete image mirrors and unconfirmed measurement units block publishing.
- The import reuses existing `vertical_attributes` JSONB and adds no database migration. Commit `b95045cd` was deployed on 2026-10-21 as backend/frontend images `realtrackapp-backend:fashion-catalog-import-20261021-b95045cd` and `realtrackapp-frontend:fashion-catalog-import-20261021-b95045cd`, layered over the active production images to preserve live fixes. Only backend and frontend containers were recreated; PostgreSQL, Redis, and PgBouncer stayed running.
- The public homepage, `/fashion/import`, its JavaScript asset, and `/api/health` returned HTTP 200 after deployment. No workbook was imported during rollout. Rollback images and saved Compose arguments are in `/home/ubuntu/realtrackapp-fashion-catalog-import-20261021-b95045cd/`.

## 2026-10-15 — Pipeline sample xlsx download fix

- Fixed the "Download Sample Input" link on Pipeline, which downloaded a file Excel could not open. The production frontend image predated `public/pipeline-gridx-sample.xlsx`, so nginx's SPA fallback returned `index.html` under the `.xlsx` name. The repository file is a valid workbook and is unchanged.
- Deployed frontend image `realtrackapp-frontend:main-ae12191b` (built from `origin/main` at `ae12191b`) by recreating only the `frontend` service. Backend, PostgreSQL, Redis, and PgBouncer were not recreated. The public download on the production host (`ec2-34-196-184-100.compute-1.amazonaws.com`) returned `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` with ZIP signature `50 4b 03 04`, and the app and `/api/health` returned HTTP 200. That image was later replaced by `realtrackapp-frontend:catalog-status-icon-20261015-r2`, which still serves the file.
- Known drift: the Compose project's config still names `realtrackapp-frontend:rollback-catalog-publish-holds-20261014-r2-attempt3`. A plain `docker compose up` with the existing 35-file set reverts the frontend. Keep the frontend override as an extra `-f` until the base Compose config is updated.

## 2026-10-13 — Full screen Fashion camera

- Camera preview now fills the app viewport on phones and desktop, with safe-area
  padding, compact step controls and a large shutter button over the image.
- Review and retake use the full viewport. Saved photos match the visible preview
  framing, while uploads continue in the background.
- The Save & next garment panel remains in normal form flow after closing the camera.

## 2026-10-13 — Keep Fashion Save & Next in the page flow

- Removed sticky positioning from Quick Capture's Save & next garment action.
  The action panel scrolls with the form and does not cover the photo controls.

## 2026-10-13 — Responsive Fashion camera capture and automatic AVP SKUs

- Quick Capture and Add Item now offer a live rear-camera preview, switching,
  retake/accept controls, guided photo slots and device-camera fallback.
- Capture continues during bounded background uploads; local previews and failed
  files remain available for retry. Camera, request and queue deadlines provide
  recovery actions, and camera tracks stop when closing or hiding the view.
- AVP numbers are allocated automatically; label-size changes update the suffix
  without consuming a number or discarding photos. Prefixes remain configurable.
- Size buttons and collapsed session settings simplify mobile intake; measurement
  charts are opt-in. Save retries reuse a capture UUID to prevent duplicate garments.
- PostgreSQL reservations coordinate across organizations in the global SKU
  namespace. No schema migration or permission changes are required.

## 2026-10-09 — Let Add Part vision read private photos and distrust stale part type

- Photo identification reads app-managed S3 objects with the app's storage
  identity and sends bounded image data to the vision provider. The provider
  received 403 responses when it tried to fetch the bucket's private public URL.
- Add Part no longer uses the existing `cType` to select the ECU-only prompt
  before photo identification. That stale field had steered a wiper assembly
  into an ECU prompt and the result had no usable listing title.
- Photo identity now requires the supplied part number to appear in the
  model's visible-text extraction, in addition to a usable high-confidence
  identity and complete label/overall photo coverage. A model echoing the
  seller hint alone cannot authorize a data change.
- Successful photo lookups now sync the corrected title, description, brand,
  MPN, and category to the matching CatalogProduct as well as the listing row;
  catalog title normalization is refreshed with the title.
- External image URLs are unchanged, and oversized-image retry now handles
  inline image data as well.


## 2026-10-09 — Photo-verified Add Part enrichment

- Add Part now saves an unidentified draft without performing an MPN-only
  product lookup. Automatic identification starts after at least two saved
  photos are available.
- Photo-based identification fails closed when image evidence is inconclusive,
  rather than substituting a seller listing selected by MPN.
- Later enrichment preserves photo-derived title, part type, brand, and
  description; a failed AI validation gate cannot write generated identity
  fields. New photos can restart a completed enrichment run.
- The inventory image-save endpoint is the only enrichment trigger for that
  upload flow, avoiding duplicate jobs.

## 2026-10-09 — Fashion capture, Catalog handoff, and activity report

- Added continuous WebP photo-slot capture with batch SKUs, optional warehouse and measurement chart data, and background Fashion image identification.
- Added Intake history and an explicit eligibility-checked action to promote processed items to shared Catalog.
- Added a filtered activity report with uploader/Catalog-adder attribution, item details, publication targets, per-store policies, and CSV export.
- Moved Fashion destination store and shipping/payment/return policy selection to the Catalog publish action.
- Added organization-scoped Fashion warehouse and SKU-counter tables through migration 1791000000000-CreateFashionIntake.
- Deployed to production from main commit `b63261e8` on 2026-10-09; backend health,
  Fashion routes, protected intake API behavior, and migration-created tables were
  verified.

## 2026-10-08 — Part lookup respects the vehicle make; catalog photo edits stick

- Part lookup (`SingleListingFormService.lookupPart`) prefers a usable photo
  identification over an eBay Browse match, because a seller's MPN field can be wrong.
  A Browse listing may only supply the part identity on an exact MPN match whose
  vehicle evidence does not contradict the operator-entered vehicle make;
  aftermarket brands (Bosch, Mopar, Denso…) are not treated as vehicle makes. The
  make is passed separately from the part brand (`vehicleMake`) to Browse, vision and
  text lookups.
- Auto Parts catalog photo editor: photos removed and saved no longer come back from
  stale `catalog_products.imageUrls`; pending removals are saved before an upload, and
  duplicate URLs are dropped.
- In-app links in the Single Listing pipeline and catalog detail modal now include the
  `/auto-parts` prefix.
- `usePartLookup` now declares `vehicleMake` / `partType`, which the hotfix passed
  without a type (the old Vite-only image build did not type-check).
- This change was first deployed to production on 2026-10-07 as
  `catalog-photo-part-lookup-20261007` from an untracked copy; this commit puts it in
  git. See docs/context/CURRENT_STATE.md.

## 2026-10-07 — Fashion identification: Jev-selected model, fallback, fuller autofill

- Fashion photo identification now uses `google/gemini-3.1-flash-lite` with an automatic
  fallback to `google/gemma-4-31b-it`, chosen by Jev (OpenRouter `/alpha/decisions`) from
  a 20-model benchmark on 5 labelled garments. Override with `FASHION_AI_MODEL` /
  `FASHION_AI_FALLBACK_MODEL` (now passed through `docker-compose.yml`).
- Fixed: a non-JSON or truncated model reply was shown as a successful analysis with
  empty fields. It now retries on the fallback model, then reports a failure.
- Fixed: single-garment photo sets could show the "more than one garment" alert.
- Fixed: AI titles longer than eBay's 80 characters are trimmed on a word boundary
  before review instead of being cut at publish.
- Fixed: Fashion item specifics no longer include raw attribute keys, measurements and
  free-text defect notes; only eBay aspect names are sent, values capped at 65 characters.
- Added Fashion "Listing details" fields (country of manufacture, features, season,
  occasion, theme, vintage, garment care), filled by identification, plus department
  normalization (`Men`/`Women`/...) and `Size Type` / condition autofill. Prompt
  `fashion-image-identification-v2`.
- Added `google/gemma-4-31b-it` to the AI cost table (it was logged at gpt-4.1-mini rates).

## 2026-10-07 — Fix frontend build on main

- `npm run build` failed type-checking on `main`. `catalogConfig.ts` sets
  `addLabel` / `searchPlaceholder` for Fashion, but `CatalogConfig` did not declare them
  and `CatalogWorkspace` ignored them; both are now optional fields, and the workspace
  uses them with the previous text as the fallback (Fashion shows "Add Item").
- `InventoryManager.tsx` inferred the `missing` URL-filter default as the literal type
  `false`, so toggling "missing images" did not type-check; it is now `boolean`.
- The frontend `Dockerfile` now runs `npm run build` (`tsc -b && vite build`) instead of
  `npx vite build`, so an image can no longer be built from code that fails type-checking.
  That gap is how the two errors above reached production builds unnoticed.

## 2026-10-07 — Guard eBay publishing against Trading API exhaustion

- Single and bulk native-OAuth publish submissions now check eBay Developer Analytics for the shared application Trading API allowance before persisting a job. They reserve room for other Trading calls and already queued targets; when capacity is insufficient, the request returns the reset time without generating another failed job.
- The Inventory-to-Trading migration now checks its expected preflight and apply usage against the same allowance and reserves 1,000 calls for publishing. A dry-run-first recovery tool identifies unique, still-unpublished products affected by error 518 and supports a confirmed canary/requeue.

## 2026-10-06 — Move recent eBay listings to Trading API

- All new standard fixed-price eBay listings use Trading API. The retired API-mode override cannot route these listings back to Inventory API. App relisting now withdraws published Inventory offers before deleting and replacing them, with recovery if the Trading request fails.
- Added a resumable, two-stage production runner for published Inventory-backed listings from the preceding 30 days. It preserves current price, stock, photos, item specifics, compatibility, and business-policy IDs; updates application pointers to the replacement ItemID; and uses batches of up to five while respecting Seller Hub's default ItemID tracking.
- The disabled multi-vertical variation pilot now fails closed instead of creating new Inventory API item groups until Trading API variation support is ready; production currently has no variant listing mappings.
- Every replacement receives a new eBay ItemID. The runner caps each apply run at 250 items, can resume from its saved plan, and stops on eBay listing-rate limits. Conversion totals and skips are recorded after the live migration.
- Migration apply/resume avoids repeated full-seller active-list scans. It verifies each replacement ItemID, samples one prior ItemID per account/marketplace group, loads a full active-list index only to recover a pending migration with a missing offer, and follows the current published offer ID if a prior rollback recreated that offer. It stops verification after an eBay usage-limit response and stops later migration batches when a rollback remains unresolved.

## 2026-10-06 — Publish private S3 images through eBay Media API

- Fixed the repeated EPS 400 `No valid image can be downloaded` failures for
  listings whose images are in the private application S3 bucket. The backend
  now reads those objects with its own credentials and uploads their bytes to
  EPS. External URLs continue through URL upload; failed listings can be
  retried after deployment without opening the bucket to public access.
- Production backend image `realtrackapp-backend:eps-15305b43` passed health
  checks. A canary and the remaining original job completed 50/50 targets;
  a separate newer job completed the overlapping 71/71 targets. All 121
  successful targets have distinct eBay listing IDs, and the deployed backend
  logged no further image-hosting failures during verification.

## 2026-10-05 — eBay Trading API publishing

- Standard new fixed-price single-item listings use Trading API AddFixedPriceItem by default and retain the seller SKU as the custom label. eBay business policy IDs are used for shipping, payment, and returns. Existing Inventory offer-backed edits and multi-SKU variation listings keep their existing Inventory API flows.

## 2026-10-05 — Fashion image analysis S3 access

- Restored the Fashion vision flow's existing signed-download URL call by adding short-lived S3 GET URL generation to StorageService. This uses the configured bucket, key, and signed URL expiry.

## 2026-11-07 — Fashion bulk publish marketplace selection

- The Fashion Catalog publish dialog now lets operators choose an enabled marketplace for each selected eBay store and loads that marketplace's shipping, payment, and return policies. The worker receives the selected marketplace, and the API rejects unavailable marketplace selections before queueing. Workspace change pending deployment.
- Fashion eBay publishing now verifies the exact configured merchant location on eBay. Validation blocks missing or disabled locations instead of letting the publisher substitute a warehouse from another country. Workspace change pending deployment.

## 2026-11-05 — PrimeMotive US production reconciliation

- Reconciled all 90,535 US listings from the supplied PrimeMotive Seller Hub export against a newly completed eBay inventory report. Committed 71,911 mirror updates, 18,624 missing mirror inserts, and 5,222 existing US inventory publication-link updates. Rollback trials and independent post-commit verification passed with zero mismatches.
- The reconciled source population contains 50,935 active listings, 37,940 out-of-stock listings, and 1,660 ended listings; advertised available quantity totals 62,221. Physical warehouse stock and marketplace push policies were not changed. Unknown mirror-only IDs were retained for review.
- Saved a verified before-image backup and production results. With explicit user approval, reset the API reader password using a server-generated credential, protected environment/rollback files, and a transactional audit event. Authenticated active/out-of-stock/ended listing checks and the dedicated PrimeMotive feed passed with HTTP 200; roles and permissions were preserved. Recurring sync completeness, physical-stock mapping/counts, and consumer credential provisioning/ingestion remain follow-ups; see the [production record](docs/operations/PRIMEMOTIVE_US_RECONCILIATION_2026-11-05.md).

## 2026-11-04 — Business & Industrial eBay OAuth return route

- Successful shared eBay OAuth callbacks now honor the vertical-specific destination saved by the connection flow. B&I-only admins return to `/business-industrial/stores` instead of general eBay settings, which requires `ebay.view`. Deployed backend overlay `realtrackapp-backend:ebay-oauth-return-20261104-r1`; see the [release record](docs/operations/EBAY_OAUTH_RETURN_2026-11-04.md).

## 2026-11-04 — Fashion catalog filter dropdowns

- Moved Fashion's primary catalog facets into horizontal dropdowns above the results: brand, category, condition, catalog status, stock, department, item type, size, color, and material. Dropdowns retain option counts and searchable lists for large facets; less-used criteria remain in Advanced Filters.
- The shared Fashion catalog route uses the same server-side filters and URL/session state. No backend or schema changes were required; this update is local and not deployed.

## 2026-11-03 — MotoArk lifecycle production rollout

- Added signed, organization/store-scoped order-events, processing-status, and quantity APIs. Durable event keys/payload hashes, order versions, and atomic warehouse transactions cover purchases, partial shipments/cancellations, returns with quarantine/inspection/disposal, and independent capped financial refund records.
- Hardened legacy sale receipts against concurrent duplicates and changed-payload event-ID reuse (409). Added standard Compose forwarding for the existing sales key and separate lifecycle key. Internal generic order/stock mutations cannot bypass MotoArk balances.
- Added stable UUID snapshot imports, commit-safe promoted sequence cursors, per-listing revisions, scoped ordered callbacks, and mirror status reconciliation after acknowledged channel quantity pushes.
- Added two additive migrations and API/schema/RBAC/operations documentation. Focused suites passed 42 tests before final cursor checks; new code/migration lint and backend build pass. See `docs/operations/TESTING.md` for local evidence.
- Deployed the reviewed overlay as `realtrackapp-backend:motoark-lifecycle-20261102-candidate`, restoring missing Primemotive routes while preserving production PartsSearch. Both migrations applied after a full pre-migration archive passed `pg_restore` validation. The existing sales signing key was preserved and a separate lifecycle key configured. Local/public health returned 200; protected routes returned 401 without credentials; signed synthetic lifecycle, duplicate/conflict, quantity, snapshot/change-feed, and legacy-receipt checks passed. No order or stock movement was created by the lifecycle check.
- Marketplace stock pushing remains off. The 200-row active Primemotive sample has 0 mapped inventory items, so verified warehouse counts and mappings are still required; unmapped sales stay pending and no opening balances were written. See `docs/operations/MOTOARK_RELEASE_2026-11-02.md` for the backup checksum, image IDs, rollout evidence, and rollback procedure.

## 2026-11-02 — MotoArk lifecycle integration assessment

- Documented the existing sale webhook's receipt-only behavior, unsupported cancellations/returns/refunds, missing inbound-secret Compose forwarding, concurrent duplicate risk, and the missing purchase-to-stock path.
- Added an evidence-backed implementation plan reusing warehouse stock services, with scoped durable order events, return inspection, independent refund handling, quantity ordering, consumer isolation, and acceptance checks. Corrected the API/feature guides' concurrency and initial-load guarantees; proposed routes remain unimplemented.
- Documentation only; no application code, secrets, stock, migration, or deployment changed. Focused existing tests: 21 passed and 1 failed because the published-listing offer-resolution test's Trading API mock lacks `reviseFixedPriceItem`.

## 2026-10-30 — eBay Trading API revisions no longer fail on stale readback

- Legacy listing revisions now trust a successful `ReviseFixedPriceItem` response instead of requiring an exact `GetItem` match within two seconds. This prevents eBay read-after-write lag from marking accepted changes as failed bulk targets; a focused regression test covers the path.
- Local change only; production still runs the 2026-10-27 backend image and requires an approved deployment to receive this behavior.

## 2026-10-22 — Resumable catalog import worker

- Fashion import batches now checkpoint committed rows before the slower image-copy stage. Worker retries resume from the durable row cursor, skip rows with saved outcomes, and repair incomplete Fashion image sets from their preserved source URLs.
- Fashion imports receive bounded BullMQ retries with exponential backoff; legacy single-attempt jobs also retry transient worker/database failures locally. The worker renews long-running locks and recovers stalled jobs. Transient image fetch/storage failures get bounded retries while existing WebP quality, pixel, and byte limits stay unchanged.
- Permanently unavailable or invalid source images remain visible as per-row warnings and continue to block publishing; the catalog import can still finish its row work. No database migration was needed.
- Local change only; the updated worker has not been deployed to production.

## 2026-10-21 — Auto Parts condition-filter crash fixed and deployed

- Added the `needs_review` status icon and a fail-closed fallback for unknown listing statuses, and labeled review-held rows **Needs Review** in the inventory detail modal. This prevents the catalog from crashing when condition **New** returns a review-held row.
- Deployed frontend image `realtrackapp-frontend:catalog-condition-icon-20261021-r1` as an overlay on the active production frontend. The public homepage, `/auto-parts/catalog`, JavaScript, CSS, and `/api/health` returned HTTP 200; the served bundle contains `needs_review`. Only the frontend container was recreated; backend, PostgreSQL, Redis, and PgBouncer container IDs stayed unchanged. No listing data changed. Rollback image: `realtrackapp-frontend:rollback-catalog-condition-icon-20261021-r1`.

## 2026-10-20 — Fashion catalogue export import support

- Added a Fashion export adapter for item specifics, measurements, marketplace provenance, and source image URLs. Recognized values map to the Fashion editor; remaining specifics stay editable and can be included in eBay aspects.
- Source export photos are converted to WebP and copied into the application S3 bucket. Rows with incomplete mirrors are blocked from publishing, and re-imports reuse successful objects and retry failures.
- Source measurements keep their original notes and require an explicit cm/in confirmation before publishing; confirmed units are included in generated listing text.
- The existing JSONB Fashion schema is reused; no SQL migration was needed. The import implementation was later deployed as backend commit `b95045cd2ca5731af1db1b40a090625731dac04b`. A production import began on 2026-10-22; the latest app check showed 250/13,209 rows processed and image-copy warnings. No listings were published. The resumability improvement is still local pending deployment.

## 2026-10-20 — Catalog bulk publish workspace scoping

- The Auto Parts publish dialog now lists only active eBay primary stores in the selected workspace, and durable bulk-publish requests include that workspace ID. This prevents a store from one workspace being rejected against the user's default workspace.
- Follow-up fix deployed as frontend image `realtrackapp-frontend:publish-workspace-20261020-r3`: target polling now includes the same `organizationId` as job creation. Without it, the API looked up the job in the user's default workspace and returned `Job not found`. The homepage and `/api/health` returned HTTP 200; only the frontend was recreated, and no listings were retried or published. Rollback image: `realtrackapp-frontend:rollback-publish-workspace-20261020-r2`.
- Deployed frontend image `realtrackapp-frontend:publish-workspace-20261020-r2`, including the existing `Needs Review` shield icon and fail-closed status fallback. Only the frontend container was recreated; backend, PostgreSQL, and Redis container IDs stayed unchanged. The homepage and `/api/health` returned HTTP 200. Rollback image: `realtrackapp-frontend:rollback-publish-workspace-20261020-r1`. No listings were retried or published during verification.

## 2026-10-15 — Catalog status icon runtime fix

- Added the `needs_review` status to the Auto Parts catalog's icon map and a fail-closed fallback for unrecognized API statuses. Unknown or review-held rows remain non-publishable and no longer crash the catalog while reading `icon`.
- The production frontend had been rebuilt from `ae12191b`, which predated the `needs_review` UI added for the catalog review-hold backend behavior. The first overlay copied asset directories without read/execute permissions, so nginx returned 403 for JavaScript and CSS. Rebuilt and deployed `realtrackapp-frontend:catalog-status-icon-20261015-r2` with readable static assets; only the frontend container was recreated, preserving existing Compose overrides.
- The homepage, catalog route, JavaScript, CSS, and `/api/health` returned HTTP 200. Chrome rendered the homepage and the frontend logs had no new asset permission errors. Backend, PostgreSQL, Redis, and PgBouncer container IDs were unchanged; no listing data changed. The base frontend image `realtrackapp-frontend:main-ae12191b` remains available for rollback.

## 2026-10-15 — Infiniti EX35 listing review data repair

- Corrected vehicle context and synchronized titles on all 65 visible listings from pipeline `1d2f793b-6dea-4117-8f5c-9e9cc7e7c9c1`; saved exact-MPN application evidence for 55 rows as 223 MVL-checked exact-part candidates, ten of which now support the two ready fenders, and removed the stale missing-price error from the visible tailgate.
- After the owner confirmed separate dismantled parts and shared donor-assembly galleries as the standard photo workflow, marked 51 records Ready to Publish. Only the two fender panels needed nine side-matched photos; each has five verified model years. Removed generic shared-gallery holds, clarified that only the named dismantled part is included, and retained 14 holds for specific MPN/side/condition conflicts or unverified exact applications. Nothing was published; the deleted zero-price seat-frame row was untouched. See [repair and validation record](docs/operations/INFINITI_EX35_REVIEW_2026-10-15.md).
## 2026-10-14 — Primemotive integration feedback

- Removed the item-specific Mercedes-only filter from the Primemotive feed; it now returns every active published listing from the authenticated organization's Primemotive store with a non-empty eBay item ID.
- Added a durable, transactional change feed for added, edited, ended, and deleted listings plus retrying HMAC-signed outbound webhook delivery when a callback URL and secret are configured.
- Added 10 synthetic Primemotive test listings via an idempotent seed command and an opt-in minute simulator that changes one synthetic row at a time without calling eBay.
- CSV exports now return 10,000 rows per requested `page`, so later pages can be exported independently.
- Deployed backend image `realtrackapp-backend:primemotive-feedback-20261015-r5` with migration `1791400000000-PrimemotiveListingChangeFeed`, after verifying a pre-migration database backup. Local and public health, overlay checksums, migration state, and protected-route checks passed; rollback image: `realtrackapp-backend:rollback-primemotive-feedback-20261015-r5`.
- Seeded 10 marked synthetic Primemotive listings and enabled the minute simulator for the Primemotive organization. The simulator changes one synthetic row's price or quantity and does not call eBay. Outbound listing webhooks remain idle until the callback URL and secret are configured.

## 2026-10-14 — Catalog review holds and eBay publish diagnostics

- Catalog rows with a manual-review flag or a `needs_review`/protected lifecycle status now display as **Needs Review**, are excluded from **Ready to Publish**, and are blocked by both single and bulk catalog publishing. The durable eBay publish validator rechecks the catalog product and organization before creating a listing, so stale UI state cannot bypass the hold.
- Trading API error 240 handling surfaces eBay's `ErrorParameters.Value` policy reason when present. The production failures inspected for this incident contain only eBay's generic rejection, which requires seller/account or listing-policy resolution before those items can be retried.
- Deployed backend image `realtrackapp-backend:catalog-publish-holds-20261014-r2` and frontend image `realtrackapp-frontend:catalog-publish-holds-20261014-r1`, preserving Compose overrides and runtime environment. Backend/frontend builds, local and public health checks, deployed module checksums, public frontend checksum, and protected-route checks passed. Rollback image: `realtrackapp-backend:rollback-catalog-publish-holds-20261014-r2-attempt3`. No marketplace listing retry was run.

## 2026-10-13 — Add Part failure recovery

- Photo lookup retains the entered part number when complete OCR tokens confirm it, even if the model selects another identifier printed on the same assembly. Conflicting selected identifiers are removed from the generated primary name; unmatched photo evidence still requires review. ECU identification now recognizes the explicitly supplied ECU prompt and requests high image detail.
- AI requests without an explicit output limit now request at most 4,096 completion tokens instead of reserving a provider default of 65,536. Actual billing failures retain their original error and stop automatic retries with a system failure classification.
- Deployed the scoped backend image `realtrackapp-backend:add-part-recovery-20261013-r1`, preserving active Compose overrides and runtime environment. Backend build, six focused regression tests, isolated runtime checks, and local/public health checks passed. See `docs/operations/ADD_PART_RECOVERY_2026-10-13.md` for the production audit and recovery results.
- Audited 25 failed records from the previous seven days: final state is 13 completed, 12 requiring identity/fitment review, zero failed and zero pending recovery jobs. Restored the photo-verified leading zero in `BU1-16326`; withdrew unsupported imported vehicle claims for three affected pipeline records with complete before-images. Three records still need original number evidence; no eBay publication was performed.

## 2026-10-13 — Inventory photo verification status

- Inventory no longer reports “Needs photo” for a completed photo check that could not verify the entered part number. These listings now show “Needs review”; “Needs photo” is reserved for explicit missing-photo or photo-coverage failures. The photo identity gate remains fail-closed.

## 2026-10-13 — Primemotive feed scope and production runtime repair

- Added opt-in `includeCatalogData=true` to published-listing feeds and listing detail. It exposes the linked RealTrackApp catalog record's stored identifiers, descriptive fields, attributes, source category, and only explicitly MVL-validated fitment rows while preserving source provenance; it excludes linked catalog rows owned by another organization and does not fabricate canonical Partslink24 keys or relations. Deployed as `realtrackapp-backend:primemotive-catalog-data-r3-20261013`; backend build passed, health returned HTTP 200, protected feed returned HTTP 401 without a token, and the container is healthy.
- The `/api/published-listings/primemotive` feed now reads RealTrackApp's database mirror only and always limits rows to the authenticated organization's Primemotive store, explicit Mercedes-Benz item specifics, a non-empty eBay item ID, and database `listingStatus=active`. Caller status/store filters cannot broaden it. `updatedAfter` and the `updateAfter` compatibility alias both filter the database `updatedAt` watermark.
- Fixed production Compose configuration so the Primemotive image and API prefix are actually used. Granted `published_listings.export` to the existing API reader role with additive migration `1791300000000-PrimemotiveExportPermissionGrant`.
- Sync health now uses the latest completed scheduled/full sync log instead of an old account watermark alone; `PUBLISHED_LISTINGS_SYNC_STALE_AFTER_HOURS` supports weekly database refresh cadence. Production Primemotive connection is active and its latest completed scheduled refresh was 2026-10-11 with 25,000 processed and 0 failed.
- Compared the 2026-10-07 Seller Hub report by eBay item ID: 64,257 of 87,955 US-site IDs have an active RealTrackApp database row; 238 also match the active Primemotive/Mercedes feed scope.

## 2026-10-12 — Fashion mobile photo capture controls

- Kept the camera and upload choices visible in quick capture when the SKU is blank, explained why a SKU is required, and added one-tap SKU generation from the photo panel when a batch is selected.

## 2026-10-12 — Primemotive external listing integration

- Added a paginated Primemotive-only JSON feed with incremental `updatedAfter` polling. The dedicated feed now requires an explicit Mercedes-Benz Make/Brand item-specific value and ignores caller store filters; it does not infer make from listing titles.
- Added a timestamped HMAC- and permission-protected sale-event receiver plus a paginated sale-event log. Events are idempotent and do not mutate listing or inventory quantities. The RBAC migration grants the two integration permissions to the existing published-listings reader role when present.

## 2026-10-11 — Health probe throttling and DynaTrade CSV batch 37

- Fixed the catalog listing editor's Type item-specific field mapping. It now persists edits to `CatalogProduct.partType` instead of silently dropping them under the preview-only `type` key.

- Follow-up health fix: heap reached 657.85 MB, exceeding the deployed 512 MB threshold while the backend remained responsive and below its 1.8 GB container limit. The backend-only derived image `realtrackapp-backend:health-heap-1024-20261011` raises the health threshold to 1 GB. Node syntax validation passed; direct/public health, runtime, and frontend checks returned HTTP 200 after rollout, and all five containers were healthy.
- Prepared a 209-SKU new-record import CSV with 42,717 validated fitment rows. The file excludes 37 existing catalog matches and passed importer-header, count, pricing, quantity, image, description, condition, shipping-profile, and MVL-tag checks. Production import remains pending a signed-in account with `catalog.import`; no eBay publish occurred.
- Exempted the public `/api/health` liveness/readiness probe from the global rate limiter. Docker's 10-second probes no longer compete with client traffic for the shared rate limit; auth and permission checks for other routes are unchanged.
- Raised the backend heap readiness threshold from 300 MB to 512 MB after production's 335 MB heap caused false unhealthy/503 responses while the container used only about 462 MB RSS of its 1.8 GB limit. Deployed `realtrackapp-backend:health-heap-512-20261011`; direct and frontend-proxied health checks and the frontend root return 200. All five production containers are running; backend, PostgreSQL, Redis, and PgBouncer report healthy.
- Staged FEBI-26383 as CSV batch 37 with its verified official image, product description, 46 U.S. fitments, source quantity, New condition, agreed $38 pricing, and Superior $38.99 shipping. The v104 master and separate fitment CSV passed the independent audit; no production listing write or eBay publish occurred.
- Added the 600-row v7 live reconciliation manifest with current 471/129 statuses, explicit New condition, verified pricing/quantity/image/description/policy fields, and fitment audit notes. It marks existing records to prevent duplicate imports and does not request eBay publication.
- Production DNS audit found `mhn.realtrackapp.com` and `enxi.realtrackapp.com` resolve to `208.91.197.132` instead of the EC2 host. The app remains reachable at `app.omnicoreholding.com`; no DNS records were changed.
- Rechecked the live frontend bundle at `app.omnicoreholding.com`: it serves the draft-first Add Part UI and does not include the screenshot's stuck `Identifying part…` state. Authenticated save behavior remains unverified without a signed-in session.
- Created the source-preserving v105 DynaTrade master after auditing HENGST-E5KFR2D12. The four Aston Martin fitments are unsupported, and the saved Mercedes candidates lack exact part-to-vehicle evidence, so the row now accepts zero fitments and stays held. All 6,046 source rows and 6,032 distinct SKUs remain in the master; every other field matches v104. The next Bosch evidence slice also found 0 of 15 fully ready. No production records were changed.

## 2026-10-11 — DynaTrade CSV batch 36 audited

- Staged FEBI-34608 from source row 620 with stock 1,224, New condition, $38.00 sale price, and Superior $38.99 shipping. The official 1 L ATF listing and matching BMW OE reference were checked, and its current official 1500-by-1500 bottle image passed live-byte/hash validation. Retained 822 of 1,186 saved ePID/MVL fitments for officially supported makes and excluded 364 Kia rows; the raw API response was not retained, so endpoint completeness is not claimed. The independent audit passed; no production write or eBay publish occurred.

# Changelog

## 2026-10-10 — DynaTrade CSV batch 35 audited

- Staged HENGST-E1722L from source row 4381 with workbook stock 10, New condition, $49.99 sale price, and Superior $38.99 shipping. Hengst's official catalog confirms the air-filter insert and Porsche OE reference; the actual-product 1200-by-1200 eBay image passed visual review and live hash checks. The 94 saved eBay ePID compatibility rows matched active `US_MVL_2026_05` and passed the independent audit. Seller page totals differ, so only the 94 saved API/MVL rows are included. No production write or eBay publish occurred.

## 2026-10-10 — DynaTrade CSV batch 34 audited

- Staged HENGST-H14W30 from source row 5471 with stock 61, New condition, $38.00 sale price, and Superior $38.99 shipping. Its actual-product photo was visually reviewed, the exact official Hengst OE reference was confirmed, and all 760 eBay fitment rows matched active `US_MVL_2026_05`. The 6,046-row v101 master and separate fitment CSV passed the independent workbook, image, identity, pricing, and policy audit. No production write or eBay publish occurred.

## 2026-10-10 — Catalog publication destinations

- Catalog results now identify the eBay marketplace and store for each publication on desktop and mobile, with a direct listing link. Published rows without destination data are labeled clearly.

## 2026-10-10 — Duplicate inventory photo strip removed

- Removed the redundant “Part pictures” strip from Inventory Details while retaining the larger primary photo and the existing Product Images gallery/editor. Deployed frontend-only as `realtrackapp-frontend:inventory-photo-dedupe-20261010`; root and `/api/health` returned HTTP 200, and the served bundle no longer contains the duplicate strip. No listing or database data changed.

## 2026-10-10 — DynaTrade production quantity and condition reconciliation

- Reconciled 921 existing RealTrack listings against exact workbook brand/MPN matches: every match now shows New and all 919 unambiguous quantities match the source. Updated 925 catalog products, changed 829 listing records and 223 catalog products, and recorded listing revisions. The two existing FEBI 101942 quantities remain unchanged because two source rows have conflicting quantities without a row-to-listing mapping. No eBay offer updates were sent; 29 records with internal `published` status had internal quantity changes.

## 2026-10-10 — DynaTrade batch 33 applied to RealTrack

- Created FEBI-33602 as a ready listing and updated existing FEBI-43556 in place. Both use workbook quantities, New condition, agreed USD pricing and Superior shipping, official FEBI photos, and fitments validated against the active U.S. MVL. Production health checks passed; neither listing was published to eBay. The applied CSV and manifest are recorded in `docs/operations/DYNATRADE_CSV_ENRICHMENT.md`.

## 2026-10-10 — eBay publish quantity capped

- eBay publish requests now cap each listing's available quantity at 10 across the standard, queued, legacy adapter, and variation-family publish paths. The saved channel quantity reflects the capped amount.

## 2026-10-10 — Inventory part photos visible in details (initial release)

- The inventory details modal now shows a larger, full-fit primary photo and a thumbnail strip for additional part pictures near the title. Image frames now size their contained image correctly so `cover` and `contain` layouts work as intended. Deployed frontend-only as `realtrackapp-frontend:inventory-photo-fix-20261010`; the frontend and `/api/health` returned HTTP 200, and backend health remained healthy.

## 2026-10-10 — DynaTrade CSV batch 33 staged (pre-application checkpoint)

- Batch 33 staged FEBI-33602 and FEBI-43556 with 35 detailed eBay/MVL compatibility rows, visually reviewed live official product images, descriptions, source quantities, AED-to-USD prices, `Condition=New`, and the requested Superior $38.99 shipping policy. The independent workbook and image/pricing/policy audit passed before application. The staged master was v99 with 244 verified products and 49,919 fitment rows. This staging checkpoint made no production write; the later application is recorded in the separate entry above, and the current master is v100.
- The reviewed-batch preparer and audit require MPN token boundaries in eBay titles and allow a selected replacement image to reference the prior source gallery. This prevents a longer number such as `ADU172211` from being accepted as MPN `172211`; that FEBI row remains held for identity review.

## 2026-10-10 — Shared New-condition listing images

- New-condition listing galleries use the shared WebP images in F1, F2, F3 order. The source images are converted once, uploaded to content-addressed shared S3 keys, and reused. The `ebay:backfill-new-condition-images` script updates application catalog, listing, and published-listing image fields with a dry-run-first workflow and a JSON backup; it does not revise live eBay listings.

## 2026-10-10 — Add Part draft-first fix deployed

- Production now runs `realtrackapp-backend:add-part-save-timeout-20261010` and `realtrackapp-frontend:add-part-save-timeout-20261010`. Add Part saves and returns its draft before optional Image Drive lookup; background photo attachment re-reads the listing so a later operator photo is preserved, and automatic identification starts only after enough photos are saved.
- The Add Part request now has a 45-second client timeout with a warning to check Inventory before retrying. The homepage and `/api/health` returned HTTP 200 after deployment, database and memory checks were up, and all five containers were running. The production browser reached the login screen, so a signed-in save was not exercised. No catalog/listing rows were imported or changed.

## 2026-10-10 — DynaTrade CSV preparation and review

- Batch 28 adds BOSCH-3397005046 with a visually reviewed 900-by-900 actual-product photo and 12 exact active `US_MVL_2026_05` configurations for 1998–1999 Mercedes-Benz S320, S420, S500, and S600 applications listed by Bosch's U.S. catalog. Year-2000 applications remain excluded pending build-date validation. The v94 master has 237 verified CSV products, 196 held rows, two research holds, 4,874 pending rows, and 49,637 detailed fitments. The independent audit passed source preservation, image hash, exact fitments, AED/USD price rules, and Superior policies; no production write occurred.
- The reviewed-batch CSV preparer now accepts explicit per-product catalog-check wording, recognizes only numeric-leading Mercedes `A` and Chrysler `K` OE prefixes, and allows an image replacement to cite any URL in the source row's prior gallery. This records the evidence and replacement history without overstating Bosch's OE cross-reference.
- Batch 28 prices the AED 136.425 cost at $37.15 converted cost and $74.30 sale price under the >$25 rule, with the $38.99 Superior shipping policy. Bosch's catalog does not publish a direct OE cross-reference to the supplier's 2208201845 value; the row records that limitation.
- Batch 25 adds FEBI 181242 and HENGST E1776L with 56 detailed fitments. Official FEBI and Hengst sources confirm product identity, references, and technical data; both visually reviewed actual-product photos passed fresh live hash checks. Fitments match the active production MVL; 20 of 38 raw FEBI eBay compatibility records are excluded because they do not reconcile to complete active U.S. vehicle rows. The independent audit passed all 6,046 source rows, fitments, AED/USD pricing, and Superior policies. The v91 master has 234 verified products, 196 held rows, and 4,879 pending rows; no production write occurred.
- Batch 24 adds FEBI 172879 and 179289 valve-cover gaskets plus FEBI 178884 additional water pump, with 3,677 exact fitments. Fresh official PartsFinder pages confirm article types and OE references; all three visually reviewed 1500-by-1500 product photos passed fresh live hash checks. The independent audit passed all 6,046 source rows, fitments, pricing, and Superior policies. The v90 master has 232 verified products, 196 held rows, and 4,881 pending rows; no production write occurred.
- Batch 23 adds FEBI 104873, 174408, 16343, 173581, and 46653 with 918 exact fitments across Jaguar, Land Rover, BMW, Audi, and Peugeot. Fresh official PartsFinder pages verify each article and OE reference; all five visually reviewed 1500-by-1500 product photos passed current live hash checks. The independent audit passed all 6,046 source rows, exact fitments, pricing, and Superior policies. The v89 master has 229 verified products, 199 held rows, and 4,881 pending rows; no production write occurred.
- Batch 22 adds FEBI 174477, 34854, 172394, 192796, and 108638 with 252 exact Porsche, Land Rover, and Jaguar fitments. Live official PartsFinder pages confirm exact article types and OE references; the five visually reviewed 1500-by-1500 product photos passed fresh image-hash checks. The independent audit passed all 6,046 source rows, fitments, pricing, and Superior policies. The v88 master has 224 verified products, 204 held rows, and 4,881 pending rows; no production write occurred.
- Batch 21 adds FEBI 34293, 177109, 47368, 108577, and 107274 with 185 exact fitments across Land Rover, Volvo, Porsche, and Jaguar. Live PartsFinder pages confirm exact articles and OE references; the five visually reviewed 1500-by-1500 official photos passed fresh image-hash checks after correcting their links to the full-size gallery. The independent audit passed all 6,046 source rows, fitments, prices, and Superior policies. The v87 master has 219 verified products, 209 held rows, and 4,881 pending rows; no production write occurred.
- Batch 20 adds five FEBI parts (34384, 39737, 24493, 31822, 185706) with 123 exact Land Rover, Dodge, and Mercedes-Benz fitments. Live PartsFinder pages confirm the exact FEBI articles and OE references; all five refreshed 1500-by-1500 official photos show the actual parts and passed visual/hash review. The independent audit passed the 6,046-row source, fitments, pricing, and Superior policies. The v86 master has 214 verified products, 214 held rows, and 4,881 pending rows; no production write occurred.
- Batch 19 adds five FEBI products (108213, 108214, 170680, 24771, 29800) with 117 Porsche, Mercedes-Benz, and Kia fitments. Official PartsFinder pages confirmed exact article identities and OE references. All five current 1500-by-1500 official images show the actual parts and passed visual review plus a fresh live hash audit. The independent audit passed the 6,046-row source, detailed fitments, AED/USD pricing, and Superior policies. The v85 master has 209 verified products, 219 held rows, and 4,881 pending rows; no production write occurred.
- Batch 18 adds FEBI 10266 with 21 Mercedes-Benz fitments matched to active `US_MVL_2026_05`. The official PartsFinder article confirms thermostat-with-sealing-ring identity and OE 616 200 04 15. The current 1500-by-1500 gallery photo was re-fetched and visually reviewed after its bytes changed; the independent live hash audit passed. Exact AED cost converts to $6.47, pricing at $38.00 with the agreed Superior policies. The v84 master has 204 verified CSV products, 224 held rows, and 4,881 pending rows; no production write occurred.
- Batch 17 adds BOSCH 0280218002 with 70 detailed fitments: 60 saved eBay/MVL Volkswagen rows and ten Seat Toledo rows supported by Bosch's official U.S. applications and exact active-MVL records. Its official 1400-by-1400 product gallery image was visually reviewed and re-fetched with an unchanged JPEG signature/hash. The independent audit passed workbook preservation, exact identity, fitments, AED/USD price rules, and Superior policies. The v83 master has 203 verified products, 225 held rows, and 4,881 pending rows; no production write occurred.
- The reviewed-batch preparer and audit now support separately sourced official-application/MVL fitment rows with a hashed MVL snapshot, and require both image dimensions to meet the 500-pixel minimum. The image audit validates generic MIME responses against actual JPEG bytes.
- Batch 16 adds BOSCH 0280218175 with a visually verified live 1500-by-1500 photo showing the MPN on the sensor and 90 detailed Audi and Volkswagen fitments. Bosch's U.S. product page confirms OE 03H906461 and its official application lookup agrees with every included make/model/year row. The independent audit passed all 6,046 source rows, pricing/policies, ePID identity, active-MVL details, and current image hash. The v82 master has 202 newly verified CSV products, 226 held rows, and 4,881 pending rows; no production write occurred.
- Batch 15 adds BOSCH 0281002956 with a visually checked live 1000-by-946 product photo and 69 detailed Audi and Volkswagen fitments. Bosch's official U.S. application lookup agrees with every included make/model/year row; the independent audit passed all 6,046 source rows, pricing/policies, ePID identity, active-MVL details, and current image hash. The v81 master has 201 newly verified CSV products, 227 held rows, and 4,881 pending rows; no production write occurred.
- Batch 14 adds BOSCH 0392020073 with a visually checked live 1500-by-1500 product photo and 341 detailed Audi, Porsche, and Volkswagen fitments. Bosch's official application lookup agrees with every included make/model/year row; the independent audit passed all 6,046 source rows, pricing/policies, ePID identity, active-MVL details, and current image hash. The v80 master has 200 newly verified CSV products, 228 held rows, and 4,881 pending rows; no production write occurred.
- Batch 13 adds HENGST E1000L with 156 exact Volvo fitments. The 1500-by-1500 exact-MPN retailer image was visually reviewed and re-fetched with an unchanged hash; official HENGST catalog evidence confirms article type, EAN, dimensions and OE references. The independent audit passed all 6,046 source rows, pricing/policies, ePID identity and active-MVL details. The v79 master has 199 newly verified CSV products, 229 held rows and 4,881 pending rows; no production write occurred. E1722L remains held for insufficient verified photo resolution.
- Batch 13's photo replacement is evidence-bound to the previously selected URL, and its fitment provenance records the exact Sell Metadata API detail source. The Browse API call returned HTTP 429; cached detailed fitments were reused.
- Batch 12 adds 37 FEBI products and 6,807 detailed compatibility rows. All 37 live official 1500-by-1500 product photos were visually reviewed and re-fetched with unchanged SHA-256 hashes. The independent audit passed workbook preservation, official identity/OE checks, saved eBay identity, exact MVL fitments, Superior pricing/policies, and prior-batch exclusion. The v78 master retains all 6,046 rows with 198 new verified CSV products, 230 held rows, and 4,881 pending rows; no production writes occurred.
- Fixed the incremental CSV preparer to rebuild make/model/year compatibility summaries from selected detailed fitments, preserving year gaps instead of merging ranges across missing years. The batch 12 audit caught and confirmed the fix.
- The eBay Browse request returned HTTP 429, so batch 12 reused saved Sell Metadata API compatibility evidence without repeating the rate-limited call. Production import remains on demand; email was canceled.
- Batch 12 image checks now compare the live official-image hash with the saved visual approval; changed images stay held until they are downloaded and reviewed again. A read-only audit of production batch-one records identified two selected-source fitment mismatches, documented in the current-state and enrichment strategy files.
- Added a local, repeatable CSV preparation/export workflow with reviewed image evidence, official OE reference checks, MVL fitment reconciliation, Superior pricing and policies, and explicit hold reasons.
- Prepared 138 new verified CSV products: 105 FEBI and 33 Hengst, with 30,542 detailed compatibility rows. The full 6,046-row v72 master retains pending and held records and preserves the original supplier columns.
- Added bounded parallel official FEBI/Hengst research, persistent checkpoints, photo approvals tied to content hashes, and independent source/price/image/fitment audits. FEBI 27086 now uses its visually reviewed official full-size photo, exact BMW OE reference, and 90 preserved U.S. MVL compatibility rows. Restored one original supplier description changed by the older master and retained the previous wording separately; AED input precision is preserved.
- Production import remains on demand. This workflow performs no production writes, publishing or email notifications. See `docs/operations/DYNATRADE_CSV_ENRICHMENT.md`.
- Recorded the end-to-end evidence, CSV, on-demand import, and production verification plan in `docs/operations/DYNATRADE_COMPLETION_STRATEGY.md`.
- Batch 6 adds ten FEBI products and 7,750 exact fitment rows after live official-image fetch and visual review. Fixed `Volkswagen (VW)` make normalization and made new descriptions product-specific from the official catalog; unverified technical attributes remain blank.
- Added an incremental next-batch preparer and extended CSV export/audit coverage through batch 6.
- Added reviewed cross-brand CSV preparation and auditing. Batch 7 adds BOSCH 0261210364 with 71 Porsche fitment rows; batch 8 adds two BOSCH sensors with 545 fitment rows. The 66 unconfirmed Audi rows for 0261210147 stay excluded while the 148 supported Volkswagen rows remain active.
- The v74 master retains 6,046 source rows and records 141 newly verified CSV products, 287 held rows, and 4,881 pending rows. Batches 7 and 8 passed current image URL/content-hash, official reference, pricing/policy, and exact fitment audits; no production writes occurred.
- Extended the reviewed-batch pipeline to validate brand-specific official source hosts, re-reviewed image-source evidence, punctuation-normalized OE references, and explicitly reconciled excluded makes. Batch 9 adds FEBI 47894 with 154 BMW fitment rows; four unsupported Lexus rows remain excluded.
- The v75 master retains all 6,046 source rows and records 142 newly verified CSV products, 286 held rows, and 4,881 pending rows. Batch 9 passed its live image, source workbook, price/policy, official reference, and detailed fitment audit; no production writes occurred.
- Batch 10 adds FEBI 11816 and FEBI 22251 with live-checked, visually reviewed official images, exact manufacturer reference checks, factual descriptions, Superior pricing/policies, and 1,010 detailed fitment rows. The 53 Lincoln and Mercury eBay fitments for FEBI 22251 remain excluded because official evidence did not support them.
- The v76 master retains all 6,046 source rows and records 144 newly verified CSV products (108 FEBI, 33 Hengst, 3 Bosch), 284 held rows, and 4,881 pending rows. Batch 10 passed the independent source, image, pricing/policy, identity, and fitment audit. Production remains unchanged; no listing import or email was made.
- Batch 11 adds 17 HENGST products and 4,210 detailed compatibility rows. Exact MPN/OE identity, eBay catalog identity, visually reviewed current product image hashes, pricing/policies, source workbook preservation, and MVL fitments passed the independent audit. Three H326WK Volkswagen rows remain excluded pending official application support; production was not written.
- The v77 source-preserving master retains all 6,046 rows, with 161 new verified CSV products, 267 held rows, and 4,881 pending rows. Fixed the reviewed-batch audit's vehicle-summary reconstruction to preserve year gaps and compact only consecutive fitment years. No production import occurred.

## 2026-10-10 — Accurate catalog publish-readiness checks

- Catalog fitment review now distinguishes year/make/model rows with different trims, engines, or platforms. Case/spacing-only copies of the same MVL record do not block readiness; conflicting records for one vehicle configuration still require review.
- U.S. marketplace readiness accepts one verified item image, matching eBay's documented minimum picture requirement for item listings.

## 2026-10-09 — Fashion intake handoff and activity reporting

- Fashion photo intake normalizes all uploaded JPEG, PNG, and WebP photos to WebP and queues garment identification in the background so capture can continue while items are processed.
- Processed, non-quarantined intake items now wait for an explicit **Add to Catalog** action. Catalog records who added each item and when; pending captures stay out of the Catalog list.
- Store and shipping/payment/return policy selection now happens when catalog items are selected for publishing. Each selected store can use its own policies or store defaults.
- Added a filterable Fashion activity report and CSV export with item details, uploader/catalog-adder, processing and review status, and per-store publication outcomes/policies.

## 2026-10-09 — Photo-verified Add Part enrichment

### Fixed
- **Wrong Add Part identity:** `/listings/new` saves an unidentified draft instead of assigning a title from an MPN-only seller match. Identification now requires at least two saved photos; inconclusive photo evidence fails closed and requires manual review rather than falling back to a potentially unrelated seller listing.
- **Photo identity overwritten during enrichment:** a failed validation gate cannot write generated listing fields, and a successful visual lookup keeps its title, part type, brand, and description through later enrichment. Newly added photos can restart a completed enrichment run.
- **Duplicate image enrichment requests:** the inventory image-save endpoint is the single trigger, avoiding duplicate jobs when photos are uploaded from the detail modal.
- A photo-less Add Part draft no longer waits for optional Image Drive search. Drive photos attach in the background after re-reading the saved listing so a later user upload is not overwritten; photo-based identification starts only when enough saved images are present. The draft-save request now aborts after 45 seconds and advises checking Inventory before retrying to avoid a duplicate.

## 2026-10-08 — Keep Add Part responsive during eBay rate limits

- Interactive part lookups now fail fast on eBay Browse 429 responses rather
  than waiting through long retry delays before falling back to AI lookup.
- The browser aborts an interactive part lookup after 45 seconds, shows a
  retry notice, and continues saving the draft with a fallback title.
- Add Part saves no longer wait for duplicate Browse/AI/MVL auto-enrichment;
  placeholder drafts continued that best-effort enrichment in the background.
  A successful pre-save lookup was not repeated during draft creation.
- Superseded 2026-10-09: Add Part no longer identifies photo-less placeholder
  drafts from MPN alone; see **Photo-verified Add Part enrichment** above.

## 2026-10-08 — Search every applicable Prowler catalog year (optimization v28)

- Prowler searches now explicitly target the year-specific Mopar factory
  catalog PDFs for 1997, 1999, 2000, and 2001, plus an exact fitment source for
  the 2002 endpoint. A later-model product page alone cannot truncate earlier
  exact-part catalog evidence.
- If the first two searches omit years, the one alternate search targets the
  factory catalog archive and exact component row instead of repeating a broad
  vehicle-generation lookup.

## 2026-10-08 — Combine exact-MPN year-specific OEM catalogs (optimization v27)

- A source-verified interval can now be assembled from exact-MPN year-specific
  factory catalog pages when each cited page places the MPN beside the listed
  component. Every actual model year between the title endpoints still needs
  exact-part evidence; unsupported years are not filled in.
- The Prowler lookup recognizes Mopar's legacy omitted leading zero only for
  `0LP...` Prowler identifiers and its actual 1997, 1999–2002 model-year set.
  It can combine Plymouth-era factory diagrams with Chrysler-era exact-part
  ranges without inventing a 1998 Prowler.
- Only cited source years are retained as review-only rows. They remain outside
  `fitment_data`, publish compatibility, and automatic publishing.

## 2026-10-08 — Require part-specific ranges in cited catalog text (optimization v26)

- The model's JSON claim and quoted evidence are no longer accepted as source
  text. A year interval must be extracted from the actual cited catalog page.
- Range context must identify the exact MPN or requested part name, preventing a
  generic vehicle-generation heading from widening a part-specific interval.
- Prowler lookups now target year-specific Mopar diagrams and exact-MPN listings;
  all catalog fitment stays review-only and publishing remains disabled.

## 2026-10-08 — Use diversified exact-MPN searches for missed fitment (optimization v25)

- Each first-pass lookup now uses two distinct exact-part searches: the quoted
  MPN alone, then the same MPN with the requested vehicle, part name, and
  fitment terms. Only unresolved items get one different alternate query.
- This improves catalog coverage without repeating successful lookups or
  reprocessing products that already have a year prefix. Exact identifier,
  same-page vehicle/range, replacement-break, and review-only safeguards remain.

## 2026-10-08 — Improve exact-MPN catalog lookup for VW Golf GTI titles (optimization v24)

- The OEM lookup now searches the quoted complete part number first, with a
  separate vehicle-and-part query only when the exact-number search fails.
  Search excerpts include more of the catalog application table while keeping
  each attempt to one Exa query.
- The validator recognizes Volkswagen's US catalog label `GTI` as the
  `Golf GTI` listing variant only when the cited exact-MPN page explicitly
  shows that GTI application. It does not accept generic Golf fitment rows.
- Cited ranges remain title-only review evidence; marketplace compatibility
  and publishing are unchanged.

## 2026-10-08 — Reject supersession-only MPN matches (optimization v23)

- Exact-MPN matching now checks complete identifiers with punctuation-aware
  boundaries, so a base MPN is not mistaken for a suffixed replacement.
- A citation that mentions the requested number only as a replaced,
  superseded, or interchangeable number cannot establish fitment. The same
  cited catalog page must still show the requested vehicle and explicit year
  interval. This remains title-only review evidence.

## 2026-10-08 — Accept exact MPNs in catalog page identity (optimization v22)

- Exact OEM product pages can place the full part number in the URL or page
  title while the cited excerpt contains only the vehicle application table.
  The lookup now accepts an exact MPN token in either part of that same cited
  page.
- The page must still be a catalog/OEM source and explicitly support the
  requested vehicle and complete year endpoints. This remains title-only
  evidence; no compatibility is approved and no listing is published.

## 2026-10-08 — Add one alternate search for rejected MPN lookups (optimization v21)

- If the first exact-MPN response is truncated or fails the source validator,
  the lookup makes one alternate exact-MPN catalog search with a larger output
  cap. Successful first attempts do not incur another search.
- The retry still requires an exact MPN, cited OEM/catalog page, requested
  vehicle application, and explicit complete endpoints. It never falls back to
  donor-year or model-generation inference.
- Optimization version 21 makes only missing-range or stale products eligible
  for this targeted retry.

## 2026-10-08 — Read exact MPNs from catalog diagram bodies (optimization v20)

- A cited catalog page no longer needs the exact MPN in its title or URL when
  the same page body explicitly contains the exact part-number row and the
  requested model's complete year interval. This supports manufacturer diagrams
  whose URL names the parent assembly.
- The parser still requires the exact MPN in page content, an OEM/catalog source,
  the requested make/model/trim, and explicit contiguous year endpoints from
  that cited page. Intervals remain title-only review evidence.
- Optimization version 20 enables targeted retries for products blocked by
  this citation-title restriction.

## 2026-10-08 — Retry truncated exact-MPN year searches (optimization v19)

- The exact-MPN lookup now makes one capped Exa search with a compact prompt
  and enough output budget for GPT-6 Luna to return the cited year interval.
- If that structured answer is still cut off, it retries once with a larger
  output cap and a shorter recovery instruction. It does not repeat a full
  pipeline pass.
- Optimization version 19 makes only previously blocked or stale products
  eligible for this targeted title-range retry. Citation, exact MPN, vehicle,
  endpoint, and review-only compatibility checks remain in force.

## 2026-10-08 — Extract complete ranges from exact-MPN catalog citations (optimization v18)

- GPT-6 Luna searches with capped Exa result volume and minimal reasoning. The
  optimizer now reads cited page excerpts directly when the model uses its
  response budget on search and returns no JSON, instead of treating that
  citation-backed lookup as a miss.
- A title range requires an exact-MPN catalog product page and the requested
  model/trim application. Production-date caps apply only when the catalog shows
  a replacement suffix for the same option-code row; unrelated date breaks do
  not truncate the range.
- Exact OEM intervals can guide draft titles even when the target marketplace
  has no matching MVL model. Those rows stay review-only/rejected and never
  enter publish compatibility. Combined `Plymouth Prowler` brand values now
  resolve to make/model for exact-MPN research.
- Optimization version 18 retries only listings missing a complete title range.

## 2026-10-08 — Validate citation evidence independently of the model flag (optimization v17)

- The OEM lookup no longer discards a response solely because Luna sets
  `verified=false`; the server checks the cited URL, exact MPN, requested
  make/model/trim, and both explicit year endpoints before accepting a range.
- Candidate excerpts remain title-only review evidence. A missing citation,
  excerpt, exact identifier, or matching vehicle/range still blocks the title.
- Bumped optimization to v17 for targeted retries of previously blocked rows.

## 2026-10-08 — Validate URL-only OEM citations with exact excerpts (optimization v16)

- GPT-6 Luna now returns a short exact excerpt from the cited OEM page when
  Exa supplies only a URL/title citation. The server still requires the exact
  MPN, vehicle variant, source citation, and both range endpoints to match.
- Scoped the Plymouth/Chrysler make transition to Prowler fitment only; other
  makes cannot cross-match. Evidence remains review-only and titles remain
  unpublished until separately approved.
- Bumped optimization to v16 to retry only targeted products with this lookup
  behavior.

## 2026-10-08 — Accept exact OEM diagram evidence from cited page content (optimization v15)

- OEM lookup source classification now checks cited page content as well as the
  page title and URL. Parts diagrams often show the exact part-number row and
  model-year application in the body while using a generic title that does not
  say `catalog` or `OEM`.
- Exact MPN, make/model/trim, and both year-endpoint checks remain mandatory;
  cited year ranges remain title-only review evidence and do not authorize
  compatibility publishing.
- Bumped listing optimization to v15 so products rejected by the old source
  label check are eligible for a fresh, targeted OEM lookup.

## 2026-10-08 — Reuse exact-MPN OEM year citations during enrichment (optimization v14)

- Fitment discovery now recognizes a saved, MVL-validated exact-MPN OEM citation
  with one unique matching year interval, even when MVL rows omit years inside it.
  It reuses that evidence instead of repeating eBay and GPT-6 Luna catalog searches.
- When research is needed, the OEM lookup searches manufacturer diagram synonyms
  for the part type and briefly caches exact-query hits and misses. OEM citation
  rows are accepted only when the cited exact MPN matches the product identifier.
- Title generation and lookup avoidance share the same citation, make, model/trim,
  MPN, and year-span checks. The interval remains review-only and title-only; it
  never fills publish compatibility or approves a listing.

## 2026-10-08 — Preserve cited OEM year intervals in draft titles (optimization v13)

- When MVL row validation omits an individual year, the title builder can now
  use an explicit inclusive year interval from cited, exact-MPN OEM catalog
  evidence that matches the requested model/trim. The citation must contain
  the product MPN, make, and target application.
- The interval remains title-only review evidence; it does not fill approved
  compatibility or enable publishing. Conflicting, overlong, or unmatched
  intervals remain blocked for review.
- Bumped listing optimization to version 13 so the improved title evidence
  rule is applied to previously processed products.

## 2026-10-08 — Group complete title ranges across equivalent trim labels (optimization v12)

- Title-range selection now groups target-MVL rows by canonical make/model and
  the requested variant tokens, so catalog descriptions such as `GTI` and
  `GTI Autobahn Hatchback` can contribute to the same complete contiguous span.
- Generic model titles continue to require the same trim label; unrelated
  variants are not merged. Review-only exact-MPN evidence remains excluded from
  publishable compatibility.
- Preserved meaningful single-letter vehicle tokens such as `R` during title
  range matching and bumped the optimizer version to 12.

## 2026-10-08 — Complete OEM year-range search and MVL model normalization (optimization v11)

- Extended GPT-6 Luna catalog research to compare multiple exact-MPN catalog
  queries and seek the complete contiguous application range; a single
  donor-year example no longer substitutes for full fitment.
- Kept lookup search pinned to Exa and corrected AI usage reporting to the
  current $0.007 per search query, alongside GPT-6 Luna token usage.
- Mapped combined catalog model values to a canonical eBay MVL base model and
  preserved the target variant and catalog trim as separate fields. A result
  that cannot be represented without losing the requested model/trim remains
  blocked for review.
- Kept exact-source, make, model/trim, year-endpoint, and MVL checks. Catalog
  rows remain review-only and do not become publishable compatibility.
- Bumped optimizer version to 11 so products processed under the incomplete
  v10 behavior are eligible for a fresh pass.

## 2026-10-08 — Exact OEM catalog title enrichment (optimization v10)

- Added an automatic OpenRouter GPT-6 Luna web-search fallback for products
  missing a complete, exact-part year range. A cited OEM catalog page must
  support the exact MPN, requested make/model/trim variant, and year span;
  citations that do not carry that evidence are rejected.
- Kept base model and trim separate for target-market MVL checks and title
  range grouping, preventing ranges from crossing vehicle trims (such as Golf
  and Golf GTI). Seller hints remain review-only and cannot suppress OEM
  lookup when they lack a target-MVL-checked range.
- Accepted model and trim when a cited exact-part catalog lists them in
  separate fields or entries, while still requiring every target variant token
  to appear in the cited application evidence.
- Accepted catalog evidence is review-only and excluded from approved
  compatibility. Donor year, platform spans, and noncontiguous fitments cannot
  fill a missing title range. Products without supported evidence remain
  blocked for review.
- Bounded concurrent searches to four per backend process and made the lookup
  cache in-flight-only. OpenRouter web-search usage is included at its current
  per-request cost.
- Bumped optimizer version to 10. Build and deployment/job results are
  recorded in `docs/operations/CATALOG_PIPELINE.md` after the production pass.

## 2026-10-08 — Re-run stale optimizations with exact-part title evidence

- Fixed: title generation no longer falls back to the donor year or a whole
  platform-generation span when no part-number-matched fitment years exist.
  A single exact-MPN/OEM-catalog year may be shown; multiple years must form a
  contiguous range and pass the target marketplace MVL. Platform-generation,
  donor, sibling-part, and unvalidated review rows cannot supply title years.
  Missing evidence keeps the item blocked for review.
- Bumped listing optimization to version 8 so completed products are
  reconsidered with the corrected evidence rule.
- Fixed: the explicit **Optimize All** action now forces a fresh pass even when
  the job-level marketplace state is already `needs_review` or `completed`;
  background retries retain their resume and skip behavior.
- This supersedes the 2026-10-05 donor-generation title fallback below; a
  donor vehicle or platform span is not evidence that a specific part fits.
- Deployed backend image `realtrackapp-backend:title-fitment-20261008-v3`,
  layered over active image `realtrackapp-backend:title-fitment-20261008-v2`. Backend
  health is `ok`; frontend and data services were not recreated. The prior
  image remains the rollback target.
- Pipeline `7239edb3-770b-4b18-a60f-288b5bdeba8c` was re-optimized over SSH
  through the application's listing optimization service. Results are reported
  after the run completes; no eBay listing was published and no compatibility
  was approved.

## 2026-10-07 — Catalog photo replacement and part identity safeguards

- Fixed: uploading replacement photos in the Auto Parts catalog now saves any
  pending image removals/reordering before appending the new uploads. The modal
  treats the automotive `listing_records` image list as authoritative so stale
  catalog-product image copies cannot resurrect deleted photos.
- Fixed: Add Part now supplies the selected vehicle make to part lookup. eBay
  results must contain an exact MPN and cannot be used when their make evidence
  conflicts with the selected vehicle. Fetch Details prioritizes usable photos
  and rejects a visual result that identifies a different part number.

## 2026-10-07 — eBay publish and policy-sync test suites green again

- Fixed: `ebay-publish.service.spec.ts` (20 failures) and
  `ebay-policy-sync.service.spec.ts` (2 failures) were asserting superseded
  behaviour. No publish-service logic changed. The specs now pin
  `EBAY_LISTING_API_MODE=inventory` for Inventory API tests, because new listings
  default to Trading API. They also cover the bounded hash-suffixed conflict-SKU
  namespace, the 2026-09-30 rule that a fresh publish failing with 25713 fails
  closed without deleting the Inventory item, the marketplace-default fallback for
  missing named policy profiles (and the block when no default exists),
  description-only fitment for Motors categories without structured rows, and
  compatibility readback failures raised by `EbayCompatibilityReconciliationService`.
  Added reconciler coverage for a readback missing expected rows.
- Fixed: eBay policy sync left a 30-second inventory-location timeout timer
  pending after every marketplace fetch; it is now cleared once the fetch settles.
  The spec mocks the atomic `manager.transaction` replace and asserts that a failed
  policy fetch leaves stored policies untouched.
- Fixed: `backend/src/scripts/backfill-brand-images.ts` had a missing closing
  parenthesis (`TS1005` at line 434) that blocked `tsconfig.build.json` builds.

## 2026-10-07 — Fashion identification: Jev-selected model, fallback, fuller autofill

- Fashion photo identification now uses `google/gemini-3.1-flash-lite` with an automatic
  fallback to `google/gemma-4-31b-it`, chosen by Jev (OpenRouter `/alpha/decisions`) from
  a 20-model benchmark on 5 labelled garments. Override with `FASHION_AI_MODEL` /
  `FASHION_AI_FALLBACK_MODEL` (now passed through `docker-compose.yml`).
- Fixed: a non-JSON or truncated model reply was shown as a successful analysis with
  empty fields. It now retries on the fallback model, then reports a failure.
- Fixed: single-garment photo sets could show the "more than one garment" alert.
- Fixed: AI titles longer than eBay's 80 characters are trimmed on a word boundary
  before review instead of being cut at publish.
- Fixed: Fashion item specifics no longer include raw attribute keys and free-text
  defect notes; only eBay aspect names are sent, values capped at 65 characters.
- Added Fashion "Listing details" fields (country of manufacture, features, season,
  occasion, theme, vintage, garment care), filled by identification, plus department
  normalization (`Men`/`Women`/...) and `Size Type` / condition autofill. Prompt
  `fashion-image-identification-v2`.
- Added `google/gemma-4-31b-it` to the AI cost table (it was logged at gpt-4.1-mini rates).

## 2026-10-06 — Fix production Auto Parts catalog navigation

- The production Auto Parts sidebar had a fully prefixed Catalog path that the
  shell prefixed a second time, sending clicks to `/auto-parts/auto-parts/catalog`
  and the route fallback. The corrected release uses the relative `/catalog`
  path; the shell resolves it to `/auto-parts/catalog`.
- Deployed frontend image `realtrackapp-frontend:catalog-route-fix-20261006`
  from `/home/ubuntu/realtrackapp-main-release-20261005`. The previous image
  `realtrackapp-frontend:stock-20261005` and Compose override backup were kept
  for rollback. The backend and database services were not restarted.
- The frontend build succeeded, and the public canonical catalog route returned
  HTTP 200 after deployment; backend, Postgres, Redis, and PgBouncer remained
  healthy.

## 2026-10-06 — Apply exact OEM applications to UPL-235 draft titles

- Researched the screenshot's nine UPL-235 MPNs. Five had exact OEM catalog
  applications that also passed the active US MVL (`US_MVL_2026_05`):
  `BU1-15777` → `2011 Infiniti FX35`, `BU1-15789` → `2014-2016 Toyota Corolla`,
  `BU1-15794` → `2010-2015 Audi A4`, `BU1-15765` → `2007-2009 Audi Q7`, and
  `BU1-15746` → `2015 Audi A8 Quattro`. Four unsupported MPNs remain blocked.
- Three initial optimizer outputs widened the title years beyond the
  exact-part applications. Those titles were corrected to the catalog ranges;
  generated platform/sibling rows were removed. The five titles now match in
  `catalog_products` and draft `listing_records`.
- Each OEM row remains `needs_review` with `mvlStatus=valid`; `fitment_data` is
  empty, `manual_review=true`, and the listings remain drafts. No eBay listing
  or compatibility publishing occurred. The remaining 48 UPL-235 records and
  72 UPL-234 records remain blocked; the earlier BMW row remains in review.
- Sources: [INFINITI 2011 FX35 catalog](https://parts.infinitiusa.com/v-2011-infiniti-fx35--base--3-5l-v6-gas/electrical--parking-aid),
  [Toyota 82662-02660 catalog](https://parts.longotoyota.com/oem-parts/toyota-fuse-and-relay-center-cover-8266202660),
  [VAG 8K0839016D catalog](https://oemwolf.com/oem-parts/8k0839016d.html),
  [VAG 4L0910441A catalog](https://oemwolf.com/oem-parts/4l0910441a.html),
  [VAG 4H0959107AC catalog](https://oemwolf.com/oem-parts/4h0959107ac.html).

## 2026-10-06 — Canonicalize Bentley donor spelling and repair pipeline titles

- The known source spelling `Bently` now resolves to `Bentley` during make
  normalization and donor filename parsing, allowing the existing model-
  generation title fallback to work for future uploads with that typo.
- Deployed backend image `realtrackapp-backend:main-20261006-bently-alias-00206b9a`.
- Repaired production job `b69699a1-445a-41da-9e58-02a9b9e8becd`: 162 catalog
  and listing titles and 170 export title cells now use the `2005-2013 Bentley
  Flying Spur` generation range. Titles remain at or below 80 characters; all
  listings remain drafts in review, and no eBay listings or compatibility
  approvals were changed. The original CSV is backed up as
  `/app/output/pipeline-b69699a1/US-Motors-Listings-2026-10-05.csv.pre-year-range-20261006`.

## 2026-10-06 — Use exact-part seller hints for reviewed title ranges

- Deployed the isolated backend release `realtrackapp-backend:title-range-20261006`;
  the prior image remains tagged `realtrackapp-backend:pre-title-range-20261006`.
- Re-ran optimization for uploads UPL-2026-000235 and UPL-2026-000234. One
  exact Brand+MPN eBay seller hint for BMW MPN `613507199885` passed US MVL and
  added the `2011 BMW 328I` draft title prefix. The hint remains review-only in
  `fitment_rows`; it did not become published compatibility.
- At the initial retry baseline, 125 products lacked usable exact-part year
  evidence and were blocked with `TITLE_YEAR_RANGE_MISSING` (53 in UPL-235 and
  72 in UPL-234). The later same-day OEM catalog follow-up corrected five
  UPL-235 titles; see the entry above. One other UPL-234 record (`BU1-15375`,
  existing eBay item `307197235705`) remains unchanged with no year range in
  its local title. The retries did not invoke listing or compatibility
  publishing; production health was `ok`.

## 2026-10-05 — Use known model-generation spans in pipeline titles

- Pipeline titles continue to prefer a contiguous fitment span. If one is not
  available, a donor year/make/model that resolves to a known platform
  generation supplies that generation's full year span to the title. This
  fallback affects titles only and never widens or approves compatibility.
- Donor filenames can contain year, make, and VIN without a model. When the
  job has one unambiguous known model in a vehicle-prefixed source title, the
  optimizer reuses it for that single-donor job. Optimization version 4
  invalidates older completed results for a later optimization pass.
- Production drafts were corrected: all 103 Audi A6 titles in pipeline
  `7edda15f-804f-4dbd-ba44-98d901b16a3c` now begin `2011-2018 Audi A6`, and
  all 73 Jaguar XF titles in pipeline
  `f2696bdc-cbe9-4189-ad42-6029fd3fef86` now begin `2008-2015 Jaguar XF`.
  Catalog/listing titles and the two pipeline CSV exports are synchronized;
  the exports have pre-change backups. All listings remain drafts, with no
  eBay item IDs or fitment approvals changed. The production backend was
  deployed as `realtrackapp-backend:main-20261005-year-range-00206b9a` and its
  health endpoint returned `status: ok` after restart.

## 2026-10-05 — Default new eBay listings to Trading API

- Standard new single-item listings default to Trading API `AddFixedPriceItem`
  so their Custom Label remains editable in Seller Hub. Inventory API remains
  an explicit mode for this path. Variation-family item groups and existing
  Inventory API offer-backed listings keep their existing flows.

## 2026-10-05 — Target a single eBay listing for Seller Hub migration

- The Inventory API → Trading API migration command accepts `--item-id` to
  preflight one exact listing across stores, and stops if the ID maps to more
  than one local record. Live migration still requires `--apply --confirm`;
  it ends the old listing and creates a new Trading API listing with a new eBay
  Item ID.

## 2026-10-05 — Warehouse inventory, procurement and channel stock (all verticals)

- New `StockModule` (`/api/stock`) and Stock workspace at `/auto-parts/stock`, `/fashion/stock` and `/business-industrial/stock`. It covers warehouses and bins, a SKU master linked to catalog products, listings and variants, and serial/one-off units. Stock changes are recorded in an append-only movement ledger. It also covers receipts, adjustments with approval, bin moves, damage, transfers with in-transit, blind cycle counts, valuation, aging and a CSV ledger. Design: `docs/architecture/WAREHOUSE_INVENTORY.md`.
- **Fix:** imported orders now reserve stock, shipping deducts it, and cancelling releases it. Previously the `order.new` handler reconciled an empty list, so sales never reduced stock. `order.new` is now emitted by `OrdersService.importOrder` for every new order, and `order.cancelled` is new.
- **Stock that is not on hand:** each SKU is stocked, stock + source, or on demand, and supplier offers can be recorded. A shortfall raises a procurement request. Requests are grouped into purchase orders, and goods received against a PO are reserved for the waiting orders. Suppliers can dropship directly to the buyer. Reorder-point suggestions are included.
- Channel quantity is computed per store as linked-warehouse availability − buffer + capped supplier quantity. It is pushed to eBay (Inventory API offers / Trading listings) and PartsBazar360 only when the new `stock_channel_push` flag **and** the store's push switch are on. Otherwise it runs in shadow mode with drift reporting.
- Vertical hooks: Auto Parts warehouse intake and B&I serialized units receive stock automatically once a workspace has run stock setup. The Fashion quick-capture hook and warehouse mirroring ship with the Fashion quick-capture feature.
- Migration `1791100000000-CreateWarehouseInventory` (additive) and 12 `stock.*` permissions. The legacy `inventory_ledger` / `inventory_events` / `inventory_movements` / `store_inventory_allocations` tables are superseded.
- Verified with PostgreSQL integration tests (17 passing) and a full migration-chain replay from an empty database. An end-to-end API run and a UI walkthrough were done on an isolated local backend. Not deployed.

## 2026-10-04 — Omni Core infographic video advertisement

- Added an original 30-second automotive-parts campaign in landscape and vertical formats, with local motion graphics, an original instrumental track, posters, and editable rendering source under `assets/marketing/omni-core-ad/`. Creative scope and feature grounding are documented in `docs/product/OMNI_CORE_VIDEO_AD.md`.

## 2026-10-04 — Repair duplicated Auto Parts catalog links

- Auto Parts deep links with a repeated `/auto-parts` prefix now redirect to the canonical route, preserving query parameters and hashes. For example, `/auto-parts/auto-parts/catalog` redirects to `/auto-parts/catalog`.

## 2026-10-04 — Add compatible year ranges to Infiniti Q50 pipeline titles

- Revised the 61 published eBay listings in pipeline `35833336-07b2-42b3-8661-083390b55e12` with part-number-based Q50 year ranges, verified each live Inventory item title, and synchronized the 62 catalog/listing rows and pipeline CSV Title cells. The one soft-deleted draft received a database/export title update only and remains deleted.
- Compatibility rows remain `needs_review` with manual review enabled; this title repair did not approve or publish eBay fitment. See `docs/operations/OEM_FITMENT_LOOKUP_2026-10-04.md` for the applied ranges, references, and caveats.

## 2026-10-03 — Require evidence-backed year ranges in pipeline titles

- The donor filename parser now canonicalizes the source spelling Infinity to Infiniti, so a matching year/make/model/VIN upload can supply its donor vehicle context.
- Donor year supplies vehicle context only. Title ranges must come from contiguous, part-number-matched fitment years that pass MVL checks; missing or mismatched ranges block optimization. Exact-MPN lookup uses the canonical donor make when the catalog brand also contains a model.
- Bumped optimization version to 3 so previously completed products are reconsidered on their next optimization pass.

## 2026-10-02 — Preserve fitment year ranges when AI generation fails

- **Permanent exact-MPN enrichment fallback:** when existing product/title evidence does not provide a bounded year range, fitment discovery now queries eBay Browse by brand + MPN. Only exact normalized Brand+MPN matches can contribute Year/Make/Model hints; every year is checked against the target marketplace MVL. These seller-reported hints stay `needs_review` and may guide a contiguous title range only. They are excluded from `fitment_data`, descriptions, AI fitment input, and publish compatibility until separately approved. No range is invented when exact hints or MVL validation are unavailable. Optimization version 2 invalidates stale completed optimization results the next time those products enter optimization again.
- Pipeline optimization now supplies a matching upload filename's donor year/make/model before fitment discovery and persists the parsed donor fields. Validated fitment years remain the title's year-range source; available ranges are enforced even when a generated German title omits them, and deterministic title generation still runs if the AI batch is unavailable.
- Corrected all 41 draft titles for pipeline job `cde847fd-f3e1-46fc-8052-cf0386a5ea58` using exact OEM part-number lookup ranges, and updated the CSV export to match the database. Added 191 source-noted year-level fitment rows as `needs_review` with manual review enabled; none are publishable until VIN/configuration and eBay Motors Vehicle Lookup validation. No eBay listings were published or changed. Source/range record: `docs/operations/OEM_FITMENT_LOOKUP_2026-10-02.md`.

## 2026-10-01 — Keep new Trading API custom labels editable

- New fixed-price listings published through Trading API continue to send the seller SKU as eBay's Custom Label, while using ItemID inventory tracking. eBay can revise the label on these listings after publication. Existing listings already managed by SKU cannot switch tracking modes in place and must be relisted before their labels can be changed.

## 2026-09-30 — Revise existing eBay offers through their owning API

- Publish now checks the existing channel mapping before honoring Trading mode. Inventory-managed listings keep their offer identity: active offers are revised in place through Inventory API `updateOffer`; offers eBay reports as `UNPUBLISHED` are updated and then republished through that same offer. Unknown eBay offer states fail closed before a write. Legacy Trading-only listings are revised by their existing listing ID, avoiding duplicate adds.
- Trading API publish failures now include eBay's `Message` and `ShortMessage` alongside `LongMessage` when returned, so policy rejections such as restricted vehicle-part listings show their actual reason. eBay policy blocks still need seller/account resolution.
- The exact-job requeue utility now includes ended-listing error 291 and stored effective-SKU mismatches only for targets with a verified Inventory API offer/SKU mapping.
- Error 25713 during Inventory offer lookup now checks the mapped Trading listing and only rebuilds after eBay confirms that listing is completed/ended. Recovery deletes only the stale offer, keeps the Inventory SKU/item, and reuses a verified existing offer when createOffer reports error 25002. Published offer listing IDs are read from eBay's nested `listing.listingId` response field.
- Added publisher regression coverage for Inventory API routing in Trading mode, active offer revision, ended offer republish, stale offer lookup, duplicate-offer reuse, nested listing IDs, and detailed Trading API errors.

## 2026-09-30 — Show every NAPA listing image

- Catalog listing details now combine the image URLs stored on the listing and its catalog product, preserving their existing order while removing duplicates. This exposes images present on only one side of the linked records.
- NAPA Canada and NAPA Online image URLs now use a fixed-host, same-origin image endpoint. Nginx caches successful image responses for 30 days so catalog thumbnails and detail galleries do not depend on browser-side CDN access.

## 2026-09-29 — Prevent blank eBay primary categories from reaching publish

- eBay Motors publishing now resolves a missing or malformed category to the existing fallback leaf (`9886`) and persists that category on the catalog/listing rows. The Trading API request builder rejects missing or malformed category IDs before sending a request, avoiding eBay error 37 for an empty `PrimaryCategory.CategoryID`.
- Added regression coverage for the missing-category Trading API publish path and the request-level guard.

## 2026-09-29 — Auto Parts catalog & inventory: Has Price filter and sortable columns

- **Has Price** toggle on the filter bar of Auto Parts → Catalog (`hasPrice=1`, existing backend filter, previously buried in Advanced Filters) and Auto Parts → Inventory (new `hasPrice=1` on `GET /inventory/listings` and `/inventory/listings/facets`; same rule as the "Price" validation flag: non-blank `startPrice` or a numeric `startPriceNum`).
- Catalog table: every data column (SKU, Image, Title, Team, Condition, Stock, Price, Date Added, Status, eBay) is a click-to-sort header. `sort` now accepts `<col>_asc|desc` plus `oldest` (see `SEARCH_SORT_MODES` in `backend/src/listings/dto/search-query.dto.ts`); the new team/condition/stock/status/ebay/image sorts are implemented in the SKU-grouped path the catalog grid uses (`buildDedupOrderSql`) — ungrouped callers fall back to newest-first.
- Inventory table: every column is sortable via new `sort=<col>_<asc|desc>` (`INVENTORY_SORT_COLUMNS` in `dto/inventory-workbench.dto.ts`), sorted server-side across all pages. Derived columns mirror their JS counterparts in SQL (Validation = missing-field count, Enrichment ≈ `deriveStatus()`, Catalog = enrichment completed, Fitments = max(part_fitments, catalog fitment_data)) — see `inventorySortKeySql()` in `inventory-workbench.service.ts`; keep them in sync if those rules change.
- Inventory table gained a **Price** column (the item already carried `price`).

## 2026-09-29 — Publish listings directly to partsbazar360.com

- New `partsbazar360` channel (`backend/src/channels/partsbazar360/`) that pushes listings into partsbazar360.com through its authenticated `/integrations/realtrack/listings` endpoint. Enable with `PARTSBAZAR360_API_KEY` (same value as `REALTRACK_PUSH_API_KEY` on partsbazar360.com); unset, the feature stays off.
- Settings → Channels → PartsBazar360 links a seller by its store ID on PartsBazar360 (verified live before saving). Publish from the listing detail Channels tile, or for a selection via the catalog bulk bar → More → Publish to PartsBazar360.
- Publishes are asynchronous on the receiver: the job polls for the outcome, then a delayed re-check finishes it. The instance ends `synced`, or `error` with a readable reason (e.g. non-English title, no stock). Only MVL-validated fitment is sent; listings with no title, price ≤ 0 or no usable image are refused before any request.
- `publish-multi` / `bulk-publish` accept an optional `storeId` to choose the destination store; the publish job now honors it for eBay as well (it previously always used the connection's primary store).
- Ending a listing on this channel now takes it off sale on PartsBazar360. Bulk inventory sync is a no-op for it (re-publish to push stock/price).
- Channel panel: backend sync statuses (`synced`/`error`/`pending`) are now mapped to the UI's `active`/`failed`/`publishing`; previously a synced listing rendered with no badge style. Settings' Channels tab refreshes silently after linking a seller instead of flashing a spinner.
- Photos are verified in S3 and sent as public `/api/storage/serve/...` URLs (the bucket is private and originals are often converted to `.webp`); missing or `temp/` photos are dropped and a listing with none left is refused.
- All photos sent to PartsBazar360 are now WebP in S3: external photos (NAPA, eBay) are downloaded, converted (≤1600 px) and stored; JPG/PNG-only originals get a WebP copy; NAPA Canada photos are read from NAPA Online (same ids, no server-side block). A listing with no obtainable photo is refused and, if live, taken off PartsBazar360.
- Deployed to production and verified with one live listing (BLA-18425 → Blackline on partsbazar360.com); see `docs/integrations/partsbazar360-publish.md`.

## 2026-09-29 — NAPA exact-part pricing and indexed result recovery

- Accepted the owner's rule that an exact NAPA part number can supply a price even when the official product page says remanufactured and the inventory listing says new. Product-type and position mismatches remain held. Five backed-up, readback-verified batches updated 124 previously held NAPA catalog products and draft listings.
- Recorded user-provided Google result screenshots for SFI 26917 ($14.49/Each) and ADC 2072XB ($108.99/Each) as indexed official price evidence, distinct from fresh page prices; the conflicting $111.99 Shopping display for 2072XB was excluded.
- An alternate exact-part NAPA Canada page supplied C$163.29 for 2775XA, plus an official image and fitment. The guarded writer converted it to US$115.25 at the recorded CAD/USD rate and verified the live catalog and draft records.
- Live NAPA totals after the update: 445/737 with any catalog price, 393 with accepted official price evidence, 292 with no catalog price, and 386 with both official price and official primary image.

## 2026-09-29 — NAPA draft listing gallery images

- Appended the same lossless 1254×1254 WebP F1, F2, and F3 images, in order, to all 737 unpublished NAPA listings in both catalog and listing records. Existing images and their order were preserved; the 173 listings without prior images now contain the three supplied images.
- Where the catalog and listing records already had different image sequences, the images were appended to each sequence independently so neither side lost existing images. No published NAPA listings were changed.

## 2026-09-29 — FEBEST ready-to-publish gallery images

- Updated all 1,806 unpublished, ready-to-publish FEBEST drafts in both catalog and listing records. Replaced the final three image slots with lossless 1254×1254 WebP versions of F1, F2, and F3, in that order; all published FEBEST listings were left untouched.
- Two drafts had only two existing images, so their part photo and diagram were preserved and F1–F3 appended. The final gallery counts are 1,805 listings with five images and one listing with four.

## 2026-09-28 — Fashion quick capture

- Added `/fashion/capture` (phone-first garment intake) and `/fashion/intake` (paginated history with identification status and retry).
- Photo slots: Front, Back and Tag & labels are required; Additional (≤13) and Size chart. Slot order sets the eBay picture order. Photos uploaded with a SKU are stored as `<SKU>-<timestamp>-<id>.webp`.
- Measurement charts for 10 garment types (A–E points, cm/in) in the editor and capture screen, plus a server-rendered branded size-chart image.
- Batch SKU generator (`<BATCH>-<0001>[-<SIZE>]`) with an atomic per-batch counter seeded from existing SKUs; organization warehouses managed in Fashion settings.
- Background identification queue (`fashion-intake-analysis`) and **Identify in background** in the editor; confirmed values and titles are never overwritten.
- Per-photo text banners.
- Changed: Fashion measurements, `categoryFamily`, `sizeChartTemplate`, `measurementsUnit` and measurement notes are no longer sent as eBay item specifics; measurements now appear as a table in generated descriptions.
- Migration `1791000000000-CreateFashionIntake`; backend Docker image installs `fonts-dejavu-core`.
- Fashion identification no longer warns that size/brand were not confirmed when the operator already entered them, and no longer warns about label size vs measurements when a measurement chart is used.
- Details: `docs/architecture/FASHION_QUICK_CAPTURE.md`.

## 2026-09-26 — FEBEST low-resolution source images

- Trusted FEBEST imports now validate the official 1600-pixel photo/diagram path before mirroring a 200-pixel source URL. When a full-size variant is unavailable, the importer keeps the supplied image URL rather than storing a broken replacement.
- Production catalog and listing records for the 3,701-SKU content-ready batch now use verified 1600-pixel official part photos; 3,691 rows also use a verified full-size diagram. The other 10 keep their existing diagram because FEBEST has no 1600-pixel version for those SKUs.
- Existing eBay galleries were not revised: the current connected seller account is not the owner of sampled active listings, and eBay rejected the photo-only revision. The owning seller account must be connected before that separate update can run.

## 2026-09-26 — Fixed: pipeline exports omitted catalog and Image Drive photos

- Pipeline image mirroring now processes generated CSV files as well as XLSX files.
- After catalog and Image Drive resolution, finalized product images are merged into the downloadable output by SKU. Image Drive lookup includes SKU alongside manufacturer and OE part numbers.
- Pipeline jobs record resolved/missing image coverage and the pipeline page reports the missing SKU/part-number pairs instead of searching with generated placeholder identifiers.
## 2026-09-26 — Fixed: pipeline titles omitted donor year

- Pipeline job optimization now uses stored donor year/make/model fields and fills missing donor context from a source filename formatted as YYYY MAKE MODEL plus a 17-character VIN when MAKE matches the product brand. Validated fitment years remain the title source when available.
- Corrected 93 draft listing and catalog titles for pipeline job c35a49cb-742d-4dc1-9ba5-f955bdd301b7 to match its US export. All titles include the source-labeled 2015 Audi A8L vehicle and remain within 80 characters; this resolved 23 listing/export title mismatches. No published eBay listings were changed.


## 2026-09-23/24 — Fixed: enriched catalog data (fitment, images, price) was never reaching the database

- **Root cause of "changes not visible on the live site":** this pipeline has two layers — CSV/JSON
  staging files, and the Postgres tables (`catalog_products`, `listing_records`) the live app
  actually reads. Moving data from the first to the second requires a separate, deliberate
  "persist" step. Pricing in particular had **never** been persisted by any script in this
  pipeline's history — `catalog_products.price` and `listing_records.startPrice`/`startPriceNum`
  were unset for every row, regardless of source (eBay comparables or NAPA's site).
- Added `scripts/persist-napa-official-sql.mjs` (+ tests): persists NAPA-site-sourced fitment,
  title/description and images — `persist-fitment-sql.mjs` only accepts eBay-compatibility-sourced
  fitment, so it silently excluded these rows. Same safe pattern as `persist-fitment-sql.mjs`
  (SQL generated locally, executed via `ssh`+`psql`, never Node in the memory-constrained
  production container — KNOWN_ISSUES R27); dry-run by default, backup + all-or-nothing
  transaction + `--restore`.
- Added `scripts/persist-napa-pricing-sql.mjs` (+ tests): the first script to ever write price
  into the database, for every row with a publishable `Pricing Status`, not only NAPA-sourced ones.
- Applied 2026-09-23: **186 rows** got fitment/title/description, **4** got an image, **152**
  got a price — all for the first time. 3 fitment rows and 2 pricing rows were skipped
  (`not_in_database`: CSV SKUs with no matching `catalog_products` row under this import — minor
  data drift, not investigated further).
- See [docs/operations/CATALOG_PIPELINE.md](docs/operations/CATALOG_PIPELINE.md) for the full
  writeup and [docs/decisions.md](docs/decisions.md) for why pricing was never wired up before.

## 2026-09-23 — Napa images, fitment and pricing sourced directly from napacanada.com

- Added `scripts/napa-official-apply.mjs` (+ tests): applies NAPA-own-site images and manufacturer
  vehicle fitment to Napa rows research showed a match for (190 of 375 previously-image-missing
  rows), additive-only, with a non-blocking `CONDITION CONFLICT` flag for the 14 rows where NAPA's
  page lists Remanufactured against a catalog New.
- Added `scripts/napa-price-apply.mjs` (+ tests): applies a NAPA-site retail price to Napa Caliper
  rows found priced (7 of 11 found, CAD converted to USD with a cited live FX rate; see
  [docs/decisions.md](docs/decisions.md)). Established that napacanada.com shows consumer pricing
  for the Caliper category only — pads, rotors, chassis, electrical and hose lines consistently do
  not, across 9+ sampled prefixes.
- Added `scripts/image-source-ebay.mjs` / `image-source-apply.mjs` (+ tests): eBay-Browse-based
  image sourcing, kept as reusable infrastructure though it found 0 Napa matches in its pilot.
- Full methodology, access constraints and the NAPA SKU-prefix map in
  [docs/operations/CATALOG_PIPELINE.md](docs/operations/CATALOG_PIPELINE.md).
- PartsBazar360 exports regenerated: 152 content-ready, 110 postable (up from 109).

## 2026-09-21 — Ops: removed the renovessa stack from the production host

- Stopped and removed `renovessa-app-1` / `renovessa-db-1`, the `renovessa-app` image and the nginx site link to
  free RAM on the shared 4 GB host (KNOWN_ISSUES R27). Data volumes, `/opt/renovessa` and an archive
  (`~/renovessa-archive-20260921/`) were kept on the server; see R27 for the restore steps.
- Pruned the Docker build cache (~43 GB; disk 81% -> 37%).
- Stopped the ERP (`compose-*`, `/opt/traders/compose`) stack the same day (`docker compose stop`; nothing removed).
  The host now runs only realtrack. Restart steps are in KNOWN_ISSUES R27.

## 2026-09-21 — FIX: cap image-processing memory (502s from backend OOM restarts) — deployed 16:17 UTC

- **Cause:** the backend container was repeatedly OOM-killed on the 4 GB production host; nginx returned 502
  while Docker restarted it (KNOWN_ISSUES R27, update 2026-09-21 ~16:00 UTC).
- `storage/processors/thumbnail.processor.ts`: worker concurrency 15 -> 3, configurable via
  `STORAGE_THUMBNAIL_CONCURRENCY`.
- `storage/image-processor.service.ts`: process-wide `sharp.concurrency(1)` and `sharp.cache({memory: 32})`
  (`SHARP_CONCURRENCY`, `SHARP_CACHE_MB`).
- New `storage/upload-limits.ts`: 20 MB per-file multer limit (`IMAGE_UPLOAD_MAX_FILE_MB`) on the in-memory image
  upload endpoints (Image Drive x3, Fashion, Business & Industrial intake). Larger files now get HTTP 413.
- `docker-compose.yml`: backend `mem_limit: ${BACKEND_MEM_LIMIT:-1800m}`; default heap 1536 -> 1280 MB. Note that a
  host `.env` `NODE_OPTIONS` overrides the compose default.

## 2026-09-21 — Fitment from eBay's compatibility check; second pricing correction (brand must be named)

- Added the eBay-compatibility fitment finder (`fitment-compat.mjs`, `fitment-from-ebay-compat.mjs`,
  `fitment-compat-apply.mjs`, `fitment-compat-eval.mjs`, `persist-fitment-sql.mjs`, `mvl-pull.sh`,
  `csv-safe.mjs`). It uses only the application token (`check_compatibility`), samples years through long
  ranges, requires two sellers to agree, and uses a listing only if its own item specifics name our Brand
  and Manufacturer Part Number. 3 rows applied (Ford Taurus, Ford Escape, Nissan Armada/Titan/QX56).
  Accuracy against already-validated fitment: 88.6% with the guard (67% without).
- **Second pricing correction:** comparables must name the brand (part type alone no longer qualifies for
  part-number searches). 85 of 132 priced Napa rows had no NAPA-named comparable. Verified prices
  232 -> 147; postable 118 -> 106, then 109 with the three new fitment rows. No reman-prone row is postable.
- The local runner gained `PUSH_SOURCE=1` (source CSV push, md5-guarded) and pushes the fitment state.
- Found: some already-validated fitment appears wrong (KNOWN_ISSUES R29) and the host still restarts the
  backend on its own (R27 update).
- Ops: activated 4 GB swap on the production host (swappiness 10, persisted in fstab) against the OOM kills (R27).

## 2026-09-21 — FIX: pricing comparables must be the right kind of product

- **Bug:** Browse comparables were accepted on a part-number substring match alone, so numeric part
  numbers priced parts from unrelated products (an air filter from LEGO tiles, a muffler from
  torque rods and diecast cars). Those rows were marked verified and could reach the postable export.
- **Effect on earlier figures:** of the original 44 postable rows, 8 had a wrong price and 3 no
  defensible price; the "223 verified" figure was inflated.
- **Fix:** comparables must name the brand or enough of the part type (OE-number matches must name
  the part type); new offline `--refilter` re-derives stored results. Corrected server figures: 232
  verified, 118 postable (previously reported: 223 and 44). See CATALOG_PIPELINE, "Correction:
  comparable relevance".
- The local runner gained `MODE=push`, `REFILTER=1`, `ALLOW_SHRINK=1` and a pre-push server backup.

## 2026-09-21 — SEO content persisted to the catalog DB; heavy pipeline work moved off the production host

- Added `scripts/persist-seo-content.mjs`: a narrow, transactional write of the new SEO
  title/description into `catalog_products` and draft `listing_records` (147 rows applied, backup
  written, `--restore` available). Dry-run by default.
- The production host (3.8 GB, no swap) OOM-killed the backend twice while pipeline jobs ran inside
  its container (KNOWN_ISSUES R27). The server-side retry watcher was stopped and deprecated;
  `scripts/pricing-retry-local.sh` replaces it and does the heavy work on another machine.
  `create-partsbazar360-csv.mjs` now honors `PIPELINE_BASE`.

## 2026-09-21 — Vehicle-aware SEO titles and descriptions for validated-fitment rows

- Added `scripts/seo-content.mjs` / `seo-content-apply.mjs`: titles in the store house style
  (`Febest 1924-E70FUPL Control Arm Front Upper Left for BMW X5 X6 E70 E71`, <= 80 chars, make
  once with its models, real chassis codes only) and structured HTML descriptions built only
  from data already held. Applied to the 147 rows with validated fitment; exports regenerated.
- Fixes a mis-title in the previous builder: a part that is Rear on some vehicles and Front on
  others was titled by its first record ("Rear"). Position now appears only when consistent.
- Reman-prone part types (calipers, starters, alternators, axles...) are described without
  "New" (KNOWN_ISSUES R24).
- `price-enrich-catalog.mjs`: the web-result overlay no longer overwrites Browse evidence
  (it had erased the "not evaluated" flag, which would have made `--retry-failed` skip rows).
  `price-web-research.mjs` gained `--reserve` / `--only-searched` and a live credit check.

## 2026-09-21 — Web-search pricing (GPT-5.6 Luna) for rows eBay Browse could not price

- Added `scripts/price-web-research.mjs`: GPT-5.6 Luna (OpenRouter, web search on) finds
  priced pages for the exact brand + MPN. Every cited page is re-fetched and only counted
  when it shows the brand + MPN (or UPC) and the price; a wrong quoted price is replaced by
  the price the page's JSON-LD declares. All statistics and statuses are computed in code;
  confidence is capped at `medium`. Unverifiable sources (bot-protected retailers) go to
  manual review and are never postable.
- Rows whose only exact page is remanufactured/used are flagged as condition conflicts
  instead of being priced as New (see KNOWN_ISSUES R24).
- `price-enrich-catalog.mjs` overlays web results only onto rows Browse could not price
  (a Browse price always wins), reports condition conflicts, counts web methods as
  exact-MPN/MSRP, and writes `partsbazar360-pricing-review-queue.csv`.

## 2026-09-20 — Pricing enrichment stage for the eBay/PartsBazar360 pipeline

- Added `scripts/price-enrich-catalog.mjs`: every catalog row now gets an
  evidence-backed price from eBay Browse comparables (exact UPC/EAN, then
  brand+MPN, then MPN, then OE/interchange), falling back to catalog MSRP.
  Comparables are filtered to new fixed-price listings from reputable sellers,
  compared shipping-inclusive, and trimmed of outliers; the recommended price is
  the median less 3%, rounded to a buyer-friendly amount.
- Comparables are ACTIVE listings only. The account grant is `buy.browse`, so the
  Marketplace Insights (sold listings) API is unavailable and
  `pricing_verified_exact_match` is never emitted. Rows with no defensible price
  are preserved as `pricing_pending`; thin, wildly dispersed, or
  identifier-conflicted rows become `manual_pricing_review`.
- The audit and postable PartsBazar360 exports carry 13 new pricing columns, and
  the File Exchange export is patched with `*StartPrice`. A listing is postable
  only with a numeric price, a currency, a pricing source or method, a confidence
  value, and no unresolved identifier conflict; content-ready rows that fail the
  gate are kept in the audit export as `content_ready_pricing_pending`. With no
  pricing evidence present the export fails closed.
- Each run writes `partsbazar360-pricing-validation-report.md`/`.json` with the
  verified / exact-MPN / comparable-part / MSRP / missing / manual-review
  breakdowns and min/median/max recommended price by brand and category.
- An eBay HTTP 429 is never recorded as "no comparables found". Rows whose
  lookups were all rate-limited are marked `lookup_rate_limited` / not evaluated
  and re-priced by `--retry-failed`; the report splits rows genuinely searched
  from rows never evaluated.

## 2026-09-19 — Clarify eBay Inventory API listing editing

- Published listing details now explain that eBay Inventory API listings cannot
  be edited in Seller Hub and direct operators to the system's Quick revise form,
  which uses the supported Inventory API revision path.

## 2026-09-19 — FEBEST Trading API compatibility fallback

- FEBEST publishes now route through the Seller Hub-editable Trading API path
  even when the global listing mode remains inventory.
- Trading AddFixedPriceItem serializes only unique Year/Make/Model compatibility
  rows first. If eBay still returns 21917122 (“All compatibilities are
  invalid”), it retries the atomic add without the compatibility block so the
  listing is published instead of being dropped; the fitment remains in the
  buyer-facing description.

## 2026-09-16 — B&I intake recovery and duplicate-folder protection

- B&I intake now resets only genuinely stale groups left in `processing` after
  a worker interruption, allowing the last folders to be retried and finalized
  instead of leaving the parent job partial forever.
- Drive-source provenance is stored on intake-created products. Repeated folder
  names from different Drive roots receive deterministic `BNI-` collision
  suffixes, so separate folders no longer overwrite or share one catalog row.
- Added the scoped `bi:repair` recovery command for the three authorized Drive
  jobs, including current duplicate-folder separation and category corrections;
  it never publishes to eBay.
- The repair is now idempotent for the listing-record source-row uniqueness
  constraint, materializes missing projections, and backfills evidence-based
  required `Model`/`Type` values. The scoped eBay readiness audit now
  accepts intake job IDs and exits after reporting; the three repaired jobs
  validated at 377/377 ready, 0 blocked, published=false.

## 2026-09-16 — Business & Industrial intake throughput

- The production B&I Drive intake worker now permits two concurrent root jobs. Image identity remains idempotent by intake job and source path, so retries do not duplicate already-ingested assets.

- **Faster visible drafts and catalog header controls (2026-09-16):** Public
  Drive intake now processes two folders concurrently, downloads four images
  per folder concurrently with bounded retries, and creates each folder's draft
  as soon as its complete image set is retained. Incomplete folders remain
  retryable instead of producing partial drafts. The shared catalog table now
  exposes direct column sorting and filters for MPN, category, condition,
  price/stock, images, import date, and publication status. Production also
  moved the three current Drive jobs and their 22 existing drafts from the
  Super Admin organization into the dedicated B&I workspace; no marketplace
  publication was performed.

- **B&I catalog isolation and tenant repair (2026-09-16):** Business &
  Industrial catalog publication joins now require an exact B&I vertical and
  organization match; legacy null-vertical/null-organization compatibility is
  retained only for Automotive. Image intake inventory mirrors now inherit the
  authoritative catalog product organization and match existing rows by
  organization + vertical + SKU. Production repaired 77 unambiguous historical
  B&I mirrors to their matching catalog-product organization; no marketplace
  publication was performed.

- **B&I publish-readiness repair (2026-09-16):** New image-intake drafts now
  persist dispatch location, shipping coverage, parcel dimensions/weight and
  units, enriched item specifics, a separate MPN (model fallback, then
  `Does Not Apply`), Type, and a normalized condition. Blank linked inventory
  values no longer mask populated catalog Brand/MPN/Type values. Added an
  idempotent backfill for all existing B&I catalog rows and their inventory
  projections; it performs no marketplace publication.

- **B&I exact-folder Drive intake and MPN/SKU preservation (2026-09-16):** Drive intake now processes every direct source folder with supported images, preserves decimal folder suffixes as part of the independent listing identity, generates `BNI-<exact-folder-name>` SKUs, keeps MPN in its dedicated field, retains all available folder images, and overwrites same-SKU enrichment in place without publishing. Automatic draft enrichment also runs for confidence-gated detections so the catalog receives the full source set for operator publishing readiness.


- **B&I catalog published status + backfill (2026-09-15):** `/business-industrial/catalog` was forcing Unpublished for operators with an empty store-access list (`AND 1 = 0`), even when live `ebay_listing_channels` and `listing_records."ebayListingId"` rows existed. Catalog search now keeps Published from live channels (including null vertical), `catalog_products.ebay_item_id`, and matching listing records. Successful eBay publishes stamp `ebay_item_id`. Historical live rows are repaired by `scripts/backfill-catalog-publication-status.sql`.

- **eBay 25002 core-fitment retry actually strips optional fields (2026-09-15):** Production FEBEST publishes (SKUs such as `1921-G01LH`) failed with Inventory error 25002 after the compatibility PUT and readback succeeded. European catalog trims/engines (`sDrive 18 d`, `BMW B47 D20 A`) and a `Submodel` property are not valid US Motors compatibility fields, and the documented retry was rewriting the same payload. Publish now retries once with unique Make/Model/Year only, omits `Submodel` from the Inventory API payload, and uses that reduced projection for offer refresh.

- **B&I catalog filter placement parity (2026-09-14):** The Business & Industrial catalog now follows Auto Parts placement with a horizontal quick-filter bar below search and a left-side advanced-filter drawer at desktop and mobile widths. Existing filter state, URL/session persistence, bulk actions, and catalog data are unchanged; no listings were published.

- **B&I intake identifiers and catalog navigation (2026-09-14):** Image-intake
  drafts now persist MPN separately and generate deterministic `BNI-` SKUs from
  the normalized base folder name; final numeric dot suffixes remain grouped as
  physical instances. Removed operator-facing model/token/cost details from
  intake responses and screens, made intake run/group lists independently
  scrollable, and added a desktop filter toggle plus contained sticky-header
  scrolling to the shared catalog workspace. No listings were published.

- **B&I bulk publish profile selection (2026-09-14):** The selected-listings
  publish dialog now loads the complete connected-store profile/policy options,
  lets the operator choose shared shipping, payment, and return profiles before
  a future publish click, and carries the selected names into each durable target
  for store-specific policy-ID resolution. This change does not submit or
  publish any listing by itself.

- **B&I eBay condition normalization (2026-09-14):** Preserved imported eBay
  condition ID 3000 as USED_EXCELLENT instead of collapsing it to ID 5000,
  which eBay rejects for categories such as Switching Mode Power Supplies.
  Publish projection validation now infers missing generic-used IDs and selects
  a supported condition from the live category policy within the same used,
  new, refurbished, or parts family.

- **B&I catalog publication state and policy selectors (2026-09-14):** Catalog
  rows now reconcile current and legacy live eBay records, expose Published,
  Unpublished, and Blocked filters, and provide a usable published-item URL.
  Bulk policy editing now uses complete connected-store shipping, payment, and
  return profile dropdowns instead of free-text inputs.

- **Temporary B&I publish bypass (2026-09-14):** Added the reversible
  `BUSINESS_INDUSTRIAL_ALLOW_UNAPPROVED_PUBLISH` switch for operator-led
  publishing. When enabled, the B&I UI and eBay publish endpoints do not
  require compliance approval, and multi-selected B&I records can receive bulk
  policy/profile edits; review records and other publishing safeguards remain
  unchanged.

- **Private S3 eBay image publishing fix (2026-09-14):** eBay Picture Services
  now receives private first-party S3 image bytes through the multipart
  `create_image_from_file` endpoint, while the durable source URL remains the
  cache key. This avoids eBay's failed anonymous fetch of private presigned
  URLs without making the image bucket public or persisting signed URLs.

- **B&I taxonomy hardening (2026-09-14):** Business & Industrial image intake
  now tries the AI category query first and then deterministic family/type
  query variants when eBay suggestions are too narrow. Every result is still
  verified as an eBay leaf and receives live item-aspect metadata; the fallback
  broadens search vocabulary but never invents a category ID. No marketplace
  publishing is performed by intake.

- **FEBEST pre-enriched import and source audit (2026-09-14):** Added the explicit `pre_enriched_febest_v1` pipeline mode, exact three-sheet server validator plus dry-run endpoint, draft-only collision-checked worker path, and upload UI selector. The deterministic FEBEST audit ingests 4,599 unique source rows, enumerates 20,102 official catalog items, captures official evidence for 4,591 products, applies the approved 30% AED markup with recorded Google Finance FX, and produces 533,612 accepted US-MVL fitment rows plus a separate 1,102,126-row review audit. The run remains DRAFT/BLOCKED for 886 products without accepted US-MVL mappings and 8 unresolved evidence/image rows; no production writes or eBay publishing were performed.

- **Fashion photos-first item workflow (2026-09-14):** Fashion Add Item now
  collects a complete garment photo set (camera, upload, or both) before
  optional identification. Existing OpenAI vision and storage services analyze
  all photos together, suggest Fashion category/attributes without inventing
  label data, preserve user edits on re-analysis, and keep photos when AI
  fails so manual entry still works. Category-aware clothing, footwear, and
  accessory fields persist on `catalog_products.vertical_attributes`. Listing
  text uses confirmed Fashion facts and reported defects. Auto Parts and
  Business & Industrial workflows are unchanged.

- **Public homepage redesign (2026-09-14):** Replaced the public `/` overview
  with an editorial, responsive commerce-operations story: illustrative
  product subjects for Auto Parts, Business & Industrial, and Fashion; a
  keyboard-operable intake/enrich/review/publish walkthrough; synthetic
  catalog statuses; FAQ accordion; mobile navigation; and workspace links.
  The page keeps branding overrides, existing protected routes, and the
  general sign-in/privacy destinations unchanged.

- **Light theme default (2026-09-13):** Workspaces now default to light
  (`data-theme="light"`, slate canvas, light browser `theme-color`). Fashion
  login and the shared first-login password page (including B&I) use the same
  light card pattern as B&I login. Dark remains available from Client Settings.
  Existing `client_settings.themeMode = dark` rows are migrated to `light`.

- **B&I mobile and cross-platform layout (2026-09-13):** Business & Industrial
  (and the shared catalog used by Fashion) now use a 16px type floor, notch
  safe-area padding, 44px touch targets, stacked phone toolbars, card catalog
  results below `lg`, and full-screen/bottom-sheet dialogs. Login, editor
  measurement+unit fields, stores, and publish/quick-view panels no longer
  force page-level horizontal overflow on ~360px viewports.

- **B&I Auto Parts layout alignment (2026-09-13):** Business & Industrial now
  uses the Auto Parts sidebar/drawer workspace chrome, shared page primitives,
  and catalog presentation patterns while keeping its server-backed catalog,
  editor payload, review, import, intake, store, incident, and permission
  rules unchanged. Overview Create listing opens `/business-industrial/listings/editor`.

> Fashion/B&I completion record (2026-09-10): see the vertical architecture, security, API, route, and setup documentation for the deployed workspace behavior and operational prerequisites.

- **B&I publish validation blockers (2026-09-13):** Recent
  `No targets passed validation` failures for `bniadmin` were caused by a missing
  merchant inventory location on the native-OAuth B&I store plus null catalog
  prices on most SKUs. Production now has `AE_Dubai` provisioned and mapped on
  all B&I marketplaces. Native policy sync and validate now auto-ensure an
  inventory location (same as SellerPundit). Publish/validation UI surfaces the
  real `errors`/`failures` detail instead of only the generic message. 72/77
  catalog rows still need a positive price before they can queue.

- **B&I catalog empty for multi-org admins (2026-09-13):** `bniadmin@realtrack.local`
  (and similar users with Super Admin + B&I membership) no longer land on the Super
  Admin organization when using `/business-industrial/*`. Login stores
  `mk_preferred_vertical`, org selection prefers the matching vertical workspace
  (owned B&I first), and `BusinessIndustrialShell` auto-selects the B&I workspace
  so catalog search scopes to the 77 B&I products instead of an empty Super Admin org.

- **B&I catalog publish readiness (2026-09-13):** Publish modal now loads
  shipping/return/payment profiles through the same `/stores/:id/profiles`
  path Auto Parts uses (with B&I account-policy fallback), defaults from the
  connected store marketplace mapping, and multi-store selection. Production
  B&I store config was marked dedicated (`ownerVertical` /
  `enabledVerticals`), catalog products were moved into the B&I workspace org
  with the connected store, and all 77 compliance reviews were approved so
  valid listings can enter the publish flow.

- **B&I catalog publish modal Auto Parts parity (2026-09-13):** The Business
  & Industrial publish modal now supports multi-store single-mode publishing
  (checkboxes, not radio), select all/deselect all, a profile source store
  selector when multiple stores are selected, and a wider `max-w-2xl` dialog
  to prevent policy selector clipping. Selected stores each receive the
  listing with shared connected-store policy and inventory-location overrides.
  The bulk mode uses each selected store's own synced defaults. This matches
  the Auto Parts `PublishModal` workflow while preserving B&I's server-side
  validation and durable queue architecture.

- **B&I Drive public-download compatibility:** The Drive pilot now uses each
  image's public `webContentLink` before the API media endpoint, allowing
  link-shared images with Drive security-update protection to be downloaded,
  converted to WebP, and processed on the server.
- **B&I draft score persistence:** Normalized 0–100 SEO/readiness scores to
  Catalog's 0–1 numeric ratio columns and serialize them back as percentages in
  the B&I API, preventing pilot draft creation numeric overflows.

- **eBay publish failure repair:** Motors publish now verifies a category as a leaf before creating the offer, persists the resolved category across `catalog_products` and SKU-linked `listing_records`, and uses the known publishable leaf `9886` when taxonomy is unavailable. Listing construction falls back from a missing historical source-listing row to the canonical catalog product, and non-Motors marketplaces no longer receive reconstructed Motors fitment rows. Duplicate errors are permanently classified as skipped when the referenced eBay item is already published in the same local account channel. Added the dry-run/apply/requeue maintenance script `scripts/repair-ebay-publish-failures.mjs` (including explicit SKU retry and known-duplicate reconciliation modes) for deterministic recent failures; account limits and recalled-item policy blocks remain explicitly classified instead of being blindly retried.

- **Automatic publish-readiness optimization:** Completed enrichment pipelines now durably enqueue the mandatory marketplace listing-optimization pass with an idempotent BullMQ job ID and retry backoff. This prevents eBay Motors publish attempts from reaching compatibility validation while every product is still missing structured Year/Make/Model fitment.

- **Pipeline category prevention guard:** Post-enrichment import now treats generated category IDs as untrusted and runs every product through `EnterpriseListingIntelligenceService.resolvePublishableCategory()` before catalog or listing upserts. Known Motors leaves are retained; unrelated, parent, and missing categories are deterministically remapped, checked through eBay Taxonomy when needed, and finally fall back to publishable leaf `9886`. The resolved category is written identically to `catalog_products` and `listing_records`, so pipelines cannot bypass category validation when mandatory optimization is pending. Bounded concurrency defaults to 8 via `PIPELINE_CATEGORY_GUARD_CONCURRENCY`.

All notable changes to this project are documented here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/). Add an entry under **Unreleased**
for every meaningful change (Continuous Documentation Protocol).

## [Unreleased]

- Catalog photo zoom now routes first-party S3 and supported NAPA images through
  the same-origin image proxy. Direct browser requests to the private S3 bucket
  returned 403, while the application image proxy serves the same asset.

- Fixed eBay publish SKU resolution so reviewed listing `customLabelSku` values
  take precedence over stale catalog SKUs, and catalog-only requests recover
  the persisted SKU instead of publishing with the internal product ID.

- **Jeep teardown image host repoint (2026-09-13):** Pipeline job `UPL-2026-000146` (`JEEP-2218-WHITE-*`, including `JEEP-2218-WHITE-RD13`) stored image URLs on the retired `solarrisebackupbucket.s3.amazonaws.com` host. Rows were repointed onto `solarrisebackupbucket-<account>.s3.amazonaws.com` with the same object keys. The objects already existed; Auto Parts serving failed because the live bucket policy only granted the app account `mhn/business-industrial/*`. That policy now also allows `mhn/catalog-images/*`, `mhn/temp/*`, `mhn/originals/*`, and `mhn/image-drive/*`. The live bucket had no CORS configuration, so Inventory Details browser `PUT`s failed as `S3 upload network error` on every SKU; CORS now allows the production frontend origins (`app.omnicoreholding.com`, `mhn.realtrackapp.com`, and related hosts) with `PUT`/`Content-Type`. Image mirroring treats the legacy hostname as an alias of the configured bucket. Maintenance: `scripts/repoint-s3-bucket-alias-urls.mjs`.


- **Publish build dependencies:** Added the safe eBay category util, `PublishRequest.vertical`, and validated fitment-source option required by the B&I listing builder.



- **B&I catalog condition and brand filters:** Business & Industrial facets now
  aggregate condition from `condition_label` when `condition_id` is null (the
  production B&I shape), and condition filters match either field. The sidebar
  exposes brand/manufacturer and condition alongside category, review status,
  stock, and populated B&I attributes. Results and quick view show condition
  and image counts; the publish modal no longer violates React hooks order when
  closed. Facet queries now build a fresh scoped QueryBuilder per aggregation,
  and category/condition `OR` predicates are fully parenthesized so they cannot
  escape organization/vertical filters and leak automotive facet values into B&I.

- **B&I connected-store publishing:** The Business & Industrial catalog publish
  dialog now loads synced policies from the dedicated connected eBay account,
  displays the selected store's fulfillment/return/payment profiles and
  inventory location, and sends those values through validation and the durable
  publish worker. Queued targets retain the selection so a stale catalog
  profile cannot replace the connected-store mapping.

- **B&I facet availability fix:** Corrected the shared catalog facet query for
  users with no accessible publication stores. It now returns populated product
  and vertical-attribute facets with an empty marketplace facet instead of
  emitting invalid PostgreSQL `IN ()` SQL and hiding every filter behind an
  error banner.

- **B&I catalog detail and publishing parity:** The shared Business & Industrial
  catalog quick view now hydrates the canonical product detail, displays every
  stored image in a primary viewer plus thumbnail strip, and opens the reusable
  full-screen lightbox with keyboard/arrow navigation and zoom. Added a
  B&I-specific account-aware publish dialog: single listings run the existing
  server validation and show blockers/warnings before enqueueing, while bulk
  selections target up to ten dedicated B&I stores and retain server-side
  approval/category/policy checks. Publish progress now shows target counts,
  daily capacity, and published/skipped/failed target states.

- **Catalog image delivery:** Fixed shared image URL normalization so only
  configured first-party S3/CDN hosts use the application proxy. Legacy or
  external S3 URLs from other buckets now remain on their source URL instead
  of being rewritten to the production bucket, while the account-qualified
  production bucket remains recognized and proxied instead of being loaded as
  a private direct S3 URL. This restores complete galleries across all catalog
  verticals after the bucket migration.
- **B&I catalog Auto Parts parity:** Reworked `/business-industrial/catalog`
  around the Auto Parts catalog header, actions, result density, summary, bulk
  operations, quick view, and filtered-result feedback. Added a first-class
  `validationStatuses` catalog query/facet and replaced empty or automotive
  filter fields with populated B&I facets derived from the production
  attribute contract (category family, manufacturer, model, MPN, inventory and
  shipping modes, voltage/frequency, mounting, origin, series, and enclosure
  rating). B&I rows now expose their manufacturer/model/category-family data
  and created date directly in the results table.
  Refresh now invalidates catalog, facet, and summary requests instead of
  replacing state with dependency-equivalent values. Deployed to
  `app.omnicoreholding.com` on 2026-09-13 and verified through container health,
  public-route, protected-API, and compiled-bundle checks.

- **Catalog facet reliability:** Fixed the shared vertical facet query to select
  JSON attributes with a stable alias, preventing the facet endpoint from
  failing and leaving every filter empty.
- **Catalog image reorder fallback:** Updated the shared gallery for wrapped
  layouts and added visible left/right controls so image order can be changed
  with drag, keyboard, or explicit buttons before saving.

- **Auto Parts catalog image save:** Fixed the Inventory Details modal to use the automotive listing image endpoints for reorder/remove and uploads instead of sending an automotive catalog-product ID to the vertical catalog patch route. The modal now reloads the persisted listing image order.

- **Shared catalog filter and publishing fixes:** Corrected category facet values so selected categories filter by their stable ID while remaining readable in active chips, made the end-date filter inclusive, and added loading skeletons, checkbox facets, facet search, collapsed secondary filters, and clear counts to the Fashion/B&I workspace. Publish jobs now stop polling on completed_with_errors and expose normalized per-target eBay error messages.

- **Shared catalog image ordering:** Replaced the quick-view arrow controls with the Auto Parts-style drag-and-drop image gallery. The first image is explicitly marked primary, keyboard reordering is supported, uploads are deduplicated between batches, and the saved order is shared by all verticals using CatalogWorkspace.

- **Auto Parts catalog navigation:** Corrected the sidebar Catalog target so it
  resolves to `/auto-parts/catalog` instead of duplicating the workspace prefix
  as `/auto-parts/auto-parts/catalog`.

- **Shared catalog workspace scope and publish UX:** Catalog search, facets,
  suggestions, inline edits, and CSV export now include the active organization
  when multiple workspaces are available. The filter panel exposes all server
  facet fields plus price/import-date filters, and publish actions are shown or
  gated according to the existing compliance approval requirement.

- **Shared vertical catalog parity:** Added canonical `/fashion/catalog` and
  `/business-industrial/catalog` workspaces with legacy `/listings` aliases.
  Fashion and Business & Industrial now use one server-side catalog_products
  search/facet/suggest contract with URL/session state, responsive filters,
  quick view editing, image upload/reorder/remove/zoom, bulk team/policy/delete
  actions, filtered or selected CSV export, publication summaries limited to
  authorized stores, and durable bulk-publish progress. New catalog mutations
  are audit logged, quarantine-safe, organization/vertical/team scoped, and
  protected by vertical catalog permissions. No schema migration was required.

- **eBay OAuth callback origin:** The B&I store connection flow now returns to
  the canonical `https://app.omnicoreholding.com` origin in production when
  `FRONTEND_BASE_URL` is unset, while preserving the local Vite callback
  default during development.

- **eBay OAuth authorize redirect:** The B&I store connection preserves the
  eBay OAuth-enabled RuName in `EBAY_REDIRECT_URI`; the RuName’s Accept URL
  must be updated in the eBay Developer Portal to the canonical production
  callback instead of the retired `mhn.realtrackapp.com` hostname.

- **B&I public Drive pilot and Luna enrichment:** Added a protected
  POST /api/business-industrial/image-intake/jobs/from-drive endpoint and
  frontend controls for a server-side full-root import. The worker processes every direct folder, retains all supported images, and converts images to WebP before S3,
  uses openai/gpt-5.6-luna-20260709 for vision plus listing copy, aggregates
  token/cost totals from ai_run_logs, and projects reviewable drafts into both
  B&I Catalog and shared Inventory. The pilot requires GOOGLE_DRIVE_API_KEY
  and never auto-publishes.

- **Vertical routing and authorization remediation:** Canonicalized the full Auto Parts workspace under `/auto-parts/*` with legacy redirects, protected every settings child route, required both inventory-view and listing-update permissions for inventory editing, preserved Fashion/B&I deep links, added shared permission-aware workspace switching and account replacement controls, and fixed B&I navigation visibility. Generic automotive catalog/listing/search APIs now enforce organization, vertical, store, and team scope—including ID/SKU mutations, exports, revisions, and sibling synchronization—with legacy NULL rows limited to a configured owner organization. Auto Parts login now asserts its backend permission, JWT query tokens are SSE-only, and logout revokes new token session IDs in Redis until expiry.

- **Public vertical landing:** Replaced the root redirect into Business & Industrial with a responsive public Omni Core landing page that explains the platform and links to the Auto Parts, Business & Industrial, and Fashion workspaces. Auto Parts authentication now returns to its explicit dashboard route, and the shared Auto Parts home navigation no longer loops back to the public landing page.
- **Business & Industrial routing:** Repaired the dedicated B&I route tree so the overview and child workflows render inside the B&I shell instead of showing an empty main area caused by unmatched nested absolute routes.

- **B&I comprehensive completion audit and deployment:** Completed the manual listing workflow with full edit hydration, HTTPS images, explicit category-supported eBay conditions, seller selection, live leaf-category search, required item specifics, the full validated technical/certification/lot/freight schema, correct per-target validation parsing, and terminal publish-job tracking. Aligned B&I manager store authorization across workspace and eBay APIs, made image-intake retries use unique queue attempts while preserving successful/draft-created groups, exposed failed-group retry and condition confirmation, hardened DTO limits, and added retry/eBay validation regression coverage. Deployed the isolated release `/home/ubuntu/realtrackapp-bi-complete-20260910-01` to `app.omnicoreholding.com` on 2026-09-10; Docker health, migrations, public routes, and authenticated B&I APIs were verified.

- **B&I AI image intake:** Added Image Drive-style folder upload for Business & Industrial, dot-suffix instance grouping, organization-scoped S3 assets, queued vision/OCR identification, verified eBay leaf-category/aspect resolution, confidence and warning review, Excel export, and one-click draft creation into the existing compliance/eBay publish workflow. AI never auto-publishes and unverified identifiers/specifications/prices remain manual-review items.


- **Omni Core vertical entry points:** The domain root `/` opens Business & Industrial. Auto Parts remains fully available at `/auto-parts` with `/auto-parts/login`; cross-workspace navigation is permission-aware.

- **Business & Industrial completion and Omni Core deployment:** Completed the dedicated B&I login/password-change flow, strict organization and vertical isolation, temporary-password user administration with dedicated-store assignments, full technical/serialized listing editor, import monitoring with retry/cancel/error reporting, seller policy/category metadata, publish-job/channel controls, verified eBay offer withdrawal with retry/escalation and release gating, and quarantine edit locks. Backend and frontend production builds pass; focused vertical/auth regression coverage is green. Deployed to `app.omnicoreholding.com` while preserving Automotive and Fashion behavior.

- **Omni Core rebrand:** Standardized user-facing login, shell, vertical workspaces, client-settings defaults, API metadata, AI provider metadata, policy labels, and privacy copy on “Omni Core”. Added an idempotent migration that updates only legacy default client-branding rows; internal package, database, storage, and legacy account identifiers remain unchanged for compatibility.

- **Fashion vertical workspace:** Added dedicated Fashion login/navigation, Fashion RBAC roles and server-side vertical permission gates, organization-scoped drafts and bulk import, private authenticity review/evidence, publish blocking until approval, local quarantine, Fashion store configuration, isolated eBay OAuth seller-account checks, and an idempotent Fashion admin seed command. Migrations and live deployment remain review-gated.

- **Business & Industrial vertical workspace:** Added a separate B&I login/navigation surface, explicit category-family and measurement-unit validation, inventory/lot and shipping fields, organization-scoped review, private serialized units, verified incident quarantine, dedicated eBay OAuth/publish routes, isolated RBAC roles, richer import mapping, focused validator tests, and an idempotent B&I admin seed command. The shared worker fails closed on approval, quarantine, category, or shipping gaps.

- **Production hostname cutover:** Updated the default CORS/WebSocket origins, privacy-policy link, operational scripts, and deployment documentation from mhn.realtrackapp.com to app.omnicoreholding.com. The live EC2 nginx site and TLS certificate were cut over separately.


- **Explicit eBay vertical pilots:** Added additive `automotive`, `business_industrial`, and `fashion` routing across catalog intake, pipeline jobs, publish targets, store configuration, category metadata, and Inventory API item groups. The `multi_vertical_catalog` flag remains disabled by default; automotive behavior and legacy jobs remain the safe fallback.

### Fixed
- **S3 image WebP preference:** Centralized frontend image URL handling now
  requests a sibling `.webp` object for S3/CloudFront JPEG, PNG, GIF, BMP, HEIC,
  and AVIF images. The public storage proxy redirects to the original image when
  that WebP object is unavailable, preserving reliable rendering and correct
  cache keys. Raw S3-capable image tags now use the same utility; external URLs
  and local previews are unchanged.

- **eBay compatibility publish fallback:** When eBay returns error `25002` stating that all compatibility rows are invalid after Inventory API readback succeeds, the publish retry now removes unverified optional Trim/Engine/notes fields, refreshes the offer projection, and verifies against the accepted core Make/Model/Year payload.
- **eBay Motors category mismatch prevention:** Publish enrichment now applies deterministic part keywords to legacy rows at the final boundary and persists the correction across the catalog and SKU-linked source listings. Coolant-hose listings resolve to live Car & Truck Motors leaf `33601` (`Coolant Hoses`) instead of a valid-but-wrong motorcycle `Radiators` leaf such as `177983`, preventing category-scoped compatibility rejection.
- **eBay inventory-location country guard:** Publish location resolution now treats `default`, `USA`, and other legacy US placeholders as invalid for this UAE account, accepts only an enabled UAE merchant location, and provisions/uses the required Dubai location `AE_Dubai` when needed. If eBay cannot verify or provision a UAE location, the publish fails closed instead of submitting a US location.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **eBay stale-offer recovery (superseded 2026-09-30):** The earlier retry purged
  the stale offer and item. Current code preserves the Inventory item and follows
  the confirmed-ended, exact-offer recovery described in the 2026-09-30 entry.

- **Pipeline Image Drive auto-attachment:** Bulk pipeline finalization now resolves manufacturer/OEM part numbers against Image Drive folders, replaces warehouse/bin placeholders, prepends matched CDN image URLs, preserves valid source URLs, updates listing and catalog image fields, and records match/link counts.
- **Image Drive thumbnail visibility:** Folder APIs now return CDN URLs for generated thumbnail keys, and raw Image Drive thumbnails are routed through the backend image proxy.

- **eBay publishing validation:** Publish requests now supply `UPC: Does not apply`
  when a source row has no barcode, omit status-blind legacy fitment rows that
  are not proven valid in the active MVL, and replace stale generic Engine
  categories on non-engine parts with the verified Motors leaf `9886`. The
  image sanitizer expands the known PartsFinder `{col}` primary-image template
  and rejects unresolved URL templates before eBay Picture Services sees them.

- **Existing Febi/Lemforder gallery backfill:** Added the guarded
  `backend/src/scripts/backfill-brand-images.ts` maintenance runner. It keeps
  one shared resolution-aware source image in existing listing/catalog records,
  revises published Inventory API listings and discovers/revises unmapped
  legacy published eBay item IDs through Trading API, read-backing each result
  to require exactly one image. Dry-run is the default and apply writes a JSON
  backup before any database mutation.

- **eBay publish worker split-brain and image resilience:** Production deploys
  now remove stale Compose one-off backend containers and verify that only
  named Compose backend consumers remain. eBay Picture Services retries
  transient upload failures, skips an invalid source image when other images
  remain usable, and preserves fail-closed behavior for fatal errors. Publish
  retry classification now treats Inventory-managed `21919474`/`21919233`,
  policy restrictions, category/condition failures, and SKU collisions as
  permanent instead of retrying them as transient outages. Added the
  job-scoped, dry-run-by-default `scripts/requeue-ebay-publish-job.mjs` so
  incident recovery cannot accidentally sweep unrelated SKU/date ranges.
  Production Redis now uses BullMQ-safe `noeviction` instead of an LRU policy.

- **Organization-wide publishing access:** All RBAC roles now retain the
  listing/channel/eBay publish permissions, active users receive all-store
  access, and new users inherit the same access. Inactive users remain blocked.

- **Recent eBay publish failure recovery:** SellerPundit `21919474` and legacy
  compatibility-limit `21919233` failures now fall back to the direct Inventory
  API / treat the unsupported Trading projection as non-fatal after exact
  Inventory readback. Account-scoped SKU collisions can reclaim only remote
  unpublished orphans with no local channel; live or locally-owned items still
  fail closed. The retry path preserves the canonical title, images, policies,
  fitment, and compatibility rows.

- **FEBI/Lemförder image selection:** Catalog imports and eBay publish resolution now retain one primary image for FEBI/Febi Bilstein and Lemförder products. When eBay URLs expose dimensions, the highest-resolution candidate is selected; otherwise the source order is preserved. Published-listing API responses and future mirrors apply the same rule so redundant FEBI galleries do not reappear in the application view.

- **Add Part production repair hardening:** The audited repair runner now
  excludes confirmed warehouse-bin-only location flags, persists successful
  effective `BLAP-` SKU and eBay offer/listing pointers transactionally, retries
  eBay error `25604` availability propagation with a bounded delay, and safely
  cleans up only unpublished/no-listing partial alternate-SKU artifacts created
  by the failed attempt. A targeted `--channel-id` audit can verify a repaired
  channel without rerunning the full report.

- **Pipeline script lookup in containers:** `/pipeline` no longer resolves the
  enrichment script to `/scripts/ebay-enrichment-pipeline.mjs` when
  `PIPELINE_PROJECT_ROOT` is unset or stale. Pipeline upload, output, resume,
  and image-enrichment paths now select a configured root only when it contains
  the script, then fall back to the current working directory (`/app` in Docker)
  or its parent (`backend/` local development).

- **eBay account-scoped SKU collision and publish projection drift:** Direct
  and SellerPundit publish paths now fail closed when a remote SKU cannot be
  proven to belong to the local channel, then verify title, description,
  image count, policy IDs, location, and compatibility after eBay reports
  success. Canonical `BLA-<suffix>` conflicts now use the deterministic,
  postfix-free `BLAP-<suffix>` alternate only after an account-scoped
  availability check; if it is also occupied, publishing remains blocked.
  Fresh-SKU compatibility recovery now requires an explicitly supplied
  canonical inventory item and will not copy an untrusted remote item. The
  read-only maintenance audit is
  `backend/src/scripts/audit-add-part-ebay.ts`; it scopes to individual
  `listing_records.origin='add_part'` listings and excludes FEBI/Lemförder.

- **Inventory-managed compatibility repair:** eBay Trading `ReviseItem` error
  `21919474` is now treated as a non-writable legacy projection for
  Inventory-managed listings. Normal publishing refreshes the Inventory offer
  instead of attempting Trading `ReviseItem`; Inventory compatibility and offer
  readback remain authoritative, while unrelated Trading API failures in the
  explicit repair path still fail closed.
  Added the dry-run-by-default `backend/src/scripts/repair-add-part-ebay.ts`
    runner with audited scope, canary offset, canonical identity checks,
    per-store failure accounting, and fresh/noncanonical SKU exclusions.

- **Canonical recovery for fresh Add Part SKUs:** Added the dry-run-by-default
  `backend/src/scripts/repair-add-part-fresh-ebay.ts` utility. It rebuilds
  noncanonical channels from the reviewed local source using deterministic
  `BLA-<suffix>` → `BLAP-<suffix>` SKUs, verifies the complete eBay projection
  before changing local pointers, and never treats the remote item under the
  old SKU as canonical content.

### Changed
- **NAPA catalog images:** Official NAPA media URLs now load through a same-origin backend proxy with numeric image ID and preset validation. Nginx caches successful image responses for 30 days.

- **Add Part SKU namespace:** New automatically allocated Add Part and
  warehouse-intake SKUs now use `BLAP-<sequence>`. Existing `BLA-` source SKUs
  remain unchanged, while legacy BLA conflicts continue to use the deterministic
  `BLAP-<suffix>` eBay fallback; unrelated or already-occupied BLAP collisions
  remain blocked rather than overwriting an active remote listing.

- **eBay-hosted listing images:** The common eBay publish boundary now uploads
  non-eBay-hosted source images to eBay Picture Services through the Media API
  before invoking direct Inventory API or SellerPundit publishing. Hosted URLs
  are cached per eBay store in `ebay_hosted_images`, and a hosting failure
  fails that store's publish instead of leaving an AWS S3 dependency on the
  live listing. Added migration `1790100000000-CreateEbayHostedImages`.

- **eBay compatibility stale-row prevention:** Publishing treats the
  catalog's validated fitment as the only compatibility source. It explicitly
  replaces/deletes Inventory API SKU compatibility, verifies the exact rows,
  refreshes Inventory API offers, and withdraws a listing when live readback
  cannot be verified. Explicit legacy repair uses Trading API `ReviseItem` with
  `ReplaceAll=true`. Added the serial repair utility
  `backend/src/scripts/repair-ebay-compatibility.ts` for current Motors
  channels and their published-listing mirrors.

- **eBay stale-fitment repair completion:** Audited all current published
  Motors channels matching the source-empty/rejected-fitment pattern and
  repaired their sibling store channels as well. The repairer now has a safe
  default candidate query, explicit `--sku`/`--sku-list` sibling scope, exact
  Inventory + buyer-facing Trading readback, and a fresh-SKU recovery for eBay
  catalog projections that survive same-SKU replacement. Fresh recovery
  publishes neutrally with catalog-product details disabled, restores seller
  title/aspects only after zero-row verification, and marks genuinely ended
  listings ended locally. Production audit completed with zero remaining
  default candidates.

- **Durable pending-fitment publishing:** Added a BullMQ-backed workflow that
  reprocesses every pending catalog fitment with forced MVL validation and then
  synchronizes only validated rows to published eBay channels. Empty,
  rejected, and review-only results are skipped; the queue is durable across
  backend restarts. Enqueue with
  `backend/src/scripts/queue-pending-fitment-publish.ts --apply`.

- **BullMQ Redis safety:** Documented and enforced the Compose Redis
  `noeviction` policy for durable background queues; the production Redis
  runtime was corrected from the legacy `allkeys-lru` setting without
  restarting the active queue.

- **eBay Inventory location reconciliation before publish:** The final eBay publish path now verifies the configured merchant location against the seller's live Inventory API locations before creating an offer. Disabled or missing keys are replaced with an enabled existing location or a provisioned Dubai `AE_Dubai` location, with a short per-store cache to avoid one lookup per listing; repaired marketplace defaults are persisted. This prevents eBay error 25002 (`Location information not found`) when a database key survives deletion or disablement on eBay. Deployed to the production backend on 2026-08-21; Superior Auto Parts is ready for a safe retry.

- **Published-listings sync prune timeout fix (Blackline/SalvageA large stores):** The post-upsert prune step (`markUnseenActiveAsEnded`) was aborting the whole sync with `canceling statement due to statement timeout` on large bloated mirrors (Blackline: 150k active rows across a 1.5GB / 78k-block heap). The `find()` filtered active rows with only the single-column `idx_epl_account` index → a lossy bitmap heap scan reading 88k blocks (~690MB) took ~58s, exceeding the pool's 30s `statement_timeout` (set in `app.module.ts` `extra.statement_timeout`) — and this fired *after* the 124k-row upsert loop had already finished, so every sync since Aug 7 failed at the very end. Fixes: (1) added partial composite index `idx_epl_active_acct_mp_item (ebay_account_id, marketplace_id, ebay_item_id) WHERE listing_status = 'active'` (migration `1790000000000`) so the prune read can be an index-only scan; (2) rewrote the prune to select only index-covered columns + batch-UPDATE unseen rows by `ebay_item_id` via the `uq_epl_account_item` unique index (no full heap scan), wrapped in a transaction with `SET LOCAL statement_timeout = 300s` + `work_mem = 64MB` so it is resilient to heap-bloat / stale visibility maps; (3) ran `VACUUM (ANALYZE, PARALLEL 0)` on the production `ebay_published_listings` table (reclaimed 86,917 dead tuples). Files: `backend/src/published-listings/services/published-listings-sync.service.ts`, `backend/src/migrations/1790000000000-PublishedListingsActiveAcctMpItemIndex.ts`.

- **All users can publish to all stores:** Publish-related permissions (`listings.publish`, `listings.approve`, `listings.revise`, `channels.publish`, `ebay.publish`, `published_listings.sync`, `published_listings.manage`, `published_listings.bulk`) now default to `READ_ONLY` — granted to every human system role (super_admin, admin, manager, staff, supervisor, catalog_manager, listing_manager, ops_user, listing_user, viewer). The machine role `api_published_listings_reader` remains read-only. `listings.delete` and `listings.price_override` stay restricted. On the US production instance, all active users were also set to `store_access_all = true` so the store-access gate no longer scopes them to assigned stores. Applied via `permission-registry.ts` (rebuilt backend image) + direct `role_permissions` insert for the customized `staff` role (skipped by boot-sync). See `docs/architecture/AUTH_RBAC.md` → Publish policy.

- **All users can upload to pipelines and receive output listings:** `pipeline.run` now defaults to `READ_ONLY` (all human roles), so every user can upload files via `POST /api/pipeline/upload` and submit single listings. Previously `READ_WRITE` excluded viewer, listing_user, and supervisor. Combined with `pipeline.view`/`pipeline.export` (already `READ_ONLY`) and `store_access_all = true`, users who upload see their own pipeline jobs, can download output templates, and the imported `listing_records` are visible in the Listings/Catalog views (store filter bypassed). Applied via `permission-registry.ts` rebuild; boot-sync added the perm to the three non-customized roles (viewer, listing_user, supervisor). The customized `admin`/`staff` roles already had `pipeline.run`.

- **Cross-store publish fix (profile name fallback):** When a listing's profile name (e.g. "BLAP shipping policy 3 KG") doesn't exist on the target store's eBay account, the publish flow now falls back to the marketplace default policy IDs with a warning log, instead of throwing `BadRequestException`. This enables publishing listings created for one account to a different account that doesn't have matching policy names. Previously the publish was blocked. Fix in `ebay-publish.service.ts:1508-1548`. Only throws if no default policy is set either.

- **Org-role publish gate removed:** `EbayIntegrationPermissionsService.canPublishListing()` now returns `true` for all organization member roles (was `owner`/`admin`/`editor` only). The RBAC `@RequirePermissions('ebay.publish')` check is the sole gate. Also added `sales@superiorcarautoparts.com` to the Super Admin organization (was missing org membership entirely).

- **Southern Cross policy sync:** Synced 25 business policies (20 fulfillment + 2 payment + 3 return) for the "K. Southern Cross Auto Parts - AU" eBay account from the eBay Account API. The account previously had zero policies in `ebay_business_policies`, blocking all direct publishes.

- **eBay pagination infinite loop fix:** The `EbaySellAccountApiService.listPaged()` and `listInventoryLocations()` methods had `for (;;)` loops that could hang indefinitely. The eBay Account API has a quirk: when `offset === total`, it returns the first page again instead of an empty page. If an account had exactly a multiple of `limit` (20) policies, the loop never broke, causing the policy sync to hang for all accounts. Fix: read the `total` field from the API response and break when `offset + batch.length >= total`. Added `MAX_PAGES` guard (50 for policies, 20 for locations) as a safety net. This fixed the systemic policy sync hanging that affected all 12 eBay accounts.

### Added
- **Recursive Image Drive folder upload:** The Image Drive page now accepts drag-and-drop or folder selection for nested image trees. Browser-relative paths are uploaded in existing 50-file multipart chunks; backend path validation maps the deepest likely part-number directory to a linked Image Drive folder, preserves nested paths, keeps unmatched images under the top-level upload folder, queues variants, and makes retries idempotent. Pipeline finalization records Image Drive match counts and fills missing listing and catalog-product image fields without overwriting existing images. API: `POST /api/image-drive/upload-folder`.

- **Image Drive v2 — Google Drive-style file manager:** Complete redesign of Image Drive from a flat part-number lookup table to a folder-based file browser backed by S3. New `image_drive_folders` table with name, S3 prefix, and optional linked part number; redesigned `image_drive_assets` table with folder FK, resize variant keys (`s3_key_thumb`, `s3_key_medium`), dimensions, and blurhash. Upload flow generates `_thumb` (200px) and `_medium` (800px) WebP variants via existing `storage-thumbnails` BullMQ queue (new `generate-drive-variants` job type). Auto-attach: listings auto-attach images from folders whose name matches or whose `linked_part_number` matches. Frontend: folder grid with thumbnail mosaics, file grid/list view, breadcrumbs, create/rename/delete folders, drag-drop upload with auto-create folder option, part number linking UI. API: `/image-drive/folders` CRUD, `/image-drive/folders/:id/files`, `/image-drive/folders/:id/upload`, `/image-drive/upload` (auto-create), `/image-drive/lookup/:partNumber`, `/image-drive/lookup` (batch), `/image-drive/search`, `/image-drive/stats`. Removed auto-record-on-upload from `StorageController` and `SingleListingFormService` (images are now managed exclusively through Image Drive UI).

- **Image Drive enhancements:** Search bar for searching folders by name/part number. Sort options (name, date, size) for folder list. File preview lightbox (via `ImageZoom`) — click any image to view full-screen with zoom and navigation. Copy CDN URL button on file cards (grid + list views). Download file action on file cards. Bulk select mode with bulk delete for files. Pagination controls for file lists (50 per page). Upload button available at root level with auto-create folder flow. New backend endpoints: `GET /files/:id` (file details), `POST /files/bulk-delete` (bulk delete). New `StorageService.copyObject` and `moveObject` methods for S3 object management.

- **Filter state lost on navigation:** Filters, search, sort, and pagination now persist via `sessionStorage` across SPA navigation. Enhanced `useUrlFilters` hook with optional `storageKey` parameter — URL params take priority for bookmarked/shared links, sessionStorage provides fallback for back/forward navigation. Applied to all 9 filtered pages: Catalog, Inventory, Pipeline, Published Listings, Orders, Notifications, Motors Dashboard, Review Queue, Audit Trail. Catalog `ActiveFilters` (25 fields) additionally persisted via `useSessionState` hook.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Image Drive folder drag-and-drop:** Bound the browser's `webkitGetAsEntry()` call to its `DataTransferItem` and handle `dragenter` so dropped folders are read reliably by Chromium instead of failing before the upload request is sent.

- **S3 orphan image cleanup & root-cause prevention:** Audited 1,106,359 S3 objects under `mhn/` against all DB references (`image_assets`, `catalog_products.image_urls`, `listing_records.itemPhotoUrl`, `master_products.image_urls`), including derived variants (`_thumb`/`_sm`/`_medium`/`_lg.webp`). Found and deleted 170,418 truly orphaned objects (~51 GB) across `temp/` (16K), `catalog-images/pipeline-images/` (117K), `catalog-images/c61dfa85.../` pipeline UUID (26K), `catalog-images/inventory/` (7.5K), and others. Root cause: the intake form (`single-listing-form.service.ts:390`) set `listingId` on `image_assets` rows without calling `confirmUpload()` to move the S3 object from `temp/` to `originals/`, so the CleanupProcessor's orphan filter (`listingId: IsNull()`) never matched them. Fixes: (1) `CleanupProcessor` now has a third pass that finds temp/ assets with `listingId IS NOT NULL` and moves them to `originals/` via `confirmUpload()`; (2) `SingleListingFormService` now moves S3 objects from `temp/` to `originals/` when setting `listingId`; (3) `StorageService.buildDurableKey()` added as public wrapper for `withKeyPrefix()`; (4) healed/ key prefix bug fixed — `healIfReferenced()` now uses `buildDurableKey()` so healed objects land at `mhn/catalog-images/healed/...` instead of outside the prefix; (5) S3 lifecycle policy applied: `mhn/temp/` objects auto-expire after 3 days as a safety net. Also backfilled `listing_records.itemPhotoUrl` from `catalog_products.image_urls` (27,343 rows populated, 900 remain NULL with no matching product). Removed 943 broken `catalog-images/healed/` URL references from `catalog_products.image_urls`.

- **Catalog/inventory image loading speed (on-demand variant self-healing):** Catalog listing thumbnails and inventory detail modal images were still loading slowly because many catalog images were missing their responsive variants (`_thumb`/`_sm`/`_medium`/`_lg.webp`). When `OptimizedImage` requested a missing variant it 404'd, then fell back to the full-size original (up to 8 MB) — a double request plus a multi-MB payload per image. Root cause: the Aug 5 variant backfill marked products done immediately after queueing (before generation completed); a Redis restart (~22 h uptime) lost the pending/completed BullMQ job state; and `mirrorRemoteImages` `skipExisting` doesn't re-queue variant generation for already-mirrored images, so post-backfill imports stayed variant-less. Fix: (1) the `/api/storage/serve/{key}` endpoint now generates a missing variant on demand from the original (probes extension → `processImage` generates all four variants → streams the requested one), bounded to 4 concurrent Sharp generations with per-original in-flight dedup — one request succeeds directly, no 8 MB fallback, then nginx caches it 30 d; (2) `storage-thumbnails` queue gets `defaultJobOptions` with `removeOnComplete`/`removeOnFail` (1-day age) so `jobId` dedup no longer blocks re-queues after a Redis restart or re-import; (3) `scripts/check-and-backfill-variants.js` now sets `removeOnComplete`/`removeOnFail` on its queued jobs to avoid Redis bloat. Backfill run (DESC `createdAt` = upload-time descending) queued 459 missing images (1836 variant files), 0 failures. Verified: recent product variants 5 KB thumb / 35 KB medium / 70 KB lg (vs 7 MB original), 0.04–0.14 s load. Files: `backend/src/storage/storage.controller.ts`, `backend/src/storage/storage.module.ts`, `scripts/check-and-backfill-variants.js`.

- **Catalog/inventory image loading speed (nginx-cached image proxy):** Catalog listing thumbnails and inventory detail modal images were loading slowly or not appearing, especially for distant users. Root cause: the frontend loaded images directly from S3 (`solarrisebackupbucket.s3.amazonaws.com`, us-east-1) — a separate DNS/TLS connection per browser session, with ~250-400ms RTT for non-US users and no edge caching. Fix: (1) `toProxyUrl()` in `src/lib/imageUrl.ts` now rewrites our S3 image URLs to `/api/storage/serve/{key}` proxy paths, so the browser reuses its existing connection to the app origin instead of opening a new one to S3; (2) the host nginx config for `mhn.realtrackapp.com` now includes a dedicated `location /api/storage/serve/` block with `proxy_cache` (30-day, 1 GB, `proxy_cache_use_stale`) — first request fetches from S3 through the backend (cache MISS), all subsequent requests are served from the nginx cache on the EC2 host (cache HIT, ~16ms vs ~100ms direct S3); (3) gzip was enabled on the host nginx (was commented out, so JSON API responses were uncompressed); (4) duplicate nginx server blocks were cleaned up. The OptimizedImage fallback chain was also simplified to remove dead code (the inner proxy retry is now unreachable since `toProxyUrl` already routes through the proxy). Verified: `X-Cache-Status: MISS → HIT`, 50/50 concurrent requests succeed on cold cache, 16ms cache-hit TTFB. Files: `src/lib/imageUrl.ts`, `src/components/ui/OptimizedImage.tsx`, `/etc/nginx/nginx.conf`, `/etc/nginx/sites-available/mhn.realtrackapp.com`.

- **Image proxy rate limiting (429 Too Many Requests):** The `/api/storage/serve/` endpoint had `@SkipThrottle()` which in NestJS throttler v6 only skips the `default` throttler — but this app uses named throttlers (`short`, `medium`, `long`), so it skipped nothing. On a cold cache with 25+ concurrent image requests, 33 out of 50 got 429 (the `short` limit is 10/s). Fix: changed to `@SkipThrottle({ short: true, medium: true, long: true })` in `backend/src/storage/storage.controller.ts:392`. Verified: 50/50 concurrent requests now succeed on cold cache. This was the root cause of "images not showing" on page load.

- **Image Drive folder rename S3 prefix bug:** Renaming a folder now correctly moves all S3 objects (original + thumb + medium variants) from the old prefix to the new prefix, and updates all asset records with the new S3 keys and CDN URLs. Previously, renaming a folder only updated the DB prefix, leaving existing assets pointing at stale S3 keys.
- **Image Drive delete confirmation:** Folder and file deletes now require confirmation via `window.confirm()` dialog before proceeding.

- **Ops script: force-redo Browse API + MVL for all warehouse-intake parts:** `scripts/redo-warehouse-intake-part-identification.cjs` re-enqueues `auto-enrich` (force) for every `sourceFileName='warehouse-intake'` listing with a manufacturer/OEM part number, regardless of current `enrichmentStage`, re-running both `PartIdentificationService.identifyAndCorroborate()` (Browse API brand+MPN corroboration) and `EbayMvlService` fitment validation for each. Relies on the existing in-process Browse API token-bucket (2 req/s, shared across the `inventory` queue's `concurrency: 2` workers) plus 429 backoff for rate-limit safety; `DRY_RUN=1` prints a candidate count and rough Browse API call estimate before anything is enqueued so volume can be checked against the eBay app-token daily quota first. Companion `scripts/check-warehouse-intake-redo-progress.cjs` reports live progress (read-only) by grouping the same candidate set by `enrichmentStage` (not-started/vision_lookup/enrichment/completed/needs_review/failed) plus BullMQ `inventory` queue counts.
- **Editable SKU in inventory/catalog detail modals:** Part Detail (`InventoryDetailModal`) supports inline SKU edit (same pattern as location). Catalog quick-view edit mode includes SKU; `PUT /api/listings/:id` with `customLabelSku` renames the linked `catalog_products.sku` and US/AU/DE sibling listings, rejecting collisions.
- **Catalog table serial numbers:** Always-on `#` column with continuous numbering across pages (`page * pageSize + index + 1`) for the current filtered result set.
- **PartsBazar360 published-listings contract:** Reader-safe `GET /api/published-listings/stores` + `GET /api/published-listings/sync-status` (no `stores.view` required). Detail payloads now include `descriptionHtml` / `descriptionText`, ordered large `imageUrls` + `images[]`, `brand` / `mpn` / `oeNumbers`, and `salvageDetails`. Trading GetItem enrichment persists description + item specifics into the mirror (budget default `PUBLISHED_LISTINGS_ENRICH_MAX_PER_SYNC=500`). Health flags: `missing_description`, `sync_stale`; sync-status surfaces `store_sync_failed` / `empty_active_mirror`. Stable list pagination via secondary `id` sort. Docs: `docs/operations/api-users.md`.
- **Bounded listing-page scrape enrichment (no Trading):** When `PUBLISHED_LISTINGS_SCRAPE_ENRICH=1`, thin published listings can be backfilled from the public `listingUrl` HTML (gallery / description / specifics / fitment) after Browse. Detail on-demand via `PUBLISHED_LISTINGS_ON_DEMAND_ENRICH=1` (skips Trading). `PUBLISHED_LISTINGS_SKIP_TRADING_ENRICH=1` avoids GetItem while usage limits are hot. Browse now also maps `localizedAspects` → `itemSpecifics`.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Corrected inventory/catalog photo updates appeared not to upload:** `StorageService.mirrorRemoteImages` wrote durable copies under deterministic `catalog-images/{namespace}/{index}` keys. Inventory “Attach photos” only mirrors the *new* batch (always starting at index 0), so a corrected second upload overwrote the same CDN URL as the first photo; `updateListingImages` then deduped it away (`if (!merged.includes(url))`). Catalog replace-at-index hit the same trap via `PIPELINE_MIRROR_SKIP_EXISTING`. Keys are now hashed from the source URL/temp key so a new photo always gets a distinct durable URL while same-source pipeline re-runs still skip. Regression: `storage.service.spec.ts`.
- **Catalog edit version conflict looked like a hard error:** Saving price + shipping could hit optimistic-lock `409` and show a red "modified since you loaded it" banner. Save now puts the listing first (then catalog), auto-retries once with a fresh version, and shows a calm amber notice asking to save again if needed.
- **Catalog edit: shipping saved but price stayed $100:** Selecting an eBay store in `CatalogInventoryDetailModal` re-ran the draft init effect (`selectedStoreId` dep) and wiped in-progress price/qty edits before save. Shipping still persisted because policy state lived in a separate `profiles` object. Fix: seed the field draft once on entering edit mode; apply store policy defaults without resetting `initialProfiles` or the draft; also map product-detail inline `price` → API `startPrice`. Live proof: BLA-18758–18762 (2026-07-23) revisions show shipping updated while `startPrice` remained `100.00`.
- **Salvage / EU listing URLs returned German (or FR/IT) titles:** Trading often stored `ebay.de` / `ebay.fr` listing URLs for SalvageA international listings. Enrichment now treats non-English eBay hosts as needing locale repair, always fetches Browse US + scrapes `ebay.com/itm/{id}`, and persists English `title` / `description` plus an `ebay.com` `listingUrl`. Trading GetItem is skipped during locale repair so marketplace-local text is not re-applied.
- **English list-feed backfill (PartsBazar360):** Ops script `scripts/backfill-published-listings-english.cjs` walks active buyable rows with EU `listing_url` hosts. Browse US worked until quota exhaustion; public `ebay.com` scrape returns **403 from EC2**. Fallback: `scripts/backfill-published-listings-english-translate.cjs` translates stored titles via OpenRouter (`gpt-4o-mini`) and rewrites `listing_url` to `ebay.com` (no Browse). Production translate run: SalvageA then Blackline. Log: `/tmp/english-backfill.log`.
- **Published-listings feed wiped by policy/order sync watermark collision:** `connected_ebay_accounts.lastSuccessfulSyncAt` is the live hard-gate watermark for `GET /api/published-listings`, but eBay policy sync, SellerPundit policy sync, Inventory listing sync, and order import all stamped it to `NOW()` — pushing the watermark ahead of every mirror row and returning `total: 0` for Blackline/Salvage despite tens of thousands of active rows. Those writers no longer touch the field (only a successful full Trading published-listings sync may). Production remediation: rolled Blackline/SalvageA watermarks back to `MIN(active last_synced_at)` (API totals 83,986 / 24,899 / default 108,885) and slowed `PUBLISHED_LISTINGS_SYNC_CRON` while Trading API usage limits are exceeded. (A correlated SQL self-heal was tried then removed — it statement-timed-out on ~100k-row mirrors.)
- **Published-listings API feed restored after hard-gate wipe-to-zero:** Targeted `listingIds` syncs were advancing `connected_ebay_accounts.lastSuccessfulSyncAt` without refreshing the rest of the live set, so the active hard-gate (`lastSyncedAt >= watermark − 6h`) hid Blackline + Salvage and the default reader total dropped to `0`. Production watermarks were rolled back to each account’s `MIN(active last_synced_at)`; partial syncs no longer advance the live watermark (only a successful full Trading fetch may).
- **Published-listings `status=active` hard-requires non-zero quantity:** Default/active feed is buyable offers only (`quantityAvailable > 0`). Zero-qty live rows stay `listingStatus=out_of_stock`; `quantityMin=0` / `lowStock=out` no longer reintroduce them under `status=active`.
- **Listing soft-delete contract made explicit (simple delete + re-import):** Soft-delete hides that listing row and it stays deleted. Pipeline matches active SKUs only (`deletedAt IS NULL`); re-uploading the same donor INSERTs a **new** listing for that SKU and never `recover()`s the soft-deleted row. Routing extracted to `pipeline-listing-routing.util.ts` with regression tests.
- **Mercedes C350 title/fitment corruption → eBay "All compatibilities are invalid" (pipeline `7b7cb423`):** Source titles like `Mercedes-Benz s C350` were parsed as model `s`, then loose MVL `pickCanonical` / sibling expansion rewrote the model to classic numeric `170`, which structured title composition wrote into `optimized_title`. Fitment discovery preferred that optimized title, locking the loop; publish preferred status-blind `fitment_data` that still carried soft-invalid rows, so eBay rejected every compatibility PUT. Fix: harden `extractMakeModelFromTitle` (skip junk tokens, prefer series codes), require exact-only canonicalization for short MVL queries, prefer source titles for discovery, write only `valid` rows into `fitment_data` with status tags, and select publish fitment from valid `fitment_rows` (omit `needs_review`/`rejected`; empty fitment still allowed). **Follow-up:** US Motors MVL uses series models (`C350`), not European `C-Class` — repaired pipeline fitment/titles to `C350` and stopped applying platform Class aliases into discovery fitment rows. Files: `extract-make-model-from-title.ts`, `fitment-mvl.util.ts`, `platform-generation.util.ts`, `ebay-mvl*.ts`, `fitment-discovery.service.ts`, `listing-builder.service.ts`, `ebay-publish.service.ts`, `scripts/lib/platform-generation.mjs`.

### Added
- **Gemini title slots for Position + Part Name:** Pipeline GridX titles still follow `[Year Range] [Make] [Model/Generation] [Position] [Part Name] [OEM Part Number] OEM Used`, but **Position** and **Part Name** are now batched through OpenRouter `google/gemini-3.1-flash-lite` (heuristic `extractPosition` / `cleanPartName` remain fallbacks). Enterprise US/AU optimization uses the same lane via `TitlePositionPartNamePipeline` and assembles titles with `buildStructuredEbayTitle`. Year/Make/Model/OEM/`OEM Used` stay deterministic. Env: `PIPELINE_TITLE_SLOT_*`, `TITLE_POSITION_PART_NAME_*`.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Manual listing title edits reverted after save:** Catalog product PATCH always synced *every* field onto matching `listing_records`, including `title`. The inventory/catalog editors saved a corrected title only onto the listing row, so the next brand/image/country PATCH (or a same-save brand+title edit) stomped the listing title back to the stale `catalog_products.title`. Sync now writes only fields present in the PATCH DTO, uses `update()` so listing `@VersionColumn` is not bumped mid-save, and the editors also persist title onto the catalog product. Files: `catalog-product.service.ts`, `CatalogInventoryDetailModal.tsx`, `CatalogProductDetail.tsx`.
- **Trading rate-limit sync no longer wipes active listings:** When GetSellerList/ActiveList threw (e.g. eBay usage limit), sync treated the empty result as a live set, pruned every active row to `ended`, and advanced `lastSuccessfulSyncAt` — Salvage went to API total 0. Full sync now skips prune + watermark update unless Trading returns a successful live fetch (`liveFetchOk`).
- **Published listings API defaults to Blackline + Salvage, active, in-stock only:** Omitting `storeId`/`storeSlug` now scopes results to [blacklineusedautoparts](https://www.ebay.com/str/blacklineusedautoparts) + [salvagea](https://www.ebay.com/str/salvagea) (`storeSlug` default `salvagea,blackline`, overridable via `PUBLISHED_LISTINGS_DEFAULT_STORE_SLUGS` or `storeSlug=all`). Active results also require `quantityAvailable > 0`. The in-app Published Listings page passes `storeSlug=all` so operators can still browse every connected store.
- **Published listings API returned only one image URL:** Trading ActiveList/SellerList sync only had `GalleryURL` (a single thumbnail) and each re-sync **overwrote** any previously enriched full gallery back to that one URL — production had ~242k active rows with `imageUrls.length === 1`. Sync now (1) parses all `PictureURL` values when present, (2) uses `preferRicherImageUrls` so multi-image galleries are never shrunk, (3) spends leftover `PUBLISHED_LISTINGS_ENRICH_MAX_PER_SYNC` (default raised 50→500) on a post-sync GetItem/Browse backfill for active rows still thin (≤1 image / empty description / empty specifics / unchecked compatibility). API responses keep the full `imageUrls[]` once enriched.
- **Camaro pipeline publish blocked by `Chevorlet` brand typo (job `60d50eb8`):** Source GridX `Vehicle Make` was misspelled `Chevorlet`, which was stamped into `catalog_products.brand` / titles / extracted make. Fitment title-parse then produced Make=`Chevorlet` (rejected by eBay MVL) so publish crashed with "Structured fitment rows exist but none contain a valid Year, Make, and Model." Fix: normalize `chevorlet`→`Chevrolet` in brand maps + pipeline import (`listing-guards`, `extract-make-model-from-title`, `mvl-fitment-expander`, `pipeline.processor`); fitment discovery prefers `optimizedTitle` when present. Production job data corrected and optimization re-run → 414 pass / 5 review / 0 blocked.
- **MVL fitment never dumps an entire make/model history when donor year is missing:** Pipeline `queryMvl()` previously returned every eBay MVL row for the make/model if no donor year was resolved (VW Jetta job `1d561867` → 308 products with 718 rows / titles like `1980-2027 Volkswagen Jetta…`). Now `scopeMvlRowsByDonorYear` returns empty instead of the full table; donor year is scanned from multiple description rows; ±5/±8 windows never fall back to `all`. `FitmentDiscoveryService` discards over-expanded catalog fitment (span > 12yr) and refuses MVL expansion without a donor year; title year-range parse capped at 12 years. Shared helpers: `scripts/lib/mvl-donor-scope.mjs`, `backend/src/fitment/mvl-donor-scope.util.ts`.
- **Corrupted pipeline SKU blocked eBay publish (`VW-0643-FS-SEATMH`):** Excel stored the custom label as a quoted multiline cell (`"VW-0643-FS-SEATMH\n"`), which eBay Inventory rejected with HTTP 400. Catalog + listing SKU cleaned to `VW-0643-FS-SEATMH`; enrichment script and pipeline import now strip wrapping quotes/newlines/whitespace from SKUs via `cleanSku` / `sanitizeSku`.
- **eBay publish rejected long OEM `Type` aspect values (VW Jetta job `1d561867`):** Bulk publish job `d815550c` landed 573/588 targets; the 15 hard failures were eBay Inventory error 25002 — `Type`'s value is too long (max 65 chars) from raw supplier part descriptions (e.g. "Flat Contact Housing With Contact Locking Mechanism…"). `buildListingAspects` / `sanitizeListingAspects` / `buildEnglishItemSpecifics` now truncate every aspect value to 65 chars (word-boundary). Transient eBay "Core Inventory Service internal error" / Internal Server Error (HTTP 500) on ~33 targets still succeeded after retry with live listing IDs. Files: `ebay-listing-aspects.util.ts`, `ebay-english-listing.util.ts`.
- **Item location must be pure Dubai, AE (no US state/ZIP mix):** Warehouse inventory locations still carried leftover `stateOrProvince=TX` / `postalCode=77001` after the country flip, and pipeline HTML defaults still assumed US. Production now keeps only **enabled** `AE_Dubai` (`addressLine1=Dubai`, `city=Dubai`, `country=AE`) and **disables** legacy `US_77001`/`default` keys; catalog/listing/`ebay_published_listings.location` normalized to `Dubai, AE` (bin codes are warehouse storage, not item location); `ReviseItem` sets `Location=Dubai` + `Country=AE` on **app-published listings only** (from `ebay_listing_job_targets` success + `listing_records.ebayListingId`, not the full SellerList mirror) via `scripts/fix-dubai-location-pure.cjs` (`FIX_APP_ONLY=1`). Code: AE addresses never emit state/postal; seller-country / shipping HTML defaults to Dubai AE; pipeline `Location` is `Dubai, AE`.
- **Dubai sync stores published with US Houston location (`US_77001`):** Auto-provisioned inventory locations defaulted to Houston TX `77001` / country `US`, and policy sync blindly took `locations[0]` — so Dubai-based stores stored `US_77001` as `default_inventory_location_key` and listings showed a US location. Production: created/enabled `AE_Dubai` (city Dubai, country AE) on all active stores, updated existing `US_77001`/`default` warehouse addresses to Dubai, and remapped all marketplace defaults + `stores.location_key` to `AE_Dubai`. Code: defaults are now Dubai/`AE`; `pickPreferredInventoryLocationKey` prefers AE/Dubai and deprioritizes legacy Houston keys. Files: `ebay-inventory-location.util.ts`, `ebay-inventory-api.service.ts`, `ebay-policy-sync.service.ts`.
- **Pipeline imported Excel-hidden ("deleted") rows and mixed vehicles:** GridX/XLSX uploads that used Excel Hide Rows / soft-delete left cell values in the file with `sheet['!rows'][i].hidden = true`. SheetJS still returned those rows, so job `1d561867` (VW Jetta) imported 323 hidden Bentley SKUs, stamped shared photos onto them via `propagateSourceImages`, and upserted over existing Bentley catalog products. Fix: `sheetToVisibleAoa` / enrichment script now skip hidden rows; upload logs `hiddenRowsSkipped`; bulk image propagation is per-SKU only (shared stamping reserved for explicit single-source uploads). Production cleanup soft-deleted the 323 Bentley listings on that job and restored Bentley catalog rows from prior Bentley-branded listings.
- **Published listings hard-gate + storeSlug filter for eBay storefront parity:** Default/active list results now join `connected_ebay_accounts` and only return rows from an **active** connection whose `lastSyncedAt` falls within the latest successful live Trading sync window — so the API cannot return more “active” rows than SellerList/ActiveList wrote (stale Blackline/Salvage overcounts and the disabled Salvage duplicate are excluded). Added `?storeSlug=salvagea,blackline` (aliases include `blacklineusedautoparts`) mapped to RealTrack store IDs for [salvagea](https://www.ebay.com/str/salvagea) (`3b84b063-…`) and [blacklineusedautoparts](https://www.ebay.com/str/blacklineusedautoparts) (`d16199c4-…`). Sync now pulls **GetSellerList ∪ ActiveList** as the live set (ActiveList alone is hard-capped ~25k and under-counted these storefronts), then prunes any remaining extras. BullMQ `published-listings-sync` lock raised to 2h so large-store SellerList jobs are not stalled mid-run.
- **Published listings API defaults to active-only and enriches legacy listings:** `listingStatus=active` by default (`status=all` to override). Trading sync enriches via GetItem/Browse for fuller `imageUrls[]` + compatibility; 15-minute sync cron.
- **Add Part (`/listings/new`) no longer requires photos at submission:** `createIntakePart` had been rejecting warehouse intake with fewer than two images even though the Add Part UI treats photos as optional and identification now runs from OEM/MPN via the eBay Browse API. Parts save to inventory as drafts without images; photos can be added on Inventory before publish.
- **Warehouse-intake titles still missing years / leaking category buckets after Browse identification:** Browse `fitmentHints` (year/make/model) were logged into the description note but never seeded onto `catalog_products.fitmentData`, so MVL expansion started from an empty Year and deterministic titles published as "Volkswagen Rear Exterior…" with no year when discovery found nothing. `runBrowseLookup` now returns `year`/`make`, `lookupAndApplyToListing` applies them to `extractedMake`/`cType`, and inline enrich seeds a Browse fitment row onto the catalog product *before* discovery. Also rejects eBay category-tree buckets ("Exterior, Grilles & Body Parts", "Shocks, Struts & Assemblies") as part names.
- **Warehouse-intake enrichment quality — five root causes behind wrong titles and stuck `needs_review` items:** (1) `alignGenerationAndYearRange` (`backend/src/fitment/platform-generation.util.ts`) treated a missing donor year as year `0` (`Number(null) === 0` passes `isFinite`), composing live titles like "0 Jaguar Column Switch … OEM Used" (97 production titles) — the anchor-year fallback now requires `>= 1900`. (2) `ListingQualityValidator` hard-failed any part without a `Placement on Vehicle` item specific, blocking parts that legitimately have no placement (intake manifolds, ECUs) — 75 production items stuck; missing placement is now a soft fail (`SOFT_SPECIFICS`). (3) The composite quality score was biased to the old Mercedes model-comparison harness: title make points only for `mercedes|bmw|toyota|ford|honda` and a 10-point chassis-code bonus only for Mercedes/BMW-style codes, so Audi/Lexus/VW/Jaguar parts could never mathematically reach the 85 auto-approve threshold (~44 items stuck at scores 46–76). The make regex now covers all mainstream makes and the chassis bonus is alternatively satisfied by year-range + recognized make. (4) The inline-enrich gate in `InventoryWorkbenchService` blocked completion on a score shortfall alone even with zero hard fails, although the deterministic post-steps (category resolution, MVL fitment, structured title) replace exactly what the score measures — now only hard fails (MPN mismatch, cross-make, hallucinated number, missing Brand/MPN/Type) block; a low score is logged and the category+fitment gate decides. (5) `EnrichmentPipeline.withHallucinationCheck` flagged the operator's own intake-entered part number as "hallucinated" when it didn't match the brand's usual numbering format (e.g. genuine short-form BMW "9112730") — the check is skipped when the output OEM number equals the user-provided one. Also hardened `composeDeterministicTitle`: strips a leading duplicate make from the model segment ("Audi AUDI Q7" → "Audi Q7"), rejects filler part names ("OEM", "general", "Salvage", "Other … Parts & Accessories") with fallback to the category name, strips OEM/Used/Genuine qualifiers that duplicate the "OEM Used" suffix, and refuses OEM part-number fields that are a bare year ("2012") or shorter than 4 chars. Stale test updated: `ebay-listing-text.util.spec.ts` asserted the pre-strict-guard behavior of preserving non-guideline stored titles.
- **Pipeline titles could carry stray supplier symbols, and OEM part numbers could contain embedded spaces:** `scripts/ebay-enrichment-pipeline.mjs` (the script `pipeline.processor.ts` spawns for every `/pipeline` GridX bulk-import job) read `Part Number` and description-derived part-name text straight from the source sheet with only whitespace trimming — a raw value like `AB 123 456` or a description containing `#`, `%`, quotes, or `®` flowed unchanged into the composed title and the `C:Manufacturer Part Number` / `C:OE/OEM Part Number` output columns. eBay File Exchange treats the part number column as a single token and titles are penalized for stray symbols. Fix: part numbers now have all whitespace stripped once at parse time (inherited by every downstream use — title, compatibility rows, output columns), and `buildTitle()` runs every composed segment (year/make/model/position/part name/OEM#) through a new `stripTitleSpecialChars()` allowlist filter (letters, digits, spaces, `- / & . , +`) before assembling the title.
- **Add Part enrichment could permanently fail with zero retries due to an `OpenAiService` startup race:** `OpenAiService` (`backend/src/common/openai/openai.service.ts`) built its raw `OpenAI` SDK client inside `onModuleInit()` instead of the constructor, with no readiness guard in `chat()`. A burst of queued BullMQ `auto-enrich` jobs picked up by the `inventory` worker right after a container restart could race ahead of `onModuleInit()` completing, hitting `this.client.chat.completions.create()` while `this.client` was still `undefined` — a bare `TypeError: Cannot read properties of undefined (reading 'chat')`. `EnrichmentRetryService`'s classifier intentionally treats "cannot read propert…" as a non-retriable code bug (`PERMANENT_MARKERS`), so these failed permanently with zero retries and never self-healed. Root-caused on production: 23 listing_records failed with this exact error within a ~200ms window (consistent with a post-restart job burst). Fix: the `OpenAI` client is now constructed synchronously in the constructor.
- **Add Part photo-validation only ran as an optional UI hint, not a hard gate:** the "must include a label/part-number close-up and an overall part shot" check already existed (`single-listing-form.service.ts`, via the vision model's `imageCoverage`) but only ran during the *optional* AI-assist step while filling the form. A user could skip that assist and submit anyway; the listing was created, and the *mandatory* background enrichment job ran the same check hours later, threw, and permanently failed the listing with no live feedback to whoever added the part (16 production records hit this). Fix: `createIntakePart` now rejects a submission with fewer than `PART_LOOKUP_MIN_VISION_IMAGES` (2) photos immediately, before the listing is created.
- **Correcting photos on a permanently-failed Add Part listing never actually resumed enrichment:** `updateListingImages` (the "Add photos" action) already re-triggered enrichment when enough photos were attached, but `InventoryAutoTriggerService.enqueueAutoEnrich` silently no-ops on any listing with `enrichmentPermanentFail = true` unless called with `force: true` — which this call site never passed. Uploading the missing photo just sat there; the listing stayed "failed" until someone separately hit the manual `reset-enrichment-retry` endpoint. Fix: `updateListingImages` now passes `force: listing.enrichmentPermanentFail` so a corrected photo set auto-resumes enrichment.
- **Pipeline dropped prices and images when GridX header row was corrupted:** If the source XLSX header row had duplicate/missing names (e.g. every column labeled `Part Number` after a bad Excel copy/paste), `scripts/ebay-enrichment-pipeline.mjs` failed to resolve `Price` / `Image URLs` by name and wrote `Start price=0` with empty `PicURL` for every listing. The script now detects corrupted GridX headers and falls back to the standard positional column map (Part Number, Price, Quantity, Vehicle Make, Description, Image URLs, SKU, Weight Major). Job `2d926d0e-062f-46a0-a55a-3df8a64c57ed` was recovered on production by repairing the source headers and backfilling catalog/listing prices and images from the source sheet.
- **Pipeline upload now requires the GridX sample header contract:** `/pipeline` ships `public/pipeline-gridx-sample.xlsx` (Download Sample Input). Client and server reject files whose header row is missing `Part Number`, `Price`, `Quantity`, `Vehicle Make`, `Description`, `Image URLs`, or `SKU`, or whose headers are duplicated/corrupted — before the job is enqueued. Files: `src/lib/pipelineGridxFormat.ts`, `backend/src/ingestion/pipeline-gridx-format.ts`, `src/components/pipeline/PipelinePage.tsx`, `backend/src/ingestion/pipeline.service.ts`.
- **Catalog filters "not working" — root cause was client-side SKU dedup fighting server pagination:** Every catalog filter (brand, condition, marketplace, team, shipping, status, stock, price, date, and all combinations) was verified correct end-to-end against the live API — the visible breakage came entirely from `CatalogManager` de-duplicating marketplace/SKU siblings **one page at a time** while the pager used the raw server `total`. On production data (19,342 rows / ~15,081 unique SKUs) this inflated the count ~28%, rendered fewer than `pageSize` rows per page, and — because 2,270 of 2,374 duplicated SKUs have their US/DE/AU siblings on *different* pages — showed the same SKU repeatedly across pages. Fix: dedup moved server-side behind a `groupBySku=1` flag on `GET /api/listings/search` (`backend/src/listings/search.service.ts`). The service now collapses siblings with `ROW_NUMBER() OVER (PARTITION BY <sku> ORDER BY <prefer US → title → image → marketplace → team → id>)` and aggregates every sibling marketplace via `array_agg(marketplace) OVER (PARTITION BY <sku>)`, so `total`, pagination, and rows are all SKU-consistent (rows without a SKU stay individual). Ordering/paging happen in an outer query over the deduped set. The catalog grid sends the flag and no longer dedups client-side (`src/components/catalog/CatalogManager.tsx`); other `/listings/search` callers omit the flag and get raw rows unchanged. New `SearchItem.marketplaces` carries the aggregated list for the badge. Backward-compatible and gated. Files: `backend/src/listings/dto/search-query.dto.ts`, `backend/src/listings/search.service.ts`, `src/types/search.ts`, `src/components/catalog/CatalogManager.tsx`.
- **Pipeline title generation now strictly follows eBay Listing Title Guidelines:** All titles enforced to `[Year Range] [Make] [Model/Generation] [Position] [Part Name] [OEM Part Number] OEM Used`. Part numbers compacted (spaces/dashes removed), parenthetical abbreviations stripped, concatenated models de-duplicated, platform-code slashes cleaned, fitsEbayTitleStructure tightened, OEM Used suffix preserved during truncation, AI prompt strengthened. Files: scripts/lib/strict-title.mjs, scripts/lib/platform-generation.mjs, scripts/lib/motors-enrichment-prompt.mjs, scripts/lib/listing-quality.mjs, scripts/lib/english-listing.mjs, scripts/ebay-enrichment-pipeline.mjs, backend/src/common/openai/listing-guards.ts.
- **Pipeline validation crash fixed (ReferenceError: Cannot access vehicle before initialization):** TDZ bug in validateAndFix() � const vehicle at end of loop body was block-hoisted. Moved to top of loop, removed 3 redundant declarations.
- **eBay publish now preserves reviewed listing titles and per-listing business policies:** Durable multi-store jobs retain the exact source `listing_records.id` through each target instead of re-resolving only the canonical catalog row. Publishing treats a non-empty stored title as authoritative (subject only to eBay's 80-character limit), so structured year/make/model fields no longer silently recompose it. Shipping, payment, and return profile names are resolved case-insensitively to IDs on each target eBay account; a missing or incompatible named policy is refreshed from eBay and then blocks the target rather than falling back to an unrelated store default. Per-listing policy resolution also no longer overwrites `ebay_account_marketplaces.default_*`, eliminating concurrent bulk-publish races that changed later targets' policies.
- **eBay revise propagation errors now retry:** Inventory API responses such as `Availability not found` and temporary `Cannot revise listing ... try again later` errors are classified as transient by the durable publish worker, using its existing exponential retry policy instead of permanently failing the target on the first response.
- **eBay publish preserves zero stock:** A reviewed listing quantity of `0` is now sent to eBay as zero instead of being coerced to `1` by the publish-request fallback. Placeholder bulk requests still hydrate quantity from the exact source listing row.
- **Export templates truncated images to 9 instead of eBay's 24-image limit:** `TemplateGeneratorService.setImages()` hardcoded `p.imageUrls.slice(0, 9)` and the US/AU/DE template headers only defined 9 image columns (`Item photo URL` + `AdditionalPicURL` through `AdditionalPicURL7`). Products with 24 images had 15 silently dropped on export. Fix: expanded all three template headers to include `AdditionalPicURL8` through `AdditionalPicURL23` (24 total image columns) and changed the slice cap from 9 to 24. Data pipeline was unaffected — `catalog_products.image_urls` and `listing_records.itemPhotoUrl` already stored all images; the truncation was export-only.
- **Pipeline catalog-import silently dropped an entire job's listings on a cross-job SKU collision:** `saveMarketplaceToCatalog` (`backend/src/ingestion/processors/pipeline.processor.ts`) bulk-inserts a marketplace's parsed rows into `listing_records` in one multi-row `INSERT ... ON CONFLICT (sourceFileName, sheetName, sourceRowNumber) DO NOTHING`. That conflict target only guards re-running the *same* job twice — it doesn't cover `idx_listing_sku_marketplace_unique_active` (SKU+marketplace unique among non-deleted rows), which is enforced DB-wide across jobs. The existing-row lookup used to decide UPDATE-in-place vs. INSERT was scoped to `pipeline_job_id = thisJob`, so a SKU already active from an *earlier, different* job (e.g. re-listing more parts off the same donor vehicle days later) wasn't recognized as existing. Postgres aborts an entire multi-row `INSERT` on any constraint violation, so one reused SKU silently zeroed out the whole job's listings — while the job itself still reported `completed` with no error recorded (`error_count` stayed 0, `last_error` empty), and `catalog_products` (upserted separately via `ON CONFLICT (sku) DO UPDATE`, which fails soft per-row) looked fine, masking the failure. Root-caused from job `0a46e03d-719c-48d5-9008-3cd454f8d478`: `Listing insert failed (offset 0): duplicate key value violates unique constraint "idx_listing_sku_marketplace_unique_active"` → `listing records — updated 0, inserted 0 (of 215)`. Fix: the existing-row lookup now matches by SKU+marketplace globally (any job, `deletedAt IS NULL`) instead of scoping to the current job, so a reused SKU is updated in place (and repointed to the current job) rather than poisoning the batch insert.

### Added
- **eBay-Browse-first part detection for warehouse intake — photos no longer required to identify a part:** `SingleListingFormService.lookupPart` / `lookupAndApplyToListing` / `autoEnrichListing` now identify each part from live eBay listings carrying the same OEM/MPN via the existing `EbayBrowseApiService.searchByMpn` (application token, deterministic, zero AI cost) **before** any vision or OpenAI-text lookup. New `runBrowseLookup` prefers items whose MPN aspect exactly matches the queried number, derives the part name from the `Type` aspect (falling back to a cleaned competitor title), and carries brand/category/fitment hints back into the standard `PartLookupResult` (`source: 'ebay_browse'`). Consequences: (1) the "Fetch details requires at least 2 photos" gate in `lookupAndApplyToListing` is removed — inline enrichment stage 1 no longer needs images at all; (2) the vision path only runs as a fallback when eBay has no matching listings, and its "Photos must include both a label/part-number close-up and an overall part shot" check no longer hard-fails a usable identification — incomplete coverage now just caps confidence at `medium` (it only throws when coverage is incomplete AND the model couldn't name the part). This retires the failure mode that permanently failed 19 production intake listings (`client_error_400: Photos must include both…`). (3) `InventoryAutoTriggerService.enqueueAutoEnrich` no longer returns `insufficient_images` — Browse-first enrichment proceeds even when a listing has fewer than 2 photos. The ≥2-photo gate at `createIntakePart` remains — photos are still required to *create* a part because eBay listings can't publish without them — but identification/enrichment enqueue no longer depends on them. Frontend `PartLookupResult.source` unions updated (`inventoryApi.ts`, `pipelineApi.ts`). Tests: `single-listing-form.service.spec.ts` (Browse-primary + fallback ordering).
- **`listing_records.origin` replaces the `sourceFileName === 'warehouse-intake'` sentinel-string pattern:** whether a part came from the "Add Part" form vs. the automated pipeline was previously inferred by string-comparing `sourceFileName` against the magic value `'warehouse-intake'`, repeated across ~9 call sites in `inventory-workbench.service.ts` (raw SQL and TS). New `origin` column (`'add_part' | 'pipeline_import'`, migration `1789200000000-AddOriginToListingRecords`, backfilled from the same sentinel) is now set explicitly at every creation site: the single-part intake form, the generic manual-listing API, CSV/catalog-import pipelines, AI-ingestion review approval, the eBay VIN-search cache, and marketplace clones (which propagate the source listing's `origin`). `sourceFileName`/`sourceFilePath` are unchanged — still load-bearing for the `uq_listing_source_row` unique constraint and real pipeline filename lineage. The inventory API's `intakeSource` boolean is now derived from `origin` server-side instead of the string comparison; no frontend changes needed there. Also added `failureReason`/`failureClass` (`code_bug | needs_data | system`) to the inventory list/detail API and a "Needs photo" badge state in `InventoryManager.tsx`, so ops can tell a missing-photo failure (self-serve: add the photo, it auto-retries) apart from an engineering bug without reading raw error text.
- **Title/part consistency verification (manual, on-demand):** New `POST /api/pipeline/jobs/:id/verify-titles` (`pipeline.review` permission) runs a batched, text-only Gemini check — does each catalog product's title actually match its identified part (`partType`/`mpn`/`oemPartNumber`/`brand`/`categoryName`)? No images, no eBay Browse API calls (Browse is throttled to 2 req/sec and used only for fitment/MPN lookups elsewhere); this only cross-checks fields already extracted during enrichment. Closes a gap `ListingQualityValidator`'s existing `MPN_MISMATCH` check didn't cover — that only compares declared vs. generated MPN, never whether the title *text* is consistent with the identified part. Mismatches are flagged only (`manualReview=true`, `optimizationStatus='needs_review'`, structured entry appended to `optimizationWarnings`) — titles are never auto-edited. New `TitleVerificationService` (`backend/src/listing-optimization/title-verification/`) batches products (`TITLE_VERIFICATION_BATCH_SIZE`, default 25) into single AI calls with bounded concurrency and a per-batch timeout, mirroring the existing listing-optimization chunking pattern; a batch-level failure leaves those products unprocessed rather than falsely flagging them. New `pipeline_jobs.title_verification_{status,processed,total,flagged_count,cost_usd}` columns track progress per job, surfaced automatically via the existing `GET /api/pipeline/jobs/:id`. Ships as a manual trigger only — not auto-chained into every pipeline run yet — to validate false-positive rate against real jobs first. Env: `TITLE_VERIFICATION_MODEL` (default `google/gemini-3.1-flash-lite`), `TITLE_VERIFICATION_BATCH_SIZE`, `TITLE_VERIFICATION_CONCURRENCY`, `TITLE_VERIFICATION_CHUNK_TIMEOUT_MS`.

- **Dead-temp-URL image bug — structural prevention (root-caused after the `1c3a0f2a`/batch recovery incidents above):** The `016cb03` fix and subsequent recoveries only patched `mirrorRemoteImages` and repaired existing data; they didn't stop new leaks. Two-layer fix: (1) **Self-healing cleanup** — `CleanupProcessor` (`backend/src/storage/processors/cleanup.processor.ts`) previously hard-deleted any `image_assets` row with `listingId`/`jobId` both null after 24h, trusting that FK linkage reflects "in use." But `itemPhotoUrl`/`image_urls` are plain string/array columns with no FK back to `image_assets`, so an upload referenced only by a raw URL (never routed through `POST /storage/confirm`) looked orphaned and got permanently destroyed even while a listing pointed at it — the exact mechanism behind every incident above. The processor now checks, before deleting any `temp/` object, whether its URL still appears in `listing_records.itemPhotoUrl` or `catalog_products.image_urls`; if so it mirrors the object into `catalog-images/healed/` and repoints those rows first, then deletes the original. This is a backstop that closes the loss vector regardless of which code path caused the leak. (2) **Write-time guards** — an audit of every site that persists `itemPhotoUrl`/`image_urls` found three that accepted raw client-supplied URLs with no validation: `InventoryWorkbenchService.updateListingImages` (photo-attach UI), `CatalogProductService.update`/`updateBySku` (catalog product edit, fanning out to all matching `listing_records` via `syncToListingRecord`), and `SingleListingFormService.createIntakePart` (warehouse intake). All three now route incoming URLs through `StorageService.mirrorRemoteImageUrls` before persisting — a no-op for already-durable URLs, but it promotes any `temp/` reference to a durable `catalog-images/` copy immediately instead of leaving a ticking 24h fuse. `StorageModule` now also registers `ListingRecord`/`CatalogProduct` (`TypeOrmModule.forFeature`) so `CleanupProcessor` can query them; `InventoryModule` now imports `StorageModule`. Regression test: `cleanup.processor.spec.ts`. **Known remaining gap:** `catalog-product.controller.ts` accepts an unvalidated `Record<string, unknown>` body instead of a typed DTO — broader input-validation hardening, tracked separately, not specific to this bug.
- **WYSIWYG item description editor:** On catalog product edit (`/catalog/products/:id` → Edit), “Item description from the seller” now defaults to a Visual (WYSIWYG) editor with formatting toolbar (bold/italic/underline, headings, lists, links). An **HTML** tab remains available for raw source edits. Same editor is used in the File Exchange edit panel and inventory marketplace version editor (`RichTextDescriptionEditor`).
- **Responsible soft-delete for inventory & listings (RBAC):** Defaults to `super_admin` + `admin` only; super admin can reassign via Roles UI. New `inventory.delete` permission with `DELETE /api/inventory/listings/:id` and `POST /api/inventory/listings/bulk-delete` (soft-delete). Catalog/listings delete UI gated by `listings.delete` (no longer `VITE_SHOW_CATALOG_DESTRUCTIVE_UI`). Confirmation modals on inventory single/bulk delete and catalog single/bulk delete.

### Changed
- **`listings.delete` default roles:** Narrowed from manager+ to `super_admin` + `admin` only (non-customized roles re-synced on boot). Managers lose delete unless a customized role grants it.
- **Clear catalog UI:** Gated by `catalog.clear` permission instead of the env flag.

### Added
- **`offerId` filter on published-listings endpoints:** `GET /api/published-listings` (and the store-scoped `GET /api/stores/:storeId/listings/published`) now accept an `offerId` query param, matching the existing `storeId`/`ebayAccountId` filters. Added `offerId` to `PublishedListingsQueryDto` and the query builder in `PublishedListingsService.list`.
- **Published Listings Reader API user — full documentation refresh:** Reset credentials, verified the account's exact permission scope (`published_listings.view` only) against production, and thoroughly tested pagination on all three published-listings query modes (unfiltered, `storeId`, `offerId`) plus 401/403 boundary checks. Documented with real, verified request/response examples and the full connected-store ID list in `docs/operations/api-users.md`.

### Added
- **OEM part identification via eBay Browse (identity truth-gate):** The enrichment pipeline now anchors each row's part **name/type** to eBay's live catalog instead of inferring it from the noisy supplier description. New `scripts/lib/browse-oem-identifier.mjs` searches the row's OEM/MPN part number on the Browse API (application token, `EBAY_US`), then derives the authoritative component by **agreement**: the leaf category the live listings majority-share, plus the majority `Type` aspect from the top items. A new pipeline step (`identifyPartsByOem`, run after VIN decode and before category mapping) does one Browse lookup per **unique** part number (bounded concurrency, disk-cached in `config/.ebay-oem-identity-cache.json`, per-run daily cap, 429 retry). When ≥2 listings agree on a leaf **and** a `Type` aspect is found, the verified type overrides `part.partName`/`_shortPartName` and is passed to the enrichment LLM as `verifiedPartType` — so the AI titles the correct component (`2008 Audi Q7 Fog Light 8T0941699E OEM Used`) rather than a wrong one. Rows it can't confidently anchor (blank/garbage part number, no agreement, no Type) keep the existing description-derived path — no regression. The verified name also flows into `buildCategoryKeywords`, improving category suggestion. Env: `PIPELINE_OEM_IDENTIFY` (default on), `PIPELINE_OEM_IDENTIFY_CONCURRENCY` (3), `PIPELINE_OEM_IDENTIFY_RPS` (2), `PIPELINE_OEM_IDENTIFY_DAILY_CAP` (4000), `PIPELINE_OEM_IDENTIFY_MIN_AGREEMENT` (2). Report block `oemIdentification` tracks unique numbers, anchored, low-confidence, and rows updated.
- **Published Listings Reader API user:** Created a read-only integration account (`api-published-listings@realtrack.local`) restricted to a single custom RBAC role (`api_published_listings_reader`) holding only `published_listings.view` — can call `GET /api/published-listings*` and `GET /api/stores/:storeId/listings/published*` and nothing else (verified: 403 on `/api/listings`, `/api/dashboard/*`, sync/revise/bulk actions, user/role admin). Documented in `docs/operations/api-users.md`. Uncovered and noted a gap: the admin API has no endpoint to attach a custom role to a user (`roleSlug` is validated against the fixed system-role enum on both `POST /api/rbac/users` and `PATCH /api/rbac/users/:id/role`), so this required a direct `user_roles` DB update — tracked as R10 in `docs/RBAC_AND_SECURITY.md`.
- **Store-scoped published-listings endpoints:** `GET /api/stores/:storeId/listings/published` and `GET /api/stores/:storeId/listings/published/:id` return the complete published listing data (title, price, images, item specifics, shipping/return policies, compatibility, health flags) currently live for a given connected store, sourced from the local `ebay_published_listings` mirror kept in sync by `PublishedListingsSyncService`. New `StorePublishedListingsController` (`backend/src/published-listings/store-published-listings.controller.ts`) reuses `PublishedListingsService.list`/`getById` with a new `storeId` filter, enforcing the same `published_listings.view` permission and per-user `StoreAccessService.assertStoreAccess` check as the existing org-wide `/api/published-listings` routes.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Add Part duplicate-save race:** `/listings/new` warehouse intake now allocates `sourceRowNumber` from a PostgreSQL sequence (`warehouse_intake_row_seq`) instead of `MAX(sourceRowNumber)+1`, preventing concurrent saves from colliding on `uq_listing_source_row`. Generated-SKU duplicate conflicts also retry automatically before returning an error. Migration: `1789100000000-CreateWarehouseIntakeRowSequence`.
- **Pipeline category/title guard for overlapping part keywords:** Category relevance checks now choose the most specific deterministic keyword match and override valid-but-wrong automotive categories before persistence (e.g. Center Console Armrest no longer lands in Door Panels). Updated US/AU/DE helper category IDs away from retired leaves, made the script-side Motors guard conservative around verified current IDs, and added duplicate title phrase rejection/cleanup for generated titles (A Pillar A Pillar, Center Console Center Console, etc.). Production remediation for pipeline 52292964-b8c5-4443-a076-088ed292a5a1 corrected 38 category rows and 26 duplicate-title rows across both listing_records and catalog_products; deterministic category mismatches and duplicate title phrases now verify at zero for that batch.
- **Pipeline generic part-identity guard:** Follow-up on pipeline 52292964-b8c5-4443-a076-088ed292a5a1 found rows whose extracted type was only Part, Not Specified, Miscellaneous, or Automotive but whose categories had been promoted to Fuel Injectors, ECUs, Hood Panels, Liftgates, etc. Script and backend category guards now reject generic identities unless a trusted deterministic keyword confirms the part family, reject broad/root IDs (6000, 262124, 262320), and fall back to publishable leaf 9886 for reviewable unknowns. Production remediation updated 48 listing rows and 49 catalog rows; generic titles now avoid those placeholder terms, Door Body/Radiator/Hardware rows use safer categories, and verification shows zero generic-to-specific category rows left in that batch.
- **Catalog images missing (recurrence) — pipeline job `1c3a0f2a` predates the `temp/` mirroring fix:** `/catalog?pipelineJobIds=1c3a0f2a-064c-4d86-8c37-c31f60ffd272` (903 Audi listings) rendered no images. Same root cause as the `375d6081` incident below (`mirrorRemoteImages` referencing ephemeral `mhn/temp/*.jpg` keys verbatim) — this job ran 2026-07-10, a day before the `016cb03` fix landed (2026-07-11), and was never included in that incident's one-off recovery. The daily `storage-cleanup` orphan sweep (`CleanupProcessor`, 24h TTL on unlinked `temp/` uploads) had since permanently deleted most of the referenced objects. Of 925 distinct dead image URLs for this job, only 23 (a shared reference-photo set reused across nearly all 903 rows) had a surviving `.webp` copy; recovered those into `mhn/catalog-images/recovered-1c3a0f2a/` and repointed `listing_records.itemPhotoUrl` + `catalog_products.image_urls` (pre-change values snapshotted in `img_recovery_backup_20260713_listing` / `_catalog`). Result: 902/903 rows now show their shared photos (each still missing one unique per-part close-up with no surviving object — needs source re-upload); 1/903 fully restored. **Follow-up (2026-07-14):** Ran the same probe-and-recover pass across the 10 other pre-fix pipeline jobs (`e087d840`, `4bb40db9`, `8fe03707`, `2b67af63`, `5d5c2413`, `6892099a`, `446cf813`, `5c2f95d4`, `589afdf3`, `bda73177` — ~4,300 additional `listing_records` rows). 8 of 10 jobs had a fully-recoverable shared reference-photo set and are now **100% restored** (2,903 rows: `e087d840` 1318, `4bb40db9` 649, `8fe03707` 573, `6892099a` 335, `446cf813` 16, `5c2f95d4`/`589afdf3`/`bda73177` 4 each), recovered into `mhn/catalog-images/recovered-{job8}/` and repointed on both tables. **`2b67af63` (563 rows) and `5d5c2413` (359 rows):** the one dead `temp/` URL per row has no surviving S3 object at any extension — but it's a secondary photo (each listing has ~20+ images from `_fitments`/compatibility photos); the primary/thumbnail image (first in the pipe-delimited list, what the catalog grid renders) is a correctly-mirrored `catalog-images/pipeline-images/...` URL and was never affected. Verified: 0/563 and 0/359 rows have a dead thumbnail. So the catalog grid for these two jobs was never actually broken — only the full image gallery in the detail modal is missing one photo per listing, and that one needs source re-upload (no further automated recovery possible). All pre-change values for the 8 fully-restored jobs snapshotted in `img_recovery_backup_20260714_listing` / `_catalog`. Note: a further 489 `listing_records` rows carry dead `temp/` refs with no `pipeline_job_id` (likely single-listing intake, not pipeline output) — not yet triaged.
- **eBay publish: wrong shipping policy and misspelled/year-less title on business-policy-rejection retry:** Two related bugs surfaced live on a published Motors listing (item `366539919376`, store "Primemotive"). (1) `EbayPublishService.refreshPoliciesFromEbayApi` — used when eBay rejects the submitted business policies mid-publish and the app refreshes+retries — picked `isDefault` or else the **first policy eBay happened to return** for fulfillment/payment, ignoring the originally-requested profile name (`req.requestedFulfillmentPolicyName`/`requestedPaymentPolicyName`). On an account with no `isDefault` fulfillment policy set, this silently applied an unrelated policy ("Bl Policy - 1000" instead of the configured "BLAP shipping policy 3 KG"), changing the live listing's shipping terms without any error or warning. `pick()` now matches the requested profile name first, falling back to `isDefault`/first only when no name match exists; both call sites (initial resolution and the reject-and-retry path) now pass the requested names through. Return-policy selection (which already has P&A-compliance-aware logic via `pickReturnPolicyIdForListing`) is intentionally left untouched to avoid narrowing its candidate pool in a way that could exclude the only compliant policy for P&A-required listings. (2) `ListingBuilderService.build` never derived a `yearRange` for the deterministic title composer (see "Deterministic eBay Motors title composition" below) and sourced `make` only from raw columns (`snapshot.brand`/`listingRecord.cBrand`), which can carry source-data typos (observed: "Bently" instead of "Bentley"). It now derives both from `catalogProduct.fitmentData` (via `parseFitmentEntry`) when present — fitment enrichment resolves make against the canonical `fitment_makes` table and carries the real compatible year span — so composed titles get a correct, spell-checked make and a real (non-fabricated) year range instead of silently omitting the year and republishing a raw-column typo. Live listing was manually corrected; regression test added in `listing-builder.service.spec.ts`.
- **eBay publish (recurrence, second code path) — same title bug in the catalog page's actual Publish button, plus a title-budget bug:** The prior fix above only covered `ListingBuilderService.build()`, used by the bulk multi-store BullMQ queue (`EbayListingPublishProcessor`). Two more incidents (Audi job `1c3a0f2a`, Lincoln job `5d5c2413`) showed the same symptom — misspelled brand, no year — after that fix was already deployed, because `POST /api/channels/ebay/publish` (`EbayPublishController` → `EbayPublishService.publish()`, the catalog page's actual Publish action) builds its title through a **separate, independent call to `sanitizePublishListingText`** that sourced `make` from `listing.cBrand`/`listing.extractedMake` (raw, uncorrected `listing_records` columns) and never passed a `yearRange` at all. `publish()` now derives `fitmentMake`/`fitmentYearRange` from `catalogProduct.fitmentData` the same way `ListingBuilderService` does, and prefers it. Separately, `buildStructuredEbayTitle` treats `yearRange`/`make`/`oemPartNumber` as never-dropped "essentials" — but a part with several superseding OEM numbers stored as one comma-joined field (observed: 5 numbers, ~60 characters) could consume nearly the entire 80-character budget on its own, silently producing a title with no year/model/part name at all (`"AUDI 8K0837440J, 8K0837440E, ... OEM Used"`). `buildStructuredEbayTitle` now caps `oemPartNumber` to its first comma/semicolon-separated value for every caller — eBay search only needs one identifying number in the title. Both live listings manually corrected; regression tests added in `ebay-listing-text.util.spec.ts` and `ebay-publish.service.spec.ts`. Also fixed, while restoring test coverage to actually verify this: `ebay-publish.service.spec.ts`'s mock constructor call was missing the `taxonomyCache` argument, silently shifting every subsequent mock one position out of place and causing 8 unrelated pre-existing test failures — added the missing mock, which fixed 7 of the 8 (the 8th is a stale assertion tracked separately).
- **eBay publish — fitment-derived make could mislabel the manufacturer entirely on cross-brand platform-sharing parts:** A DB-wide audit run after the two fixes above (checking how many *other* published listings hit the same brand/year bug) surfaced a real risk in that fix itself: `fitmentData[0].Make` is not always the same manufacturer as the part — fitment rows commonly include legitimate cross-brand platform-sharing applications (a Nissan part's compatible-vehicle rows can list Infiniti; a Lincoln part on a Ford platform can list Ford; also observed Audi/BMW, Chevrolet/Buick, Mini/BMW, Toyota/Lexus, VW/Audi). Blindly preferring `fitmentData`'s make in those cases — as the two prior fixes did — would silently swap in a wrong-but-plausible-looking manufacturer, a new bug rather than a fix. Audited 11,049 published listings joined to their catalog product: 1,652 had a raw-brand vs. fitment-make mismatch, but a Levenshtein/substring similarity pass showed only ~150 were genuine typos or formatting variants of the *same* make (`Lincon`/`Lincoln`, `CADILAC`/`Cadillac`, `JAGAUR`/`Jaguar`, `INFITY`/`INFINITI`, `PEGUOT`/`Peugeot`, `Bently`/`Bentley`, etc.) — the rest were legitimate cross-brand fitment. New `isSameMakeVariant` (`backend/src/fitment/fitment-mvl.util.ts`) gates the override: `EbayPublishService.publish()` and `ListingBuilderService.build()` now only replace the raw brand with `fitmentData`'s make when they're a typo/formatting variant of each other (or the raw brand is missing entirely) — otherwise the raw brand (the part's actual manufacturer) is kept, even if that means a fitment-listed make goes unused for the title. Regression tests added in `fitment-mvl.util.spec.ts` (both directions) and `listing-builder.service.spec.ts` (Nissan/Infiniti case). Historical mislabeled listings from the ~150 genuine-typo set were not bulk-corrected as part of this change — flagged separately for a deliberate, reviewed remediation pass since it touches thousands of live eBay API calls.
- **Pipeline re-runs now refresh existing listings (were silently dropped):** The post-enrichment catalog import upserted `listing_records` with `ON CONFLICT ("customLabelSku","marketplace")`, but a re-run collided on the `uq_listing_source_row` constraint `(sourceFileName, sheetName, sourceRowNumber)` and aborted the entire batch (`upserted 0`) — so re-running a job never updated its titles/data. `saveMarketplaceToCatalog` now matches existing rows by the stable part identity **`customLabelSku`** (scoped to `pipeline_job_id` + marketplace) and UPDATEs them in place — preserving row ids and FK links (`ai_enhancements`, `channel_listings`, `image_assets`) — inserting only genuinely new SKUs. (`sourceRowNumber` is the XLSX row position and shifts between runs as fitment rows change; the source-row triple is also date-stamped via the output filename, so neither is a usable conflict key.) Verified on job `572e96dd`: a resume-import reported `updated 652, inserted 0` and landed the OEM-anchored titles.

### Changed
- **OEM identify — one Browse call per part (was ~4):** `scripts/lib/browse-oem-identifier.mjs` now issues a single `item_summary/search?fieldgroups=MATCHING_ITEMS,ASPECT_REFINEMENTS` call: the leaf category comes from the item summaries (the `categoryDistributions` histogram only returns the broad `eBay Motors` root, id 6000 — not publishable) and the part **Type** comes from the `aspectDistributions` histogram computed over ALL matching listings. Only when the histogram omits Type for a category (e.g. Air Filter Housings) does it fall back to fetching a couple of items — so most parts cost one call while Type coverage is fully preserved. Verified live against production eBay: `8T0941699E`→Fog Light/33709, `03H133185G`→Intake Manifold/36474, `7L6129607AT`→Air Cleaner Filter Box Housing Lower Half/43946. Roughly 4× fewer Browse calls with equal-or-better identification.
- **Idempotent image mirroring — skip already-mirrored images on re-runs:** `StorageService.mirrorRemoteImages` now HEAD-checks the deterministic `catalog-images/{namespace}/{index}` key (probing the URL extension then common variants) and references the existing object instead of re-downloading + re-uploading it. This removes the largest wall-clock cost of a pipeline re-run (every image was re-uploaded each run). New `objectExists()` (HEAD, no body) + `PIPELINE_MIRROR_SKIP_EXISTING` env (default on). Same images — no quality change.
- **Donor-vehicle context from the uploaded filename:** The enrichment pipeline (`scripts/ebay-enrichment-pipeline.mjs`) now parses a donor vehicle from the upload filename (e.g. `Q7 AUDI SILVER 2008.xlsx` → `{ year: 2008, make: Audi, model: Q7 }`) and uses it to gap-fill `getVehicleInfo` for parts that lack a VIN or a descriptive sheet name. Without this, a single-vehicle workbook whose rows carry no VIN produced empty year/make/model, so the AI enrichment prompt had no vehicle context — parts were mis-identified and titles omitted the leading Year/Make/Model. A new dictionary-driven resolver (`resolveVehicleFromText`) identifies make/model **independent of token order** and ignores color/trim noise words ("SILVER"), reusing the same `VEHICLE_MAKE_MODELS`/`VEHICLE_MAKE_ALIASES` maps now hoisted to module scope (previously duplicated inside `parseVehicleFromDescription`). `parseVehicleFromSheetName` also tries the resolver first so reversed-order sheet names resolve correctly. VIN and sheet data always win — only empty fields are filled — so multi-vehicle files are unaffected. The backend `PipelineProcessor` passes the original filename to the script via the new `PIPELINE_ORIGINAL_FILENAME` env var (falls back to the stored file's basename, timestamp prefix stripped).
- **Parallelized MVL fitment validation during catalog import:** The post-enrichment `saveToCatalog` phase previously validated fitment data for each catalog product **sequentially** (1,229 products × 1 `await` per product = slow). Replaced the sequential `for` loop with a bounded-concurrency `mapWithConcurrency` worker pool (default 8 workers, configurable via `PIPELINE_MVL_IMPORT_CONCURRENCY`). Each product still gets individual MVL validation with the same semantics (per-product fitment data checked against the local MVL store, rejected/valid counts accumulated, progress reported every 10 products). Expected ~8× speedup for large jobs. The `mapWithConcurrency` helper preserves result ordering and is safe for in-place product mutation (JS single-threaded).
- **Deterministic eBay Motors title composition:** `buildEbayListingTitle` (and the publish path through `ListingBuilderService` and `EbayPublishService.sanitizePublishListingText`) now assembles listing titles deterministically into the house structure `Year Range → Make → Model/Generation → Position → Part Name → OEM Part Number → "OEM Used"` when structured catalog/listing fields are available, instead of publishing a free-text/AI title verbatim. New `buildStructuredEbayTitle` in `backend/src/channels/ebay/ebay-listing-text.util.ts` caps the result at 80 characters on a word boundary, drops optional segments in priority order (position → generation → model → part name, keeping year range / make / OEM number), and appends `OEM Used` only when space permits. Year range and generation are **not** fabricated — explicit values only; the composed title starts with `Make` when no explicit year range is carried. Manual per-store `titleOverride` still wins verbatim. A `recomposed` warning is emitted when an existing stored title is replaced.
- **Catalog publish UX — inline progress panel:** Publishing listings to eBay no longer blocks the catalog page with a full-screen overlay modal. The `PublishModal` now only handles store selection; after clicking "Publish", a new inline `PublishProgressPanel` appears above the catalog table showing per-store progress (pending → publishing → success/failed) with a progress bar and collapsible results. Users can continue browsing the catalog while publishing runs in the background.
- **Catalog high-volume eBay publishing:** Catalog pagination now supports 500 rows (`GET /api/listings/search` accepts `limit=500`). A bulk action submits up to 500 listings once to `POST /api/ebay/listings/publish-bulk`; the server persists one `ebay_listing_jobs` row plus per-listing/per-store targets and queues them through BullMQ at concurrency 5. Jobs survive browser closure, expose live target polling, retry transient failures up to four times with exponential backoff, preserve per-store outcomes, and enforce an organization-wide UTC-day quota of at most 5,000 listing/store targets (`EBAY_DAILY_PUBLISH_TARGET_LIMIT`, capped at 5,000). Progress polling has publish-specific throttle overrides without weakening other application routes.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Pipeline title sanitization — VIN/duplicate make-model stripping + eBay title template:** Pipeline listings (e.g. job `572e96dd`) had titles like `2005-2015 AUDI Q7 Wauay54l98d068586, Audi, Q7, Ultrasonic Sensor 8E0054635A OEM` containing VIN numbers and duplicate make/model in the title. Root cause: the source spreadsheet's raw data (including VINs) was passed through to the AI enrichment prompt, which faithfully included it in the title. No existing guard stripped VINs from titles. Fix: (1) Added `sanitizeTitle()` to `listing-guards.ts` — deterministic regex-based stripping of VIN blocks (17-char alphanumeric + ", Make, Model, " duplicates). Integrated into `applyListingGuards()` as `TITLE_SANITIZED` fix. (2) Updated all 3 enrichment prompt templates and compliance service title prompt with the eBay title structure: `[Year Range] [Make] [Model/Generation] [Position] [Part Name] [OEM Part Number] OEM Used` — VINs and duplicate make/model are forbidden; OEM part numbers are required. (3) Added VIN to `TITLE_FORBIDDEN_PATTERNS` in `ebay-compliance.service.ts`. (4) Added `POST /catalog-products/sanitize-titles` endpoint for retroactive bulk cleanup. (5) Production: rebuilt all 766 titles for job `572e96dd` following the template (e.g. `2005-2015 Audi Q7 Ultrasonic Sensor 8E0054635A OEM Used`) — 766 listing_records + 766 catalog_products, 0 remaining VINs, all ≤80 chars.
- **Catalog bulk publish transient recovery and throttle safety:** Bulk publishing now uses one durable job-submission request rather than one request per listing. BullMQ retries only transient SellerPundit/eBay failures (`Product not found`, Core Inventory 500, timeout, rate-limit, and `Too Many Requests`) with exponential backoff. `CatalogManager` keys the progress panel by publish-job ID so a new job cannot inherit stale listing state.
- **eBay error 25005 follow-up — root category was not publishable:** Pipeline job `1c3a0f2a` contained 903 Audi listings and exposed that the emergency category fallback `6000` is the Motors Parts & Accessories root, not a leaf accepted by eBay Inventory. Changed the hardcoded emergency fallback in `EnterpriseListingIntelligenceService.getFallbackLeafCategory()` to proven leaf `9886` (`Other Car & Truck Parts & Accessories`) while retaining subtree-based leaf discovery as the preferred path. Repaired both `listing_records` and `catalog_products` for the affected pipeline before republishing to BLACKLINEAUTOPARTS and Primemotive.
- **Catalog images missing — dead `temp/` URLs from unmirrored uploads:** Catalog products/listings from Gridx-sourced pipeline jobs (e.g. `375d6081`) rendered no images because their `image_urls`/`itemPhotoUrl` pointed at `s3://…/mhn/temp/*.jpg` objects that return 403 (AccessDenied). Root cause: uploads are processed to `.webp` (original `.jpg` removed), but the Gridx sheet's "Image URLs" column bakes in the `.jpg` URL, and `StorageService.mirrorRemoteImages` short-circuited any URL already in our own bucket — it copied the ephemeral `temp/` key verbatim into the catalog instead of persisting a durable copy. When the `.jpg` disappeared, the catalog rows went dead. Fix: `mirrorRemoteImages` now detects `temp/` keys (via `isTempKey`) and copies them into the durable `catalog-images/` prefix, with a `.webp` fallback when the referenced extension is already gone; permanent keys (`catalog-images/`, `originals/`) remain a no-op. Production remediation: recovered all 48 S3-recoverable images (surviving `.webp`) into `mhn/catalog-images/recovered/`, then repointed 1,190 `catalog_products` + 2,248 `listing_records` rows (pre-change values snapshotted in table `img_recovery_backup_20260711`). Job `375d6081` fully restored (659/659 products + listings, HTTP 200). Remaining 1,865 catalog / 4,180 listing rows reference images with no surviving S3 object of any extension (several with malformed UUIDs) and require source re-upload.
- **eBay error 25005 — invalid category IDs from Motors category resolver:** Pipeline job `6892099a` had all 335 draft listings assigned to 37 non-Motors eBay categories (e.g. 31373 "Lincoln Memorial", 2518 "Other Educational Toys", 11774 "Other Welding Equipment") by the AI taxonomy suggestions, causing every `publishOffer` to fail with eBay errorId 25005. Root cause: `ebay_category_mappings` table was empty (seed migration `1709769600000-MotorsIntelligenceSystem` was never run on production) AND `isMotorsCategory()` in `enterprise-listing-intelligence.service.ts` returned `true` by default for any unmapped category, allowing non-automotive suggestions to pass validation. Fix: (1) `isMotorsCategory()` now returns `false` for unmapped/unknown categories, forcing fallback to `6000` (Parts & Accessories); (2) seeded `ebay_category_mappings` with 15 known Motors categories + the `6000` default; (3) bulk-updated all 335 `listing_records.categoryId` to `6000` for the affected pipeline job. Deployed to EC2 via backend image rebuild.

- **eBay compatibility/fitment publish invariant:** Listings with vehicle fitment visible in description HTML were not always sending structured `product_compatibility` data to eBay. `EbayPublishService.enrichPublishRequest` now derives compatibility centrally from `catalog_products.fitment_data` or `fitment_rows` for bulk, legacy, and queue callers. Fitment-capable Motors categories are blocked when validated Year/Make/Model rows are absent; invalid stored rows are rejected instead of silently omitted. Listings with compatibility use the direct eBay Inventory API path even for SellerPundit-connected stores, write `PUT /inventory_item/{sku}/product_compatibility`, read it back, and verify every requested row before `publishOffer`. Compatibility rows are deduplicated; rejected rows, year ranges, and mixed-case field names remain normalized by `fitment-mvl.util.ts`.
- **Shipping policy resolution bug:** Pipeline-published eBay listings showed free shipping instead of the configured "BLAP shipping policy 3 KG" because `enrichPoliciesFromMarketplace` never resolved the shipping profile **name** (stored on `listing_records.shippingProfileName`) to its eBay fulfillment policy ID — it fell back to the marketplace default ("BL Auto Speedpak shipping policy - Free Shipping", ID `264471251019`). Fix: `EbayPublishService.resolvePolicyByName()` now looks up `ebay_business_policies` by name + type + marketplace and feeds the resolved ID into the coalesce chain alongside synced-table and store defaults. `enrichPublishRequest` backfills `requestedFulfillmentPolicyName`/`requestedReturnPolicyName`/`requestedPaymentPolicyName` from the listing record. Production remediation: 68 published + 32 unpublished offers from pipeline job `8fe03707` were updated to the correct fulfillment (`268965917019`), payment (`264471151019`), and return (`264471195019`) policies via eBay Inventory API `PUT /offer` + `POST /offer/{id}/publish`.
- **Published-listings policy update endpoint:** `PATCH /api/published-listings/:id/policies` now accepts `fulfillmentPolicyId`, `paymentPolicyId`, `returnPolicyId` and calls `updateOffer` + `publishOffer` to revise policies on already-live listings. Bulk action `update_policies` added to the bulk job processor.
- **Pipeline category misclassification fix:** 141 catalog products from pipeline job `8fe03707` were assigned non-Motors eBay categories (Bags & Backpacks, Motherboards, Mugs, Shower & Bath Seats, etc.) by the AI category classifier, causing 32 offers to fail eBay's `publishOffer` with error 25005 ("invalid category ID"). Fixed by remapping all wrong categories to `14769` (Other Exterior Parts & Accessories — a valid eBay Motors US leaf category) on both the eBay offers (`updateOffer` + `publishOffer`) and the `catalog_products` table. All 32 previously-unpublished offers are now live on eBay with correct shipping/policies.
- **Catalog date filters:** "Today" and "Yesterday" under Date Added now map to the correct local calendar day (yesterday previously used today's range). Search uses `importedAt::date` for inclusive day matching.
- **MVL import on Linux Docker:** Password-protected US/UK workbooks now resolve `python3` (with `python` symlink in the backend image) for `decrypt_xlsx.py`. Large US workbooks import in parse chunks (`EBAY_MVL_PARSE_CHUNK_SIZE`, default 5000) to avoid Node heap OOM.
- **Production MVL Docker setup:** `docker-compose.yml` mounts `drive-download-…` as `/app/mvl-data`, sets `EBAY_MVL_*` and `FITMENT_*` env defaults, and defaults `PIPELINE_SKIP_MVL_ON_IMPORT=false`. `PATCH /api/rbac/roles/sidebar-config` was matched by `@Patch(':id')` first, so the body was validated as `UpdateRoleDto` and rejected with "property configs should not exist". Static `sidebar-config` routes are now registered before parameterized `:id` routes.
- **Add Part export template failure:** Parts added via "Add Part" (warehouse intake) only created a `ListingRecord` but no corresponding `CatalogProduct`, causing export templates to fail with "No catalog products found for given IDs". Now creates a catalog product on intake. Backfill script: `scripts/backfill-intake-catalog-products.sql`.
- **Pipeline exit code 1 crash:** `categoryAiMinConfidence` variable was referenced in the AI category classifier setup but never declared, causing `ReferenceError` at line 643 and every pipeline job to exit with code 1. Added the missing `const categoryAiMinConfidence = Number(env.PIPELINE_CATEGORY_AI_MIN_CONFIDENCE)` declaration alongside `categoryAiModel` and `categoryAiBatchSize`.

### Added
- **Pipeline catalog import progress:** Post-enrichment catalog import now reports debounced progress during spreadsheet parsing, eBay MVL fitment validation, and DB writes (`stage_details.catalogImport`, sub-stages `catalog_parsing` / `mvl_validation` / `catalog_saving`). Pipeline wizard shows live counts and suppresses stale-progress warnings while import is active.
- **Pipeline resume-import:** `POST /api/pipeline/jobs/:id/resume-import` re-runs only the catalog import phase for a job that finished enrichment + output generation but got stuck during import (e.g. slow MVL validation on a worker without the batched lookup optimization). Reuses on-disk output XLSX files — does NOT re-run enrichment. Cleans stale BullMQ jobs before enqueuing a `resume-import` worker job. Requires `pipeline.manage`. Bulk upload requires marketplace (US, UK, AU, DE), eBay store, and shipping/return/payment profiles. Choices persist on `pipeline_jobs` and stamp output rows + catalog import (row values win when present). Store selection filters by marketplace for cross-list anchoring. Queue table shows marketplace and store columns. UK category template is generated alongside US/AU/DE outputs (`output_uk_path`, `GET /api/pipeline/jobs/:id/download/uk`).
- **Settings → Store policies:** New tab on `/settings` lists every connected eBay store with configured/incomplete status, per-store policy sync, and inline default fulfillment/payment/return/location mapping (`StoreDefaultPoliciesTab`, shared `EbayAccountPolicyEditor`). Requires `ebay.view`; saving requires `ebay.manage`.
- **MVL-driven fitment expansion:** Enrichment prompt v4 (`enrichment-v4-mvl-fitment`) removes AI `compatibility[]` output; fitment is expanded deterministically from platform generation + local `ebay_mvl_entries` (`MvlFitmentExpanderService`, `scripts/lib/mvl-fitment-expander.mjs`). Optional interchange micro-call when row count is thin (`FITMENT_AI_INTERCHANGE=auto`). Env: `FITMENT_EXPANSION_MODE` (default `hybrid`), `FITMENT_MIN_MVL_ROWS`, `FITMENT_SIBLING_EXPANSION`, `FITMENT_MVL_REQUIRED`. `ai_run_logs` tracks `fitment_source`, `tokens_saved_estimate`. Migration: `1785600000000-AddFitmentSourceToAiRunLogs`.
- **eBay MVL reference database:** Official Master Vehicle List spreadsheets (US/AU/DE/GB) import into `ebay_mvl_releases` + `ebay_mvl_entries`. `EbayMvlService` validates and cascades Make/Model/Year from PostgreSQL first (Taxonomy API fallback). CLI: `cd backend && npm run mvl:import`. API: `POST /api/fitment/ebay-mvl/import`, `GET /api/fitment/ebay-mvl/status`. Env: `EBAY_MVL_DATA_DIR`, `EBAY_MVL_WORKBOOK_PASSWORD`. Pipeline catalog import auto-validates fitment when local MVL is loaded (`PIPELINE_SKIP_MVL_ON_IMPORT` defaults to off in that case).
- **Catalog inventory summary modal:** Clicking a row title on `/catalog` opens `CatalogInventoryDetailModal` — structured read-first view with inline **Edit Details**, **eBay Store & Policies**, and full **image management** (drag reorder, delete, upload up to 24). Title links to full editor when not editing field details. `teams` and `team_members` tables, RBAC permissions (`teams.view`, `teams.manage`), Settings → Teams admin UI, and team assignment on pipeline upload. Every part in an upload inherits the selected team; catalog search supports `teamIds` filter with membership-scoped access; pipeline queue shows upload ID, team, condition, and uploader.
- **Pipeline page redesign:** Single-page layout matching the operations mockup — bulk upload card (condition + team + drag-drop), rules explainer, and paginated pipeline queue with status filters.
- **Docker migration entrypoint:** Backend container runs pending TypeORM migrations on start when `DB_MIGRATIONS_RUN=true` (uses `DB_MIGRATION_HOST` for direct Postgres, avoiding PgBouncer for DDL).
- **Catalog bulk policy edit:** "Edit Policies" action on selected listings respects the active team filter; server validates team scope via `POST /api/listings/bulk-profiles`.

### Changed
- **Pipeline single-marketplace flow:** Bulk upload picks the marketplace from the selected eBay store (no separate marketplace dropdown). The enrichment script honors `PIPELINE_TARGET_MARKETPLACE` from the job — only that marketplace gets category mapping, localization, XLSX output, and catalog import. US jobs skip UK/AU/DE localization entirely. Legacy jobs without a marketplace still generate all four outputs.
- **Catalog search API enrichment:** `GET /api/listings/search` and facets now return `teamId`, `teamName`, `teamColor`, `catalogStatus`, and `shippingProfileName` per row. New query filters: `stockLevel`, `shippingProfiles`, `catalogStatus`, `importedFrom`, `importedTo`. Team facet includes `color`.
- **AI category classifier default:** `PIPELINE_CATEGORY_AI_MODEL` defaults to `google/gemini-2.5-flash` (90% benchmark accuracy on Motors leaf categories). Marketplace-aware prompts and per-tree Taxonomy resolution for AU/DE.

### Added
- **AI category mapping tier:** When eBay Taxonomy quota is exhausted (`PIPELINE_CATEGORY_MODE=auto`), pipeline batches category classification via OpenRouter (`google/gemini-2.5-flash` default), resolves to real eBay IDs via Taxonomy API per marketplace tree, and caches 90 days. Benchmark: `node scripts/model-comparison/category-model-benchmark.mjs`.

### Changed
- **MVL fitment validation parallelized & batched:** `EbayMvlService.validateParsedRows()` store branch now validates fitment rows via phased batched lookups instead of per-row sequential queries. ~16,000 per-row `COUNT` queries collapse to ~3–5 batched `IN (...)` queries plus a small number of canonicalization lookups for non-matching makes/models (run concurrently, bounded by `MVL_VALIDATION_CONCURRENCY` default `6`). New `EbayMvlStoreService.batchExistingMakes/Models/Years()` perform set-based existence checks. Validation logic and accept/reject/needs_review outcomes are unchanged — the make → model → year cascade is reorganized into phases but each phase depends only on the previous phase's output, so decisions are identical. Result order preserved. Cuts catalog-import time on large jobs (e.g. 573-part / 3,355-fitment-row jobs) from ~30+ min toward ~1–3 min. API-fallback branch remains sequential (circuit breaker + shared cache).
- **Pipeline output stage reliability (659+ part jobs):** Cap export fitment rows (`PIPELINE_EXPORT_MAX_FITMENT_ROWS=80`, description HTML `PIPELINE_DESC_MAX_FITMENT_ROWS=30`) to avoid multi-hundred-thousand-row XLSX files. Write US/AU/DE templates sequentially with progress sub-stages. Skip redundant marketplace AI backfill when all three regional outputs exist. Skip per-row eBay MVL re-validation on catalog import by default (`PIPELINE_SKIP_MVL_ON_IMPORT=true`). Post-output steps now report sub-stages (`mirror_images`, `catalog_import`, `finalizing`) instead of appearing stuck on Output.
- **Pipeline speed & progress accuracy:** Fixed misleading `output_generation` stage during AU/DE localization and image fetch (now stays on `validation` with `subStage` labels). Default localization mode `copy` AI-translates titles and descriptions for AU/DE; fitment/compatibility data (`_fitments`, `Compatibility`, `fitment_flat`) is built before localization and preserved in all marketplaces. `PIPELINE_FAST_MODE=1` enables rule-only localization, skips validation, and skips post-pipeline marketplace AI backfill.
- **Neutral processing UI (Tier A):** Pipeline job view no longer shows AI token counts or OpenRouter messaging; stale-progress hint and enrichment status panel use generic “processing / content service” language. Inventory enrichment badges and stage labels de-emphasize AI. Removed `Sparkles` icon app-wide (replaced with contextual icons).

### Added
- **ECU vision identification prompt:** Specialised AI vision prompt for ECUs, TCMs, BCMs, and electronic control modules. Extracts hardware numbers, software numbers, OE/OEM numbers, and all visible label text instead of hallucinating vehicle make/model. Auto-detected from part type keywords (ECU, TCM, BCM, Steuergerät, etc.).
- **eBay catalog lookup by MPN in fitment discovery:** When no catalog fitment data exists, searches eBay Browse API for existing listings of the same part number. Extracts category ID, EPID, and Year/Make/Model from item specifics. Applied to both fitment rows and category resolution. Confidence: 0.70.
- **Image reorder and remove:** Drag-and-drop reordering of listing images via `@dnd-kit/sortable`. Remove button on each thumbnail. "Save image order" button updates the pipe-delimited URL string and syncs `image_assets.sort_order` for eBay publish. New `PATCH /inventory/listings/:id/images/reorder` endpoint.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Pipeline upload 503:** Upload no longer counts queued `pending` jobs against `MAX_CONCURRENT_PIPELINE_JOBS` (only actively processing stages). Stale jobs with no progress for 6h are auto-failed to free slots. Upload UI now shows the backend error message (e.g. capacity reached) instead of generic "503 Service Unavailable".
 `POST /api/inventory/inline-enrich` enqueues BullMQ `auto-enrich` (no blocking HTTP). `updateListingImages` auto-enqueues at 2+ photos. `POST /api/inventory/listings/:id/retry-enrichment` forces re-run. `enrichmentStage=failed` on errors; `needs_review` when category ID or fitment missing after run.
- **eBay Taxonomy 429 during inline enrich:** Category suggestions retry with exponential backoff; in-memory cache + 800ms spacing between US/AU/DE lookups. Improved category query strings (skip generic `OEM` part type).
- **Inline enrich fitment:** Runs `FitmentDiscoveryService` and writes `catalog_products.fitmentData`. `completed` requires both resolved `categoryId` and fitment rows.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **SKU allocation race condition:** Replaced application-level `readMax + check + retry` SKU allocation with a PostgreSQL `SEQUENCE` (`sku_seq`). Concurrent listing creation now gets guaranteed-unique `BLA-XXXXX` SKUs via `nextval()`. Removed `GET /pipeline/single-listing/next-sku` endpoint (SKU is now assigned server-side at save time). Frontend shows "Auto-assigned on save" instead of a pre-fetched SKU. Migration `1785200000000-CreateSkuSequence` seeds the sequence from existing data.
- **Catalog product field persistence:** Fixed field name mismatch where frontend sent `countryOfManufacture` but backend expected `countryOfOrigin`. Added missing `cMaterial`, `cPlacement`, `countryOfOrigin`, and `conditionLabel` columns to `listing_records` entity. Updated `syncToListingRecord()` to sync these fields from catalog products to listing records. Migration `1785100000000-AddFieldsToListingRecord`.

### Added
- **Catalog bulk profile selection:** When listing on channels or downloading export templates from the catalog bulk action bar, users can pick shipping, return, and payment profiles from store-fetched dropdowns. Profiles apply to eBay publish (`publish-by-listings` policy IDs + profile names) and export templates (`export-templates` overrides with optional persist). Components: `ProfileSelectors`, `ExportTemplatesModal`; `PublishModal` bulk/single flows updated.
- **Published Listings Management Module:** Central dashboard at `/published-listings` with Inventory API sync, **Trading API GetSellerList fallback** for legacy listings, **Browse API competitor pricing**, health flags (including price vs market), bulk actions, audit revisions, and scheduled 6h sync. Permissions: `published_listings.view|sync|manage|bulk`. Migration `1785000000000-PublishedListingsModule`.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Pipeline jobs queued serially:** BullMQ `pipeline` worker concurrency was hardcoded to `1`, so only one enrichment job ran at a time even when `MAX_CONCURRENT_PIPELINE_JOBS` allowed two. Worker concurrency now follows `MAX_CONCURRENT_PIPELINE_JOBS` (default `2`); per-job progress debouncing is isolated for safe parallel runs. (`PipelineProcessor`)
- **Per-marketplace category resolution & fitment (US/AU/DE):** Inline enrichment now resolves each marketplace's eBay category against its **own category tree** (US→`0`, AU→`15`, DE→`77`) instead of always using the US tree. Empty category resolution no longer silently marks enrichment `completed` — it now surfaces `needs_review`. Inline enrichment also upserts the `catalog_products` master row so the catalog detail page has a `categoryId`/`fitmentData` source even without a batch pipeline run. (`InventoryWorkbenchService.inlineEnrichListing`)
- **AU category tree ID corrected:** `CategoryLookupService.KNOWN_TREE_IDS.EBAY_AU` was `'100'` but eBay's `get_default_category_tree_id` for `EBAY_AU` returns `'15'`. AU category lookups now return correct results (e.g. `261899 Fuel Vapour Canisters`). (`CategoryLookupService`)
- **AU motors fitment enabled:** `EBAY_AU.supportsMotorsFitment` was `false` but AU tree `15` supports `Year/Make/Model/Trim/Engine` compatibility. Now `true`. (`EbayMarketplaceConfigService`)
- **Fitment discovery per-marketplace:** `FitmentDiscoveryService.discover()` now accepts `marketplace` + `categoryId` options and resolves the correct category tree for compatibility checks and MVL validation, instead of hardcoding the US tree (`'0'`). `ListingOptimizationService.optimizeProduct()` resolves the per-marketplace `categoryId` from the matching `listing_records` row. (`FitmentDiscoveryService`, `ListingOptimizationService`)
- **MVL validation tree threading:** `EbayMvlService.validateFitmentData()`, `validateParsedRows()`, `getMakes()`, `getModels()`, `getYears()`, `resolveCanonicalMakeModel()` now accept an optional `treeId` parameter so fitment validation can run against AU/DE trees, not just US. (`EbayMvlService`)
- **Shared marketplace→tree utility:** New `resolveCategoryTreeId()` helper provides canonical eBay category tree IDs per marketplace. (`ebay-marketplace-tree.util.ts`)

- **Published listings sync:** Trading API fallback failed because `GetSellerList` omitted required `EndTimeFrom`/`StartTimeFrom`; sync now uses **GetMyeBaySelling ActiveList** as the primary source for all live listings, with Inventory API enrichment afterward. Inventory API `GET /offer?sku=` 404 no longer aborts sync.

- **Pipeline-grade enrichment with stage tracking:** `inlineEnrichListing` now runs the full flow — vision part lookup → `EnrichmentPipeline.enrich()` (AI enrichment with category mapping, item specifics) → marketplace content generation (US/AU/DE). Stages written to new `enrichmentStage` column on `listing_records`. Frontend polls `GET /inventory/listings/:id/enrichment-status` and shows human-readable labels ("Detecting part from photos...", "Running AI enrichment...", "Generating US eBay listing..."). (`InventoryWorkbenchService`, `InventoryAutoTriggerService`)
- **Inline enrichment (`POST /api/inventory/inline-enrich`):** Runs complete enrichment synchronously — creates marketplace `listing_records` directly, no BullMQ pipeline job. (`InventoryWorkbenchService.inlineEnrichListing`)
- **Auto-trigger enrichment on 2 images:** Background `auto-enrich` job calls inline enrichment instead of pipeline. (`InventorySyncProcessor.handleAutoEnrich`)
- **Elaborate inventory filters:** New query params on `GET /inventory/listings`: `dateAddedFrom`, `dateAddedTo`, `brand`, `make`, `model`, `category`. Metadata endpoints: `GET /inventory/filters/brands`, `/makes`, `/models?make=X`, `/categories`. Frontend collapsible filter panel with date pickers and cascading make/model dropdowns. (`InventoryWorkbenchService`, `InventoryListingsQueryDto`)
- **Send to catalog (`POST /api/inventory/send-to-catalog`):** Creates/updates `CatalogProduct` records from enriched listing data. Replaces "Send to pipeline" as the primary action. (`InventoryWorkbenchService.sendToCatalog`)
- **Frontend hooks:** `useFilterBrands`, `useFilterMakes`, `useFilterModels`, `useFilterCategories`, `useSendToCatalog`, `useInlineEnrichListing`. (`inventoryApi.ts`)
- **Migration `1784000000000-AddEnrichmentStageToListingRecords`:** Adds `enrichmentStage` varchar column with index to `listing_records`.

### Removed
- **"Fetch details" button** removed from modal and table — enrichment auto-fires on 2 images.
- **"Send to pipeline"** toolbar action — replaced by "Send to catalog".
- **`useInventoryPartLookup`, `useInventoryBulkPartLookup`** hooks removed.
- **Per-row "Actions" column** removed from inventory table.

### Changed
- **Inventory heading description** updated to reflect auto-enrich + send-to-catalog flow.
- **Photo upload hint:** "2 required: label close-up + overall shot for automatic enrichment".
- **`EnrichmentBadge`** now shows stage hints (e.g. "Vision...", "AI Enrich...", "US...") during enriching.
- **Catalog column** replaces Pipeline column in the inventory table.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Inventory auto-enrich trigger:** When a listing reaches **2+ images**, a background BullMQ job auto-fires vision lookup (part#/brand discovery) followed by pipeline enrichment (US/AU/DE). No button clicks needed. Added `enrichmentStatus` (idle/ready/enriching/completed/failed) to the workbench list + detail endpoints, a polling endpoint, and animated status badges in the table. (`InventoryAutoTriggerService`, `auto-enrich` job handler)
- **Inventory multi-marketplace editor (`/inventory/:id/edit`):** New full-page editor replacing the read-only modal. Shows 3 tabs (US/AU/DE) with editable title, description, price, quantity, and condition. Store selector dropdown scoped to user's accessible eBay stores, with cascading payment/return/fulfillment policy dropdowns from cached policy data. Part summary card shows SKU, brand, category, images, fitments. **Save persists** edits to sibling `listing_records` + `catalog_products.optimization_payload`. Accessible via "Open full editor →" link in the detail modal. (`InventoryEditorService`, `InventoryListingEditor`, `MarketplaceVersionEditor`, `StorePolicySelector`)
- **Direct publish from editor:** New `POST /inventory/:id/publish` endpoint auto-creates a catalog product (if needed) and invokes the multi-store publish flow. UI policy selections are saved to `listing_store_overrides` and applied at publish via `ListingBuilderService`. Sticky publish action bar at the bottom of the editor shows target marketplaces and per-target progress (queued → success/failed/skipped). (`InventoryPublishService`, `PublishActionBar`)
- **Inventory per-store eBay status:** List and detail endpoints expose `storeListings` (store name, marketplace, offer ID, live price/qty, status) from `ebay_listing_channels`.
- **Catalog dedup + marketplace badges:** Catalog grid groups listing records by SKU — one card per part. Each card shows colored marketplace badges (US/AU/DE) in both grid and list views. The existing `CatalogProductDetail` page at `/catalog/products/:id` already had multi-marketplace tabs, completing the catalog polish. (`CatalogManager` dedup logic, `ListingCard`/`ResultsGrid` badge display)
- **Add Part GridConnect intake (`/listings/new`):** Two-column form with part type (OEM / Aftermarket / Salvage), condition (New / Used), brand, optional vehicle make, price, and qty. **Process SKU** runs text AI lookup (when available) and saves a draft to inventory — photos are optional at intake. Salvage auto-defaults condition to Used.
- **Inventory photo upload:** `PATCH /api/inventory/listings/:id/images` attaches S3-uploaded photos to draft listings (`listings.update`). Detail modal includes upload zone + **Attach photos** action; min 2 photos still required for Fetch details / Send to pipeline.
- **AI enrichment: platform generation alignment:** Shared `shared/automotive-platform-ranges.json` + `platform-generation.util.ts` validate chassis codes against year ranges (e.g. Lexus RX AL20 ≠ 2013–2021). Pipeline and enterprise listing builders auto-align titles/specifics for **US, AU, and DE**; quality gates hard-fail `GENERATION_YEAR_MISMATCH`. German titles include RX350/RX450h-style variant tokens; English US/AU titles use the same platform builder (`ebay-english-listing.util.ts`). Dashboard trim maps to category 33717. `/listings/new` is now **Add Part** (OEM + brand + min 2 photos → draft `listing_records` with `sourceFileName=warehouse-intake`; form resets for next part). `/inventory` is the selection hub: one row per SKU, part detail modal, **Send to pipeline** (creates pipeline CSV with vision on photos; auto-navigates to `/pipeline?job=…`). Re-queue warns when a part already has a completed pipeline job. Enrich/publish removed from inventory — use `/pipeline` and `/catalog`. Permission `inventory.enrich` gates send-to-pipeline. APIs: `POST /api/pipeline/single-listing/add-part`, `GET /api/inventory/listings`, `GET /api/inventory/listings/:id/detail`, `POST /api/inventory/send-to-pipeline` (alias `POST /api/inventory/enrich`).
- **Multi-marketplace listing generation (`ensureMissingMarketplaceListings`):** Pipeline now auto-creates US, AU, and DE listing records for every catalog product, regardless of which marketplace the source data was from. When only DE data is imported, English AI-optimized listings (US/AU) and native German listings (DE) are generated using marketplace-specific prompts. Language is maintained throughout — titles, descriptions, and SEO content are properly localized per marketplace.
- **Composite unique index on `listing_records` (`customLabelSku`, `marketplace`):** Replaced the single-column unique index on `customLabelSku` with a composite index that allows the same SKU to have separate listing records per marketplace. Migration `1783000000000-ListingSkuMarketplaceUniqueIndex`.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Pipeline catalog publish readiness (images + identity):** Enrichment cache keys now include intake fingerprint (part name, seller note, upload URLs) so the same MPN with different warehouse identity is not reused as stale AI copy. Source/upload images are preserved when the image API fails; `propagateSourceImages` copies intake photos onto `catalog_products.image_urls` and all US/AU/DE `listing_records` after pipeline save. Catalog master upsert uses **US output only** (DE/AU no longer overwrite shared title/images). Listing upserts keep existing `itemPhotoUrl` when pipeline output is empty.
- **Inventory Fetch details restored (vision-first):** `/inventory` again supports per-row and bulk **Fetch details** using OEM + brand + photos together (vision-first AI). Updates title, category, brand, model, and SEO-oriented description notes on the draft before **Send to pipeline**. `lookupPart()` now runs vision when 2+ images are present; OEM text is only used when no photos are supplied.
- **Add Part (`/listings/new`) 500 on second part:** Warehouse intake used a fixed `sourceRowNumber=0` for every part, violating `uq_listing_source_row`. Each intake now gets the next row index; duplicate-key errors return 409 with a clear message.
- **Inventory detail modal crash:** `startPriceNum` from the API can arrive as a string; price display now coerces safely before `.toFixed()`.
- **Pipeline listing upsert:** Raw SQL upsert in `saveMarketplaceToCatalog` was missing
  the `version` column (`@VersionColumn`), causing every listing record insert to fail
  with "null value in column 'version' violates not-null constraint".
- **Pipeline listing upsert:** Backfilled `pipeline_job_id` on existing listing records
  for completed pipeline jobs that had 0 listing records due to previous `orIgnore()` behavior.

### Added
- **eBay MVL integration (end-to-end):** Pipeline catalog import now validates AI/export fitment rows against live eBay Taxonomy MVL before saving (`MvlStatus` on each row). Catalog publish builds `product_compatibility` from `fitmentData` (or store fitment override) via Inventory API. Part lookup on `/listings/new` canonicalizes brand/model against MVL after AI inference. Shared utilities in `fitment-mvl.util.ts`; validation centralized in `EbayMvlService.validateFitmentData`.
- **Add Part form (`/listings/new`, superseded):** Previously a full enrichment form with Fetch details + pipeline submit; moved to inventory workbench (see warehouse intake split above). SKU/brands APIs unchanged.
- **Password management:** Users can change their own password via `PATCH /api/auth/change-password` (Settings → Account tab). Admins/super-admins can reset any user's password via `PATCH /api/rbac/users/:id/reset-password` using the `users.reset_password` permission (Users admin → Manage user modal). Both actions are audit-logged.
- **Multi-user Phase 3 (testing/observability):** Concurrency unit tests for job visibility, scheduler leader, heavy job limiter, and listing version conflicts; k6 baseline script; `GET /api/health/runtime`; global `X-Response-Time-Ms` header and slow-request logging (`SLOW_REQUEST_MS`).
- **Multi-user Phase 2 (scale):** PgBouncer + prod compose overlay; Redis 512MB in prod; `GET /api/health/queues` (admin); heavy job caps (`MAX_CONCURRENT_PIPELINE_JOBS`, `MAX_CONCURRENT_CATALOG_IMPORTS`); job-scoped pipeline uploads; Socket.IO Redis adapter (`REDIS_SOCKET_ADAPTER`); scheduler leader election (`SCHEDULER_LEADER_ENABLED`); per-user rate limits on pipeline/catalog heavy routes.
- **Multi-user P0 hardening (Sprint 1):** `ALLOW_PUBLIC_REGISTRATION` env gate (default off in production/Docker); self-registered users receive Viewer role; `GET /api/auth/public-config` for login UI; JWT default expiry reduced to 4h (`JWT_EXPIRY_SECONDS=14400`).
- **Channel connection scoping:** `GET /api/channels` uses JWT user id (removed `userId` query param); disconnect/test scoped to owner.
- **WebSocket auth:** Notification gateway verifies JWT from `handshake.auth.token` before joining user rooms.
- **Job attribution:** Pipeline, ingestion, and catalog-import uploads record `createdBy` from JWT; review endpoints record reviewer id.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Pipeline listing records not saved to catalog:** `orIgnore()` on listing record inserts silently skipped all rows when `customLabelSku` already existed in `listing_records` (due to `idx_listing_sku_unique_active` partial unique index). Replaced with raw SQL upsert (`ON CONFLICT ("customLabelSku") WHERE ... DO UPDATE SET`) to properly update existing records with the new `pipeline_job_id`.
- **Multi-user P1.3:** `createdBy` wired on all job creation/mutation paths (ingestion, pipeline, catalog-import start/retry/cancel, motors product create, fitment bulk-import queue); legacy null `createdBy` backfilled on retry/cancel/start; review reject records `reviewedBy`.
- **Multi-user Phase 1:** Partial unique index on active listing SKUs; pessimistic lock + retry on create; `version` required for PATCH status and optional per-id in bulk update; ingestion/pipeline/catalog job lists scoped by `createdBy` (admins with `users.view` see all).
- **Security:** Removed DEBUG JWT/secret logging from auth module and JWT strategy.
- **CURRENT_TRUE_STATE_OF_APPLICATION.md**: Comprehensive codebase analysis document covering architecture, database, APIs, frontend, backend, integrations, deployment, testing, and documentation accuracy. Generated 2026-06-11.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.
 (Documentation)
- **Corrected documentation counts**: Migrations (21→27), entities (~79→82), permissions (~90→73), backend specs (9→24), e2e tests (1→0). Updated across ARCHITECTURE.md, CONTEXT.md, CURRENT_STATE.md, KNOWN_ISSUES.md, AGENT_SYSTEM_MEMORY.md, DATABASE_SCHEMA.md, AUTH_RBAC.md, FEATURE_REGISTRY.md.
- **Added new security finding**: DEBUG JWT logging in `auth.service.ts` and `jwt.strategy.ts` exposes full tokens to console. Added as R3b to KNOWN_ISSUES.md.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **User management (`/settings/users`) create/role assign failures:** `POST /api/rbac/users`
  and `PATCH /api/rbac/users/:id/role` returned 400 because inline DTOs lacked
  `class-validator` decorators and were rejected by the global `ValidationPipe`. Added
  `CreateRbacUserDto` / `AssignRoleDto` with proper validation; frontend `rbacApi` now
  surfaces API errors instead of leaving the modal stuck on "Creating…".
  (`ebay-german-listing.util.ts`) replaces word-substitution localization. DE AI prompt,
  interior-vs-exterior category correction (e.g. door armrest → Interior Door Panels),
  expanded German item specifics (`Hersteller`, `Einbauposition`, `Universelle Kompatibilität`),
  US-seller transparency in DE shipping copy, and pre-publish DE validation rules.
- **EBAY_DE SellerPundit publish auth + Hersteller errors:** Direct eBay Inventory API fallback
  now localizes item specifics (`Brand` → `Hersteller`) for German marketplace listings.
  SellerPundit store sync probes each imported token against eBay Inventory API (not Identity,
  which returns 404 without scope) so `connection_status` reflects eBay acceptance, not only
  SellerPundit connectivity. Pre-publish validation live-checks SellerPundit tokens and blocks
  with `reconnect_sellerpundit_ebay` when eBay returns invalid access token. Publish failures
  after invalid-token retry mark the account `reconnect_required` with guidance to refresh eBay
  OAuth inside SellerPundit admin (RealTrack re-sync alone cannot fix tokens issued to SP's app).
- **Pipeline mandatory listing optimization stuck:** Catalog upsert after enrichment used
  camelCase column names in `ON CONFLICT DO UPDATE` (`brandNormalized` etc.) while PostgreSQL
  expects snake_case (`brand_normalized`), so products never saved and optimization ran on 0
  listings. Parallel US/AU/DE optimization jobs also raced on `optimization_by_marketplace`
  JSONB updates, leaving `optimization_status` stuck at `running`.

### Changed
- **AI token optimization (models unchanged):** Compact Motors enrichment prompts
  (`enrichment-v2-compact`), year-range fitment output with code-side expansion,
  MPN enrichment file cache (`config/.enrichment-cache.json`), compact JSON inputs,
  low-value SKUs (&lt;$50, `AI_LOW_VALUE_MAX_PRICE`) skip LLM fitment generation,
  localization translates metadata fields only (not full HTML descriptions),
  vision defaults to `OPENAI_VISION_DETAIL=auto`, and backend `EnrichmentCacheService`
  for duplicate MPN hits.
- **AWS t3.medium tuning:** Default env profile for 2 vCPU / 4 GB RAM — Node heap
  **1536 MB** (was 8192), DB pool **10/2** (was 20/5), pipeline concurrency **3**
  (was 6–8), catalog import concurrency **2**, Postgres `shared_buffers=128MB`,
  Redis `maxmemory 128mb`. See `.env.example` and `docker-compose.yml`.
- **Pipeline eBay taxonomy hardening:** Category tree ID is cached on disk
  (`output/.ebay-taxonomy-cache.json`), rate-limit failures use negative cache
  with backoff (15 min for HTTP 429), tree resolution is single-flight, default
  taxonomy concurrency lowered to **3**, and taxonomy errors surface in the
  enrichment report + pipeline UI when keyword fallback is used for all categories.
- **Pipeline parallel processing:** Enrichment, localization (AU+DE), and image
  fetch stages now use a continuous concurrency pool (default **8** AI batches in
  flight). Removed global `CONFIG` mutation race in batch routing. OpenRouter
  429 responses get longer exponential backoff. Post-enrichment: validation runs
  first, then **images + localization in parallel** (was sequential). Tunable via
  `PIPELINE_AI_CONCURRENCY`, `PIPELINE_LOCALIZATION_CONCURRENCY`, etc.

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- **Pipeline zombie jobs after Docker restart:** On backend boot, pipeline jobs still
  marked in-flight but absent from the BullMQ queue are failed with a retry hint
  instead of showing endless `enrichment` at 0/N. Stats API now returns
  `processing` / `pending` counts expected by the UI (was only `byStatus`).
- **Pipeline processing UX:** Processing view shows time since last progress update
  and a stale-progress hint when enrichment pauses for several minutes.
- **Pipeline enrichment progress frozen at 0%:** `[PROGRESS]` markers were only
  emitted after *all* AI batches finished (`Promise.allSettled` then loop), so
  large jobs (e.g. 958 parts) showed `0 / N` for the entire enrichment phase.
  Progress now updates as each batch completes. UI shows a clear **queued**
  message when status is `pending` (worker concurrency is 1).
- **Docker OpenRouter probe failures:** Backend `NODE_OPTIONS` now sets
  `--dns-result-order=ipv4first` and `--no-network-family-autoselection` so Node
  reaches `openrouter.ai` inside Docker Desktop (IPv6 connect was timing out with
  `Connection error` / `ETIMEDOUT`). Pipeline script imports the same IPv4
  bootstrap before OpenAI calls.
- **eBay Taxonomy API fallbacks:** Production `EBAY_CLIENT_*` credentials added to
  root and `backend/.env`; backend container restarted via Compose. Enrichment
  pipeline now resolves `EBAY_MOTORS_US` category tree (not hardcoded tree `0`)
  for `get_category_suggestions` and `get_item_aspects_for_category`.
- **RBAC sync race on boot:** `RbacService.syncFromRegistry()` is now single-flight
  and tolerates duplicate `role_permissions` inserts so backend starts cleanly
  when permissions are added.
- **Pipeline OpenRouter validation:** `validateOpenAiKey()` uses `max_tokens: 16`
  (gpt-4.1-mini minimum) instead of 5, which blocked all enrichment runs. Probes
  a fallback model list when the configured default is unavailable.
- **GridX / fallback listing quality:** `extractPartNameFromDescription()` strips
  donor boilerplate (VIN, year/make noise) so fallback titles and item specifics
  use the actual part name. Fitment export now maps Mercedes C350/C300-style
  donor models to eBay MVL `C-Class` with trim preserved. Enrichment report
  adds `totalListingsGenerated`, `totalAiEnriched`, and `enrichmentMode` so
  fallback runs are not misread as zero listings.

### Added
- **AU/DE marketplace copy localization:** Post-enrichment pass translates titles,
  descriptions, and tabbed policy shells for AU (`en-AU`) and DE (`de-DE`) outputs.
  Rule-based German enum mapping applies when OpenRouter is unavailable.
- **Pipeline enrichment status panel:** `/pipeline` job view surfaces `enrichmentMode`,
  AI vs fallback counts, OpenRouter probe errors, and localization stats from the
  enrichment report via `stageDetails`.
- **Production AI routing enablement scripts:** `scripts/import-ai-run-logs.mjs`,
  `scripts/seed-ebay-categories-from-mappings.mjs`, and SQL helpers to seed
  `ebay_categories` from mappings and bulk-load pipeline `ai-run-logs.json` into
  PostgreSQL for the optimizer dashboard.
- **AI routing dashboard + Phase 4 completion:** `/settings/ai-routing` UI for segment
  stats, optimizer recommendations, and policy JSON. `EbayTaxonomyTruthService`
  (opt-in via `AI_TAXONOMY_VALIDATION_ENABLED`) validates cached eBay category
  leaf + required aspects. Optimizer reward uses `compliance_score`, `hardFailRate`,
  and `publishErrorRate` from `ai_run_logs`. Compliance outcomes backfilled from
  catalog `EbayComplianceService` and motors `ComplianceEngineService`. Unit tests
  for reward, canary hash, and listing guards. Migration `1775710000000`.
- **Ingestion routing parity:** `VisionEnrichmentPipeline` routes vision ingestion through
  `ModelRouter`, guards, validator, and `ai_run_logs`; image enrichment uses `text` lane
  with run logging. Offline regression gate `scripts/model-comparison/regression-check.mjs`
  + GitHub workflow `ai-routing-regression.yml`. Pipeline `ai-run-logs.json` includes
  per-lane attempt/cost summary.
- **AI routing API + backlog wiring:** `GET/POST /api/ai/routing/*` for segment stats,
  recommendations, policy read, and optimizer run (`ai.routing.view` /
  `ai.routing.manage`). Optimizer writes `ai_routing_policy_history`; guard fixes
  log to `compliance_audit_logs` when product/import context exists;
  `AiRunLog.enhancement_id` set on enrichment create; per-lane session cost
  tracking; CLI `--apply` appends `config/ai-routing-policy-history.json`.
- **eBay Motors AI model comparison:** Benchmark harness + report under
  `scripts/model-comparison/` and `docs/model-comparison/`. Runs the production
  enrichment prompt over a representative 8-part sample from
  `docs/2008 Mercedes C350 AMG.xlsx` across 8 OpenRouter models, scoring
  title/description/specifics/fitment, schema reliability, live cost, and latency.
  Finding: recommend switching default from `minimax/minimax-m3` to
  `openai/gpt-4.1-mini` (deeper legitimate fitment, faster, ~$2.10/1k); use
  `deepseek/deepseek-chat-v3-0324` for low-cost bulk and `google/gemini-2.5-flash`
  for flagship listings. `nova-lite`, `claude-3.5-haiku`, and `llama-3.3-70b`
  failed to return valid JSON at batch size 8. See `docs/model-comparison/REPORT.md`.
- **AI optimization implementation plan:** `docs/ai-optimization/IMPLEMENTATION_PLAN.md`
  — multi-model router, quality gates, escalation, `ai_run_logs` learning loop,
  nightly optimizer, and phased rollout (5 phases).
- **AI optimization plan status:** `docs/ai-optimization/IMPLEMENTATION_PLAN.md` updated
  with Phase 0–3 completion markers, file map, backlog (§9.4), and ops reference (§22).
- **AI optimization system (Phase 1–3 foundation):** Multi-model `ModelRouter`
  (`backend/src/common/openai/model-router.ts`, `scripts/lib/model-router.mjs`)
  with seeded policy `config/ai-routing-policy.json`. Default lane
  `openai/gpt-4.1-mini`; flagship `google/gemini-2.5-flash`; bulk
  `deepseek/deepseek-chat-v3-0324`. Deterministic guards + `ListingQualityValidator`
  with one-shot escalation. `ai_run_logs` table + `AiRunLogService`; approve/reject
  backfill in `AiEnhancementService`; publish outcome hook in `EbayComplianceService`.
  Pipeline writes `output/ai-run-logs.json`. Advisor CLI:
  `scripts/ai-optimize-routing.mjs`. Nightly `AiOptimizerService` (opt-in via
  `AI_OPTIMIZER_ENABLED`). Operator guide: `docs/ai-optimization/README.md`.
- **SellerPundit eBay connection source:** Import eBay stores from SellerPundit
  (`connection_source = sellerpundit`) without a new channel type. Backend module
  `backend/src/integrations/sellerpundit/` handles login, store/token sync,
  policy sync, and publish via `bulk-create-using-api`. Migration
  `1775600000000-SellerPunditExtensions`. API under
  `/api/integrations/ebay/sellerpundit/*`. Publish wizard shows per-target
  SellerPundit errors from `error_payload`. Settings UI: import/sync on eBay stores
  page; SellerPundit badge on store detail (native listing/order sync hidden).

### Fixed
- **eBay legacy inventory-location placeholder:** Publish location resolution now treats the literal default key as a legacy placeholder and uses the required enabled Dubai location AE_Dubai instead; location-list selection applies the same rule.
- **eBay collision and warehouse-policy failure handling:** Account-level SKU collisions now use a deterministic bounded alternate for every valid imported SKU family (including FORD-*), while existing channel mappings reuse the assigned alternate on later publishes. eBay overseas-warehouse location blocks (reference 1276646 / SRM_HIS_WH_Location_Mismatch_Inventory_Block) are classified as permanent and bulk revise actions now preserve the detailed eBay reason with actionable location/authorization guidance.

- OpenRouter AI calls now use **MiniMax M3 only** (`minimax/minimax-m3`):
  enrichment pipeline no longer falls back to GPT-4o/GPT-5.x; pipeline script
  routes through `OPENAI_BASE_URL`; model env vars added to `backend/.env`.
- Bulk/stub eBay publish no longer forces `condition: NEW` over
  `listing_records.conditionId`, which incorrectly required seller-paid P&A return
  policies for used salvage parts (buyer-paid 30-day returns are valid for Used).
- Publish enrichment and the inventory Publish modal no longer default missing
  condition to `NEW`; salvage listings keep `3000` / Used so buyer-paid 30-day
  return policies (e.g. `287569277015`) are accepted.
- SellerPundit policy sync no longer assigns cross-geo defaults (e.g. `EBAY_DE`
  return policy `287569277015` on `EBAY_MOTORS_US`). US P&A return blocking is
  scoped to US marketplaces only; blocked messages include listing condition and
  geo mismatch hints.
- SellerPundit import/publish now infers marketplace from account names like
  `(SVG-DE) German Salvage Dismantlers` → `EBAY_DE`, fixing "Missing business
  policy IDs after sync" when DE-only policies were synced against a US default
  marketplace row.
- Catalog → SellerPundit store publish no longer hits `API 504: Gateway Time-out`
  as often: removed redundant policy sync on every publish, parallelized SP
  `get-all-policies` fetches, stopped forcing full `get-all-tokens` refresh before
  each bulk-create, skip eBay Account API overlay when cached REST policy ids are
  valid, retry SP bulk-create once on 504, extended nginx/Vite timeouts for
  `/api/channels/ebay/publish*`, and treat SP 504 as a platform error with direct
  eBay fallback in `auto` mode.
- Catalog → store publish for SellerPundit-linked eBay accounts no longer fails with
  `eBay authorization failed` / OAuth `Invalid access token` when the cached token
  is stale. SellerPundit token expiry now respects `lastTokenRefreshDate`, tokens
  refresh aggressively before direct eBay Inventory API fallback, and publish retries
  once after a forced SellerPundit re-fetch.
- Catalog → Motors store publish no longer fails at `publishOffer` with
  `invalid shipping policy` / invalid fulfillment policy when SellerPundit sync
  stored internal policy ids (e.g. `2770043`) instead of eBay REST ids
  (e.g. `410665908022`). SellerPundit policy sync now extracts REST ids from
  `policy_details`, re-syncs when marketplace defaults are invalid, overlays
  eBay Account API policies when the token allows, and direct publish refreshes
  policies + retries `updateOffer`/`publishOffer` on policy rejection.
- Direct eBay Inventory API publish no longer fails with `Could not serialize field
  [marketplaceId]` for Motors stores. Offer payloads now map internal `EBAY_MOTORS_US`
  to eBay's `EBAY_MOTORS` MarketplaceEnum while request headers keep `EBAY_MOTORS_US`.
- Motors P&A catalog publish no longer fails with error `25021` (invalid item condition)
  for legacy `3000-Used` imports. File Exchange id `3000` now maps to `USED_EXCELLENT`
  (not `USED_GOOD`), with an automatic retry when eBay rejects other used enums.
  Republish also reuses existing unpublished offers (error `25002`) instead of failing.
- All eBay publish entry points now converge on `EbayPublishService` (catalog wizard
  processor, Motors channel queue, multi-store production publish). Inventory Manager
  bulk publish calls `POST /api/channels/ebay/publish-by-listings` with server-side
  enrichment instead of sending `{ listingIds }` to the wrong batch shape.
- Catalog eBay publish for Parts & Accessories scopes seller-paid return rules to
  **New / New Other only** (per eBay June 2025 Seller Center). Used Motors listings
  may publish with buyer-paid 30-day return policies again; mandatory seller-paid
  enforcement, pre-flight blocks, and auto-upgrade apply only when condition is
  New or New Other. If eBay still returns a P&A return error on a used listing,
  publish surfaces a condition-mismatch hint (verify `3000` / `USED_EXCELLENT` is
  sent to SellerPundit/eBay).
- SellerPundit `bulk-create-using-api` no longer fails user-facing publish in `auto`
  mode when SP returns the known `tokens.marketplaceId` SQL defect. Adapter
  force-refreshes tokens, sends `marketPlaceId`/`tokenId` aliases, tags platform
  errors, and `EbayPublishService` transparently completes via direct eBay Inventory
  API (including errors previously only present in the `errors[]` array).
- Catalog eBay publish no longer fails with `Invalid value for title` when
  catalog titles are empty or longer than 80 characters. Titles are normalized,
  truncated at word boundaries, and fall back to brand/MPN/SKU before publish
  (listing builder, validation warnings, direct eBay API, and SellerPundit paths).
- Catalog eBay publish no longer fails with `imageUrls cannot be null or empty`
  when products have blank, invalid, or pipe-delimited image entries. Image URLs
  are normalized to valid http(s) links, deduped, capped at 12, and blocked at
  validation/build time when none remain.
- Legacy catalog publish modal (`POST /api/channels/ebay/publish`) now backfills
  images from `listing_records.itemPhotoUrl` or `catalog_products.image_urls`
  when the client sends an empty or pipe-wrapped `imageUrls` array. SKU detail
  page splits pipe-delimited photos, shows a thumbnail strip, and links to the
  eBay publish wizard (`/catalog/products/:id/publish/ebay`).
- Catalog → store publish no longer fails with `Invalid value for description`
  (eBay requires 1–4000 characters). Imported HTML descriptions with embedded
  `<style>` blocks are stripped, long text is truncated at safe boundaries, and
  empty descriptions get a title/SKU-based fallback (`buildEbayListingDescription`).
- Catalog → store publish no longer fails with generic **The request has errors**
  from eBay when offers omit required Motors fields. Legacy publish now backfills
  Brand/MPN/Type aspects, sets `listingDuration: GTC`, adds used-item condition
  descriptions, refreshes SellerPundit policy IDs from the live eBay Account API
  for the target marketplace, and surfaces eBay `parameters` in error messages.
- Catalog → store publish no longer fails with **Missing inventory location**
  when a SellerPundit store has policies but no `default_inventory_location_key`.
  Publish and policy sync now list eBay inventory locations via the store token,
  auto-provision a default warehouse location when none exist, and persist the key
  on `ebay_account_marketplaces` and `stores.location_key`.
- Catalog → store publish no longer fails with eBay `Invalid request` when legacy
  condition codes (`3000-Used`, numeric File Exchange IDs) or missing
  `merchantLocationKey` are sent to the Inventory API. Conditions map to valid
  enums; listing records backfill SKU/title/category when the modal sends stubs;
  direct eBay publish validates policies and location before `createOffer`; and
  inventory locations are fetched for all stores when not mapped.
- Catalog → store publish no longer fails with `At least one valid image URL
  (http/https) is required to publish` when the catalog browse ID is a
  `listing_records` row (images in `itemPhotoUrl` or `image_assets`) rather than
  `catalog_products.image_urls`. `CatalogPublishResolverService` resolves either
  ID type, **materializes a `catalog_products` row** when missing (required for
  publish-job FK), backfills empty catalog images from the listing, and merges
  image sources; `EbayMultiStoreListingService` stores the canonical catalog id on
  job targets. Channel publish processor splits pipe-delimited `itemPhotoUrl`
  values; publish wizard loads listing title when catalog product lookup misses.
- Catalog eBay publish for SellerPundit-linked stores tries SellerPundit
  `bulk-create-using-api` first, then **falls back to direct eBay Inventory API**
  when SellerPundit returns the known platform error
  (`column tokens.marketplaceId does not exist`). Uses synced SellerPundit eBay
  tokens + marketplace policy defaults from `ebay_account_marketplaces`.
- Catalog eBay publish (`POST /api/channels/ebay/publish`) failed with
  `Invalid value for header Content-Language` because Inventory API calls did
  not send `Content-Language` (BCP-47, e.g. `en-US`) or
  `X-EBAY-C-MARKETPLACE-ID` derived from each store's marketplace.
- Catalog eBay publish (`POST /api/channels/ebay/publish`) returned opaque
  `401` for SellerPundit-linked stores: legacy `EbayAuthService` now refreshes
  tokens via SellerPundit and targets each store's production/sandbox API host
  instead of always using the global `EBAY_ENVIRONMENT` default.
- SellerPundit Docker: pass `SELLERPUNDIT_*` env vars through `docker-compose.yml`
  (container ignores `backend/.env`; use project root `.env`).
- SellerPundit missing credentials now returns HTTP 400 with a clear message instead of 500.
- Client settings save (`PATCH /api/client-settings`) returned 400 because the UI
  posted the full entity (`id`, `createdAt`, etc.). PATCH now sends only DTO
  fields; empty support email is normalized to `null`.
- Frontend API clients now send the JWT `Authorization` header on protected routes
  (catalog import, pipeline, listings, channels, orders, notifications, and
  others). Unauthenticated `fetch` calls were causing `401 Unauthorized` after
  RBAC was enabled.

### Documentation
- **Documentation reorganization (2026-06-06):** Reorganized all documentation into the
  Self-Sustaining AI Project Context framework. Created 4 new directories
  (`docs/context/`, `docs/planning/`, `docs/frontend/`, `docs/backend/`) with 37
  target files, consolidating content where there was genuine redundancy (e.g.,
  `docs/RBAC_AND_SECURITY.md` + `docs/architecture/auth-rbac.md` →
  `docs/architecture/AUTH_RBAC.md`). Anchor files preserved intact
  (`API_MAP.md` → `API_CONTRACTS.md`, `DATABASE_MAP.md` → `DATABASE_SCHEMA.md`,
  `BACKEND_MAP.md` → `MODULE_MAP.md`, `FRONTEND_MAP.md` → `COMPONENT_MAP.md`).
  12 new-gap stubs created with honest scope notes. Marked 30+ superseded files
  with redirect headers and 13 legacy files with LEGACY REFERENCE headers.
  Updated AGENTS.md, CLAUDE.md, README.md, CONTEXT.md, and
  AGENT_SYSTEM_MEMORY.md with all new paths. No existing content deleted.
- Established a documentation/memory system as the authoritative project handover
  (2026-05-29): added `CONTEXT.md`, `AGENTS.md`, this `CHANGELOG.md`; rewrote
  `README.md` as a full-stack overview with a docs map and first-read order;
  expanded `CLAUDE.md` with first-read list, risky areas, and the Continuous
  Documentation Protocol.
- Added `/docs/architecture/` (overview, codebase-map, api-map, database,
  auth-rbac, integrations, deployment).
- Added `/docs/development/` (setup, environment-variables, agent-workflow,
  task-completion-checklist).
- Added `/docs/product/` (features, known-gaps, user-roles).
- Added `/docs/operations/` (deployment-runbook, security-checklist).
- Added `/docs/decisions/` (adr-index, ADR 0001: Documentation as Project Memory).
- Added `/docs/handover/` (current-state, next-steps, risk-register).
- Preserved prior reference docs (audits, eBay handoffs, product catalog) as-is.
