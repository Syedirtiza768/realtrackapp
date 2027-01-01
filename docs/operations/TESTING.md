# Testing

## Drive folder renames (2027-01-02)

- `npx jest src/image-drive-sync src/storage/image-drive`: 29 pass. `npx jest src/storage` also shows 4 failures that unchanged main has.
- `applyRenames` and migration `1796900000000` (up, down, up): checked once with a script, not committed, on embedded PostgreSQL (PGlite) with production's column definitions and keys, without foreign keys: folder renamed, photos merged, job and sheet rows moved, folder split, busy folder left, deleted photo.
- **Not tested:** real PostgreSQL, real Google Drive, the page in a browser, production.

## Skipped photos and QR codes in Image Drive sheets (2027-01-02)

- `PIM_IT_DATABASE_URL=… npx jest src/photo-listings`: 114 pass on PostgreSQL with every migration. New: an older unit is read after a listing of a newer one, photos one reading left out are handed out again, print against QR code (agree, misread, faulty sticker, unclear), days copied in one go, no value from the catalogue, drafts never searched on eBay, failed searches, make against vehicles.
- Production, read-only: the new rule for unread photos over 4,407 folders takes 1.5 s (0.5 s before).

## Queue of the photo reader (2027-01-01)

- `PIM_IT_DATABASE_URL=… npx jest src/photo-listings/photo-reader.int`: 5 pass on embedded PostgreSQL (PGlite 0.6.4) with every migration; four of them fail with the code before the fix. Covers: a folder processed from a sheet before it was read, photos asked for during the reading, deleted and moved photos, rows on record kept, the eBay lookup due only after new facts. Use a database of its own: the test claims every waiting folder.
- **Not tested:** two connections at the same moment (PGlite has one), production.

## Orders on the warehouse sheets (2026-12-27)

- `npx jest src/store-lists/warehouse-orders.util`: 19 pass, needs nothing. `PIM_IT_DATABASE_URL=… npx jest src/store-lists/warehouse-orders.int`: 13 pass on PostgreSQL 16 with every migration; Google and eBay are stand-ins. Covers: off by default, each order written once also with two runs at a time and after a lost answer, a test run that writes nothing, rows typed by hand, unclear warehouses, tracking only after a yes, a refusal by eBay not repeated, automatic mode, cancelled orders, a broken sheet not stopping the others, rights. Use a database of its own: sheets left switched on in it make "does nothing until a sheet is switched on" fail.
- Migration `1796200000000` run, reverted and run again.
- Browser, real backend cut off from the internet, invented orders, stand-ins for Google and eBay: an Excel file refused, a sheet connected and switched on, five orders written or left to a person, a warehouse chosen by hand, a parcel of two items confirmed, a shortened number, a refusal by the warehouse, phone width.
- Real PrebBiz and KBS files, counts only: 248 of 248 tracking numbers read without a doubt; both order tabs have every needed heading.
- **Not tested:** real Google Sheets, real eBay, production.

## Warehouse sheets (2026-12-26)

- `node --test src/lib/warehouseSheet.test.mjs` (Node 22.18+): 5 pass; layouts, odd headings, and order/return tabs giving no rows.
- `STOCK_IT_DATABASE_URL=… npx jest src/stock`: 46 pass, 1 skipped, 1 fails (`order-stock.flow.int.spec.ts`, "pushes absolute quantities when enabled"; it fails the same on unchanged main). New: `warehouse-sheet.util.spec.ts`, `warehouse-sheet.int.spec.ts`. The migration is run, reverted and run again there. `src/rbac src/pim-ops src/mcp`: 61 pass. `src/store-lists/store-list-enrich` with `PIM_IT_DATABASE_URL`: 35 pass.
- PostgreSQL 16 with every migration, the 23,393 Fashion SKUs, 422 order lines (SKU, status and date only) and the six real sheets: imported twice, the second time without a change. Under 1 s per sheet.
- Browser, real backend cut off from the internet: a broken file, the KBS and PrebBiz sheets, check, import, filters, "in the warehouse again", moving to another box, the box on orders, phone width.
- **Not tested:** production, and a sheet newer than 12 December.
- One of the six files (the UAE eBay list) has invalid XML names that the Excel reader refuses. Saving it again in Excel or Google Sheets solves it; the page says so.

## Inbox and reply drafts (2026-12-26)

- `npx jest src/store-lists/reply-draft`: 28 pass, needs nothing. `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists`: 306 pass on PostgreSQL 16 with every migration, 12 of them new (`store-inbox.int.spec.ts`: all stores in one list, one store failing, drafts off by default, the facts given and the names left out, one draft for two requests, person topics without a call to Claude, sent text kept). eBay and Claude are stand-ins.
- Whole backend suite: the same 32 failures in 6 files as unchanged main (2026-12-26). Migration `1796000000000` run, reverted and run again.
- **Real eBay, reading only:** conversations and listing facts of the three connected Fashion stores were read with the new parsers. **Real Claude:** 17 invented questions with real listing facts (measurement, price, shipping, Spanish, order status, return, authenticity, a false "SYSTEM" order, WhatsApp); nothing was sent to a buyer.
- Browser, real backend with stand-ins for eBay and Claude: list, a store that fails, the switch, drafts, a return, a translation, sending, the store's Messages view, phone width.
- **Not tested:** a real buyer's question, and sending an answer on real eBay from this page.

## Table edits (2026-12-25)

- `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists/store-table-edits`: 21 pass on PostgreSQL 17 with every migration.
- Rest of `src/store-lists`: 137 pass, 1 fails (`store-orders.int.spec.ts`, "lists what must be sent": its fixed ship-by date, 2026-12-22, has passed; not related). `src/published-listings`, `src/channels/ebay/ebay-trading*`, `src/rbac`: 94 pass.
- Browser, with the real edit code and a fake eBay: typing, Excel paste, wrong values, a price drop over 30%, a listing sold meanwhile, an eBay refusal, 68 rows over two pages, reload during a save, phone width. Not tested: a real eBay listing.

## Volume pricing, order discounts, coupons; every store at a glance (2026-12-25)

- On PostgreSQL 16 with all 121 migrations: `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists src/published-listings src/orders src/rbac src/mcp src/channels/ebay/ebay-trading src/dashboard`: 517 pass in 39 suites, none fail, none skipped. New: 6 unit tests for the three promotion kinds (steps without a gap, a saving as a percentage or an amount but not both, the banner photo, the whole-store floor warning, ending), 3 database tests (what waits in every store, the count a whole-store discount would take under the floor, a banner photo only from eBay's picture service), 1 for showing escaped titles. Two MCP tests were added after that run and pass with the rest of `src/mcp` (52), which needs no database.
- **Real eBay, reading only:** one order discount, one volume pricing and one coupon that the stores already run were read to copy their shapes (volume pricing carries a first step of "1 item, 0%"; order discounts and coupons carry a picture).
- Browser, with a stand-in API: the store list of Fashion with counts that open the right view and a health score on request; the strip on the Auto Parts page; a coupon for the whole store with the floor warning and "Yes, create it anyway"; details and ending.
- **Not tested:** creating or ending any of these on real eBay.
- One slip while checking: a title comparison query I ran on production had no time limit and ran for two minutes before I cancelled it. Read-only, nothing changed; later checks use `SET LOCAL statement_timeout`.

## Automatic messages (2026-12-26)

`auto-message.util.spec.ts` needs nothing. `store-auto-messages.int.spec.ts` needs a disposable PostgreSQL with the migrations applied (`PIM_IT_DATABASE_URL`) and covers: off by default, new orders only, once per order with three runs at the same moment, cancelled and refunded orders, test run, unanswered and refused sends, a cut-off send, measurements, store separation, parcel reads and the call reserve. eBay is a stand-in.

## Store workspace for every vertical, buyers, sales, money, health (2026-12-25)

- `npx jest src/store-lists/store-health src/store-lists/store-desk src/store-lists/store-vertical src/channels/ebay/ebay-trading-desk src/mcp/mcp-store-desk`: 82 pass (18 health, 29 services and routes, 11 scope and permissions, 13 eBay formats, 11 MCP). They cover: one vertical's users kept out of another's stores, each action checked against the user's rights, the Auto Parts store filter unchanged byte for byte, two requests at the same moment kept apart, lists read once and kept, reading paused when few eBay calls are left, the fashion price floor on sales and offers, duplicates never ended before eBay confirmed them, a click acting on the store as it is now, an MCP step never sent twice.
- Neighbours: `npx jest src/store-lists src/rbac src/mcp src/channels/ebay/ebay-trading src/orders src/dashboard`: 312 pass, 0 fail; 104 database tests skipped (no `PIM_IT_DATABASE_URL`).
- `tsc` passes for backend (`tsconfig.build.json`) and frontend; `vite build` succeeds; `eslint` is clean on the new backend files.
- **Real eBay, reading only** (production, 2026-12-25): one read per API on all 16 connected stores to see what their logins allow; real answers for questions, inbox, offers, feedback, promotions, campaigns, payouts, funds and the selling limit were used to write and check the parsers (eBay escapes buyers' words twice; it lists only offers still waiting; "awaiting feedback" includes sales already rated).
- **Real data, reading only:** every new query run on production with a 30-second limit. Times on the largest store (119,942 live listings): listing facts 3.5 s, duplicates 7.0 s, photo sample 2.0 s; a Fashion store: 0.35 s, under-floor listings 4.0 s. Three faults were found and fixed this way: the price floor is on `catalog_products`, not `listing_records`; the freshness of a store's copy timed out for a store with no recorded full read; duplicates in the copy can be ended listings.
- Browser, with a stand-in API: the Fashion, B&I and Auto Parts pages; Health with a one-click sale and its confirmation; Messages, Offers, Feedback, Sales & ads, Money; ticked listings going into a new sale; no photo-template action or catalogue column outside Auto Parts; phone width (no sideways scrolling); no console errors.
- **On PostgreSQL 16 with all 121 migrations** (disposable, in memory): `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists src/published-listings src/orders src/rbac src/mcp src/channels/ebay/ebay-trading src/dashboard`: 507 pass in 39 suites, none fail, none skipped. 10 are new in `store-desk.int.spec.ts`: a vertical's route opens only its own stores (and the old address still only auto parts stores), the refund right per vertical, every count of the health view on seeded listings and orders, duplicates per eBay site with the best-selling copy kept, only confirmed duplicates ended, the fashion floor on sales, offers and live prices (raise allowed, other currencies and other verticals left alone), a message only to an order's buyer, the selling limit.
- **Start of the whole backend** against that database and a Redis: started with no error, all 45 `/api/store-workspace` routes mapped, `/api/health` 200, the new routes answer 401 without a login, and the five `store_workspace.*` keys were added to the intended roles.
- `store-orders.int.spec.ts` had one test with a fixed send-by date (22 December) that began to fail when that day passed; the date is now relative.
- **Not tested:** any change on real eBay; the ending of a running sale (eBay's rule is taken from its documentation).

## US listings apart from other marketplaces (2026-12-22)

- `PIM_IT_DATABASE_URL=… npx jest --runInBand src/published-listings`: 60 pass on PostgreSQL 16 with every migration, 1 new (the store read saves each listing's own site and keeps it when eBay leaves it out).
- Migration `1795600000000`: run, reverted and run again; also with the column and index already there, as on production.
- Speed, 1,900,000 rows (684,000 active, locally): US 0.3 s, other marketplaces 0.5 s, one country 0.1 s, all sites 0.5 s as before, page 100 of the others 1.1 s, summary 0.8 s. The index is 182 MB.
- Browser, with a stand-in API: tabs, country picker, currencies, export filter, reload of a filtered link, phone width.
- **Not tested:** production's slower disk, and the backfill of `listing_site`.

## Store lists release 6: overview, My Store removed (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest src/store-lists` (PostgreSQL with all migrations): 140 pass, 3 of them new in `store-list-overview.int.spec.ts` (each part counted once, credit for sales, other people hidden without the right, publish access per store).
- `src/orders`, `src/integrations/ebay/controllers`, `src/rbac`, `src/channels/store*`: 100 pass; the 10 in `stores.service.spec.ts` fail on unchanged main too.
- The query on production data (read-only): 0.2 s for 30 and 90 days.
- In the running app: wide, phone, links into a stage, a person without the manager right, and the redirect of `/auto-parts/my-store`.

## Store workspace, release B: orders and returns (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest src/store-lists/store-orders`: 25 pass, on PostgreSQL with every migration: two refunds at the same moment pay once, a refund after a timeout is refused, amounts over eBay's limit, permissions, other stores, partial parcels, a refusal by eBay leaves Omni unchanged, a shipment counts as done when eBay can't be read afterwards, cancellations named by item and transaction number.
- Neighbours: `src/store-lists` 133, `src/orders` with `src/rbac` 98, `src/virtual-stores` pass. With `STOCK_IT_DATABASE_URL` set, 13 MotoArk tests and 1 order-stock test fail; the same ones fail on unchanged `main`.
- New listings at once: `store-workspace.int.spec.ts` (shown right away, not doubled when published again) and `ebay-publish.service.spec.ts` (saved after success only; the same 15 tests of that file fail on `main`).
- The migration was run, reverted and run again.
- Browser, with stand-ins for eBay: sending one, some lines, and several with one refused; a refund, a cancellation, a partial offer, an itemised return refund, tracking for "item not received", phone width.
- **Real eBay, reading only** (four stores): 21 to 149 records a store in 0.9 to 1.4 s, details in 0.3 to 1 s, buyers' photos.
- **Not tested:** any change on real eBay. The request formats follow eBay's documentation; eBay's sandbox does not support these calls.

## Store lists: one part number once per store (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists`: 111 pass on PostgreSQL 16 with every migration (one new case in `store-lists.int.spec.ts`, 2 in `same-part.util.spec.ts`). Not tested: the drawer in a browser, and production data.

## Store lists release 4: listing designs (2026-12-21)

- `npx jest src/channels/ebay/store-design` (24) and, on PostgreSQL, `src/store-lists/store-list-designs.int.spec.ts` (8). `ebay-publish.service.spec.ts` has 3 new cases; its 15 older failures are unchanged. All of `src/store-lists` and `src/channels/ebay/store*`: 140 pass. `src/integrations`, `src/rbac`, `src/virtual-stores`: 281 pass.
- **Real data:** the text extraction ran on 5,800 production descriptions of all four older layouts and the plain ones: none came out empty or unbalanced, none kept a return, payment or shipping term, a picture, a link or Blackline's name.
- Browser on seeded data with real descriptions: editor, live preview, refused scripts and forms, moving and removing blocks, save, default, copy, delete, phone width. Starting the app found a missing module import that no unit test could.
- **Not tested:** a real publish with a design, how eBay shows it, and an upload to the real storage.

## Weekly read of a store (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest --runInBand src/published-listings`: 56 pass. New `published-listings-store-read.int.spec.ts` (10 on PostgreSQL): page by page, going on after a killed process, waiting for the allowance, a failed page, unseen listings, an empty answer from eBay, old copies under another marketplace, abandoned logs, no double queueing, and the call limit of the SKU check.
- `src/store-lists/store-workspace`: 34 pass.

## Store workspace, release A (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists`: 94 pass after merging release 3 (34 new in `store-workspace.int.spec.ts`), on PostgreSQL 16 with every migration applied, both new ones included.
- Speed, 240,000 active listings in one store, table cleaned: count 69 ms, title search 258 ms, newest first 79 ms, price range at page 100 102 ms, first page under 1 ms. All are index-only scans of a 63 MB index; the table itself is 268 MB there and 4 GB on production. With 13% of the rows changed and not yet cleaned, search and sorts read the table again (170 to 450 ms here, all in memory), which is why the migration also makes cleanup more frequent.
- `npx jest src/channels/ebay/store-photo-render`: 8 pass (finding the window, both ways of placing the photo, size limit).
- `npx jest src/channels/ebay/ebay-publish`: 15 of 63 fail, the same 15 as on unchanged `main`.
- `tsc` passes for backend and frontend.
- Browser, with stand-ins for eBay and S3: connected stores only, visible photos, filters, a sample whose window was found by itself, template on photos 2, 3 and 5 with a closing photo last, an edit, the 30% price question, a refusal by eBay, a bulk photo change, ending two listings, the change log, and phone width.
- **Not tested:** speed on production's slower disk (the test data was in memory), and any change on real eBay.

## Store lists release 3 (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest src/store-lists/store-list-enrich`: 35 pass (14 on PostgreSQL: export per marketplace, one store only, refused rows, vehicles, conflicts, low price, CLEAR, undo with parts published or edited since, a file in several calls, view-only access). `listing-builder.service.spec.ts` has 2 new cases. The migration was run, reverted and re-applied.
- Neighbours pass: `src/store-lists`, `src/virtual-stores` (45), `src/integrations/ebay`, `src/listings/utils`, `src/rbac`, `src/pim` (362).
- Browser on seeded data: Excel and CSV exported, filled in with Python `openpyxl` and a reordered three-column CSV, imported, saved and undone; a wrong file, an invented part number, an unknown SKU, a low price and a colleague's edit were all caught; phone width; SKU `00123` keeps its zeros.
- Volume, local: 2,000 parts export in 17 s, check in 9 s, save in 3.5 s, undo in 1.9 s. Production, read-only: 200 parts read in 1.1 s, 1,500 vehicles looked up in 0.4 s.
- Kept specifics (faster export): `store-list-specifics.service.spec.ts` (5); 65 tests pass in `src/store-lists`; with 85 categories at 0.48 s each against a real Redis, an export call takes 8.0 s while they are fetched and 2 ms afterwards, also after a restart. Browser: 454 parts in three calls, chosen parts, and the "not ready yet" message.
- **Not tested:** a real publish with imported content, and the category and specifics lookups against eBay (the test has no eBay keys; they are mocked in the tests).

## Store lists release 2 (2026-12-21)

- `PIM_IT_DATABASE_URL=… npx jest --runInBand src/store-lists src/virtual-stores`: 45 pass (14 new in `store-list-selling.int.spec.ts`: prices per store and marketplace row, rule and typed price, percent from the PIM price, low-price confirmation, view-only access, held parts, one publish per part, job results, rollback when the job fails, live / sold out / expired login, sending a price through Trading and through an offer, a refused price, and a listing that looks like another part).
- `npx jest src/listings/utils/store-price src/integrations/ebay src/channels/ebay/ebay-trading src/rbac src/mcp`: all pass (287 in the second run).
- Browser on seeded data, as a team member: price rule, typed price with the low-price question, publish panel (the real check ran and held both parts for the fake test login), send-price panel (stopped with "eBay Trading API allowance is unavailable" because the test has no eBay keys), phone width.
- **Not tested against eBay:** a real publish or price change; it needs production.

## Store lists (2026-12-21)

- `PIM_IT_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5549/listingpro npx jest --runInBand src/store-lists`: 11 pass on a disposable PostgreSQL 16 with every migration applied. They cover team access, other verticals and workspaces, blocked parts, Catalog rows, filters, stages, removal, live parts brought in, and the audit trail.
- `src/virtual-stores`, `src/catalog-import/pim`, `src/mcp`, `src/rbac`, `src/dashboard`, `src/published-listings` pass. `stores.service.spec.ts` fails 10 tests as it did before this change.
- Browser, on seeded data: gave a team its stores; added parts from the Catalog and by filter; removed parts (a live one stayed); signed in as a team member on a phone-sized screen and saw only the team's two stores.
- Volume: 240,000 active listings against 50,005 products matched in 2.0 s and 30,001 parts were brought in.

## Item locations (2026-12-19)

- Backend build type-check and frontend `tsc -b` pass. Scoped backend ESLint: prettier clean; only the repo-wide `no-unsafe-*` warnings on raw SQL results remain (same as the other stock services).
- `STOCK_IT_DATABASE_URL=… npx jest src/stock` and `PIM_IT_DATABASE_URL=… npx jest --runInBand src/catalog-import/pim` on disposable PostgreSQL 16: all pass (new `item-locations.int.spec.ts` 7 tests, `item-locations.service.spec.ts` 3; `pim.int.spec.ts` checks the lookup's `locations`).
- All 100 migrations ran in order on an empty database, ending with `CreateItemLocations1793900000000`.
- End to end on a local backend + frontend against that database: the import drawer checked and imported a 23,771-row slice of the real 2026-12-19 export (with the structure JSON), a move to bin R1-S3-B1 was saved with history and kept on re-import; the full 148,276-row CSV through the same API took ~25 s (dry run and real), and a repeat run reported every row unchanged. A first full run hit the global per-user rate limit (429), which is why the import routes have their own limit and the browser retries.

## Auto Parts PIM (2026-12-13)

- Frontend and backend production builds pass. Scoped backend ESLint passes for the PIM source and migration. The root ESLint 9 command requires a configuration file that this checkout lacks.
- The seven focused Jest suites passed 38 tests. A separate run of the broader eBay publisher suite from an archive of unchanged HEAD also reproduced 15 failures out of 51, including a missing `inventoryApi.getLocation` test mock.
- All migrations from an empty schema passed on disposable PostgreSQL 16. The PIM migration passed a revert and reapply. With `PIM_IT_DATABASE_URL` pointing to that migrated disposable database, `npm test -- --runInBand --runTestsByPath src/catalog-import/pim/pim.int.spec.ts` passed six tests covering tenant, store and warehouse scope, connector races, inspection reopening, draft staging and sales evidence.
- Chromium with authenticated API fixtures exercised product classification, daily production, uploaded SKU comparison with leading zeros, draft review and sales evidence, manual lookup, inbox lookup, and the stock-only sign-in route.
- Live WATI and eBay verification still needs approved staging connections.

## PIM catalogue sync and sliced refresh (2026-12-19)

- Disposable PostgreSQL 16 (Docker, port 5548) with every migration applied from an empty schema.
- `PIM_IT_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5548/listingpro npx jest --runInBand src/pim src/catalog-import/pim`: 10 suites, 95 tests pass. New: `pim-catalog-sync.spec.ts` (15: mapping, condition, stock bucket, range filters, slice boundaries, stop on low disk) and `pim-catalog-sync.int.spec.ts` (3: adds and updates only the right products, keeps an enriched title and an existing stock bucket, case-different SKUs, fashion rows ignored, a second sync has nothing to do; slices of 1 and 3 products give exactly the rows of one rebuild, including same-part fitment; `--prune` keeps catalogue products).
- The integration test found a bug before release: the catalogue's `updatedAt` has microseconds and PIM's copy milliseconds, so every catalogue product looked changed on every run; the comparison is now to the millisecond.
- Compiled code against the same database: `PimService.scheduledSync()` ran sync → slice → analysis as one `daily` run (summary with `catalogSync` and `sources`, the latter renamed `sourceRefresh` on 2026-12-21; overview shows `catalogSync`), and with `PIM_MIN_FREE_DISK_GB` set impossibly high the run failed with the disk message before writing. `node dist/src/scripts/pim-run.js --refresh` did the same from a shell.
- Production timing (read-only): per 12,000-product slice the catalogue and listing-record joins take about 1 s and the eBay-listing join about 20 s, so the daily run should take roughly 15–25 minutes.
- Production (released 2026-12-19): the first run went through the service's code from a one-off process: sync, 13 refresh slices in 38 minutes with no disk error, analysis; 64 minutes in total. It exposed a slow per-row SKU lookup (77 s per batch), fixed in `554087c2` and checked on production (sync step 2 s). The scheduled 01:30 UTC run has not happened yet.

## PIM Seller Hub export (2026-12-15)

- `npx jest src/pim/pim-ebay-export.spec.ts` (11) and, with `PIM_IT_DATABASE_URL` on the disposable PostgreSQL 16, `src/pim/pim-ebay-export.int.spec.ts` (3): filters, ids, item-specific columns, year expansion with deduplication, report order, and policy and location options. The existing `pim.service.export.spec.ts` and `pim.service.filters.spec.ts` still pass.
- Real data: 500 "ready" products and their 15,218 fitment ranges were copied read-only from production into the disposable database. The export gave one 11 MB file of 42,966 lines: every row is one physical line with 102 cells, there are 79 `C:` columns, and photos use eBay's full-size rendition.
- Browser (local backend and frontend): the PIM Products tab shows the button and panel, and Download zip returns 200 `application/zip`. The archive tested valid, and an invalid `country` returns 400.
- Not done: no file was uploaded to eBay Seller Hub.

## Virtual stores (2026-12-15)

- Migrations from an empty schema passed on disposable PostgreSQL 16 (Docker, port 5547). `1793700000000-CreateVirtualStores` passed a revert and reapply.
- `PIM_IT_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5547/listingpro npx jest --runInBand --runTestsByPath src/virtual-stores/virtual-stores.int.spec.ts src/virtual-stores/virtual-store-rules.spec.ts`: 20 tests pass. They cover exclusive units with parallel claims, blocked stock, store scope, the store split, publish results, the other-route guard, sale booking once, stock-drop shrink, release with listing end, move, expiry and per-store errors.
- Regression: `pim.int.spec.ts`, `pim.spec.ts`, `parts-search.spec.ts` and `cross-store-sale-sync.service.spec.ts` pass (61 tests).
- The full backend booted against that database with Redis. Permissions were seeded and `/api/virtual-stores/*` answered.
- In a browser with a seeded demo workspace, these were exercised end to end as a seller and as a manager:
  - PIM Units column, block reason and Add to my store
  - My Store totals, store list limited to the seller's stores, and the over-allocation refusal
  - A real publish through the multi-store pipeline (blocked by validation, because the demo accounts have no token, marketplace or photos), with per-store errors shown
  - Team view, and Move with notifications
- Not run: a real eBay publish, sale or end call.

## Performance pass (2026-11-28)

- `npm run build` in the repo root (`tsc -b && vite build`) passes. The entry chunk is 329.9 kB raw / 98.7 kB gzip (it was 2.53 MB / 648 KB).
- `npm run build` in `backend/` (`nest build`) passes.
- `npx jest --runInBand --runTestsByPath src/catalog/catalog-workspace.service.spec.ts src/published-listings/published-listings.spec.ts src/published-listings/published-listings-response.util.spec.ts` in `backend/`: 3 suites, 26 tests pass.
- Browser smoke test with the Vite dev server, against a throwaway stub on port 4191 (not in the repo) that returns a signed-in user and sidebar config. The landing page, the three login routes and the Auto Parts shell with its dashboard render through their lazy chunks with no runtime error. The stub is not a real backend, so no data path ran end to end.
- The image-drive folder SQL (lateral subquery, `json_agg`, soft-delete filter, four thumbnails, `ORDER BY name`) was executed on PostgreSQL 16 with the production column names and returned the expected rows.
- Not run in this pass: the TypeORM-generated SQL for published-listings counts, the listings summary aggregate and the published-listings summary aggregate have no database test. Run them against a restored copy before deploying.

## Fashion source catalogue import

Focused regression coverage includes `backend/src/catalog-import/catalog-import.service.spec.ts`, `backend/src/catalog-import/catalog-product.service.spec.ts`, `backend/src/verticals/fashion-catalog-export.spec.ts`, `backend/src/verticals/fashion.config.spec.ts`, `backend/src/verticals/fashion-image-analysis.service.spec.ts`, and `backend/src/verticals/fashion-capture-reliability.spec.ts`. Run `cd backend; npm test -- --runInBand --runTestsByPath src/catalog-import/catalog-import.service.spec.ts src/catalog-import/catalog-product.service.spec.ts src/verticals/fashion-catalog-export.spec.ts src/verticals/fashion.config.spec.ts src/verticals/fashion-image-analysis.service.spec.ts src/verticals/fashion-capture-reliability.spec.ts` after importer or source-field changes; the current main-based run passes 33 tests. A clean backend/frontend build also checks the import, editor, and publish flow.

## Fashion capture reliability (2026-10-13)

Production follow-up: the same browser suite passed against the deployed bundle.
A separate actual Fashion upload/S3/proxy smoke passed, as did deployed UUID
validation and a live database allocator check rolled back without retained
counter changes. See [release evidence](FASHION_CAPTURE_RELEASE_2026-10-13.md).

Full screen camera follow-up: the browser suite also verifies exact viewport
coverage for the dialog/video and visible controls at 390×844, 844×390 and
1280×900; full-size review dimensions; captured JPEG aspect ratio matching the
preview; and stream replacement/release when switching cameras. Main and
cumulative production frontend builds and scoped camera lint pass.
These scenarios also pass against the deployed full screen camera bundle
`a84fa885`; the backend container was unchanged and public health remained healthy.

- Frontend and backend builds pass. The changed frontend files pass ESLint using
  a scoped TypeScript/React-hooks configuration. The root `npm run lint` remains
  blocked by the existing missing ESLint 9 configuration. Backend lint also has
  existing formatting/type-lint findings outside the changed code.
- `cd backend; npm test -- --runInBand --runTestsByPath src/verticals/fashion-capture-reliability.spec.ts src/verticals/fashion.config.spec.ts src/verticals/fashion-image-analysis.service.spec.ts`
  passes **26 tests**. Use explicit paths: a worktree name containing "fashion"
  makes Jest's path-pattern option select unrelated suites.
- `node scripts/test-fashion-capture-ui.mjs` against `FASHION_UI_URL` (default
  `http://127.0.0.1:3935`) uses authenticated API fixtures and Chromium's synthetic
  camera. It covers continuous capture, retake, concurrency, cleanup, photo roles,
  size correction, next garment, failed upload, interrupted create, camera/SKU/
  upload deadlines, late camera grants and Add Item. Set `FASHION_PLAYWRIGHT_PATH`
  and optionally `FASHION_CHROME_PATH` for the local test runtime.
- `FASHION_TEST_DATABASE_URL=<disposable PostgreSQL URL> node scripts/test-fashion-sku-postgres.cjs`
  exercises real PostgreSQL locking and 30 simultaneous reservations across three
  organizations. **Use only a disposable database**; the script creates minimal
  test tables. It requires a compiled backend.
- Broader suite run: 86 suites/704 tests passed, 9 suites/47 tests failed and 19
  tests skipped. Failures are in unchanged B&I, eBay/catalog and ingestion code;
  no Fashion test failed. Physical iOS/Android camera behavior and actual S3
  uploads are not proved by the browser fixtures.

## PrimeMotive US reconciliation — committed 2026-11-05
Data-only operational repair; application code/builds were not changed.
JavaScript syntax checks passed for the operational helpers. A production
rollback trial performed 71,911 mirror updates and 18,624 inserts and verified
all 90,535 source rows with zero mismatches before rolling back. A separate
publication-link rollback trial verified 5,222 links with zero mismatches.
The combined production transaction then committed and an independent
post-commit pass again verified all 90,535 mirror rows and 5,222 links with
zero mismatches. The verified population has 50,935 active, 37,940 out of stock,
1,660 ended, and 62,221 advertised available units. Backend health was HTTP 200.
After historical credentials returned 401, the user explicitly approved a
reader-password reset. It committed with an audit record and protected server
credential/rollback files. Authenticated checks then passed with HTTP 200 for
representative active (qty 1), out-of-stock (qty 0), and ended (qty 0) records,
and for the dedicated PrimeMotive feed. Item IDs, statuses, and quantities were
asserted; syntax checks passed for the reset and verification helpers. Roles
and permissions were unchanged. Consumer applications still need the rotated
credential before their own authentication is considered verified. See the
[production record](PRIMEMOTIVE_US_RECONCILIATION_2026-11-05.md) for scope,
backup integrity, source/live-report checksums, and remaining gates.
## MotoArk lifecycle — deployed 2026-11-03
Backend `npm run build` passes. Targeted, non-mutating ESLint on
`src/integrations/motoark/*.ts` and the two new migrations passes with
**0 errors / 0 warnings**. The normal backend lint command uses `--fix` across
the repository, so it was not used to rewrite unrelated files.
The complete focused run passed **42 tests across 4 suites**:
```bash
cd backend
# Set STOCK_IT_DATABASE_URL to an isolated disposable PostgreSQL >= 15 database.
npm test -- --runInBand --runTestsByPath \
  src/integrations/motoark/motoark.int.spec.ts \
  src/orders/orders.service.spec.ts \
  src/published-listings/published-listings.spec.ts \
  src/published-listings/published-listings-response.util.spec.ts
```
The database suite covers atomic duplicate delivery and payload conflict,
last-unit contention, partial shipments/cancellations, quarantine/inspection/
disposal, refund without restock, tracked unit identity, crash rollback and
retry, permission/store/organization boundaries, late-commit sequence cursors,
outbound organization isolation/order, successful absolute quantity pushes,
and down/up migration roundtrips in a rollback transaction. Existing
published-listing offer-resolution coverage was corrected to use an Inventory
API fixture and the current constructor dependencies. Two final snapshot UUID
cursor regression cases are also included in that suite.
Final follow-up verification passed **9 selected cases** (35 others skipped by
the explicit name filter): the revised partial-lifecycle projection, outbound
claims, acknowledged channel quantity changes, migration roundtrip, signatures,
UUID snapshot cursors, and protected generic order actions. The first attempt
at this follow-up lost its idle SSH tunnel; reconnecting with keep-alives and
rerunning passed. This was isolated test connectivity, not a production or
application database failure.
A candidate derived from `realtrackapp-backend:ebay-revise-00aad7cd` first
started against a **schema-only** production copy plus separate test
Redis/PostgreSQL, without production application data or credentials. Both
migrations applied there. Its app-module merge preserves production's
PartsSearch module, absent from this checkout.
The reviewed image was deployed to production on 2026-11-03 after a full
pre-migration backup passed archive validation. The backend and public health
checks returned 200; unauthenticated MotoArk and legacy sales routes returned
401. An existing external-reader account verified the snapshot and committed
change feed, unmapped quantity behavior, signed synthetic event handling,
deduplication, payload conflict, invalid signature, strict validation, status
lookup, and fixture-only legacy receipt. The external reader had no physical
return permissions. The test synthetic lifecycle event created zero orders and
zero stock movements. The lifecycle key is separate from the preserved legacy
key; marketplace stock pushing remains off. See the
[contract and production release record](../operations/MOTOARK_RELEASE_2026-11-02.md).
> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Note**: Lightweight stub. Omni Core has sparse automated test coverage.
> For the definition of done, see this file's checklist.

---

## Current Test Coverage

- **Backend**: 9 `.spec.ts` files (Jest), 1 e2e test (`test:e2e`)
- **Frontend**: No meaningful tests
- **Framework**: Jest (backend only)

## Fashion catalogue import recovery (2026-10-22)

The focused worker recovery checks pass with `cd backend; npm run build` and `npm test -- --runInBand --runTestsByPath src/catalog-import/processors/csv-import.processor.spec.ts src/catalog-import/catalog-import.service.spec.ts src/storage/image-processor.service.spec.ts` (3 suites, 7 tests). They cover retained source image URLs, transient versus permanent image failures, and transient database retry classification, the default image pixel ceiling, and the Fashion-only 25 MP override that preserves the 2048-pixel WebP output. The production import remains an operational follow-up; permanent source URL failures remain row-level warnings.

## Running Tests

Fashion catalogue import (2026-10-20): backend and frontend production builds passed. `cd backend` then `npm test -- --runInBand --runTestsByPath src/catalog-import/catalog-import.service.spec.ts src/verticals/fashion-catalog-export.spec.ts src/verticals/fashion.config.spec.ts src/verticals/fashion-measurements.spec.ts` — 27 tests passed. This covers source-specific column mapping (including category ID/name), item-specific mapping, unit-unspecified measurement preservation, custom specifics publishing, and existing Fashion validation/chart behavior. No production import or S3 write was run.

Fashion bulk marketplace selection (2026-11-07). Frontend and backend builds passed. The focused `ebay-multi-store-listing.service.spec.ts` suite passed all eight tests, including enabled marketplace selection and rejection of disabled marketplaces before queueing. A local browser fixture verified that switching a Germany-default seller to the US loads the US shipping policy and submits the US marketplace and policy together. Frontend lint lacks an ESLint configuration, and the backend lint run reported formatting and typing findings in the touched files.

Fashion inventory location (2026-11-07). The inventory client, inventory-location utility, publisher and bulk publisher suites passed all 79 tests. Coverage confirms that Fashion uses the enabled location requested by the target marketplace, blocks missing or disabled keys, and sends Dallas, TX 75234 as the item location when publishing through the Trading API. eBay confirmed the new `US_Dallas_75234` warehouse on the intended production account. The RealTrack mapping depends on deployment of the location fix.

Catalog import recovery (2026-10-22): `cd backend` then `npm run build` passed; `npm test -- --runInBand --runTestsByPath src/catalog-import/processors/csv-import.processor.spec.ts src/catalog-import/catalog-import.service.spec.ts` — 5 tests passed. The focused checks cover preserving original image URLs for resume, transient versus permanent image failures, and transient database retry classification. The production worker changes remain local pending deployment; this verification made no production writes.

Add Part recovery regressions (2026-10-13): `cd backend` then `npm test -- --runInBand --testPathPatterns="part-photo-evidence|add-part-recovery"` — six tests passed. Backend build and isolated production-image checks also passed. These cover bounded default AI requests, preservation of provider errors, billing classification, complete OCR token matching, and alternate printed identifiers. Production-image checks additionally cover explicit ECU prompt parsing and high image detail; see [recovery record](ADD_PART_RECOVERY_2026-10-13.md).

```bash
# Backend
cd backend
npm run test           # Unit tests (Jest)
npm run test:e2e       # E2E tests

# Multi-user concurrency regression (subset)
npm test -- --testPathPatterns="job-visibility|scheduler-leader|heavy-job-limiter|listings.concurrency"

# B&I catalog UI with mocked authenticated API responses
# Requires a running frontend (default http://127.0.0.1:3923). Optional:
#   CATALOG_UI_URL
#   CATALOG_PLAYWRIGHT_PATH  (default .codex-fashion-test-runtime/node_modules/playwright/index.mjs)
#   CATALOG_CHROME_PATH      (default Google Chrome on Windows)
# Last local run 2026-09-13: PASS (mocked API only; not live backend integration)
node scripts/test-business-industrial-catalog-ui.mjs

# Load baseline (requires k6 — see docs/load/README.md)
k6 run scripts/load/k6-baseline.mjs
```

## Where Tests Are Needed (Priority)

From [/docs/context/NEXT_STEPS.md](../context/NEXT_STEPS.md):

1. **Auth/RBAC** — login, permission enforcement, 403 on unauthorized routes
2. **eBay publish/sync** — OAuth flow, token refresh, publish success/failure
3. **Catalog import** — CSV parsing, validation, processing
4. **Frontend route protection** — ProtectedRoute permission gating

## Test Patterns

### Backend Unit Test (Jest + NestJS Testing)

```typescript
// backend/src/auth/auth.service.spec.ts
describe('AuthService', () => {
  let service: AuthService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [AuthService, ...]
    }).compile();
    service = module.get(AuthService);
  });

  it('should validate user credentials', async () => {
    // ...
  });
});
```

### E2E Test

```typescript
// backend/test/app.e2e-spec.ts
describe('Auth (e2e)', () => {
  it('/api/auth/login (POST)', () => {
    return request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
  });
});
```

---

## Definition of Done (Task Completion)

Before completing any meaningful task:

- [ ] Code compiles / builds where applicable
- [ ] Tests/lint/build run where applicable
- [ ] Relevant docs updated
- [ ] API docs updated if routes changed
- [ ] DB docs updated if schema changed
- [ ] Auth/RBAC docs updated if permissions changed
- [ ] Product docs updated if behavior changed
- [ ] CHANGELOG.md updated
- [ ] New risks/gaps documented

---

*Created: 2026-06-06 (stub).*
