> ⚠️ MOVED → [/docs/architecture/DEPLOYMENT.md](DEPLOYMENT.md) (2026-06-06)

## Image Drive counts days by the Google Drive day folder (2027-01-01 04:57 UTC, PR #243) — current backend and frontend

Images `dayfolder-20270101`. Backend = `stickermatch-20270101` (PR #241, live since 03:16 UTC) + 4 compiled files (`image-drive-asset.entity`, `google-drive-sync.plan`, `google-drive-sync.service`, `photo-drafts.service`) + the migration. Frontend = the live files of `uploaddate-20270101` with three labels changed in the Image Drive page ("Day", "Photos") and new file names. Only the image lines of the Compose config changed.

- **Migration:** `1796800000000` ran on start (nullable column `image_drive_assets.google_day`).
- **Frontend not built from `main`:** `main` still holds page changes that are not live (see the 2026-12-30 16:41 UTC entry), so the labels were changed in the live files.
- **Before the switch:** the 4 files differed from the live ones only by this change; the image booted on an empty database, where the save statement and the day counts were tested.
- **Switch:** publish queue paused 04:56:56, backend healthy by 04:57:37, website 04:57:43 UTC.
- **Older photos:** the full list was forced by deleting the Redis key `image-drive:google-sync:full-list-at`. The 05:00 run took 3 min 15 s and gave all 68,353 dated photos a day.
- **Checked live, read-only:** 22 December has 180 part folders (190 before), 28 December 300 (298 before; Google Drive shows 301, one is empty).
- **Not checked:** the page while signed in.
- **Release directory:** `/home/ubuntu/realtrackapp-dayfolder-20270101/`; `rollback.sh backend` returns to `stickermatch-20270101`, `rollback.sh frontend` to `uploaddate-20270101`. The column can stay. Build the next images FROM these. `listthrottle-stickermatch-20270101` was built before this release and would undo it: rebuild it.

## Backend release 2027-01-01 03:16 UTC: photos by sticker SKU (PR #241) — superseded at 04:57 UTC by `dayfolder-20270101`, built on it

Image `stickermatch-20270101` = `readerloop-20270101` (PR #242, live since 03:07 UTC) + 4 compiled files: `pipeline.processor`, `folder-stickers.service`, `storage.module`, `sticker-photos.service`. The frontend stays `uploaddate-20270101`. No migration, no setting changed; only the image line of the Compose config changed.

- **Checked before:** booted on an empty database; a listing without photo got the photo of the folder whose sticker shows its SKU, once, and a listing without a sticker stayed empty.
- **Checked after:** healthy, no errors in the log, the 4 files match the build.
- **Not tested:** a full pipeline job with a misspelled folder on production.
- **Release directory:** `/home/ubuntu/realtrackapp-stickermatch-20270101/`; `rollback.sh backend` returns to `readerloop-20270101`.
- **Docker:** run one `docker build` or `docker images` at a time. Several at once held each other up for about 5 minutes (the site stayed up).

## The photo reader no longer repeats a folder (2027-01-01 03:07 UTC, PR #242, main `6504a540`) — superseded at 03:16 UTC by `stickermatch-20270101`, which keeps this fix

Backend image `readerloop-20270101` = `uploaddate-20270101` + `photo-listings/folder-stickers.service`. No migration, no frontend change (the frontend stays `uploaddate-20270101`). Only the image line of the Compose config changed.

- **Before the switch:** the compiled file differed from the live one only in `finish()`; the image loaded the whole app module; the production database planned the new query (read-only, not run).
- **Switch:** publish queue paused 03:06:10, switching 03:06:16, backend healthy by 03:07:20 UTC, queue resumed 03:07:23.
- **Checked live:** health 200, no errors in the log since the start, no folder waiting or claimed.
- **Not checked:** a real folder in the loop's situation; none was waiting.
- **Release directory:** `/home/ubuntu/realtrackapp-readerloop-20270101/`; `rollback.sh backend` returns to `uploaddate-20270101`. Do not build from this image any more; see the newest release at the top.

## Image Drive uses the Google Drive upload date (2027-01-01 02:32 UTC, PR #239, main `e631cc0b`) — superseded

Images `uploaddate-20270101`. Backend = `stickersku-20270101` (PR #238, live since 02:19 UTC) + 6 compiled files. Frontend = the live source `sheetorder-20261231` + `ImageDrivePage`, `SyncDateSummary`, `imageDriveApi`. Only the image lines of the Compose config changed.

- **Migration:** `1796700000000` ran on start (nullable column `image_drive_assets.google_uploaded_at`).
- **Before the switch:** the base compile matched the live files apart from source-map comments; the image booted against an empty database.
- **Switch:** publish queue paused 02:31:46, backend healthy by 02:32:28, website 02:32:45 UTC.
- **Older photos:** the full list was forced by deleting the Redis key `image-drive:google-sync:full-list-at`. The 02:40 run took 3 min 19 s and dated 68,353 photos. 40 synced photos have no date because they were deleted or trashed in Google Drive since (two checked); they keep `created_at`.
- **Checked live, read-only:** nine photos have the same time as in Google Drive; 21 December went from 18,491 photos to 1,454; the page and the pipeline sheet give the same folder counts for five days.
- **Not checked:** the page while signed in.
- **Release directory:** `/home/ubuntu/realtrackapp-uploaddate-20270101/`; `rollback.sh backend` returns to `stickersku-20270101`, `rollback.sh frontend` to `sheetorder-20261231`. The column can stay. Build the next images FROM these.

## Hourly listing overview in 2 seconds (2026-12-30 16:54 UTC, PR #231, main `6e6d03e8`) — superseded

Backend image `hourly-6e6d03e8-20261230` = `imgdrive-43b9d93c-20261230` + `dashboard/all-verticals-overview.service`. No migration, no frontend change (the frontend stays `imgdrive-43b9d93c-20261230`).

- **Before the switch:** the base compile matched the live file. The new image ran the real job code on production data, read-only, with the save caught: 47 rows, 734,201 listings, 834,715 units and the same value and store/site groups as the live 16:17 run, in 1.6 s against 54.5 s.
- **Switch:** paused the publish queue at 16:53:39, healthy at 16:54:20 UTC, queue resumed 16:54:21.
- **First real run (17:17 UTC):** 47 rows in 1.8 s, 0 errors.
- **Release directory:** `/home/ubuntu/realtrackapp-hourly-6e6d03e8-20261230/`; `rollback.sh backend` returns to `imgdrive-43b9d93c-20261230`. Build the next backend FROM this image.

## Image Drive opens without freezing (2026-12-30 16:41 UTC, PR #229, main `43b9d93c`) — superseded

Images `imgdrive-43b9d93c-20261230`. Backend = `searchfix-199bed8b-20261230` + `storage/image-drive.service`. Frontend = the live source + `ImageDrivePage.tsx`. No migration. Only the image lines of the Compose config changed.

- **Frontend source:** the rebuild of the live source matched all 223 live files byte for byte first. A build of `main` does not match: `ExportTemplatesModal`, `PimCatalogPage`, `PimStockPage`, `pimApi`, `AddToStoreListDrawer` and `storeListApi` hold changes that are on main but not live (item locations, PIM date-added filter, one part number per store, store choice in the export dialog). They stay out of this release.
- **Before the switch:** old and new backend gave the same stats, folder list and search on production data, read-only; the new website was served from a private container.
- **Switch:** backend healthy by 16:41:53 UTC, publish queue paused for 42 seconds. The website went live at 16:41:58, was put back at about 16:42:43 because the release script looked for the wrong `index-*.js` (the build has two), and went live again at 16:43:32 with a check that compares the served page with the build. The new website itself had answered correctly.
- **Not checked:** the page while signed in.
- **Release directory:** `/home/ubuntu/realtrackapp-imgdrive-43b9d93c-20261230/`; `rollback.sh backend|frontend` returns to `searchfix-199bed8b-20261230` / `drivesheet2-6b0b5347-20261230`. Build the next images FROM these. `web.sh` holds the corrected website check.

## Faster Listings, Image Drive search fix, JIT off (2026-12-30 15:16 UTC, PRs #226 and #227, main `199bed8b`) — superseded

Backend image `searchfix-199bed8b-20261230` = `pageload-65a47f75-20261230` + `listings/search.service` and `storage/image-drive.service`. No migration. Only the image line of the Compose config changed; the frontend stays `drivesheet2-6b0b5347-20261230`.

- **Database setting:** `jit = off` since 15:15 UTC (`ALTER SYSTEM` + reload, no restart). See `docs/SETUP_AND_DEPLOYMENT.md`.
- **Before the switch:** old and new image compared on production data, read-only: same listings, facets equal apart from the order of tied values; Image Drive search failed on the old image and works on the new one.
- **Switch:** 15:16:19 to healthy by 15:16:57 UTC, publish queue paused for 44 seconds, files other sessions keep in the container saved and put back.
- **Checked live:** health 200, no error line in the log, order poll ran.
- **Not checked:** the pages while signed in.
- **Release directory:** `/home/ubuntu/realtrackapp-searchfix-199bed8b-20261230/`; `rollback.sh backend` returns to `pageload-65a47f75-20261230`. Build the next backend FROM this image.

## Faster Fashion catalogue and insights (2026-12-30 14:54 UTC, PR #225, commit `65a47f75`) — superseded

Backend image `pageload-65a47f75-20261230` = `skuguard-26d777e8-20261230` + the compiled files of this change. Only the image line of the Compose config changed; the frontend stays `drivesheet2-6b0b5347-20261230`.

- **Migrations:** `1796400000000` and `1796500000000` ran on start. Their indexes already existed (added by hand the same day), so they only recorded themselves.
- **Before the switch:** old and new image compared on production data, read-only: same catalogue results apart from the order of tied categories.
- **Switch:** 14:54:04 to healthy by 14:54:48 UTC, publish queue paused for 54 seconds, files other sessions keep in the container saved and put back.
- **Checked live:** health 200, no error line in the log, order poll ran at 14:55:06 UTC.
- **Not checked:** the pages while signed in.
- **Release directory:** `/home/ubuntu/realtrackapp-pageload-65a47f75-20261230/`; `rollback.sh backend` returns to `skuguard-26d777e8-20261230`. Build the next backend FROM this image.

## Pipeline sheet covers every filtered folder (2026-12-30 09:22 UTC, PR #221, main `0b4b0c4c`) — superseded

Images `drivesheet2-6b0b5347-20261230` = `drivesheet-3b8eddbb-20261230` + two compiled backend files and a rebuilt frontend. No migration. Release directory `/home/ubuntu/realtrackapp-drivesheet2-6b0b5347-20261230/`; `rollback.sh backend|frontend` returns to `drivesheet`.

## Image Drive pipeline sheet (2026-12-30 09:10 UTC, PR #219, main `6b88f1dc`) — superseded

Images `drivesheet-3b8eddbb-20261230` = `republish-af490b9e-20261229` + six compiled backend files and a rebuilt frontend. No migration. Only the image lines of the Compose config changed. Release directory `/home/ubuntu/realtrackapp-drivesheet-3b8eddbb-20261230/`; `rollback.sh backend|frontend` returns to `republish`. Checked: backend healthy, no backend errors, the new route answers 401 without sign-in, and the deployed code produced a 5,376-row sheet (3,493 with a SKU). The button was not clicked in a signed-in browser.

## Publishing again updates live listings (2026-12-29 11:04 UTC, PR #217, main `af490b9e`) — superseded

Images `republish-af490b9e-20261229` = `imgdates-a0fdc361-20261229` + one compiled backend service file and a rebuilt frontend. No migration. Only the image lines of the Compose config changed. Release directory `/home/ubuntu/realtrackapp-republish-af490b9e-20261229/`; `rollback.sh backend|frontend` returns to `imgdates`. Checked: backend healthy, API and site answer 200, no backend errors in the first minute. Not yet tried on a real eBay listing.

## Store workspace for every vertical; buyers, sales, money, store health (2026-12-25 13:05 UTC, PRs #191 and #192, main `1b4440ac`) — superseded

- **Backend `storedesk-1b4440ac-20261225`** (healthy 13:05:36 UTC) = `sheetenrich-b5cf503a-20261225` image (PR #193, live 12:56 UTC the same day, another session) + 45 files: 9 new modules and 9 changed ones, with their maps and types. No migration.
- **Three files were merged, not replaced.** The live `ebay-trading-api.service.js`, `mcp-action-runner.js` and `store-lists.service.js` differ from main (the Trading liveness pass and the same-part check are on main but not released). Only this change's lines were put into the live copies; the diff against live equals the diff of the change. The other 15 live files were identical to a build of main `2bcd236c`.
- **Frontend `storedesk-1b4440ac-20261225`** (13:05:40 UTC) = live source + the `src` diff `1b4440ac b5cf503a` (PR #193, already live) + `2bcd236c 1b4440ac`. Against the frontend live before: 6 new chunks, the changed pages, and chunks that only differ by icons moved into shared chunks and import names. 215 files.
- **Before the switch:** all 45 files checked in the staged image, the app module loads, the Compose configuration differs only in the image line, and the image booted against an empty database on a closed network (healthy, 47 `/api/store-workspace` routes, 401 without a login).
- **Switch:** the publish queue was paused for 43 seconds; the files other sessions keep in the container were saved and put back.
- **Checked live:** health 200; the new routes answer 401 without a login through nginx; no error line in the log; the 4 files of PR #193 and the 45 of this release are in the container; the order poll ran at 13:06 UTC; publish limit, assistant actions, one-minute order poll and the keys are still set.
- **Permissions:** the five `store_workspace.*` permissions were created and given to the default roles of Fashion, B&I and `manager`. The customised roles (`super_admin`, `admin`, `staff`) are skipped by the sync. On the owner's word, `store_workspace.promotions.manage` and `store_workspace.money.view` were granted to `super_admin` and `admin` at 17:33 UTC (4 rows in `role_permissions`, one transaction). `staff` has none of the five, and the three `store_workspace.orders.*` permissions stay with the Fashion and B&I roles.
- **Not checked:** the pages while signed in, and any real change on eBay from the new views (an answer to a buyer, an offer, a sale).
- **A slip:** a read-only check script of this session from 06:16 UTC had stayed in the backend container as an idle process and held up the release of PR #193 for a few minutes, because the switch waits for one-off scripts. It was stopped by its process id. The image has no `ps`; look in `/proc` after a cancelled script.
- **Release dir:** `/home/ubuntu/realtrackapp-storedesk-1b4440ac-20261225/` (`rollback.sh backend|frontend` → `sheetenrich-b5cf503a-20261225`). Next builds go FROM it. Local sources: `F:\apps\.sw-rel` (`ov` = backend overlay, `fe` = live frontend source).

## PIM selling price next to the supplier's list price (2026-12-24 11:48 UTC, main `a3ba9d65`) — superseded

- **Backend `pimsell-a3ba9d65-20261224`** (healthy 11:48:28 UTC) = `pbguess-19d83275-20261224` image + 12 files (`pim.service`, `pim-ebay-export`, `mcp-tools.service`, the migration). The live files differed from the new build only by this change.
- **Migration first:** `1795700000000-AddPimSellingPrice` was the only one pending and ran with the staged image (`migrate.sh`). Two nullable columns and one check; the previous backend works with them.
- **Frontend `pimsell-a3ba9d65-20261224`** (11:49:02 UTC) = live source + the `src` diff `19d83275 a3ba9d65`. The rebuild of the live source matched all 208 live files first. Item locations are still not in the build.
- **Data:** 20,059 FEBEST products got a USD selling price in one transaction. The AED list price of every one is unchanged. Backup and script: `~/febest-pim-selling-20261224/`.
- **Checked live:** every row against the approved file, `pim_search` returns both prices, no errors in the log. **Not checked:** the PIM pages while signed in, and an eBay export file from production.
- **Release dir:** `/home/ubuntu/realtrackapp-pimsell-a3ba9d65-20261224/` (`rollback.sh backend|frontend` → `pbguess-19d83275-20261224` / `haiku-69e2d118-20261222`; the columns can stay). Next builds go FROM it.

## Store lists release 6: overview, My Store removed (2026-12-21 15:31 UTC, PR #175) — superseded

**Backend `stover-1b3ca586-20261221`** (healthy 15:31:19 UTC) = `mcpmgr-c766cb99-20261221` image + 40 dist files (6 new), and `dist/src/virtual-stores` (33 files) deleted in the image, because the entity glob would still load it. 2,599 → 2,572 dist files. No migration.
- **Built from commit `d63b4f84`, not from main.** Main also has #166/#167 (one part number once per store, waiting for the owner) and #176/#177 (a sale takes the part off PIM stock, migration `1795300000000`, released by its own session). **None of these four is in this image.**
- An overlay for `cross-store-sale-sync.service.js` made before this release (`saleq-d7782c84`) must be rebuilt: it queries the My Store tables again.

**Frontend `stover-1b3ca586-20261221`** (15:31:25 UTC) = live source + `StoreListsOverview.tsx`, `StoreListsPage.tsx`, `storeListApi.ts` of PR #175. 200 assets.

**Checked before:** the 20 live `.js` and `.d.ts` files it replaces equal the before-build; every live file that mentions `virtual-store` is replaced; smoke test; boot on a closed network (`/api/store-lists/overview` 401, `/api/virtual-stores/stores` 404). **After:** 40 files as built, no errors in the log, the Overview page opened while signed in: 13 stores, 30 days, 5 people; `/auto-parts/my-store` goes to Store lists.

**Left behind on purpose:** the four empty `virtual_store_*` tables and the `virtual_store.manage` row in `permissions`, so that `rollback.sh` works. Drop them in a later migration.

**Release dir:** `/home/ubuntu/realtrackapp-stover-1b3ca586-20261221/` (`rollback.sh` → `mcpmgr-c766cb99-20261221`, `rollback-frontend.sh` → `stmcp-d0bb1f2c-20261221`). Next builds go FROM it.

## `mcp.write` for managers and listing managers (2026-12-21 13:54 UTC, PR #173) — superseded

**Backend `mcpmgr-c766cb99-20261221`** (healthy 13:54:38 UTC) = `stmcp-d0bb1f2c-20261221` image + `rbac/permission-registry.js` (+map). The startup sync added two rows to `role_permissions` (`manager` and `listing_manager`, `mcp.write`) and changed nothing else (779 to 781 rows, compared).

**Release dir:** `/home/ubuntu/realtrackapp-mcpmgr-c766cb99-20261221/` (`rollback.sh` → `stmcp-d0bb1f2c-20261221`; its startup sync takes the permission away again). Next backend builds go FROM it. The frontend stays `stmcp-d0bb1f2c-20261221`.

## Store lists release 5: assistant tools (2026-12-21 13:44 UTC, PR #168 and #169) — superseded

**Backend `stmcp-d0bb1f2c-20261221`** (healthy 13:44:27 UTC) = `stborders-8ce2485a-20261221` image + 28 dist files (3 new): `mcp/` and `store-lists/` (PR #168, #169). No migration. Built from main without PR #167 ("one part number once per store") in `store-lists.service.ts`, because that change waits for the owner; #166 and #167 are on main but not live.

**Frontend `stmcp-d0bb1f2c-20261221`** (13:44:35 UTC) = live source + `AiApprovalsPage.tsx`, `StoreListFiles.tsx`, `aiApprovalsApi.ts` of PR #168. The rebuild of the live source matched all 199 live assets first. 200 assets.

**Checked before:** 16 live files equal to the before-build, smoke test, boot test on a closed network. **After:** 28 files as built, routes answer, no errors in the log. The new tools were not called on production yet.

**Release dir:** `/home/ubuntu/realtrackapp-stmcp-d0bb1f2c-20261221/` (`rollback.sh`, `rollback-frontend.sh` → `stborders-8ce2485a-20261221`). Next builds go FROM it.

## Store workspace, release B: orders and returns (2026-12-21 13:32 UTC, PR #165) — superseded

**Backend `stborders-8ce2485a-20261221`** (healthy 13:32:44 UTC) = `drivedate-c8c13b60-20261221` image + 51 files (24 new): `store-lists/` (orders, returns, action log), `orders/`, `channels/ebay/` (Post-Order API, refunds, `ebay-published-copy.service`, publish service), migration `1795200000000`.
- **Built from commit `8ce2485a`, not from main:** that commit is PR #165 on top of the live `c8c13b60`. Main also had PRs #166 and #167, whose release (`samepart-001630af`) was staged and waiting for the owner. **They are not live.** To release them, build again from main: `store-lists.service.js` holds changes of both.
- **Overlay check:** every live file it replaces equalled a build of `c8c13b60`; 2,572 → 2,596 dist files. Isolated boot healthy, new routes answer 401 without a login.
- **Migration first** (13:32:02), the only one pending. The previous backend works with it, so `rollback.sh` needs no database step.

**Frontend `stborders-8ce2485a-20261221`** (13:32:49 UTC) = live source + the src diff `c8c13b60 8ce2485a`. The rebuild of the live source matched all 205 live files first. 199 assets.

**Checked on production:** orders and returns of all 11 connected stores (0.3 to 1.7 s each), details of 6 real orders, no errors. The first visit corrected orders that had been sent on eBay in the meantime.

**Not checked:** the pages while signed in, and any shipment, cancellation, refund or answer on real eBay. A publish that adds its listing to Omni's copy at once was tested locally, not on a real publish.

**Release dir:** `/home/ubuntu/realtrackapp-stborders-8ce2485a-20261221/` (`rollback.sh`, `rollback-frontend.sh` → `drivedate-c8c13b60-20261221`).

## PIM by Google Drive date, photos in folders with a space (2026-12-21, PR #162, main `c8c13b60`) — superseded

`drivedate-c8c13b60-20261221`, built on `stdesign-2b6b4de8-20261221`: backend healthy 12:42:21 UTC, frontend 12:42:25 UTC.

- **Backend:** 18 files (`pim.service`, `pim.dto`, `storage.service`, `storage.controller`, `photo-listings.service`, `production-days`, the migration). The live files equalled a build of main apart from this change.
- **Migration** `1795100000000-PhotoListingProductionDays` ran first (about 20 s): new column `photo_listing_items.production_days`, two indexes, and the days of the 2,364 items so far.
- **Frontend:** live source + three PIM files, whole dist, 197 assets. An unchanged build matched all live names first.
- **`release-when-free.sh`** in the release dir does it in one go: wait for PIM analyses and the Google Drive copy, check that nobody else has switched, migrate, backend, frontend; it stops at the first step that fails.
- **Checked live:** `P_N 188237` photos answer 200 (were 404); 19 December gives 164 PIM products; no errors in the log.
- **Rollback:** `rollback-frontend.sh`, `rollback.sh` → `stdesign`; the column can stay.

## Store lists, release 4: listing designs (2026-12-21 12:16 UTC, PR #158, main `2b6b4de8`) — superseded

**Backend `stdesign-2b6b4de8-20261221`** (switched 12:15:17 UTC, healthy 12:15:53) = `photoword-d9aa7134-20261221` image + 33 files (12 new): `channels/ebay/` (publish service, `store-design*`), `channels.module`, the SellerPundit adapter, `store-lists/`, migration `1795000000000`.
- **Overlay check:** every changed live file equals a build of the parent `d9aa7134`; only source-map paths differ. 2,554 → 2,566 dist files.
- **Migration first:** `1795000000000-StoreDesigns` was the only one pending and ran with the staged image at 12:15 UTC. Without the table, `forPublish` logs an error and publishes the plain text. `rollback.sh` needs no database step.
- **Checks:** isolated boot test, running files match, no errors. Only the image line changed.

**Frontend `stdesign-2b6b4de8-20261221`** (12:16:18 UTC) = `stquick-42824502` source + the src diff `d9aa7134 2b6b4de8`; the source before it matched all 197 live files. 197 assets.

**Checked on production (read-only):** a starter design was rendered for one real part in each of 15 stores with that store's default policies. All pages passed eBay's rules, none kept an old return term, and `forPublish` returned nothing for every store, so publishing is unchanged until a store chooses a design.
- **Return terms, corrected the same day:** that check used each store's *default* return policy (13 stores: 30 days; K. TOYOTA LEXUS NISSAN: none accepted; K. Salvage Dismantlers - DE: no default). A publish uses the policy **named on the part** first, and 35,458 of about 48,000 listing rows name "BL Auto Return policy 1". That policy is 14 days in Salvage Auto Parts, Motor Supply Company and K. Salvage Dismantlers - DE, and 30 days in BLACKLINEAUTOPARTS, GMCadiFordRover4*4 Parts, Heritage uk, Primemotive, K. TOYOTA LEXUS NISSAN, VW & RR and outbackprecisionspecialists AUS. So "14-day returns" in a stored description is right in some stores and wrong in others. A design shows the terms of the policy the listing is really published with; the preview shows the store's default.

**Not checked:** the pages while signed in, a logo upload, and a real publish with a design.

**Release dir:** `/home/ubuntu/realtrackapp-stdesign-2b6b4de8-20261221/` (`rollback.sh` → `photoword-d9aa7134-20261221`, `rollback-frontend.sh` → `stquick-42824502-20261221`).

## Listings from photos: older listings and the "Chevy" fix (2026-12-21, PRs #153 and #157) — current backend

| Backend image | Live (UTC) | What |
|---|---|---|
| `photoold-1c7d1a51-20261221` | 11:48 | On `stmanage-6e299108`: vehicles for older unpublished listings found in photo folders (4 files) |
| `photoword-d9aa7134-20261221` | 12:09 | On `storeread-d4beca2c`: "Chevy" and other ordinary words are not read as models (2 files) |

- No migrations; only the image line changes; no errors after either switch. Both waited for PIM analyses and the Google Drive copy (`switch-when-free.sh`). `rollback.sh` in each release dir goes back to the image named above.
- State before, on the owner's PC: `outputs/photo-listings-20261221/before-vehicles-older-2.jsonl` (241 older listings) and `before-chevy.jsonl` (7).

## The weekly eBay read (2026-12-21 12:01 UTC, PR #156, main `d4beca2c`) — part of every later backend

**Backend `storeread-d4beca2c-20261221`** = `stquick-42824502-20261221` image + 14 files (3 new). No migration, only the image line changes.
- **Overlay check:** the changed live files were the expected versions; isolated boot healthy; no errors after the switch.
- **First run on real eBay:** VW & RR from 12:01:46. The backend was replaced at 12:09 (`photoword`) and 12:15 (`stdesign`). BullMQ handed the job over at 12:18:45, when the old lock ran out, and the read went on from listing 11,000. Done 12:22:45: 15,308 live, 240 ended, 58 left alone because eBay gave no clear answer, about 215 MB of memory.
- **Queued by hand after it** (12:26 UTC): GMCadiFordRover4*4 Parts, Primemotive, BLACKLINEAUTOPARTS, Heritage uk, outbackprecisionspecialists AUS, Artistic Haul. One store at a time, about 1,000 listings a minute.
- **Release dir:** `/home/ubuntu/realtrackapp-storeread-d4beca2c-20261221/`.

## Store workspace, release A (2026-12-21 11:39 UTC, PR #149, main `6e299108`) — superseded

**Backend `stmanage-6e299108-20261221`** (switched 11:38:05 UTC, healthy 11:38:40) = `stenrich-bcddbd8b-20261221` image + 52 files (24 new).
- **Overlay check:** all 24 changed live files equalled a build of the parent `691d36f2`. 2,524 → 2,548 dist files.
- **PR #127's "date added" filter is now live too**, because the new page uses it: `pim.dto` from main and the live `pim.service.js` with only that filter added. Main's `pim.service` can't be used as it is: it reads `item_locations`, which production doesn't have.
- **Migrations first:** `1794900000000` (4 tables, 1 column) and `1794900000001`, with the staged image at 11:34 UTC. The index `idx_epl_store_workspace` (340 MB) was built by hand before that in 90 s, so the migration only set the table's cleanup threshold. The previous backend works with all of it, so `rollback.sh` needs no database step.
- **VACUUM on this server needs `PARALLEL 0`**: the container's shared memory is too small for parallel workers ("could not resize shared memory segment").
- **Config:** only the image line changes. `switch-when-free.sh` waited for the Google Drive copy.

**Frontend `stmanage-6e299108-20261221`** (11:39:04 UTC) = whole dist from the live source (the rebuild matched every live file byte for byte) + the src diff `691d36f2 6e299108`. 197 assets.

**Checked on production:** the page's own services, run as an administrator: 11 connected stores and 4 hidden, list, not live yet, facets, live listings, policies; 0.1 to 3 s each, one filter combination 7.6 s on first use. No errors after the switch.

**Not checked:** the pages while signed in, and any change on real eBay.

**Release dir:** `/home/ubuntu/realtrackapp-stmanage-6e299108-20261221/` (`rollback.sh`, `rollback-frontend.sh` → `stenrich-bcddbd8b-20261221`).

## Store lists: quick first export (2026-12-21 11:55 UTC, PR #152, main `42824502`)

**Backend `stquick-42824502-20261221`** (healthy 11:54:58 UTC) = `photoold-1c7d1a51-20261221` image + 9 files (3 new) under `store-lists/`. No migration, no setting. **Frontend `stquick-42824502-20261221`** (11:55:09 UTC) = `stmanage-6e299108-20261221` source + the src diff `1c7d1a51 42824502`; the rebuild matched all 197 staged files of stmanage first. Later backend releases (`storeread-d4beca2c` and on) are built on it.
- **Checks:** live files equal the parent build (source-map paths aside), isolated boot test, running files match, no errors.
- **First fill:** run by hand at 11:58 UTC with the release's own code (`fill.cjs` in the release dir; writes only `store-lists:specifics:*` in Redis). All 518 categories in 259 s.
- **Flaw found by it:** eBay answers 400 for a number that is not a Motors category, and 121 of the 518 are such numbers. The code counted that as a failure and stopped after five in a row, so the nightly run would have stopped too. The fill stored those as "nothing asked for", which covers them for 30 to 40 days; the fix is in the release 4 branch.
- **Data finding:** 573 live parts carry one of those numbers, for example 181382 "Camping Ice Boxes & Coolers" (33 parts). Not changed.
- **Release dir:** `/home/ubuntu/realtrackapp-stquick-42824502-20261221/`.

## Store lists, release 3: export and import (2026-12-21 10:49 UTC, PR #147, main `bcddbd8b`) — superseded

**Backend `stenrich-bcddbd8b-20261221`** (switched 10:48:05 UTC, healthy 10:48:40) = `photoveh-6ccd6c27-20261221` image + 25 files (9 new): `store-lists/`, `listing-builder.service`, `listing-store-override.entity`, migration `1794800000000`.
- **Overlay check:** all 16 changed live files equal a build of the parent `f3ca52d8`; only source-map paths differ. 2,515 → 2,524 dist files.
- **Migration first:** `1794800000000-StoreListEnrichFiles` was the only one pending and ran with the staged image at 10:43 UTC, before the switch. **It must stay ahead of this backend:** the override entity has two new columns, and publishing reads that entity. All 5,071 override rows were unchanged. The previous backend works with the new columns, so `rollback.sh` needs no database step.
- **Boot test:** `boottest.sh` in the release dir starts the staged image on the server against an empty throwaway PostgreSQL and Redis on an `--internal` Docker network (no internet, no route to production), runs every migration and calls the new routes. Use it when Docker on the PC is not available.
- **Config:** only the image line changes. `switch-when-free.sh` waited for the Google Drive copy.

**Frontend `stenrich-bcddbd8b-20261221`** (10:49:17 UTC) = whole dist from the live source (the rebuild matched all 192 live asset names) + the src diff `f3ca52d8 bcddbd8b` + **one file from the undeployed item locations work, `src/lib/locationImport.ts`**, for its CSV reader. The feature itself is not in the build. 194 assets: the Excel library `exceljs` (loaded only when a file is made or read) and one icon are new.

**Checked on production (read-only):** 160,375 list items kept; the release's own code against eBay gave the specifics of 40 of 40 categories, accepted 33640 and 33596, and refused 6028 (not lowest level) and an unknown number; a stored photo opens through its exported link without signing in (one redirect to its WebP copy). **Slow first export:** eBay's taxonomy calls are limited to 2 a second here and lists have 60 to 85 categories per 200 parts, so the first 200 parts take about 30 s. Answers are kept 24 hours, until the backend restarts.

**Not checked:** the pages while signed in, the category and specifics lookups with a real file, and publishing imported content to eBay.

**Still on main but not live:** PR #127 (PIM "date added" filter), PR #58, item locations.

**Release dir:** `/home/ubuntu/realtrackapp-stenrich-bcddbd8b-20261221/` (`rollback.sh` → `photoveh-6ccd6c27-20261221`, `rollback-frontend.sh` → `stprice-a027fedc-20261221`).

## Listings from photos: vehicles for listings without any (2026-12-21 10:28 UTC, PR #145, main `d6096b83`) — backend superseded by stenrich-bcddbd8b

- **Backend `photoveh-6ccd6c27-20261221`** = `photopace-cb5410e2-20261221` + 12 files (`photo-listings/` only). No migration, only the image line changes, all settings present. Switch with `switch-when-free.sh` (copy it from the photopace release dir): it waits for PIM analyses and the Google Drive copy.
- **PC worker** installed 2026-12-21; it uses the new step as soon as the server has it (a 404 means "not yet").
- **Changes existing listings:** those of this feature without vehicles and those from before "vehicle list first" (208 at 09:52 UTC) get vehicles and a title that names them. State before: `outputs/photo-listings-20261221/before-vehicles.jsonl` on the owner's PC.
- **Rehearsed** on a local copy of the 844 listings with real Claude runs: every listing went through once, published ones and other sources untouched.
- **Result (11:10 UTC):** 266 listings went through the search: 96 got their vehicles from the vehicle list, 55 from Claude, 18 kept what they had, 97 stay without. No published listing was touched.
- **Corrected by hand:** BU1-19821 (Range Rover years ran to 2026, the generation ended in 2022; the prompt now says so) and the title of BU1-20994.

## Listings from photos: faster (2026-12-21, PR #142, main `ed16c8d4`) — superseded

- **PC worker** updated 08:34 UTC (eight folders at a time, pauses for the Claude plan's limits). No server change.
- **Index** `idx_ebay_mvl_entries_names` created on production with `CREATE INDEX CONCURRENTLY`, valid since 08:58 UTC. A vehicle check went from 547 ms on three processes to 4 ms; the server's load fell from 13 to 3 with the worker running. `CONCURRENTLY` had to wait 14 minutes for a PIM analysis, which is one long transaction.
- **Backend `photopace-cb5410e2-20261221`** (switched 09:08:12 UTC, healthy 09:08:48) = `stprice-a027fedc-20261221` + 7 files (3,500 eBay searches a day instead of 1,400, the migration, one entity). Only the image line changed; the running files match the overlay; no errors after the switch. Migration `1794700000000` was run first and only got recorded, as the index existed. `rollback.sh` in the release dir goes back to `stprice`; the index can stay.
- **`switch-when-free.sh`** in the release dir waits until neither a PIM analysis nor a Google Drive copy is running, because a restart cuts both off. Copy it for the next release.
- **Pace after it:** 141 folders in the ten minutes from 09:00 UTC.

## Store lists, release 2: prices and publishing (2026-12-21 08:41 UTC, PR #131, main `423270fd`) — superseded

**Backend `stprice-a027fedc-20261221`** (switched 07:28:12 UTC, healthy 07:28:59) = `dfirst2-7b4fba10-20261221` image + 39 files (21 new): `store-lists/`, `listings/utils/store-price`, `integrations/ebay/` (store price rule service, listing builder, Trading service, module), migration `1794410000000`.
- **Overlay check:** the live files equal a build of the parent, except two where main also holds the undeployed Trading liveness pass (PR #58). `ebay-trading-api.service.js` and `.d.ts` are the live files plus this change only (its `.js.map` was left as it was). `ebay-integrations.module.js` is main's build, so it also exports `EbayTradingQuotaService`, which the price sender needs; this does not switch the liveness pass on.
- **Boot test first:** the live dist plus the overlay was started locally before staging. Do this whenever live differs from main: a missing module export only shows at boot.
- **Migration:** `1794410000000-StoreListPricesAndPublish` was the only one pending and ran with the staged image at 07:21 UTC. 160,375 list items kept, 0 price rules.
- **Config:** only the image line changes; `photo-listings.yml` and `google-drive-sync.yml` kept. The running files match the overlay checksums. The only errors in the log are the known expired or disabled eBay logins.
- **The switch waited** for a Google Drive copy run to finish (`switch-when-free.sh`).

**Frontend `stprice-a027fedc-20261221`** (08:41:15 UTC) = whole dist from the live source (the rebuild matched all 192 live asset names) + the src diff `95173c5a a027fedc`. 192 assets.

**Still on main but not live:** PR #127 (PIM "date added" filter), PR #58, item locations.

**Timing on production (read-only):** stage counts of all lists 1.7 s, stage counts of the largest list (26,134 parts) 1.5 s, first 50 parts with their price source 0.25 s.

**Not checked:** the pages while signed in on production, and publishing or sending a price to a real eBay listing.

**Release dir:** `/home/ubuntu/realtrackapp-stprice-a027fedc-20261221/` (`rollback.sh` → `dfirst2-7b4fba10-20261221`, `rollback-frontend.sh` → `photolst-a36830b6-20261221`; the new table and columns can stay). `rollback.sh` is only valid until a later backend is switched on.

## Listings from photos: fixes from the first results (2026-12-21, PRs #133–#139, main `7b4fba10`) — superseded by stprice-a027fedc

Four small overlays, each on the one before; the live files matched the parent build every time. The chain is unchanged (it still needs `photo-listings.yml` and `google-drive-sync.yml`). Each release dir `/home/ubuntu/realtrackapp-<name>/` has a `rollback.sh` to the image before it.

| Backend image | Live (UTC) | What |
|---|---|---|
| `photocat-e4296f4c-20261221` | 06:31 | eBay's plain model names; category by what most sellers use for the part name |
| `newest-ebce91ec-20261221` | 06:36 | Newest folders first (migration `1794500000000`, `photo_listing_jobs.added_at`) |
| `mixfold-bff2d6ab-20261221` | 06:43 | Two items in one folder kept apart; title years follow eBay's list; Audi Quattro |
| `dfirst2-7b4fba10-20261221` | 07:09 | Only Google Drive folders, the rest on hold (migration `1794600000000`); vehicles from the MVL list first; price rule; 1,400 eBay searches a day, then the queue waits; part numbers read from titles |

- **Not used:** `searchlim-0640b90d-20261221` was built and staged, never switched on. Its change is in `dfirst2`, like that of `drivefirst-59491633-20261221`, also staged only.
- **Queue:** the 4,897 older folders were queued at the owner's request, then put on hold the same morning: about 160 had been read. The PC may make 1,500 Claude runs a day (Haiku 5.5, medium effort).
- **Repaired by hand:** BU1-19652 (vehicles), BU1-19626 (category), BU1-20994 (Jaguar, not Ford), BU1-21052, BU1-21002, BU1-20999 (years), and BU1-21000: its sticker names an air guide, the part is module 4H0907064GF. It stays a draft.
- **Prices corrected:** BU1-21035 (amplifier) 93.99 → 272.99, BU1-21027 (Bentley trim, draft) 93.99 → 262.99. A recount of all listings made so far found no others.
- **Switch between Drive copy runs** (every ten minutes, up to eight minutes long). A restart cuts a run off; the next one carries on, but the page says "running" until then.

## Google Drive copy switched on (2026-12-21 06:10 UTC, PR #132, main `9c009b6e`)

**Backend `gdrivon-9c009b6e-20261221`** (switched 06:09:32 UTC, healthy 06:10:07) = `photolst-a36830b6-20261221` image + 5 files of `image-drive-sync/` (plan and service). The live files were byte-identical to the build of the parent. 2,485 dist files, no migration.
- **Config:** the chain has one more file, `/home/ubuntu/.config/realtrack/google-drive-sync.yml`, which loads `google-drive-sync.env` (mode 600) with the service account key and the folder id. **Keep it and `photo-listings.yml` in later chains.**
- **Before the first copy:** STUDIO IMAGES held 54,021 photos (6.0 GB) in 6,445 folders. 36,905 were already in Image Drive by name and size; 17,116 (1.7 GB) were missing, 1,322 part folders entirely.
- **To switch it off:** drop `google-drive-sync.yml` from the chain and recreate the backend.

**First real listing (06:01 UTC):** BU1-18779, a new part, made by the PC worker with Claude Haiku 5.5. Part, side, vehicles (13 checked rows) and category were right; the other side's part number was removed by hand and by a new rule.

**Release dir:** `/home/ubuntu/realtrackapp-gdrivon-9c009b6e-20261221/` (`rollback.sh` → `photolst-a36830b6-20261221`). Frontend unchanged.

## Listings from photos (2026-12-21 05:55 UTC, PR #129, main `a36830b6`) — superseded

PR #127 (PIM "date added" filter) is still on main but not live.

**Backend `photolst-a36830b6-20261221`** (switched 05:54:20 UTC, healthy 05:54:56) = `stlists-c8e853da-20261221` image + 41 files (18 new): `photo-listings/`, `image-drive-sync/`, `storage/` (image-drive controller, service, folder entity, folder-upload util), `pim/pim.service` and `pim-catalog-sync`, `app.module`, migration `1794400000000`.
- **Overlay check:** the 23 existing live files were byte-identical to a `nest build` of the parent `e22c94ce`. 2,485 dist files (2,467 + 18). The running files match; no errors in the log.
- **Migration:** `1794400000000` was the only one pending and was run with the staged image before the switch.
- **Config:** the chain has one more file, `/home/ubuntu/.config/realtrack/photo-listings.yml`, which loads `photo-listings.env` (mode 600) with `PHOTO_LISTINGS_WORKER_TOKEN`. **Keep it in later chains**, or the PC worker is locked out.

**Frontend `photolst-a36830b6-20261221`** (05:55:19 UTC) = whole dist from the live source (the rebuild matched all 190 live asset names) + the src diff `e22c94ce a36830b6`. 192 assets.

**PC worker:** installed on the owner's PC in `%LOCALAPPDATA%\OmniPhotoListings`, scheduled task "Omni photo listings", every 5 minutes. Checked through the task: two folders with existing listings were recognised by QR code without AI. A third, a new part, waits because Claude Code on that PC is signed out, so **no listing has been created on production yet**. The 4,897 older folders are not queued.

**Release dir:** `/home/ubuntu/realtrackapp-photolst-a36830b6-20261221/` (`rollback.sh`, `rollback-frontend.sh` → `stlists-c8e853da-20261221`; the new tables can stay).

## Store lists, release 1 (2026-12-21 05:29 UTC, PR #126, main `929b0927`) — superseded by photolst-a36830b6

Built from `c8e853da` (the PR before main was merged in), so **PR #127 (PIM "date added" filter) is on main but not live**.

**Backend `stlists-c8e853da-20261221`** (switched 05:28:11 UTC, healthy 05:28:46) = `gdrive-acd935fa-20261221` image + 44 files (21 new): `store-lists/`, `teams/`, `channels/store-access.service`, `mcp/mcp-access`, `rbac/permission-registry`, `catalog-import/pim/` (module and service), `virtual-stores/virtual-store-publish.guard`, `app.module`, two migrations.
- **Overlay check:** the existing live files equal a build of the parent `1f43f9f3`, except `pim.service`, where main also has the undeployed item locations lookup. The live `pim.service.js` and `.d.ts` were patched with this change only (3-way merge, clean); its `.js.map` was left as it was, so its line numbers are a few lines off. 2,467 dist files (2,446 + 21).
- **Migrations:** `1794300000000-CreateStoreLists` and `1794300000001-PublishedListingsStoreSkuIndex` were run with the staged image before the switch (`migrate.sh run`). The index is valid, 84 MB, built concurrently in about 2 minutes.
- **Config:** only the image line changes; required env vars and `order-poll-1min` kept. The running files match the overlay checksums; no errors in the log.

**Frontend `stlists-c8e853da-20261221`** (05:29:43 UTC) = whole dist from the live source (the rebuild matched all 189 live asset names) + the src diff `1f43f9f3 c8e853da`. 190 assets.

**First fill (05:30 to 05:31 UTC, `slsync.cjs`, database only, no eBay calls):** 160,375 live parts brought into 15 store lists. Four stores had no active eBay login and show the warning: K. Brit Auto Depot - UK, K. Euro Japan Auto Parts, Parts Bazar 360, Superior Auto Parts. The nightly run is at 04:25 UTC.

**Timing on production:** store overview 2.7 s, first page of a 26,134-part list 0.16 s, last page 3.2 s, search 0.6 s.

**Not checked:** the pages while signed in on production.

**Release dir:** `/home/ubuntu/realtrackapp-stlists-c8e853da-20261221/` (`rollback.sh` and `rollback-frontend.sh` → `gdrive-acd935fa-20261221`; the new tables and index can stay).

## Google Drive photo sync, switched off (2026-12-21 04:39 UTC, PR #123, main `acd935fa`) — superseded by stlists-c8e853da

**Not syncing yet:** the service account's key is not on the server. The sync stays off, and its status line stays hidden, until it is.

**Backend `gdrive-acd935fa-20261221`** (switched 04:38:47 UTC, healthy 04:39:21) = `offerbody-65d5f87b-20261221` image + 34 files (21 new): `image-drive-sync/`, `storage/` (image-drive controller and service, storage service, folder-upload util), `app.module`, migration `1794200000000`.
- **Overlay check:** the 13 existing live files were byte-identical to a `nest build` of the parent `83447b46`. 2,446 dist files (2,425 + 21 new).
- **Migration:** `1794200000000` was the only one pending and ran on boot (new table `google_drive_sync_files`).
- **Config:** only the image line changes; required env vars and `order-poll-1min` kept. The running files match the overlay checksums; no errors in the log.

**Frontend `gdrive-acd935fa-20261221`** (04:39:45 UTC) = whole dist from the live source (`2b21d74a` + the src diffs of every frontend PR up to #101; the rebuild matched all 189 live asset names) + PR #123's src diff `83447b46 acd935fa`. 189 assets.

**Release dir:** `/home/ubuntu/realtrackapp-gdrive-acd935fa-20261221/` (`rollback.sh` → backend `offerbody-65d5f87b-20261221`, `rollback-frontend.sh` → `pubbtn-d94b6aff-20261220`; the new table can stay).

**Google side (done):** Cloud project `omni-core-image-sync` (Drive API on, linked to the owner's Maps billing account), service account `omni-image-sync` without project roles, Viewer on the studio folder.

**To switch the sync on:** put `GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY` (key file in base64) and `GOOGLE_DRIVE_SYNC_FOLDER_ID` in `/home/ubuntu/.config/realtrack/google-drive-sync.env` (mode 600), add a small override file with that `env_file` to the Compose chain, and recreate the backend. A separate override stays in the chain through later releases. Count the backlog before the first run.

## Whole offer on PUT /offer (2026-12-21 03:51 UTC, PR #118, main `65d5f87b`) — backend superseded by gdrive-acd935fa

**Backend `offerbody-65d5f87b-20261221`** (switched 03:50:44 UTC, healthy 03:51:19) = `pimsrc-24c53067-20261221` image + 7 files: new `channels/ebay/ebay-offer-body.util` (`.js`, `.js.map`, `.d.ts`), `pricing-intelligence/auto-reprice.service` and `published-listings/services/published-listings-action.service` (`.js`, `.js.map`).
- **Overlay check:** the 4 existing live files were byte-identical to a `nest build` of `24c53067`; the builds differ in exactly these 7 files (plus `tsbuildinfo`, not shipped). 2,425 dist files (2,422 + 3 new).
- **Smoke test (no network):** `app.module` loads; `offerReplaceBody` keeps the whole offer and drops the read-only fields; both callers use it.
- **Config:** only the image line changes; required env vars and `order-poll-1min` kept. No migration.
- **Switch:** `fashion-batch-publish` paused 03:50:43, no job active, resumed 03:51:20. No errors in the backend log. The running files match the overlay checksums.
- **Not exercised on eBay:** no screen calls either path, and no live offer was edited to test it.

**Release dir:** `/home/ubuntu/realtrackapp-offerbody-65d5f87b-20261221/` (`rollback.sh` → backend `pimsrc-24c53067-20261221`). Frontend unchanged (`pubbtn-d94b6aff-20261220`).

## PIM Overview crash fix (2026-12-21 03:37 UTC, PR #119, main `24c53067`) — backend superseded by offerbody-65d5f87b

**Backend `pimsrc-24c53067-20261221`** (switched 03:37:16 UTC, healthy 03:37:51) = `pricerb-48c53406-20261220` image + 8 files: `pim/pim-analysis` and `pim/pim.service` (`.js`, `.js.map`, `.d.ts`), `scripts/pim-run` (`.js`, `.js.map`).
- **Overlay check:** the 8 live files were byte-identical to a `nest build` of the parent commit `74805964`; builds of `74805964` and `24c53067` differ in exactly these 8 files (plus `tsbuildinfo`, not shipped).
- **Image:** 2,422 dist files, same as before. Smoke test with no network: `app.module` loads; the merge keeps the by-source list; a run stored the wrong way reads as an empty list.
- **Config:** only the image line changes; required env vars and `order-poll-1min` kept. No migration.
- **Switch:** `fashion-batch-publish` paused 03:37:15, no job active, resumed 03:37:53. No errors in the backend log.
- **Live check:** `summary.sources` in the live overview is `[]` and the refresh counts are under `sourceRefresh`. "By source" fills with the next analysis run (daily 01:30 UTC, or "Re-run analysis").

**Release dir:** `/home/ubuntu/realtrackapp-pimsrc-24c53067-20261221/` (`rollback.sh` → backend `pricerb-48c53406-20261220`). Frontend unchanged (`pubbtn-d94b6aff-20261220`).

## R36 price read-back + GetItem price fix (2026-12-20 19:24 UTC, PR #115, main `48c53406`) — backend superseded by pimsrc-24c53067

**Backend `pricerb-48c53406-20261220`** (switched 19:24:30 UTC, healthy) = `qtyrb-f94d5c20-20261220` image + 13 files: `channels/ebay/ebay-offer-quantity.util`, `ebay-publish.service`, `ebay-trading-get-item.util` and `published-listings/services/published-listings-action.service` (`.js`, `.js.map`, `.d.ts` each), plus `ebay-publish.controller.d.ts`.
- **Overlay check:** the four live `.js` files are byte-identical to an LF `nest build` of the parent commit `2248035c`. A whole-dist md5 diff between builds of `2248035c` and `48c53406` shows exactly these 13 files (plus `tsbuildinfo`, not shipped).
- **Image:** 2,422 dist files, the same count as live, because the `.d.ts` files replace existing ones. The smoke test, with no network, shows:
  - `app.module` loads;
  - a GetItem with `BuyItNowPrice` 0.0 parses as 93.99, and `startPrice` is set;
  - a price update that lands is verified without a re-save;
  - both price paths call `updateOffersVerified`.
- **Config:** only the image line changes; the required env vars are present and `order-poll-1min` is kept.
- **Switch:** `fashion-batch-publish` paused at 19:23:53, no job active, switched, resumed at 19:24:31. Backend logs show no errors.
- **Live check (read-only, one GetItem):** GMCadi item 287511202610 returns raw `BuyItNowPrice` 0.0 and `StartPrice` 93.99. The deployed parser now gives `price` 93.99 and `startPrice` 93.99; it gave 0 before. The PR #112 quantity re-save can now run, because its "offer price equals live price" check no longer compares against 0.

**Release dir:** `/home/ubuntu/realtrackapp-pricerb-48c53406-20261220/` (`rollback.sh` → backend `qtyrb-f94d5c20-20261220`). Frontend unchanged (`pubbtn-d94b6aff-20261220`). An unused staging dir `realtrackapp-r36rb-f94d5c20-20261220` (`NOT-USED.txt`) was left by a parallel attempt at the qtyrb release; its image was removed.

## R36 offer quantity read-back (2026-12-20 18:58 UTC, PR #112, main `f94d5c20`) — backend superseded by pricerb-48c53406

**Backend `qtyrb-f94d5c20-20261220`** (switched 18:58:50 UTC, healthy) = `aufit-eaf67a23-20261220` image + 7 files: `orders/cross-store-sale-sync.service` and `stock/channel-stock-sync.service` (`.js`, `.js.map`), new `channels/ebay/ebay-offer-quantity.util` (`.js`, `.js.map`, `.d.ts`).
- **Overlay check:** the two live service files differ from the new build only by the PR #112 change; their constructors are unchanged (the Trading and Inventory clients were already injected). main's other backend files equal the live build since `eaf67a23`.
- **Image:** 2,422 dist files (live 2,419 + 3 new); `app.module` loads; both syncs call `setOfferQuantitiesVerified`.
- **Config:** image line only; required env present; `order-poll-1min` kept. **Switch:** `fashion-batch-publish` paused 18:58:00, one job active for 7 s, switched, resumed 18:58:51. `/api/health` 200; no backend errors. The first order poll after the switch reported 5 errors, all expired eBay logins (Business & Industrial, Brit Auto Depot UK, Euro Japan Auto Parts, Prime Wardrobe De, prime motive), not from this release.

**Release dir:** `/home/ubuntu/realtrackapp-qtyrb-f94d5c20-20261220/` (`rollback.sh` → backend `aufit-eaf67a23-20261220`). Frontend unchanged (`pubbtn-d94b6aff-20261220`).

## eBay AU fitment variants (2026-12-20 17:30 UTC, PR #107, main `eaf67a23`) — backend superseded by qtyrb-f94d5c20

**Backend `aufit-eaf67a23-20261220`** (switched 17:30:14 UTC, healthy) = `cat33626-d2c39097-20261220` image + 7 files: `ebay-publish.service` and `fitment-mvl.util` (`.js`, `.js.map`), new `au-fitment-translator` (`.js`, `.js.map`, `.d.ts`).
- **Overlay check:** the live `ebay-publish.service.js` and `fitment-mvl.util.js` differ from the new build only by the PR #107 change.
- **Image:** 2,419 dist files (live 2,416 + 3 new); `app.module` loads; a 3.0L petrol US row matches only the petrol AU variant; `toCoreCompatibilityPayload` keeps the Variant; the publish service calls the translator for EBAY_AU.
- **Config:** image line only; required env present; `order-poll-1min` kept. **Switch:** `fashion-batch-publish` paused 17:29:42, resumed 17:30:15. `/api/health` 200; no backend errors.
- No real AU publish has used it yet; the translation was checked on BMW-X5-4619-EN-H data with eBay VerifyAddItem before merge (82 → 79 rows accepted).

**Release dir:** `/home/ubuntu/realtrackapp-aufit-eaf67a23-20261220/` (`rollback.sh` → backend `cat33626-d2c39097-20261220`). Frontend unchanged (`pubbtn-d94b6aff-20261220`).

## Category 33626 fix (2026-12-20 16:37 UTC, PR #104, main `d2c39097`) — backend superseded by aufit-eaf67a23

**Backend `cat33626-d2c39097-20261220`** (switched 16:37:03 UTC, healthy) = `liveon-3b814a54-20261220` image + 6 compiled files: `ebay-publish-category.util`, `ebay-german-listing.util`, `ebay-compliance.service` (`.js`, `.js.map`).
- **Overlay check:** the three live `.js` files differ from the new build only by the PR #104 change.
- **Image:** 2,416 dist files (unchanged); `app.module` loads; 33626 is kept for a vacuum pump; the German mapper sends "Engine Wiring Harness" to 179847; the AI prompt no longer names 33626 as engines.
- **Config:** image line only; required env present; `order-poll-1min` kept. **Switch:** `fashion-batch-publish` paused 16:36:27, resumed 16:37:05. `/api/health` 200; no backend errors.
- The data part of the fix (498 products, 654 listing rows) was applied at 16:29 UTC; see CHANGELOG and KNOWN_ISSUES R38.

**Release dir:** `/home/ubuntu/realtrackapp-cat33626-d2c39097-20261220/` (`rollback.sh` → backend `liveon-3b814a54-20261220`). Frontend unchanged (`pubbtn-d94b6aff-20261220`).

## Publish button on Published rows (2026-12-20 16:18 UTC, PR #101, main `d94b6aff`) — current frontend

**Frontend `pubbtn-d94b6aff-20261220`** (switched 16:18:43 UTC) = `liveon-3b814a54-20261220` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74, #76, #77/#78, #80, #81, #82, #89, #99) plus PR #101's `src` diff (`3b814a54..d94b6aff`).
- **Rebuild check:** the live source rebuilt to the same 189 asset names as the running image. With #101: 189 assets, the row Publish button and the live-on panel present, Automatic-policies text kept, no wizard chunk, `nginx -t` passes, config differs only in the image line.
- **Smoke:** `/`, `/auto-parts/catalog`, `/api/health` and the new `CatalogManager` chunk return 200; the served page loads entry `index-CvySemEg.js`.

**Release dir:** `/home/ubuntu/realtrackapp-pubbtn-d94b6aff-20261220/` (`rollback-frontend.sh` → `liveon-3b814a54-20261220`). Backend unchanged (`liveon-3b814a54-20261220`).

## Catalog "Published" panel (2026-12-20 16:08 / 16:11 UTC, PR #99, main `3b814a54`) — backend superseded by cat33626-d2c39097; frontend superseded by pubbtn-d94b6aff

**Backend `liveon-3b814a54-20261220`** (switched 16:08:04 UTC, healthy) = `bandall-91b805b8-20261220` image + 3 files: `published-listings.service` (`.js`, `.js.map`) from the build, and `published-listings.dto.js` = **the live file plus only the new `sku` field**. main's built DTO also carries the liveness-pass `trading` field (PR #58), which is not on prod, so it was not shipped.
- **Image:** 2,416 dist files (unchanged); `app.module` loads; the service has the `sku` filter; `{ sku, storeSlug: 'all', status: 'active' }` validates with whitelist + forbidNonWhitelisted; no `trading` in the DTO.
- **Config:** image line only; required env present; `order-poll-1min` kept. **Switch:** `fashion-batch-publish` paused 16:07:13, resumed 16:08:06.

**Frontend `liveon-3b814a54-20261220`** (switched 16:11:47 UTC) = `polauto-2a563ace-20261220` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74, #76, #77/#78, #80, #81, #82, #89) plus PR #99's `src` diff (`2a563ace..3b814a54`, the only `src` change since #89).
- **Rebuild check:** the live source rebuilt to the same 189 asset names as the running image. With #99: 189 assets (names re-hashed), "Publish to more stores" in one chunk, the Automatic-policies text kept, no wizard chunk, `nginx -t` passes.

**Smoke:** `/`, `/auto-parts/catalog`, `/api/health` and the new `CatalogManager` chunk return 200; `/api/published-listings?sku=…` answers 401 without a token; no backend errors. The SKU lookup uses `idx_epl_sku` (15 ms for BMW-X5-4619-EN-H, 11 rows). The signed-in panel was checked only against a mock API.

**Release dir:** `/home/ubuntu/realtrackapp-liveon-3b814a54-20261220/` (`rollback.sh` → backend `bandall-91b805b8-20261220`; `rollback-frontend.sh` → frontend `polauto-2a563ace-20261220`).

## Weight band across all policies (2026-12-20 15:44 UTC, PR #96, main `91b805b8`) — backend superseded by liveon-3b814a54

**Backend `bandall-91b805b8-20261220`** (switched 15:44:38 UTC, healthy) = `skufast-5f61a685-20261220` image + 2 compiled files: `shipping-weight-band.util` (`.js`, `.js.map`).
- **Overlay check:** the live file differs from the new build only by the PR #96 change.
- **Image:** 2,416 dist files (unchanged); `app.module` loads; a 10 KG profile picks the 9.5–10.5 KG band over a lone 9 KG same-family band.
- **Config:** image line only; required env present; `order-poll-1min` kept.
- **Switch:** `fashion-batch-publish` paused 15:44:03 with no job active, switched, resumed 15:44:39.
- **Prod check (read-only, Southern Cross's 22 real AU shipping policies):** 10 KG → "Salvage Speedpak shipping policy - 9.5 to 10.5 KG" (AUD 138), 3 KG → "2.1 to 4 KG" (AUD 84), 15 KG → "14 to 15 KG", 2 KG → "0.1 to 2 KG Copy", 40 KG blocked. Automotive catalogue: 2,714 exact, 42,462 band, 1,300 too heavy, 2,436 no weight (store default). `/api/health` 200; no backend errors.

**Release dir:** `/home/ubuntu/realtrackapp-bandall-91b805b8-20261220/` (`rollback.sh` → backend `skufast-5f61a685-20261220`). Frontend unchanged (`polauto-2a563ace-20261220`).

## Whole-SKU Catalog search (2026-12-20 15:16 UTC, PR #94, main `5f61a685`) — backend superseded by bandall-91b805b8

**Backend `skufast-5f61a685-20261220`** (switched 15:16:11 UTC, healthy) = `retdef-0bc0a9ca-20261220` image + 9 compiled files: `listings/search.service` and the new `listings/utils/sku-fast-path` and migration `1794100000000-ListingRecordsLowerSkuIndex` (`.js`, `.js.map`, `.d.ts` each).
- **Overlay check:** the live `search.service.js` differs from the new build only by the PR #94 change.
- **Image:** 2,416 dist files (live 2,410 + 6 new); `app.module` loads; the search has the fast path; the migration class loads.
- **Migration:** run with the staged image by `migrate.sh run` at 15:15:11 UTC, before the switch (only pending one; item-location migrations are not in the live dist). `idx_listing_records_lower_sku` built `CONCURRENTLY` in ~4 s: 2.9 MB, valid; `ANALYZE listing_records` after. The entrypoint found nothing left to run.
- **Config:** image line only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON`, `MCP_ACTIONS_ENABLED` present; `order-poll-1min` kept.
- **Switch:** `fashion-batch-publish` paused 15:15:37 with no job active, switched, resumed 15:16:12.
- **Prod check (read-only):** the list query for BMW-X5-4619-EN-H uses the index and takes 2 ms (8.2 s on the fuzzy path earlier the same day); the SKU check 0.07 ms. `/api/health` 200; no backend errors after the switch. A signed-in search through the page was not timed.

**Release dir:** `/home/ubuntu/realtrackapp-skufast-5f61a685-20261220/` (`rollback.sh` → backend `retdef-0bc0a9ca-20261220`; the index can stay, the old code ignores it). Frontend unchanged (`polauto-2a563ace-20261220`).

## Store default return policy wins (2026-12-20 13:30 UTC, PR #92, main `0bc0a9ca`) — backend superseded by skufast-5f61a685

**Backend `retdef-0bc0a9ca-20261220`** (switched 13:30:55 UTC, healthy) = `polauto-2a563ace-20261220` image + 2 compiled files: `listing-builder.service` (`.js`, `.js.map`).
- **Overlay check:** the live `listing-builder.service.js` differs from the new build only by the PR #92 change (a local pre-change build was stale, so the live file was diffed directly).
- **Image:** 2,410 dist files (unchanged); `app.module` loads; the compiled builder has the store-default return check.
- **Config:** image line only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON`, `MCP_ACTIONS_ENABLED` present; `order-poll-1min` kept.
- **Switch:** `fashion-batch-publish` paused 13:30:08 with no job active, switched, resumed 13:30:57.
- **Prod check (read-only, live policy rows):** K. Southern Cross Auto Parts - AU now resolves return `265123121017` "Salvage Auto Parts Return Policy (Free Domestic, Paid Intl)" for used and new parts, with or without a category; the old rule picked `262105763017` "(Free 4 Buyer - Temp- 1/5/26)". `/api/health` 200; no backend errors after the switch.

**Release dir:** `/home/ubuntu/realtrackapp-retdef-0bc0a9ca-20261220/` (`rollback.sh` → backend `polauto-2a563ace-20261220`). Frontend unchanged (`polauto-2a563ace-20261220`).

## Publish dialog policies on "Automatic" (2026-12-20 08:40 / 08:43 UTC, PR #89, main `2a563ace`) — backend superseded by retdef-0bc0a9ca; current frontend

**Backend `polauto-2a563ace-20261220`** (switched 08:40:53 UTC, healthy) = `shipband-39d6929b-20261220` image + 8 compiled files: `stores.service` (`.js`, `.js.map`), `listing-builder.service` and `ebay-multi-store-listing.service` (`.js`, `.js.map`, `.d.ts`).
- **Overlay check:** the live image's copies of all 8 files matched a build of the pre-merge main (`f8c94df3`, backend equal to `39d6929b`).
- **Image:** 2,410 dist files (unchanged); `app.module` loads; the compiled store list uses the default-id names, the builder returns `policyNames`, the listing check returns them.
- **Config:** image line only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON`, `MCP_ACTIONS_ENABLED` present; `order-poll-1min` kept.
- **Switch:** `fashion-batch-publish` paused 08:40:08 with no job active, switched, resumed 08:40:55.

**Frontend `polauto-2a563ace-20261220`** (switched 08:43:51 UTC) = `p3s4-ce652323-20261220` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74, #76, #77/#78, #80, #81, #82) plus PR #89's `src` diff (`f8c94df3..2a563ace`).
- **Rebuild check:** the live source rebuilt to the same 189 asset names as the running image.
- **Image:** 189 assets; "Automatic uses the part" is in `PublishProgressPanel-*.js`; no wizard chunk; `nginx -t` passes.

**Smoke:** `/`, `/auto-parts/catalog`, `/api/health` and the new chunk return 200; `/api/stores/by-channel/ebay` answers 401 without a token; no backend errors after the switch.

**Release dir:** `/home/ubuntu/realtrackapp-polauto-2a563ace-20261220/` (`rollback.sh` → backend `shipband-39d6929b-20261220`; `rollback-frontend.sh` → frontend `p3s4-ce652323-20261220`).

## Nearest shipping weight band (2026-12-20 07:47 UTC, PR #84, main `39d6929b`) — backend superseded by polauto-2a563ace

**Backend `shipband-39d6929b-20261220`** (switched 07:47:54 UTC, healthy) = `p3s4-ce652323-20261220` image + 5 compiled files: `listing-builder.service` (`.js`, `.js.map`) and the new `shipping-weight-band.util` (`.js`, `.js.map`, `.d.ts`).
- **Overlay check:** the live image's `listing-builder.service.js` and `.js.map` matched a build of `ce652323`'s source.
- **Image:** 2,410 dist files (live 2,407 + 3); `app.module` loads; a 10 KG profile picks the 15 KG band and a 40 KG one is `too_heavy` against Southern Cross's names.
- **Config:** image line only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON`, `MCP_ACTIONS_ENABLED` present; `order-poll-1min` kept.
- **Switch:** `fashion-batch-publish` paused 07:46:58 with no job active, switched, resumed 07:47:55.
- **Smoke:** `/api/health` 200; the order import ran with 0 errors on the stores it reached.

**Data (07:49 UTC):** K. Southern Cross Auto Parts - AU (`ebay_account_marketplaces` row `a5a2699f…`, EBAY_AU) defaults changed from VW & RR's US ids (`250508275026` / `245659297026` / `250507997026`) to its own: shipping `269767439017`, payment `262105760017`, return `265123121017`. Backup: prod table `sc_au_policy_backup_20261220`. Undo = set the three columns back from that table.

**Frontend** unchanged: `p3s4-ce652323-20261220`.

**Release dir:** `/home/ubuntu/realtrackapp-shipband-39d6929b-20261220/` (`rollback.sh` → backend `p3s4-ce652323-20261220`).

## Phase 3 slice 4: one Publish dialog (2026-12-20 04:10 / 04:14 UTC, PR #82, main `ce652323`) — superseded by shipband-39d6929b (backend) and polauto-2a563ace (frontend)

**Backend `p3s4-ce652323-20261220`** (switched 04:10:49 UTC, healthy) = `p3s3f3-166bf847` image + 24 compiled files (multi-store controller, eBay DTOs, publish resolver, listing validation, multi-store listing service, listing builder, save-product DTO, listings service, `marketplace-price`).
- **Overlay check:** the live image's copies of all 24 files matched the pre-merge build (`7914c3d8`).
- **Image:** 2,407 dist files (unchanged count); `app.module` loads; `resolveForMarketplace` present; `EBAY_MOTORS_US` → `US`; 100 US → 155 AU; `listings/check` route present.
- **Config:** image line only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON`, `MCP_ACTIONS_ENABLED` present; `order-poll-1min` kept.
- **Switch:** `fashion-batch-publish` paused 04:10:05 with no job active, switched, resumed 04:10:51.
- **Smoke:** `/api/health` 200; `POST /api/ebay/listings/check`, `/publish-bulk` and `/api/channels/ebay/publish` answer 401 without a token; the order import ran (its 5 errors are stores whose eBay login has expired).

**Frontend `p3s4-ce652323-20261220`** (switched 04:14:27 UTC) = `p3s3f2-4acb2d78` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74, #76, #77/#78, #80) plus the `src` diffs of PR #81 (`92cf07bd..166bf847`, a dead file) and PR #82 (`7914c3d8..ce652323`).
- **Rebuild check:** the live source rebuilt to the same 190 asset names as the running image.
- **Image:** 189 assets (the `EbayPublishWizardPage` chunk is gone); "Check before publishing" is in `PublishProgressPanel-*.js`; `nginx -t` passes.
- **Smoke:** `/`, `/auto-parts/catalog`, the old wizard URL (the SPA serves it; the redirect runs in the browser), `/api/health`, the new chunk and `/.well-known/oauth-authorization-server` return 200; no 4xx/5xx in the frontend log.

**Verified live (2026-12-20 04:26 UTC):** the owner published BLA-18647 (Mercedes-Benz S550 blower motor) from the product editor's US tab to `outbackprecisionspecialists AUS` through the new dialog (check at 04:21, job `1b9f8e51`).
- The target's note reads "Publishing the SKU's AU version (listing 2f7d43b1…) to this AU store" (D6).
- eBay AU item `206780430961`, read back with Browse: the AU title ("…Blower Fan Motor A2218380006 OEM Used"), **AUD 92.98** (= US $59.99 × 1.55), category HVAC Blower Motors & Wheels, 12 photos, quantity 1.
- Omni stored the item id on the AU row only; both US-side rows kept their own item ids. `catalog_products.ebay_item_id` now holds the AU item: it is a last-published-anywhere pointer that both publish paths have always overwritten.
- Side note: this SKU has two US-side rows (`marketplace = 'US'` and one with no marketplace). The editor's US tab opened the second one, which is why the job's `sourceListingId` is `c538e86d…`.

**Release dir:** `/home/ubuntu/realtrackapp-p3s4-ce652323-20261220/` (`rollback.sh` → backend `p3s3f3-166bf847-20261220`; `rollback-frontend.sh` → frontend `p3s3f2-4acb2d78-20261219`).

## Phase 3 slice 3f-3: retire the workbench list and editor endpoints (2026-12-20 03:29 UTC, PR #81, main `166bf847`) — backend superseded by p3s4-ce652323

**Backend `p3s3f3-166bf847-20261220`** (switched 03:29:02 UTC, healthy) = `p3s3f1-c641a785` image + 11 changed compiled files, with 12 compiled files removed by a `RUN rm -f` in the overlay Dockerfile.
- **Changed:** `inventory.controller`, `inventory.module`, `inventory-workbench.service` and `dto/inventory-workbench.dto` (`.js`, `.js.map`, `.d.ts`).
- **Removed:** `inventory-editor.controller`, `inventory-editor.service`, `inventory-publish.service` and `dto/inventory-editor.dto` (`.js`, `.js.map`, `.d.ts`).
- **Overlay check:** the live image's copies of all 15 files matched the pre-merge build (`92cf07bd`), whose backend equals the live `c641a785` backend.
- **Image:** 2,407 dist files (live 2,419 − 12); none of the retired files left; `app.module` loads; `InventoryModule` has only `InventoryController`, with none of the retired routes.

**Frontend** unchanged: `p3s3f2-4acb2d78-20261219`. The deleted `src/lib/inventoryPublishApi.ts` had no importer, so the bundle is the same.

**Config:** the backend config diff is the image line only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON` and `MCP_ACTIONS_ENABLED` are present; `order-poll-1min` stays in the chain.

**Switch:** `fashion-batch-publish` paused at 03:28:27 with no job active, switched, healthy, resumed at 03:29:04.

**Smoke checks (no token, from inside the container):**
- `/api/health` 200; 27 `/api/inventory` routes mapped.
- `/api/inventory/listings/facets`, `POST /api/inventory/listings/bulk-delete`, `/api/inventory/filters/brands` and `/api/inventory/editor/:id` return 404.
- `GET /api/inventory/listings` returns 401: the path now falls through to the part-detail route `inventory/:listingId`, as in the local boot test.
- No errors in the backend log; order import is running.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3f3-166bf847-20261220/` (`rollback.sh` → backend `p3s3f1-c641a785-20261219`).

## Phase 3 slice 3f-2: Catalog Intake view replaces the Workbench tab (2026-12-19 20:26 UTC, PR #80, main `4acb2d78`) — frontend superseded by p3s4-ce652323

**Frontend `p3s3f2-4acb2d78-20261219`** (switched 20:26:37 UTC) = `p3s3e-ec342dd7` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74, #76, #77/#78) plus PR #80's `src` diff (`76c4ec67..4acb2d78`).
- **Rebuild check:** rebuilding the live source gave the same 192 asset names as the running image.
- **Image:** 190 assets.
  - `InventoryManager` is gone. `SortHeader` and `search` were folded into the pages that use them, and a `wrench` icon chunk was split out.
  - The entry `index-CNRcnZ7q.js` is 856 bytes smaller.
  - `nginx -t` passes.

**Backend** unchanged: `p3s3f1-c641a785-20261219`.

**Config:** the frontend config diff is the image line only.

**Smoke checks:**
- `/`, `/auto-parts/catalog`, `/auto-parts/catalog?view=intake`, `/auto-parts/inventory` (the SPA serves it; the redirect to Intake runs in the browser), `/api/health`, the new `CatalogManager` chunk and the `/.well-known/oauth-authorization-server` forward all return 200.
- No 4xx/5xx other than 401s in the frontend log.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3f2-4acb2d78-20261219/` (`rollback.sh` → frontend `p3s3e-ec342dd7-20261219`).

## Phase 3 slice 3f-1: Catalog search takes over the workbench data (2026-12-19 20:08 UTC, PR #79, main `c641a785`) — backend superseded by p3s3f3-166bf847

**Backend `p3s3f1-c641a785-20261219`** (switched 20:08:10 UTC, healthy) = `aude-969787d7` + 17 compiled files.
- **Files:**
  - `listings/search.service.*` and `listings/dto/search-query.dto.*`;
  - `inventory/{enrichment-retry,inventory-auto-trigger,inventory-workbench}.service.*` and `inventory/dto/inventory-workbench.dto.d.ts`;
  - new: `listings/utils/intake-fields.*`.

  All from a `nest build` of `c641a785`.
- **Pre-check:** the live copies of the 14 changed files were byte-identical to a build of the pre-merge main (`6d19dfa1`).
- **Image:** 2,419 dist files (live + 3). No migration.
- **Module check:** the listings and inventory modules load with `--network none`, and the shared rules answer as expected.
- **Switch:** the script paused `fashion-batch-publish`, waited until no jobs were active, and resumed the queue.

**On prod data after the switch**, timed by running the deployed `SearchService` from the new image (SELECTs only):

| Request | Time |
|---|---|
| Default Auto Parts list (43,817 SKUs) | 0.4–0.85 s (the old query took 4.7 s) |
| Intake view (`origin=add_part&include=intake`, 4,952 SKUs) | 79 ms |
| Intake enrichment sort | 189 ms |
| Intake missing-photos filter (84 SKUs) | 122 ms |
| Sort by status (still checks every row) | 5.7 s |
| Typed search "brake caliper" (unchanged, KNOWN_ISSUES R33) | 2.1 s |

**Frontend** unchanged: `p3s3e-ec342dd7-20261219`.

**Config:** the backend config diff is the image line only. `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON` and `MCP_ACTIONS_ENABLED` are present.

**Smoke checks:** `/api/health` 200, the search endpoints 401 without a token, no backend errors in the first 5 minutes.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3f1-c641a785-20261219/` (`rollback.sh` → backend `aude-969787d7-20261219`).

## Phase 3 slice 3e: one product editor (2026-12-19 19:23 UTC, PR #77 + #78, main `ec342dd7`) — superseded by p3s3f2-4acb2d78

**Frontend `p3s3e-ec342dd7-20261219`** (switched 19:23:05 UTC) = `p3s3d-1880a246` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74, #76) plus the `src` diff `1880a246..ec342dd7`. That is PR #77, with LF line endings restored by PR #78.
- **Rebuild check:** rebuilding the live source gave the same 199 asset names as the running image.
- **The new dist has 192 assets:**
  - The old editors' chunks are gone (`ListingEditor`, `InventoryListingEditor`).
  - Five small shared chunks (`inventoryApi`, `persistence`, `RichTextDescriptionEditor`, `searchApi`, `wand-sparkles`) were folded into the pages that still use them.
  - The entry is `index-DSjBdMj7.js`, 521 bytes smaller. The total is 35 KB smaller.
  - `nginx -t` passes.

**Backend** unchanged: `aude-969787d7-20261219`.

**Config:** the frontend config diff is the image line only.

**Smoke checks:**
- `/`, `/auto-parts/catalog`, `/auto-parts/inventory`, both retired editor URLs (the SPA serves them; the redirect runs client-side), `/api/health`, the new `CatalogProductDetail` chunk and the `/.well-known/oauth-authorization-server` forward all return 200.
- No 4xx/5xx other than 401s in the frontend log.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3e-ec342dd7-20261219/` (`rollback.sh` → frontend `p3s3d-1880a246-20261219`).

## Phase 3 slice 3d: one part detail panel (2026-12-19 19:04 UTC, PR #76, main `1880a246`) — superseded by p3s3e-ec342dd7

**Frontend `p3s3d-1880a246-20261219`** (switched 19:04:07 UTC) = `p3s3c-009a120b` image + a whole new dist.
- **Source:** the live source (`2b21d74a` + `src` diffs of PR #64–#71, #73, #74) plus PR #76's `src` diff (`edd8d2a5..1880a246`). No item-locations UI.
- **Rebuild check:** rebuilding the live source gave the same 199 asset names as the running image.
- **Chunks changed by the PR:**
  - `SortHeader` (the shared chunk that now holds the part panel), `CatalogManager`, `InventoryManager`, `inventoryApi`, `publishApi` and `index.css`.
  - Other chunks differ only in renamed minified import letters.
- **Image:** 199 assets. The entry is `index-CZHqlbxh.js`, and `nginx -t` passes.

**Backend** unchanged: `aude-969787d7-20261219`.

**Config:** the frontend config diff is the image line only.

**Smoke checks:**
- `/`, `/auto-parts/inventory`, `/auto-parts/catalog`, `/api/health` and the new chunks all return 200.
- The `/.well-known/oauth-authorization-server` forward returns 200.
- No 4xx/5xx other than 401s in the frontend log.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3d-1880a246-20261219/` (`rollback.sh` → frontend `p3s3c-009a120b-20261219`).

## AU/DE price conversion in inline enrichment (2026-12-19 16:37 UTC, PR #75, main `969787d7`) — superseded by p3s3f1-c641a785 (frontend superseded by p3s3d-1880a246)

**Backend `aude-969787d7-20261219`** (switched 16:37:16 UTC, healthy) = `p3s3c-009a120b` + 5 compiled files.
- `inventory/inventory-workbench.service.js` (+ map) and `listings/utils/marketplace-price.{js,js.map,d.ts}` from a `nest build` of `969787d7`.
- The live copies differed from that build only by this change (text diff of the compiled JS). The image has 2,416 dist files, the same as live.
- The inventory module loads with `--network none`; `marketplacePriceFields` gives AU 100 → 155, DE 19.99 → 18.39, US unchanged.
- The switch script paused `fashion-batch-publish`, waited until no jobs were active, and resumed the queue. No migration.
- Behaviour on prod is unchanged for now: inline enrichment only creates the US version (`MARKETPLACES = ['US']`).

**Frontend** unchanged: `p3s3c-009a120b-20261219`.

**Config:** the backend config diff is the image line only. `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON` and `MCP_ACTIONS_ENABLED` are present.

**Smoke checks:** `/api/health` 200, `/api/listings` 401 without a token, no backend errors in the first minute.

**Release dir:** `/home/ubuntu/realtrackapp-aude-969787d7-20261219/` (`rollback.sh` → backend `p3s3c-009a120b-20261219`).

## Phase 3 slice 3c: one save per field ownership (2026-12-19 16:28 UTC, PR #74, main `009a120b`) — current frontend

**Backend `p3s3c-009a120b-20261219`** (switched 16:28:01 UTC, healthy) = `p3s3a-38164438` + 24 compiled files.
- New: `listings/dto/save-product.dto.*` and `listings/utils/marketplace-price.*`.
- Changed: `listings.service`, `listings.controller`, `catalog-product.service`, `template-generator.service`, `inventory-workbench.service`, `inventory.controller` and `inventory/dto/inventory-workbench.dto`.
- The live copies of the 18 changed files matched a build of `7fd8f51e` (md5).
- The image has 2,416 dist files (live + 6). The listings and inventory modules load with `--network none`; US 100 → AU 155 / DE 92.
- The backend code is identical to the branch head boot-tested on a local copy of the prod schema with a US/AU/DE test SKU. Results are in the CHANGELOG entry.
- The switch script paused `fashion-batch-publish`, waited until no jobs were active, and resumed the queue. No migration.

**Frontend `p3s3c-009a120b-20261219`** (switched 16:29:06 UTC) = `p3s3a-38164438` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64–#71, #73 and #74. Without #74, a rebuild matched all 199 live asset names.
- After normalising hashes, only `CatalogManager` (which contains the detail panel), `CatalogProductDetail` and `index.css` differ from live.
- Entry `index-D7nPg6Fw.js`, 199 assets, `nginx -t` OK.

**Config:** both config diffs are the image line only. The required env keys are present.

**Smoke checks:**
- `/`, `/auto-parts/catalog`, `/auto-parts/inventory`, `/auto-parts/pim`, `/fashion` and `/api/health` return 200.
- `PATCH /api/listings/:id/product` returns 401 without a token.
- The live entry bundle is the built one.
- No backend errors or warnings in the first two minutes.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3c-009a120b-20261219/` (`rollback.sh backend|frontend|both` → p3s3a-38164438).

## Phase 3 slice 3a/3b: Workbench access scope + product-id editor links (2026-12-19 15:52 UTC, PR #73, main `38164438`) — superseded by p3s3c-009a120b

**Backend `p3s3a-38164438-20261219`** (switched 15:52:21 UTC, healthy) = `p3s1-a0f00491` + 14 compiled files.
- The files: `src/inventory/inventory-access.service.*` (new), plus `inventory.controller`, `inventory-editor.controller`, `inventory-workbench.service` and `inventory.module`.
- The live copies of the 11 changed files matched a build of `598fee99` (md5).
- The image has 2,410 dist files (live + 3). The inventory module loads with `--network none`.
- Before the switch, the merged backend was booted against a local copy of the prod schema with test fixtures:
  - list and facets returned automotive + legacy rows and not the fashion row;
  - the fashion row's detail and delete returned 404;
  - a mixed bulk delete returned 404 and deleted nothing.
- The switch script paused `fashion-batch-publish`, waited until no jobs were active, and resumed the queue afterwards. No migration.

**Frontend `p3s3a-38164438-20261219`** (switched 15:53:34 UTC) = `p3s7-89b26e3a` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64 through #71 and #73. Without #73, a rebuild matched all 199 live asset names.
- After normalising hashes, only the `CatalogProductDetail` chunk differs from live.
- Entry `index-BrQcfD6Y.js`, 199 assets, `nginx -t` OK.

**Config:** both config diffs are the image line only. `EBAY_DAILY_PUBLISH_TARGET_LIMIT`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN`, `ORDER_IMPORT_CRON` and `MCP_ACTIONS_ENABLED` are present.

**Smoke checks:**
- `/`, `/auto-parts/catalog`, `/auto-parts/catalog/products/:id`, `/auto-parts/inventory` and `/api/health` return 200.
- `/api/inventory/listings` and its facets return 401 without a token.
- The live entry bundle is the built one.
- No backend errors after the switch.

**Release dir:** `/home/ubuntu/realtrackapp-p3s3a-38164438-20261219/` (`rollback.sh backend|frontend|both` → backend p3s1-a0f00491 / frontend p3s7-89b26e3a).

## Phase 3 slice 7: VIN lookup and Motors readiness tabs (2026-12-19 15:15 UTC, PR #71, main `89b26e3a`) — superseded by p3s3a-38164438

**Frontend `p3s7-89b26e3a-20261219`** (15:15:24 UTC) = `p3s6-4fbe5f52` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64 through #71. A rebuild without #71 matched all 198 live bundle hashes.
- After normalisation, only the entry bundle (`index-lIgW_lyr.js`) and `CatalogMotorsFiltersPage` change. Other chunks are the same length and differ only by renamed variables (the Truck and Filter icons swapped chunks).
- 199 assets, `nginx -t` OK, config diff is the image line only.

**Backend** unchanged (`p3s1-a0f00491`).

**Smoke checks:** `/auto-parts/fitment/vin`, `/auto-parts/catalog/motors-filters`, `/auto-parts/catalog`, `/auto-parts/pim`, `/fashion`, the OAuth discovery page and `/api/health` all return 200.

**Release dir:** `/home/ubuntu/realtrackapp-p3s7-89b26e3a-20261219/` (`rollback.sh` → frontend p3s6-4fbe5f52).

## Phase 3 slice 6: Product data and Stock tabs (2026-12-19 15:06 UTC, PR #70, main `4fbe5f52`) — superseded by p3s7-89b26e3a

**Frontend `p3s6-4fbe5f52-20261219`** (15:06:47 UTC) = `p3s2-a0bbc868` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64 through #70. A rebuild without #70 matched all 198 live bundle hashes.
- After normalisation, only the entry bundle (`index-tXVW_fEw.js`), `PimCatalogPage`, `PimStockPage` and `MyStorePage` change. The other chunks are the same length and differ only by renamed variables (icon moves).
- 199 assets, `nginx -t` OK, config diff is the image line only.

**Backend** unchanged (`p3s1-a0f00491`).

**Smoke checks:** `/auto-parts/pim`, `/auto-parts/catalog/pim`, `/auto-parts/stock`, `/auto-parts/pim-stock`, `/fashion/stock`, the OAuth discovery page and `/api/health` all return 200.

**Release dir:** `/home/ubuntu/realtrackapp-p3s6-4fbe5f52-20261219/` (`rollback.sh` → frontend p3s2-a0bbc868).

## Phase 3 slice 2: Catalog / Workbench tabs (2026-12-19 14:58 UTC, PR #69, main `a0bbc868`) — superseded by p3s6-4fbe5f52

**Frontend `p3s2-a0bbc868-20261219`** (14:58:14 UTC) = `p3s5-49934c6f` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64 through #69. A rebuild without #69 matched all 198 live bundle hashes.
- After normalisation, only the entry bundle (`index-B3ftwwnj.js`) and the Workbench heading change. Other chunks differ only by renamed variables, because the Wrench and Package icons moved.
- 199 assets, `nginx -t` OK, config diff is the image line only.

**Backend** unchanged (`p3s1-a0f00491`).

**Smoke checks:** `/auto-parts`, `/auto-parts/catalog`, `/auto-parts/inventory`, `/auto-parts/listings/new`, `/fashion`, the OAuth discovery page and `/api/health` all return 200.

**Release dir:** `/home/ubuntu/realtrackapp-p3s2-a0bbc868-20261219/` (`rollback.sh` → frontend p3s5-49934c6f).

## Phase 3 slice 5: one Add products entry (2026-12-19 14:44 UTC, PR #68, main `49934c6f`) — superseded by p3s2-a0bbc868

**Frontend `p3s5-49934c6f-20261219`** (14:44:16 UTC) = `p3s1-a0f00491` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64 through #68. A rebuild without #68 matched all 198 live bundle hashes.
- After normalisation, only the entry bundle (`index-DJYciSI8.js`) changes. 199 assets, `nginx -t` OK, config diff is the image line only.

**Backend** unchanged (`p3s1-a0f00491`).

**Smoke checks:** `/auto-parts`, `/auto-parts/listings/new`, `/auto-parts/pipeline`, `/fashion`, the OAuth discovery page and `/api/health` all return 200. The live entry bundle has the tab bar and the "Add products" menu entry.

**Release dir:** `/home/ubuntu/realtrackapp-p3s5-49934c6f-20261219/` (`rollback.sh` → frontend p3s1-a0f00491).

## Phase 3 slice 1: Bulk Actions folded into Catalog (2026-12-19 14:34 UTC, PR #67, main `a0f00491`) — current backend; frontend superseded by p3s5-49934c6f

**Backend `p3s1-a0f00491-20261219`** (14:34:20 UTC) = `phase2-83caf6e0` + 10 compiled files:
- `listings.service`, `dto/bulk-update.dto`, the new `utils/bulk-price`, and `rbac/permission-registry` (the `bulk-actions` sidebar key was removed).
- The 7 replaced live files were md5-equal to a build of `c9616c70`.
- No migration. The Studio queue was paused 46 s.

**Frontend `p3s1-a0f00491-20261219`** (14:34:30 UTC) = `phase2-83caf6e0` + a whole dist. Source: `2b21d74a` + the `src` diffs of PR #64, #65, #66 and #67.
- A rebuild without #67 matched all 200 live bundle hashes. 199 assets.
- After normalisation, only `CatalogManager`, `PermissionsPage`, `listingsApi` and the entry bundle change in substance. Other chunks differ only because icons moved between them.

**Smoke checks:**
- Backend healthy, 0 errors. `/api/health` returns 200, and `POST /api/listings/bulk` returns 401 without a login.
- The live Catalog chunk has "Bulk edit", "Export selected" and `priceAdjust`. The entry bundle no longer references `BulkActionsPage`.

**Release dir:** `/home/ubuntu/realtrackapp-p3s1-a0f00491-20261219/` (scripts derived from the phase2 dir). `rollback.sh backend|frontend|both` goes back to phase2-83caf6e0.

## Phase 2 bug fixes (2026-12-19 13:56 UTC, PR #66, main `83caf6e0`) — superseded by p3s1-a0f00491

**Backend `phase2-83caf6e0-20261219`** (13:56:29 UTC) = `phase0-caa1e521-20261219` + 7 compiled `fitment/` files (`ebay-vin-search.service`, `fitment.service`, with maps and declarations).
- The 7 live copies were md5-equal to a build of `7b94fb49`, the commit before the PR.
- No migration. The Studio queue was paused 41 s.

**Frontend `phase2-83caf6e0-20261219`** (13:56:38 UTC) = `nav-aa6f8a86` + a whole dist.
- Source: `2b21d74a` + the `src` diffs of PR #64, #65 and #66. A rebuild without #66 matched all 200 live bundle hashes.
- After normalisation, only the changed pages and the entry bundle differ. Two chunks named `search` swapped contents.
- 201 assets, `nginx -t` OK. Overrides unchanged, so the config diff is the image line only.

**Data:** the 50 `listing_records` rows the old VIN lookup had saved from eBay Browse (`sourceFileName` `ebay_browse_api`, all from 2026-06-29, no organization, nothing referencing them) were copied to `vin_ebay_rows_backup_20261219` and deleted in one transaction; 0 are left.

**Smoke checks:** backend healthy with 0 errors. `/api/health` returns 200, and `/api/fitment/vin/:vin/listings` returns 401 without a login. The live bundle contains `ChangePasswordPage`, `FitmentPage` and the VIN "not in your catalogue" notice, and `/auto-parts/fitment` shows the new explanation page.

**Release dir:** `/home/ubuntu/realtrackapp-phase2-83caf6e0-20261219/`. `rollback.sh backend|frontend|both` goes back to phase0-caa1e521 / nav-aa6f8a86; the deleted rows can be restored from the backup table.

## Auto Parts menu grouped (2026-12-19 13:36 UTC, PR #65, main `aa6f8a86`) — frontend superseded by phase2-83caf6e0

**Frontend `nav-aa6f8a86-20261219`:** built FROM `phase0-caa1e521-20261219` with a whole new dist. The source is the live frontend's source plus PR #65's two files (`Shell.tsx`, `WorkspaceSwitcher.tsx`). The live source is `2b21d74a` + PR #64's `src` diff; a rebuild matched all 203 live bundle hashes. Item-locations UI is still not included.

**Check of the new bundle:**
- Icons moved into the entry bundle, so 4 icon chunks merged into it and many chunk names changed.
- With hashes, minified names and import lines normalised, every chunk equals the previous build except the entry bundle, which holds the menu.
- 201 assets. `nginx -t` OK. The compose config differs in the image line only.

**Backend** unchanged (`phase0-caa1e521-20261219`).

**Live check (signed in as Super Admin):**
- All 8 groups render, and the switcher lists Auto Parts, B&I and Parts Search.
- The bell shows the real unread count: 5,174 notifications are unread on prod.
- `/auto-parts`, `/fashion`, `/parts-search` and the OAuth discovery page all return 200.

**Release dir:** `/home/ubuntu/realtrackapp-nav-aa6f8a86-20261219/` (`stage.sh`, `switch-frontend.sh`, `rollback.sh` → frontend phase0-caa1e521).

## Phase 0 cleanup (2026-12-19 13:21 UTC, PR #64, main `caa1e521`) — superseded by phase2-83caf6e0 (backend) and nav-aa6f8a86 (frontend)

**Cleanup only.** The owner chose to ship PR #64 alone. Item locations (`08fef6dc`) and the daily Trading liveness pass (PR #58) are still not live, so a whole-dist build of `main` would switch both on.

**Backend `phase0-caa1e521-20261219`** (switched 13:21:12 UTC):
- Built as live `pimsync2-554087c2-20261219`, minus the 165 compiled files of the removed modules, plus 58 changed or new files.
- The 58 files come from builds of `08fef6dc` and `caa1e521`. Every live file the overlay replaces or deletes was first checked: md5-equal to the `08fef6dc` build.
- The one exception was `integrations/ebay/ebay-integrations.module.js`. Live lacks the liveness pass's `EbayTradingQuotaService` export, so the release uses the live file with only PR #64's edit (two queue registrations removed).
- Dist files: 2,563 → 2,404.
- Migration `RemoveUnusedFeatures1794000000000` ran in the entrypoint:
  - 10 permissions and their 56 role grants deleted.
  - The 13 empty feature tables dropped.
  - `ebay_category_mappings` (247 rows) kept.
  - Permissions now 164, matching the registry.
- The Studio queue was paused 36 s.

**Frontend `phase0-caa1e521-20261219`** (13:21:26 UTC):
- The live frontend's commit `2b21d74a` (a rebuild matched all 215 live bundle hashes) plus PR #64's `src` diff, as a whole dist of 204 assets. `nginx.conf` kept.
- Live entry is `index-CbhrJZv9.js`: no "Systems Operational", the bell calls `/api/notifications/unread-count`, no item-locations UI.

**Overrides** keep the 20,000 publish limit, `MCP_ACTIONS_ENABLED`, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN` and the 1-minute order poll. The config diff is the image line only.

**Smoke checks:**
- Health 200, and no errors since the start.
- Removed routes return 404: `/api/motors-intelligence`, `/api/ingestion`, `/api/automation-rules`, `/api/templates`, `/api/api/feature-flags` and `POST /api/catalog-import/clear-all`.
- `/api/feature-flags` and the other routes still in use return 401 without a login.

**Rollback:** dir `/home/ubuntu/realtrackapp-phase0-caa1e521-20261219/` (`precheck.sh`, `stage.sh`, `switch-backend.sh`, `switch-frontend.sh`, `smoke.sh`). `rollback.sh backend|frontend|both` goes back to pimsync2-554087c2 / pimsync-2b21d74a. Rolling back does not restore the dropped tables or the deleted permissions, and the old image does not need them.

**Next release:** a later backend release must start from this image, or from a whole build of a `main` that contains `caa1e521`. An image built FROM `pimsync2-554087c2` would bring back the removed modules, whose tables no longer exist.

## PIM catalogue sync (2026-12-19 11:01 UTC, main `2b21d74a`; fix `554087c2` at 12:08) — superseded by phase0-caa1e521

Backend `pimsync-2b21d74a-20261219` (11:01:03 UTC) = live `mcp7-46802502-20261219` + 23 compiled files (`pim/` and `scripts/pim-run`; `pim-catalog-sync` new); the live copies of the 19 changed `.js`/`.map` files were md5-equal to a build of `8fad8fb3` (only two `.d.ts` files differed: earlier overlays never shipped declarations). Frontend `pimsync-2b21d74a-20261219` (11:01:17 UTC) = mcp6 image + whole dist; after hash normalisation only `PimPage` differs, and the live dist equals a build of `8fad8fb3`. Overrides keep `MCP_ACTIONS_ENABLED` and the 20,000 limit; config diff = image line only; Studio queue paused 58 s. Smoke checks pass; `/api/pim/overview` 401 without login; fashion_admin still holds `mcp.write` after the restart. Dir `/home/ubuntu/realtrackapp-pimsync-2b21d74a-20261219/` (`rollback.sh backend|frontend|both` → mcp7 / mcp6).

First run (started by hand at 11:01:48 through the service's own code, one-off process in the backend container, direct to Postgres; run `d023d79b`): catalogue sync 343 added, 2,142 updated, 0 skipped (1,200 s: see the fix below); sources in 13 slices, 2,281 s, no disk error (free disk stayed 21–23 GB): catalogue 50,360 products (was 34,343), listings 108,039, records 43,462, 5,562,084 fitment ranges on 97,231 products (6,369 via same part number); analysis 123,617 products, 325,332 findings, 24,408 suggestions; eBay ready 30,350 / optimize 86,918 / blocked 6,349 (before: 32,626 / 84,314 / 6,334). The drop in ready is fresher data: "fitment wider than the title" +5,573 from the current eBay compatibility lists, "no fitment" +1,031 (includes the 343 new products); fewer "few specifics" (−1,842) and "no OEM reference" (−1,499). Total 64 minutes.

Fix released at 12:08:00 UTC as backend `pimsync2-554087c2-20261219` (= pimsync-2b21d74a + `pim-catalog-sync.js` and map): the batch query had looked up each row's PIM SKU by `upper(sku)` without an index (77 s per 300 products), and updated products had been relabelled `catalog-sync`. The 2,142 relabelled products were set back to `catalog-db-20261214` by SQL (exact: source `catalog-sync`, imported before 19 Dec, batch `efdf0fba`). A check run of the fixed sync step alone took 2 s (0 candidates). Studio queue paused 46 s; smoke checks pass. Dir `/home/ubuntu/realtrackapp-pimsync2-554087c2-20261219/` (`rollback.sh` → backend pimsync-2b21d74a). The daily run starts at 01:30 UTC; expect about 45 minutes (sync seconds, refresh ~38 min, analysis ~4 min).

## `mcp.write` default for fashion_admin (2026-12-19 07:44 UTC, main `46802502`) — superseded by pimsync-2b21d74a

Backend `mcp7-46802502-20261219` (07:44:40 UTC) = live `mcp6-51ba9a8e-20261219` + `rbac/permission-registry.js` (+map); the only difference from the live copy is the `mcp.write` default roles line. Override keeps `MCP_ACTIONS_ENABLED` and the 20,000 limit; config diff = image line only; Studio queue paused 36 s. After: healthy, 0 errors, smoke checks pass, and after the restart `mcp.write` is held by super_admin, admin and fashion_admin (the startup sync kept it). Frontend unchanged (`mcp6-51ba9a8e-20261219`). Dir `/home/ubuntu/realtrackapp-mcp7-46802502-20261219/` (`rollback.sh` → backend mcp6).

## "AI approvals" menu links (2026-12-19 06:12 UTC, main `51ba9a8e`) — superseded by mcp7-46802502 (backend) and pimsync-2b21d74a (frontend)

Backend `mcp6-51ba9a8e-20261219` (06:12:49 UTC) = live `mcp5-833a46c6-20261219` + `rbac/permission-registry.js` (+map) with sidebar module key `ai-approvals` → `mcp.write`; live copy md5-equal to the 833a46c6 build. Frontend `mcp6-51ba9a8e-20261219` (06:13:19 UTC) = mcp5 image + whole dist: the menus and approvals page changed; the `bot` icon chunk folded into the main bundle, so other chunks differ only by minifier import renames (spot-checked). Override keeps `MCP_ACTIONS_ENABLED` and the 20,000 limit; Studio queue paused 35 s; healthy, 0 errors, smoke checks pass. Switched on the user's explicit approval of the switch command. Dir `/home/ubuntu/realtrackapp-mcp6-51ba9a8e-20261219/` (`rollback.sh backend|frontend|both` → mcp5).

## Live fitment revise: part-number check (2026-12-19 05:58 UTC, main `833a46c6`) — superseded by mcp6-51ba9a8e

Backend `mcp5-833a46c6-20261219` (05:58:27 UTC) = live `mcp4-3dca173b-20261219` + 9 changed files (`live-fitment-revise.{service,controller}`, `mcp-action-{runner,tools}`); live copies md5-equal to the 3dca173b build; built alone with a stable file count (2,563). Override keeps `MCP_ACTIONS_ENABLED` and the 20,000 limit; config diff = image line only; Studio queue paused 41 s. Frontend `mcp5-833a46c6-20261219` (05:58:56 UTC) = mcp4 image + whole dist (only `AiApprovalsPage` differs after hash normalisation). After: healthy, 0 errors, smoke checks pass; read-only targets for SKU BLA-03550 found its part numbers in all 20 synced listing titles (20 revisable, 0 skipped). Dir `/home/ubuntu/realtrackapp-mcp5-833a46c6-20261219/` (`rollback.sh backend|frontend|both` → mcp4).

## MCP live fitment revise + fitmentRows fix (2026-12-19 05:46 UTC, main `3dca173b`) — superseded by mcp5-833a46c6

Backend `mcp4-3dca173b-20261219` (05:46:29 UTC) = live `mcp3-140357da-20261219` + 19 files (new `listing-optimization/live-fitment-revise.{service,controller}`; changed `listing-optimization.module`, `catalog-product.service`, `mcp/mcp-action-{runner,store,tools}`); the live copies of the 13 changed ones were md5-equal to the 140357da build. Override keeps `MCP_ACTIONS_ENABLED: "true"` and the 20,000 limit; config diff = image line only. Studio queue paused 41 s. Frontend `mcp4-3dca173b-20261219` (05:47:06 UTC) = mcp3 image + whole dist (only `AiApprovalsPage` differs after hash normalisation). After: healthy, 0 errors, `/api/ebay-fitment/products/:id/targets` and `/revise` mapped (401 without login); a read-only targets call as a super admin for SKU BLA-03550 returned 8 compatibility rows and 20 live synced listings in 6 stores. Dir `/home/ubuntu/realtrackapp-mcp4-3dca173b-20261219/` (`rollback.sh backend|frontend|both` → mcp3). Build gotcha: the first local `nest build` was md5-summed while still writing (2,205 of 2,562 files); rebuilt from clean and checked the file count was stable before diffing.

## MCP fitment proposals (2026-12-19 05:20 UTC, main `140357da`) — superseded by mcp4-3dca173b

Backend `mcp3-140357da-20261219` (05:20:23 UTC) = live `mcp2-69bf4eb4-20261219` + 15 changed `mcp/` files (access, action runner/store/tools, prompts, tools service; js, map, d.ts); the live copies were md5-equal to the 69bf4eb4 build. Override keeps `MCP_ACTIONS_ENABLED: "true"` and the 20,000 publish limit; compose config diff vs live = image line only. Studio queue paused 46 s. Frontend `mcp3-140357da-20261219` (05:20:59 UTC) = live `mcp2` image + whole dist of `140357da`; after hash normalisation only `AiApprovalsPage` and `index.css` differ. `fitment.view` granted to the customized `admin` role (super_admin already had it). Checked after: healthy, 0 errors, smoke checks pass, a real `POST /api/fitment/ebay-mvl/validate-batch` as a super admin accepted 2015 Toyota Camry and rejected "Camri". Dir `/home/ubuntu/realtrackapp-mcp3-140357da-20261219/` (`rollback.sh backend|frontend|both` → mcp2-69bf4eb4-20261219).

## MCP connector: per-user access, catalogue/PIM tools, photos, web-approved actions (2026-12-19 04:57 UTC, main `69bf4eb4`) — superseded by mcp3-140357da

Backend `mcp2-69bf4eb4-20261219` (04:57:25 UTC) = live `watiopts-20261218` + the 27 compiled files this change touches (13 new `mcp/` files; changed `mcp/`, `orders/`, `dashboard/`, `pim/pim.service`, `rbac/permission-registry`), 75 files with maps and typings. Not a whole-dist build, because main also carries the undeployed Trading liveness pass (`cae1f1d8`). Before the overlay, the live copies of all 45 changed files (js, map, d.ts) were md5-identical to a build of main `a81b50b6`. No migration; registry sync added `mcp.write` (no role yet: `super_admin`/`admin` are customized) and gave `mcp.connect` to every non-customized role. `MCP_ACTIONS_ENABLED` is not set, so the action tools are off. Studio queue paused 36 s. Frontend `mcp2-69bf4eb4-20261219` (04:58:12 UTC) = live `watifast-20261218` image + whole dist of `69bf4eb4` (adds `/ai-approvals`); a rebuild of `a81b50b6` matched the live frontend in all 225 files; the `/.well-known/oauth-*` forward is kept. Compose config diff vs live: image lines only; `EBAY_DAILY_PUBLISH_TARGET_LIMIT` 20000, `ANTHROPIC_API_KEY`, `EBAY_VERIFICATION_TOKEN` and the 1-minute order poll kept. After: healthy, no errors at boot, approval routes mapped, discovery lists `omni.read` + `omni.write`, `POST /api/mcp` 401 with resource metadata, `/api/mcp/approvals` 401 without login, `/ai-approvals` 200. Dir `/home/ubuntu/realtrackapp-mcp2-69bf4eb4-20261219/` (stage.sh, switch-backend.sh, switch-frontend.sh, `rollback.sh backend|frontend|both` → watiopts-20261218 / watifast-20261218, smoke.sh). **Actions turned on 2026-12-19 05:02 UTC (user: "Yes, turn them on"):** `mcp.write` granted to `super_admin` and `admin` (16 active users) by SQL; `MCP_ACTIONS_ENABLED: "true"` added to `backend.release.yml` in the release dir and the backend recreated on the same image by `enable-actions.sh` (Studio queue paused 35 s; healthy; other env unchanged; `/api/mcp/approvals` reports `enabled: true`). `enable-actions.sh off` restores `backend.release.actions-off.yml` and recreates; revoking `mcp.write` also stops approvals at once.

## WhatsApp assistant: options first + agent fallback (2026-12-18 12:59 UTC, main `f533d8dd`) — superseded by mcp2-69bf4eb4

Backend `watiopts-20261218` (12:59:25 UTC) = live `watiprice-20261218` + 2 changed files (`wati-assistant.prompt.js`, `wati-conversation.service.js`). No migration; frontend unchanged (`watifast-20261218`). Studio queue paused for 35 s. Checked before: app module loads, rolled-back prod-schema check 7/7, three real dry runs. After: healthy, 0 errors (apart from the usual eBay policy-sync errors), webhooks 200. Dir `/home/ubuntu/realtrackapp-watiopts-20261218/` (rollback.sh → watiprice-20261218, dryrun.cjs).

## WhatsApp assistant: agents quote prices (2026-12-18 11:04 UTC, main `230be3ed`) — superseded by watiopts

Backend `watiprice-20261218` (11:04:04 UTC) = live `watifast-20261218` + 5 changed `wati-assistant/` files (prompt, assistant service, conversation service, constants, admin controller). No migration; frontend unchanged (`watifast-20261218`). The Studio queue paused for 35 s. Checked before the switch: app module loads; rolled-back prod-schema check 7/7 on four runs; two real dry runs gave no price. After: healthy, 0 errors (apart from the usual eBay policy-sync errors), webhooks 200. Dir `/home/ubuntu/realtrackapp-watiprice-20261218/` (rollback.sh → watifast-20261218, dbcheck3.cjs, dryrun.cjs).

## WhatsApp assistant: faster replies + answer auto-assigned chats (2026-12-18 09:13 UTC, main `d6b00d36`) — superseded by watiprice (backend) and mcp2-69bf4eb4 (frontend)

Backend `watifast-20261218` (09:13:42 UTC) = live `wati2-sweepfix-20261218` + the 8 changed `wati-assistant/` files and migration `1793810000000-WatiAnswerAssignedChats`. The migration ran on boot and adds `wati_accounts.answer_assigned_chats`, default false. Before the switch, the code was checked against the prod schema in a rolled-back transaction (12/12). The Studio queue paused for 35 s. Frontend `watifast-20261218` (09:13:56 UTC) = live `watiui-de89d071` image + whole dist of `d6b00d36`; the live index bundle equals the local build. Dir `/home/ubuntu/realtrackapp-watifast-20261218/` (switch-backend.sh, switch-frontend.sh, `rollback.sh backend|frontend|both` → wati2-sweepfix / watiui-de89d071, dbcheck2.cjs). After the switch: healthy, 0 errors (apart from the usual eBay policy-sync errors), page 200, API 401 without login.

## WhatsApp assistant page contrast fix (2026-12-18 08:16 UTC, main `de89d071`) — frontend superseded by watifast

Frontend `watiui-de89d071-20261218` = live `wati-4eeb41d5-20261218` image + whole dist of `de89d071`. The WhatsApp page is rebuilt on the shared light/dark UI kit, and `/whatsapp` redirects to `/auto-parts/whatsapp`. Backend unchanged (`wati2-sweepfix-20261218`). Dir `/home/ubuntu/realtrackapp-watiui-de89d071-20261218/` (rollback.sh → wati-4eeb41d5). Checked: live index bundle equals the local build, oauth forward kept, new page chunk served.

## WhatsApp sales assistant over WATI (2026-12-18 07:36 UTC, PR #61 `4eeb41d5` + sweeper fix) — current backend; frontend superseded by watiui-de89d071

Backend `wati-4eeb41d5-20261218` (07:36:56 UTC) = live `pimpol-7183102a-20261218` + the compiled `wati-assistant/` module, migration `1793800000000-CreateWatiAssistant` and 4 changed files (`app.module`, `parts-search/parts-search.service`, `parts-search/parts-search.module`, `rbac/permission-registry`). The live compiled copies of those 4 files, and of every module the new code imports, were byte-identical to a main build before the change. This is not a whole-dist build, so main's undeployed liveness-trading pass (`cae1f1d8`) stays off. The migration ran on boot (3 new tables). Then backend `wati2-sweepfix-20261218` (07:41:51 UTC) = that image + fixed `wati-conversation.service.js` and `wati-admin.controller.js`. The first image's unanswered-message sweeper joined `wati_accounts` by table name, and TypeORM threw `databaseName` of undefined every minute. Harmless while no account existed; fixed by joining the entity and ordering by property. Before the switch, the fix was checked against the prod schema in one rolled-back transaction: connect account, webhook ingest and dedupe, reply, sweeper handoff, list and status (15/15 pass, 0 rows left).

Frontend `wati-4eeb41d5-20261218` (07:37:31 UTC) = live `pimpol-7183102a` image + whole dist of the branch; it differs from live only by the `WhatsAppAssistantPage` chunk (oauth nginx forward kept). `whatsapp.view` and `whatsapp.manage` were granted by SQL to the customised `super_admin` and `admin` roles. The Fashion Studio queue was paused for about 35 s on each switch. Override keeps `EBAY_DAILY_PUBLISH_TARGET_LIMIT "20000"` and `order-poll-1min`; the compose config differs only by the image.

Dirs `/home/ubuntu/realtrackapp-wati-4eeb41d5-20261218/` (stage.sh, switch-backend.sh, switch-frontend.sh, rollback.sh backend|frontend|both → pimpol, grant.sh) and `/home/ubuntu/realtrackapp-wati2-sweepfix-20261218/` (switch-backend.sh, rollback.sh → wati-4eeb41d5, dbcheck.cjs). Checked after the switch: no backend errors, `/api/wati/status` 401 without login, unknown webhook secret 404, `/whatsapp` 200 on the public domain. No WATI account was connected at release; all accounts start Off.

## PIM Seller Hub export uses each listing's stored policies (2026-12-17 20:41 UTC, main `7183102a`) — superseded by wati-4eeb41d5 / wati2-sweepfix

Backend `pimpol-7183102a-20261218` = live `timeout-7ea1e995-20261217` + 5 compiled PIM files only (`pim/pim-ebay-export`, `pim-export-policies` (new), `pim.controller`, `pim.dto`, `pim.service`), from `1d5d6b4b` + `7183102a`. **Not a whole-dist release on purpose:** main's whole dist also differs from live in `listing-liveness.service`, `ebay-trading-api.service`, `ebay-integrations.module` and two published-listings files, i.e. the daily Trading liveness pass (`cae1f1d8`, PR #58), which spends Trading calls and is still undeployed; that needs its own decision. Frontend `pimpol-7183102a-20261218` = live `catalogfix-56414d8b-20261217` + whole dist of `7183102a` (only the PIM export dialog and `pimApi.ts` changed since 56414d8b; nginx.conf with the oauth forward kept from the base image). Release dir `/home/ubuntu/realtrackapp-pimpol-7183102a-20261218/` (`stage.sh`, `switch-backend.v2.sh`, `switch-frontend.sh`, `rollback.sh backend|frontend|both`, `smoke.cjs`). Compose config differs from the previous chain only in the image line (EBAY_DAILY_PUBLISH_TARGET_LIMIT 20000, ANTHROPIC/EBAY_VERIFICATION env and order-poll-1min kept). Backend switched 20:41:55 UTC (Studio queue paused 35 s); frontend 20:42:07 UTC. No migration. The switch gate now ignores `locfix.cjs` (the item-location ReviseItem runner in `/home/ubuntu/location-fix-20261218/`): its host loop restarts it after a recreate and skips finished items (its pass exited 137 at the switch, as expected). Read-only smoke on prod data (100 products, BLACKLINEAUTOPARTS): every product with a catalogue shipping profile got a policy name, including names stored with an `(ID: …)` suffix, written without the ID.

## Daily publish cap 20,000 (2026-12-16 09:39 UTC, main `87e2aa6b`) — superseded by later backend releases (latest pimpol-7183102a)

Backend `dailycap-87e2aa6b-20261216` = live `additem-fb9e9111-20261216` + whole dist built at `87e2aa6b` (PR #55). Only `integrations/ebay/services/ebay-multi-store-listing.service.js` differs (`MAX_DAILY_PUBLISH_TARGETS` 20,000). The release override `/home/ubuntu/realtrackapp-dailycap-87e2aa6b-20261216/backend.release.yml` sets the image and `EBAY_DAILY_PUBLISH_TARGET_LIMIT: "20000"`, because the server's base compose still defaults it to 5000. **Later backend releases must keep that env line** (replace this override in the chain with one that carries it), or the cap drops back to 5,000. Compose config differs only in that env line and the image. Switched 09:39:03 UTC with the Studio queue paused ~40 s; no migration; smoke load OK. `rollback.sh` → `additem-fb9e9111-20261216` (env back to 5000).

## New Trading listings via AddItem (2026-12-16 09:29 UTC, main `fb9e9111`) — superseded by dailycap-87e2aa6b

Backend `additem-fb9e9111-20261216` = live `shiptext-bd6c1027-20261216` + whole dist built at `fb9e9111` (PR #53). Only `channels/ebay/ebay-trading-api.service.js`, `integrations/ebay/services/ebay-multi-store-listing.service.js` and `integrations/ebay/services/ebay-trading-quota.service.js` differ. Dir `/home/ubuntu/realtrackapp-additem-fb9e9111-20261216/` (`stage.sh`, `pause-switch-backend.sh`, `rollback.sh` → `shiptext-bd6c1027-20261216`, tag `rollback-additem-fb9e9111-20261216`). Switched 09:29:18 UTC with the Studio queue paused ~35 s. The compose config differs only in the image line, and the order-poll-1min, ANTHROPIC_API_KEY and EBAY_VERIFICATION_TOKEN overrides are kept. No migration; smoke load OK. Frontend unchanged (`pimhub-58aabe19-20261215`).

Before the switch, one deliberately invalid Trading `AddItem` request (Artistic Haul token, no currency, nothing listed) moved only the AddItem count (100,000 → 99,999), which confirmed that AddItem is metered apart from the shared 5,000/day pool.

## Thin fashion descriptions keep the store template (2026-12-16 08:24 UTC, main `bd6c1027`) — superseded by additem-fb9e9111

Backend `shiptext-bd6c1027-20261216` = live `shiptext-5118579b-20261216` + whole dist from a clean LF tree at `bd6c1027` (PR #50); only `fashion-batch-publish/fashion-shipping-text.js` differs. Dir `/home/ubuntu/realtrackapp-shiptext-bd6c1027-20261216/` (`stage.sh`, `pause-switch-backend.sh`, `rollback.sh` → `shiptext-5118579b-20261216`). Switched 08:24:15 UTC with the Studio queue paused 30 s; compose config differs only in the image line; no migration; smoke load OK.

**Data change the same day (08:10–08:15 UTC):** 635 live fashion offers whose description was thin (Omni's closing "Details not listed were not confirmed…" line alone or with one or two facts, "Please review photos…", or a "Description for <SKU>" placeholder; 249 Primewardrobeusa Dubai, 246 The Fashion Story Dubai, 79 + 58 Artistic Haul Dubai / Karachi, 3 Primewardrobeusa Dallas) got their store's MergeKart template (`artistic_USA`, `PrimeWardrobe_New`, `FashionStoryNewUpdated`, neutral 2026-12-16 versions) rendered locally with EJS from the listing's live title, photos, specifics and condition, with location-correct shipping text. Each offer was re-read and only written while still thin; backups `/home/ubuntu/descfix-20261216/rebuild/backup/<offerId>.json.gz`. 635/635 sent, 0 errors (32 in a sale sent without `pricingSummary`). A 30-listing Browse sample showed the full layout, photos and the right "Ships from" on every listing.

## Fashion shipping text follows location and policies (2026-12-16 06:47 UTC, main `5118579b`) — superseded by shiptext-bd6c1027

Backend only; frontend stays `pimhub-58aabe19-20261215`. Three releases on the same day (each = previous live image + whole dist from a clean LF tree at the commit; only `fashion-batch-publish/fashion-shipping-text.js` and `fashion-live-update.service.js` differ from the one before):
- `shiptext-654c2f1d-20261216` (PRs #46, #47) switched 06:41:25 UTC; dir `/home/ubuntu/realtrackapp-shiptext-654c2f1d-20261216/`. (`shiptext-07658d01-20261216` was staged but never switched.)
- `shiptext-5118579b-20261216` (PR #48: return text uses the policy's international override) switched 06:47:24 UTC; dir `/home/ubuntu/realtrackapp-shiptext-5118579b-20261216/` (`stage.sh`, `pause-switch-backend.sh`, `rollback.sh`).

Both switches used `pause-switch-backend.sh` (Studio queue paused 35 s and 41 s). Compose configs differ only in the image line (ANTHROPIC, EBAY_VERIFICATION_TOKEN and order-poll overrides kept); no migration. Smoke: the new module loads and localises a sample line with `--network none`.

**Data change the same day:** every published fashion Inventory offer (20,823) was read and, where its MergeKart description carried template shipping lines, rewritten through the Inventory API with the same compiled module (`/home/ubuntu/descfix-20261216/`: `descfix.cjs`, `offers.jsonl`, `result.jsonl`, `backup/<offerId>.json.gz` = each offer before the change, `locations.json`). Offers in a store sale were sent without `pricingSummary` (eBay 25019); their live price is unchanged. Result: 20,823 offers read; **7,335 rewritten** (4,771 + 1,851 Artistic Haul Karachi/Dubai offers that said "Ships from Texas", plus Dallas, Fashion Story and older Dubai wording), 13,263 had no template shipping lines, 26 were already right, 0 failed after retries (7 network failures retried; a retry check that matched `25604` inside listing IDs was fixed). A 60-listing sample read back through the Browse API matched city, country and return terms on every listing. Trading-only listings (646): 136 carry template text, all live ones are in Dallas where it is true; the 3 others (2 UK, 1 Dubai) had ended on eBay although Omni still showed them published. The three MergeKart templates were changed to neutral wording first (decision log 2026-12-16).

**Rollback:** `/home/ubuntu/realtrackapp-shiptext-5118579b-20261216/rollback.sh` (back to `shiptext-654c2f1d-20261216`), then that dir's `rollback.sh` (back to `pimhub-58aabe19-20261215`). Restoring a description: PUT the offer body from its backup file (minus offerId, listing, status).

## PIM export for eBay Seller Hub (2026-12-15 10:58 UTC, main `58aabe19`) — current frontend; backend superseded by shiptext-5118579b

Release dir `/home/ubuntu/realtrackapp-pimhub-58aabe19-20261215/` (`be.tgz`, `fe.tgz`, `stage.sh`, `pause-switch-backend.sh`, `switch-frontend.sh`, `rollback.sh [backend|frontend|both]`, `smoke.cjs`).

**Images.** Backend `pimhub-58aabe19-20261215` = live `vstores-67d60580-20261215` + whole dist; frontend `pimhub-58aabe19-20261215` = live `vstores-67d60580-20261215` + whole html. Both were built from a clean tree at `58aabe19`. Only `pim/pim-ebay-export`, `pim.controller`, `pim.dto` and `pim.service` differ from the live backend dist. There was no pending migration, and the compose configs differ only in the image line (ANTHROPIC, EBAY_VERIFICATION_TOKEN and order-poll overrides kept).

**Switch.** A Fashion Studio run was in progress (about 2,250 queued). `pause-switch-backend.sh` paused `fashion-batch-publish` at 10:57:28 UTC and switched once no job was active. The backend was healthy at 10:58:42 and the queue resumed at 10:58:43. The frontend was switched at 10:59:25.

**Checks.**
- `/api/health` 200.
- The backend log maps `GET /api/pim/products/export-ebay.zip`.
- The public `PimPage` chunk contains "Export for eBay Seller Hub".
- `smoke.cjs` ran read-only inside the new image on production data (20 newest ready products, direct DB host, read-only transaction). It produced one 5.2 MB file with 20 listings and 35,147 compatibility rows, 0 left out, in 6 s.
- A signed-in download on production was not checked.

**Rollback:** `rollback.sh both` (tags `rollback-pimhub-58aabe19-20261215`), back to `vstores-67d60580-20261215`.

## Personal virtual stores (2026-12-15 10:29 UTC, main `67d60580`) — superseded by pimhub-58aabe19

Release dir `/home/ubuntu/realtrackapp-vstores-67d60580-20261215/`. It holds `be.tgz` and `fe.tgz` plus these scripts:
- `stage.sh`
- `pause-switch-backend.sh` (used for this release)
- `switch-backend.sh` (gated version, not used)
- `switch-frontend.sh`
- `rollback.sh [backend|frontend|both]`
- `grant.sh`

**Images.** Backend `vstores-67d60580-20261215` = live `studioq-2447642e-20261214` + whole dist. Frontend `vstores-67d60580-20261215` = live `pim-auto-bf105c0-20261214` + whole html. Both were built from a clean LF tree at `67d60580` (origin/main).

**Pre-switch checks.**
- The backend dist differed from live only in the files this change touched.
- The compose configs differed only in the image line, so the ANTHROPIC, EBAY_VERIFICATION_TOKEN and order-poll overrides are kept.
- The only pending migration was `1793700000000-CreateVirtualStores` (new tables only).
- Every frontend asset name changed. A local rebuild of the live frontend commit matched production's asset names exactly, so the change comes from the new route and the re-split shared chunks, not the build machine.

**Switch.** A Fashion Studio run (5 batches, Artistic Haul, about 2,380 items queued, about 3 a minute) was in progress. The user chose to pause it briefly rather than wait about 13 hours. `pause-switch-backend.sh` ran these steps:
1. Paused `fashion-batch-publish` at 10:28:37 UTC.
2. Waited until no BullMQ job was active (10:29:15).
3. Recreated the backend; it was healthy at 10:29:54.
4. Resumed the queue at 10:29:55. The resume is on an EXIT trap, so it runs even when the switch fails.

The migration ran on boot. The four `virtual_store_*` tables exist and the 3 permissions were seeded. `grant.sh` then granted `pim.claim` to the customised `super_admin`, `admin` and `staff` roles, and `virtual_store.view_all` / `virtual_store.manage` to `super_admin` and `admin`. `switch-frontend.sh` ran at 10:31:08 UTC.

**Smoke checks.**
- `/api/health` 200.
- `/api/virtual-stores/stores` 401 without sign-in.
- `https://app.omnicoreholding.com/auto-parts/my-store` 200, and the served index references `MyStorePage`.
- `/.well-known/oauth-authorization-server` 200 through the frontend.
- The Studio run kept processing after the resume.
- Only known warnings in the backend log (expired eBay logins, seed passwords).
- A signed-in My Store page on production was not checked.

**Not taken:** a full `pg_dump`. The migration only adds tables, and the disk was at 97%.

**Rollback:** `rollback.sh both` (tags `rollback-vstores-67d60580-20261215`), back to `studioq-2447642e-20261214` / `pim-auto-bf105c0-20261214`. The old code ignores the new tables. Run the migration revert only if they must go.

## Ended listings no longer published (2026-12-14 10:24 UTC, main `03a6d344`) — superseded by vstores-67d60580 (backend)

Backend-only release `liveness-03a6d344-20261214` in `/home/ubuntu/realtrackapp-liveness-03a6d344-20261214/` = live `pim-auto-bf105c0-20261214` + whole dist. Only six compiled files differ: `ListingLivenessService`, the published-listings controller, module and DTO, `fashion-live-update.rules`, and `ebay-sync.service`. The compose config differs in the image line only. `switch-backend.sh` ran at 10:24:03 UTC (healthy). The frontend is unchanged (`pim-auto-bf105c0-20261214`). Rollback: `rollback-backend.sh` (tag `rollback-liveness-03a6d344-20261214`).

Before the first run, backup tables were created: `liveness_backup_{channels,products,pipeline,mirror}_20261214` (69,685 live channel rows, 23,146 products with an item id or `published` status, 7,459 PUBLISHED pipeline rows, 55,660 mirror rows). The first full run was started by hand at 10:25 UTC with `liveness-run.cjs` (Nest context in the backend container). It read one offer at a time per store and was slow, so it was stopped at 11:20 UTC. At the owner's request, Artistic Haul was then checked first with `ah-run.cjs` (6 offers at a time; 11:15–11:20 UTC: 3,982 live, 1,817 products unpublished). All other stores followed with `others-run.cjs` (4 stores × 4 offers; 11:20–11:38 UTC: 24,878 checked, 343 ended, 41 failed and left as they were). Both scripts use the service's rules and `unpublishProducts`.

Totals for the 69,685 channel rows that were live before: 15,649 ended (fashion 5,153, automotive 3,373, untagged 7,123), 1,359 mirror rows ended, 10,515 products stopped counting as published (fashion 3,841, automotive 2,765, untagged 3,909), and 3,127 Fashion pipeline rows moved from PUBLISHED to UNPUBLISHED. Karachi sheet: 82 of 5,829 published, which matches eBay. Still unchecked: 24,884 live rows with no Inventory offer (Trading listings, 24,079 of them automotive), which only the mirror pass covers. From now on the job runs daily at 05:30 UTC.

## PIM Operations workspace picker (2026-12-14 10:15 UTC, main `bf105c0`) — current

Release dir `/home/ubuntu/realtrackapp-pim-auto-bf105c0-20261214/` (`be.tgz`, `fe.tgz`, `stage.sh`, `switch-backend.sh`, `switch-frontend.sh`, `rollback.sh [backend|frontend|both]`). Backend `pim-auto-bf105c0-20261214` = live `skulist-c00fd477-20261214` + whole dist; frontend `pim-auto-bf105c0-20261214` = live `skulist-c00fd477-20261214` + whole dist. Built from `git archive bf105c0` with LF line endings and node_modules junctions. Before this release main matched production, apart from `bf105c0` itself. Only `auth/automotive-access-scope.service`, `catalog-import/pim/pim.controller` and `pim.service` differ from the live backend dist. The frontend differs in the PIM chunks, plus identifier renames in unrelated chunks from Rollup re-splitting (checked on two of them). No migration. The compose configs differ only in the image line, so the ANTHROPIC, FASHION_STUDIO_WEB_SEARCH, EBAY_VERIFICATION_TOKEN and order-poll (`ORDER_IMPORT_CRON=* * * * *`) overrides are kept.

`switch-backend.sh` ran at 10:15:12 UTC (healthy at 10:15:27); `switch-frontend.sh` ran at 10:15:40 UTC. No BullMQ job was active at the backend switch. Smoke checks: `/api/health` 200; `/api/pim-operations/workspaces` 401 without sign-in, and the route is mapped in the backend log; `/.well-known/oauth-authorization-server` 200 through the frontend; the served PIM chunk contains the new empty-workspace message. A signed-in PIM Operations page was not checked.

Rollback: `rollback.sh both` (tags `rollback-pim-auto-bf105c0-20261214`), back to `skulist-c00fd477-20261214`. Disk was 97% (3.0 GB free) after the switch, and Docker reported about 10 GB of reclaimable build cache. Check `docker system df` before the next image build.

## Catalogue SKU-list filter (2026-12-14 09:58 UTC, main `c00fd477`) — superseded by pim-auto-bf105c0 (backend and frontend)

Release dir `/home/ubuntu/realtrackapp-skulist-c00fd477-20261214/` (`be.tgz`, `fe.tgz`, `stage.sh`, `migrate.sh`, `switch-backend.sh`, `switch-frontend.sh`, `rollback.sh [backend|frontend|both]`). Backend `skulist-c00fd477-20261214` = live `fitment-gate-25cc023e-20261214` + whole dist; frontend `skulist-c00fd477-20261214` = live `pim12-da064fc4-20261214` + whole dist. main matched production before this release, with no backend change since `25cc023e` and no frontend change since `da064fc4`. Only `catalog/catalog-workspace.{controller,dto,service}.js` and the new migration differ from the live backend dist. The compose configs differ only in the image line, so the ANTHROPIC, EBAY_VERIFICATION_TOKEN and order-poll overrides are kept.

Migration `1793610000000-CatalogProductsLowerSkuIndex` was run by hand with the staged image (`migrate.sh run`) before the switch. It built `idx_catalog_products_org_vertical_lower_sku` concurrently: 3.9 MB, valid. `ANALYZE catalog_products` followed, so the planner uses the index. A 5,848-SKU list went from 8.4 s to 64 ms. `switch-backend.sh` ran at 09:58:52 UTC (healthy); the first attempt aborted on an active order-poll job and the second passed. `switch-frontend.sh` ran at 09:59:05 UTC. In production the SKU list button showed 17 of the 36 not-ready Karachi SKUs. The other 19 are 18 soft-deleted photo-less rows (status `deleted`, which the catalogue hides) and AVP-12969-XL, which is not in Omni.

Rollback: `rollback.sh` (tags `rollback-skulist-c00fd477-20261214`). The index can stay; the old code ignores it. Disk was at 97% (3.1 GB free) after the build.

## PIM Source picker on stock buckets (2026-12-14 06:53 UTC, main `da064fc4`) — superseded by fitment-gate (backend) and skulist (both)

Release dir `/home/ubuntu/realtrackapp-pim12-da064fc4-20261214/` (`be.tgz`, `fe.tgz`, `stage.sh`, `switch-backend.sh`, `switch-frontend.sh`, `rollback-*.sh`). Backend `pim12-da064fc4-20261214` = `pim10-108730bc-20261214` + whole dist; frontend `pim12-da064fc4-20261214` = `pim11-12c5b762-20261214` + whole dist. Only the PIM files, the new migration and the PIM page chunk differ. Compose configs differ in the image line only (checked by `stage.sh`).

Migration `1793500000000-AddPimStockSource` ran at boot (06:54 UTC, `typeorm_migrations`). The column already existed from the 2026-12-14 hand change, so the migration added nothing. `switch-backend.sh` at 06:53:59 UTC (healthy 06:54:20); `switch-frontend.sh` at 06:54:37 UTC. Smoke checks: `/api/pim/products` answers 401 without sign-in; `/api/health` answers 200 through the frontend; the stock-source counts match the staging run (Blackline Owned Used 83,907, New vendor 31,465, not assigned 7,165, AKAA Own Stock 737; total 123,274).

Rollback: `rollback-backend.sh` (back to `pim10-108730bc-20261214`) and `rollback-frontend.sh` (back to `pim11-12c5b762-20261214`). Tags `rollback-pim12-da064fc4-20261214`. The column stays; the old code does not read it.

Note: production disk was 98% used (2.8 GB free) before this release. Check `docker system df` before the next image build.

## PIM list-control fixes (2026-12-14 06:17 UTC, main `12c5b762`) — superseded by pim12 at 06:54 UTC

Frontend-only release `pim11-12c5b762-20261214` in `/home/ubuntu/realtrackapp-pim11-12c5b762-20261214/` = `pim10-108730bc-20261214` + whole dist (`fe.tgz`). The backend is unchanged (still `pim10-108730bc-20261214`). The fixes: the Columns menu closes on an outside click or Escape, and a failed clipboard copy shows "Copy failed". `stage-fe.sh` checked the image-only compose diff and that the new bundle carries the message; `switch-fe.sh` ran at 06:17:25 UTC. Checked in production: outside click, Escape, the copy-failure message (which clears after about 5 seconds), and Price sort. Rollback: `rollback-fe.sh` (tag `rollback-pim11-12c5b762-20261214`, back to `pim10-108730bc-20261214`).

## PIM filters and list controls (2026-12-14 06:01 UTC, main `108730bc`)

Release dir `/home/ubuntu/realtrackapp-pim10-108730bc-20261214/`. Backend `pim10-108730bc-20261214` = `pim9-0d1f3bc9-20261214` + whole dist (`be.tgz`; only `pim.controller.js`, `pim.dto.js`, `pim.service.js` differ from live). Frontend `pim10-108730bc-20261214` = `pim-operations-11defc1d-20261214` + whole dist (`fe.tgz`). No migration. `stage.sh` built both images and compared them with live. `switch-backend.sh` at 06:01:21 UTC (healthy 06:01:36), `switch-frontend.sh` at 06:01:59 UTC. Both compose chains come from the containers' own labels, with only the image line changed (checked with `docker compose config`). The frontend was checked against a rebuild of live commit `11defc1d`: the chunks reachable from `index.html` matched after hash normalisation, and the only difference is the `PimPage` chunk. Smoke checks: export and new sort routes answer 401 without sign-in; signed-in: exact SKU filter, export with byte-order mark, Listing view. Rollback: `rollback-backend.sh` and `rollback-frontend.sh` (tags `rollback-pim10-108730bc-20261214`, back to `pim9-0d1f3bc9-20261214` and `pim-operations-11defc1d-20261214`). Note: `/home/ubuntu` still holds an old `move_all.js` copy loop from another session (`move_results3.jsonl`, last written 2026-11-28); it is not running in the backend container.

## Auto Parts PIM Operations (2026-12-14, main `11defc1d`)

Production runs the `pim-operations-11defc1d-20261214` backend and frontend images. The release reused the running service configuration with image-only overrides and applied the additive PIM operations migration. See [the release record](../operations/PIM_OPERATIONS_RELEASE_2026-12-14.md).

## PIM MVL fitment (2026-12-13 18:55 UTC, main d2741a5d) — current

Release dir `/home/ubuntu/realtrackapp-pim6-d2741a5d-20261213/`. Backend `pim6-d2741a5d-20261213` = `pim5-8947ce32-20261213` + whole dist (`be.tgz`, built by `stage-backend.sh`). Frontend unchanged. `switch-backend-now.sh` at 18:55:37 UTC (healthy 18:55:52). One-off `run-pim.sh mvl-refresh --refresh` ran 18:56–19:10 UTC, exit 0. Its log is written through `grep`, so it stays empty until the job exits. Rollback: `rollback-backend.sh` returns to `pim5-8947ce32-20261213`.

## PIM category rule fix (2026-12-13 17:44 UTC, main 8947ce32) — superseded by pim6 at 18:55 UTC

Release dir `/home/ubuntu/realtrackapp-pim5-8947ce32-20261213/`. Backend `pim5-8947ce32-20261213` = `pim4-02cfa446-20261213` + whole dist; only `pim-rules.js` differs. Frontend unchanged (no switch). Steps: stage 17:40; one-off analysis (`run-pim.sh an5 --analyze`) 17:41–17:44 to confirm 0 foreign category suggestions; `switch-backend-now.sh` at 17:43:53 (after one retry the queue check passed). Rollback: `rollback-backend.sh` (back to `pim4-02cfa446-20261213`, tag `rollback-pim5-8947ce32-20261213`).

## PIM title part numbers (2026-12-13 17:27 UTC, main 02cfa446) — current

Release dir `/home/ubuntu/realtrackapp-pim4-02cfa446-20261213/`. Images `pim4-02cfa446-20261213` = the live `pim3-38569c9f-20261213` images + whole new dist; no migration. Analysis 17:16, apply 17:20 (6,383 titles), backend and frontend switch 17:26–17:27 (`switch-backend-now.sh` waited for an order-import job; `switch-frontend.sh`). Rollback: `rollback-backend.sh`, `rollback-frontend.sh` (back to `pim3-38569c9f-20261213`, tagged `rollback-pim4-02cfa446-20261213`). Previous titles are in `pim_enrichment_suggestions.current_value`.

## PIM source sync, fitment and photo repairs (2026-12-13 16:57 UTC, main 38569c9f) — current

Release dir `/home/ubuntu/realtrackapp-pim3-38569c9f-20261213/`. Images `pim3-38569c9f-20261213` = the live `pim-c6e76fe5-20261213` images + whole new dist; only PIM files and the PIM page chunk differ; compose config diff is the image line only.

| Step | When (UTC) | How |
|---|---|---|
| Migration `1793200000000` | 15:40 | `migrate.sh` (pim2 dir, same migration), straight to Postgres |
| Source sync + analysis | 16:06–16:19 | `run-pim.sh refresh --refresh` (one-off container, log `refresh.log`) |
| Applies + analysis | 16:20–16:36 | `run-pim.sh apply1 …`, `run-pim.sh apply2 …` (logs `apply1.log`, `apply2.log`) |
| Backend + frontend switch | 16:57 | `switch-backend-now.sh`, `switch-frontend.sh`, approved by the owner while the weekly listing sync ran |

An intermediate `/home/ubuntu/realtrackapp-pim2-d702a593-20261213/` (images `pim2-d702a593-20261213`) was staged and used only for the migration and a first sync; it lacks the specific-name fix and must not be switched to. Rollback: `rollback-backend.sh`, `rollback-frontend.sh` in the pim3 dir. Results: docs/operations/PIM_GAP_REPORT_2026-12-13.md.

## Product Information Management (2026-12-13, main c6e76fe5)

Release dir `/home/ubuntu/realtrackapp-pim-c6e76fe5-20261213/`. Previous images: backend and frontend `publish-stores-46b5d218-20261212` (also tagged `rollback-pim-c6e76fe5-20261213`).

| Step | When (UTC) | How |
|---|---|---|
| Stage both images | 13:42 | `stage.sh`: live image + whole new dist; compose config diff is the image line only; `EBAY_VERIFICATION_TOKEN`, `ANTHROPIC_API_KEY` and the order-poll override are kept |
| Frontend switch | 13:43 | `switch-frontend.sh` |
| Migration `1793100000000` | 13:47 | `migrate.sh`: `compose run` with the new image, `DB_HOST=$DB_MIGRATION_HOST` (not PgBouncer). New `pim_*` objects only |
| Import | 13:47–13:54 | `run-import.sh` (detached): one-off container, `.json.gz` mounted read-only, `--max-old-space-size=640`, straight to Postgres. Log `pim-import.log` |
| Backend switch | 14:01 | `switch-backend-now.sh`, at the owner's instruction, while the weekly `published-listings-sync` ran (only that queue active, publish queues empty). The interrupted account sync is retried by BullMQ when its lock expires. The idle-waiting `auto-switch-30h.sh` was stopped |
| Permission grant | 14:01 | `grant-after-switch-32h.sh`: `pim.view` and `pim.manage` to `super_admin` and `admin`, `pim.view` to `manager` |

Why the import connects straight to Postgres: it sets `statement_timeout` and `work_mem` for its session, and PgBouncer's transaction pooling would hand those settings to other clients. The backend's own analysis run uses `SET LOCAL` inside one transaction, which is safe through the pooler.

Rollback: `rollback-backend.sh`, `rollback-frontend.sh`. The `pim_*` tables (880 MB) may stay; older code does not read them. To remove them, revert the migration.

## MCP server for Claude and ChatGPT (2026-12-07 15:57 UTC, main 82e42dc3)

Backend:
- Image `realtrackapp-backend:mcp-82e42dc3-20261207` = `FROM ebay-account-deletion-c180ddd8-20261206` + the whole
  dist of main `82e42dc3`.
- Compiled diff against live: `app.module`, `main` and `permission-registry` changed, one `.d.ts` changed, and 42 new
  files (`src/mcp/*` and the migration).
- Migration `1793000000000-McpOAuth` ran on boot.

Frontend:
- Image `realtrackapp-frontend:mcp-82e42dc3-20261207` = `FROM fashion-hide-overview-afcb005d-20261206` + the new
  `docker/nginx.conf`, which forwards `/.well-known/oauth-*` to the backend. The dist is unchanged. `nginx -t` passed on
  `realtrackapp_default`.
- The host nginx sends `/api/*` straight to the backend and `/` to this container, so the `/.well-known` paths depend on
  the container config.

Rollout:
- `compose config` differed only in the image lines.
- The switch waited for one active cross-store sync job to finish.
- After the switch, `mcp.connect` was granted by hand to `super_admin` and `admin`. Both are customized roles, so registry
  sync would not add it.
- Smoke test, all over the public URL:
  - The discovery JSON returned.
  - `POST /api/mcp` returned 401 with `resource_metadata`.
  - The evil redirect was refused.
  - The official MCP SDK client completed discovery and registration and reached the sign-in page. Its test client row was
    deleted afterwards.

Folder: `/home/ubuntu/realtrackapp-mcp-82e42dc3-20261207/`, with `switch-*.sh`, `rollback-*.sh`, the args and
RELEASE.md. Rollback tags are `rollback-mcp-82e42dc3-20261207`. Guide: [MCP_SERVER.md](MCP_SERVER.md).

## Fashion insights store-by-store panels (2026-12-06 03:55 UTC, main 24aca70e)

Backend and frontend `fashion-insights-24aca70e-20261206` = `FROM fashion-insights-cecfcda0-20261206` + whole dist; only
`fashion-insights.service.js` differed, `compose config` only in the image lines. Switched at the user's explicit "Switch now"
while the Sunday mirror run was still active (it moved on to the next account; the two interrupted accounts retry when their
~2 h job locks expire). Folder `/home/ubuntu/realtrackapp-fashion-insights-24aca70e-20261206/`; rollback args there, tags
`rollback-fashion-insights-24aca70e-20261206`.

## Fashion insights profitability + unique SKUs (2026-12-06 03:43 UTC, main cecfcda0)

Backend and frontend `fashion-insights-cecfcda0-20261206` = `FROM fashion-insights-5a80f1d8-20261206` + whole dist; only
`fashion-insights/fashion-insights.service.js` differed from the previous backend, `compose config` only in the image lines
(override keeps the ANTHROPIC env lines; order poll still `* * * * *`). Switched at the user's explicit "Switch now" while the
Sunday 03:00 `published-listings-sync` run was active (2 of 14 accounts done); the account in progress
(`ddee56fa…`) was interrupted and is left to BullMQ's stalled-job retry. Read-only smoke first (`compose run` with the new
dist mounted, `/home/ubuntu/fi-smoke-20261206/fi-smoke.cjs`): ~1.5–1.9 s per insights call. Folder
`/home/ubuntu/realtrackapp-fashion-insights-cecfcda0-20261206/`; rollback args there, tags `rollback-fashion-insights-cecfcda0-20261206`.

Before it, 02:50 UTC: `fashion-insights-5a80f1d8-20261206` (layout fixes, finer listing-age bands), same recipe, folder
`/home/ubuntu/realtrackapp-fashion-insights-5a80f1d8-20261206/`.

## Fashion insights order-key fix (2026-12-06 00:26 UTC, main 8c5b763e)

Backend `fashion-insights-8c5b763e-20261206` = `FROM fashion-insights-23d93e8a-20261206` + whole dist of main `8c5b763e`; only
`fashion-insights/fashion-insights-sync.service.js` differed from live, `compose config` only in the image line. Frontend
unchanged (`fashion-insights-23d93e8a-20261206`). After the switch, the 200 Omni order lines keyed by SKU (the
double-counted ones) were deleted and `fashion_market_sellers.orders_synced_to` reset, so the next hourly sync recopied
every Omni order with the item-id key. Checked after the 01:20 UTC sync: 0 orders double-counted, 285 orders matched in
both sources, 11 export-only, 14 live-only; Artistic Haul applied 992 eBay revisions in that hour. Folder `/home/ubuntu/realtrackapp-fashion-insights-8c5b763e-20261206/`; rollback
`compose-args-backend.rollback.txt` there (image tag `rollback-fashion-insights-8c5b763e-20261206`).

## Fashion sales insights (2026-12-05 23:29 UTC, main 23d93e8a)

Backend and frontend `fashion-insights-23d93e8a-20261206` = `FROM order-history-f1e04e17-20261205` (backend) /
`FROM store-overview-4e470e18-20261205` (frontend) with the whole dist / html root replaced by the build of main
`23d93e8a` (LF worktree). An md5 diff of every compiled backend JS against the live container showed only the 15 changed
or new files (`app.module`, `ebay-trading-api.service`, `fashion-insights/*`, the migration). `compose config` old vs new
differed only in the image line (order-poll-1min and the ANTHROPIC env lines kept). Migration
`1792800000000-FashionMarketInsights` ran on boot (4 new tables). Before the switch: no pg_dump or long query, no other
node process in the backend, no active BullMQ jobs; the new image's modules loaded with `--network none`.
After boot the 3Dsellers export of 2026-12-06 was loaded as the baseline with a one-off `docker exec` script (direct
postgres, `application_name=fashion-insights-baseline`): 48,977 listings (23,308 active), 298 order lines, 0 rejected;
the CSV copies were deleted from the container, the server and this PC's scratch space. The hourly Fashion insights sync
(`FASHION_INSIGHTS_SYNC_CRON`, default `20 * * * *`) then keeps it current. Folder
`/home/ubuntu/realtrackapp-fashion-insights-23d93e8a-20261206/` (args, rollback args, overrides, `cmp/`). Rollback:
`compose-args-{backend,frontend}.rollback.txt` there (images tagged `rollback-fashion-insights-23d93e8a-20261206`); the new
tables can stay (nothing else reads them). Never `cat cfg*.yml` there: they hold expanded live secrets (chmod 600).

## Order history backfill (2026-12-05, main f1e04e17)

Backend only, two releases on the same evening: `order-history-b40dd895-20261205` (18:17 UTC) then
`order-history-f1e04e17-20261205` (18:23 UTC), each `FROM` the previous image with the whole dist replaced by the build of
main. The live dist matched the previous build except for the changed files (3, then 1). No migration. On the first boot
the history backfill imported all 37 missing eBay orders as history (Salvage Auto Parts 12, Parts Bazar 360 10, Motor
Supply Company 9, Artistic Haul 4, Primewardrobeusa 2), refreshed known orders' eBay status, queued no cross-store sale
sync, and logged no errors; 5 stores with expired eBay logins were skipped (prime motive, K. Brit Auto Depot - UK, Prime
Wardrobe De, K. Euro Japan Auto Parts, Business & Industrial eBay store) and are retried on each boot. The second boot
ran no backfill (markers set). Frontend unchanged (`store-overview-4e470e18-20261205`). Folders
`/home/ubuntu/realtrackapp-order-history-{b40dd895,f1e04e17}-20261205/`. Rollback: `compose-args-backend.rollback.txt`
there (images also tagged `rollback-order-history-*`).

## Store performance per vertical (2026-12-05, main 4e470e18)

Backend and frontend `store-overview-4e470e18-20261205` = `FROM ebay-quota-6a254788-20261205` (backend) /
`FROM studio-skipai-fb59a577-20261203` (frontend) with the whole dist / html root replaced by the build of main
`4e470e18` (LF worktree). Before the switch: a build of `fb59a577` matched all 203 live frontend asset names, and the new
backend build differed from live in exactly the 13 changed files. Migration `1792700000000-OrderChannelStatus` (three
nullable `orders` columns) was run by hand with the new image before the switch. Overrides differ only in the image lines
(Anthropic env and the one-minute order poll kept). Switched 2026-12-05 17:52 UTC after the usual gates; backend healthy,
site and `/fashion/store-overview` 200, the new API 401 without a token. The boot backfill refreshed eBay status on 961 of
998 recent orders in 30 s (37 eBay orders from the last 90 days are not in Omni and were left alone; 5 stores could not be
read). The listing snapshot was queued once by hand (`recompute-all-verticals`, 78 rows in 49 s) instead of waiting for
the :17 cron. Folder `/home/ubuntu/realtrackapp-store-overview-4e470e18-20261205/`. Rollback: recreate each service with
its `compose-args-*.rollback.txt` (images also tagged `rollback-store-overview-4e470e18-20261205`); the migration is
additive and can stay.

## Fewer eBay API calls (2026-12-05, main 6a254788)

Backend `ebay-quota-6a254788-20261205` = `FROM studio-skipai-fb59a577-20261203` with the whole dist replaced by the build
of main `6a254788` (LF worktree, `nest build`). A build of `fb59a577` matched all 745 live compiled files by md5 first;
the new build differs in exactly the 8 changed files (no migration). The override differs from the previous one only in
the image line (Anthropic env and the one-minute order poll kept). Switched 2026-12-05 16:58 UTC after gating on no
active BullMQ jobs, no pending publish targets, no open Fashion batches and no `pg_dump`; healthy at once, order import
ran every minute afterwards with no ERROR lines, site 200. Frontend unchanged. Folder
`/home/ubuntu/realtrackapp-ebay-quota-6a254788-20261205/`. Rollback: recreate the backend with
`compose-args-backend.rollback.txt` there (image also tagged `rollback-ebay-quota-6a254788-20261205`).

## Publish Studio skip the AI check (2026-12-03, main fb59a577)

Backend and frontend `studio-skipai-fb59a577-20261203` = `FROM studio-picks-bcce13a2-20261203` with the whole dist /
html root replaced by the build of main `fb59a577` (LF worktree). Backend compiled diff against live: seven files in
`fashion-batch-publish/` and migration `1792600000000-FashionStudioSkipAi`, which ran on boot. `compose config` differed
only in the image lines; the Anthropic env lines and the one-minute order poll are kept. Switched 2026-12-03 14:51 UTC
after gating on no open Fashion batches, no active BullMQ jobs and no pending publish targets; backend healthy in 15 s,
site 200. Not yet used on real listings. Folder `/home/ubuntu/realtrackapp-studio-skipai-fb59a577-20261203/`. Rollback:
recreate each service with its `compose-args-*.rollback.txt` (images also tagged
`rollback-studio-skipai-fb59a577-20261203`); the migration is additive and can stay.

## Publish Studio picked policies and location (2026-12-03, main bcce13a2)

Backend and frontend `studio-picks-bcce13a2-20261203` = `FROM studio-upsert-fe68f4d9-20261203` with the whole dist /
html root replaced by the build of main `bcce13a2` (LF worktree). Backend compiled diff against live: five files (four
in `fashion-batch-publish/`, plus `channels/ebay/ebay-trading-api.service.js`). No migration. `compose config` differed
only in the image lines; the Anthropic env lines and the one-minute order poll are kept. Switched 2026-12-03 11:52 UTC
after gating on no open Fashion batches, no active BullMQ jobs and no pending publish targets; backend healthy in 15 s,
site 200. Not yet used on real listings. Folder `/home/ubuntu/realtrackapp-studio-picks-bcce13a2-20261203/`. Rollback:
recreate each service with its `compose-args-*.rollback.txt` (images also tagged
`rollback-studio-picks-bcce13a2-20261203`).

## Publish Studio create or update (2026-12-03, main fe68f4d9)

Backend and frontend `studio-upsert-fe68f4d9-20261203`: backend `FROM number-aspects-43f7c314-20261201`, frontend
`FROM ai-fix-confirm-dbcca073-20261201`, each with the whole dist / html root replaced by the build of main `fe68f4d9`
(LF worktree). Backend compiled diff against live: seven changed files (six in `fashion-batch-publish/`, plus
`channels/ebay/ebay-trading-api.service.js`), two new (`fashion-live-update.{rules,service}.js`) and migration
`1792500000000-FashionStudioUpsert`, which ran on boot. `compose config` differed only in the image lines; the
Anthropic env lines and the one-minute order poll are kept. Switched 2026-12-03 11:10 UTC after gating on no open
Fashion batches, no active BullMQ jobs and no pending publish targets; backend healthy in 15 s, site 200. Not yet
used on real listings. Folder `/home/ubuntu/realtrackapp-studio-upsert-fe68f4d9-20261203/`. Rollback: recreate each
service with its `compose-args-*.rollback.txt` (images also tagged `rollback-studio-upsert-fe68f4d9-20261203`); the
migration is additive and can stay.

## eBay NUMBER aspects (2026-12-01, main 43f7c314)

Backend `number-aspects-43f7c314-20261201` = `FROM ai-fix-877056a3-20261201` with the whole `/app/dist`
replaced by the build of main `43f7c314` (PR #44 merge). Compiled diff against live: one file
(`verticals/verticals.service.js`). No migration. `compose config` differed only in the image line; the
override keeps the Anthropic env lines. Switched 2026-12-01 ~17:25 UTC after the usual gates; backend healthy,
site 200. Retried AVP-5663 and AVP-5128-L (Fabric Weight "Medium"/"Heavy"): both published on The Fashion Story
(206739622964, 206739623246). Frontend is `ai-fix-confirm-dbcca073-20261201` (main `dbcca073`, PR #43: Fix with AI
confirmation names each run's real mode; folder `/home/ubuntu/realtrackapp-ai-fix-confirm-dbcca073-20261201/`,
rollback `ai-fix-877056a3-20261201`). Backend folder `/home/ubuntu/realtrackapp-number-aspects-43f7c314-20261201/`.
Rollback: recreate with `compose-args-backend.rollback.txt` (image `ai-fix-877056a3-20261201`, also tagged
`rollback-number-aspects-43f7c314-20261201`).

## Publish Studio AI fixer (2026-12-01, main 877056a3)

Backend and frontend `ai-fix-877056a3-20261201` = `FROM track-fix-115bdbc2-20261130` with the whole dist /
html root replaced by the build of main `877056a3` (PR #41 merge, LF worktree). Backend compiled diff against
live: 7 changed files in `fashion-batch-publish/` plus 3 new (`fashion-ai-fix.rules.js`,
`fashion-ai-fix.service.js`, `fashion-studio-fix.util.js`) and migration `1792400000000-FashionStudioAiFix`,
which ran on boot (`fashion_publish_batches.ai_fix`, `ai_fix_round`; `fashion_publish_batch_items.ai_fixed`).
`compose config` differed only in the image lines; the backend override keeps the Anthropic env lines and the
order-poll-1min override stays in the `-f` list. Smoke `require()` of the new modules with `--network none`
passed. Switched 2026-12-01 ~15:00 UTC after gating on no open Fashion batches, no active BullMQ jobs and no
pending publish targets; backend healthy, site 200, Studio pages carry "Let the AI fix the issues" / "Fix N
with AI". Folder `/home/ubuntu/realtrackapp-ai-fix-877056a3-20261201/`. Rollback: recreate each service with
its `compose-args-*.rollback.txt` (images `track-fix-115bdbc2-20261130`, also tagged
`rollback-ai-fix-877056a3-20261201`); the migration is additive and can stay.

## Batch tracking inline fixes (2026-11-30, main 8874abaf)

Backend and frontend `track-fix-115bdbc2-20261130` = `FROM batch-tracking-ecdb8f1c-20261130` with the whole dist /
html root replaced by the build of `115bdbc2`, whose tree equals main `8874abaf` (PR #39 merge). Backend compiled
diff: one file (`fashion-publish-studio.service.js`). No migration. `compose config` differed only in the image
lines; the backend override keeps the Anthropic env lines. Switched 2026-11-30 after gating on no open Fashion
batches, no active BullMQ jobs and no pending publish targets; backend healthy, site 200; the tracking page shows
"Fix N issue(s)" on the 7 unfinished listings of batch `0ed4e9d6`. Folder
`/home/ubuntu/realtrackapp-track-fix-115bdbc2-20261130/`. Rollback: recreate each service with its
`compose-args-*.rollback.txt` (images `batch-tracking-ecdb8f1c-20261130`, also tagged
`rollback-track-fix-115bdbc2-20261130`).

## Publish Studio batch tracking (2026-11-30, main d97dd5ce)

Backend and frontend `batch-tracking-ecdb8f1c-20261130`: backend `FROM rule-accept-cf98cabf-20261130`, frontend
`FROM studio-unit-dd1669cc-20261130`, each with the whole dist / html root replaced by the build of `ecdb8f1c`,
whose tree equals main `d97dd5ce` (PR #37 merge). Backend compiled diff: three files
(`fashion-publish-studio.controller.js`, `fashion-publish-studio.service.js`, `fashion-studio.rules.js`). No
migration. `compose config` differed only in the image lines; the backend override keeps the Anthropic env lines.
Switched 2026-11-30 after gating on no open Fashion batches, no active BullMQ jobs and no pending publish targets;
backend healthy, site 200; `/fashion/publish-studio/runs/0ed4e9d6-…/track` shows 91 of 100 published on Artistic
Haul US across 18 runs. Folder `/home/ubuntu/realtrackapp-batch-tracking-ecdb8f1c-20261130/`. Rollback: recreate
each service with its `compose-args-*.rollback.txt` (images `rule-accept-cf98cabf-20261130` and
`studio-unit-dd1669cc-20261130`, also tagged `rollback-batch-tracking-ecdb8f1c-20261130`).

## Studio "Mark as checked" for rule-check issues (2026-11-30, main b9dd9bd0)

Backend `rule-accept-cf98cabf-20261130` = `FROM import-commas-6f37b960-20261130` with the whole `/app/dist`
replaced by the build of `cf98cabf`, whose tree equals main `b9dd9bd0` (PR #35 merge). The compiled diff
against live showed one file: `fashion-batch-publish/fashion-batch-publish.service.js`. Frontend unchanged
(`studio-unit-dd1669cc-20261130`). No migration. `compose config` differed only in the image line; the
override keeps the Anthropic env lines. Switched 2026-11-30 after gating on no open Fashion batches, no active
BullMQ jobs and no pending publish targets; backend healthy, site 200. Folder
`/home/ubuntu/realtrackapp-rule-accept-cf98cabf-20261130/`. Rollback: recreate the backend with
`compose-args-backend.rollback.txt` (image `import-commas-6f37b960-20261130`, also tagged
`rollback-rule-accept-cf98cabf-20261130`).

## Imported item specifics keep their commas (2026-11-30, main 6cbd585a)

Backend `import-commas-6f37b960-20261130` = `FROM studio-sellerdata-2400d915-20261130` with the whole `/app/dist`
replaced by the build of `6f37b960`, whose tree equals main `6cbd585a` (PR #33 merge). The compiled diff
against live showed four files: `fashion-enrichment.service.js`, `verticals/fashion-catalog-export.js`,
`verticals/fashion.config.js` and the new `verticals/fashion-item-specifics.util.js`. Frontend unchanged
(`studio-unit-dd1669cc-20261130`). No migration. `compose config` differed only in the image line; the
override keeps the Anthropic env lines. Switched 2026-11-30 after the gates; backend healthy, site 200.
Folder `/home/ubuntu/realtrackapp-import-commas-6f37b960-20261130/`. Rollback: recreate the backend with
`compose-args-backend.rollback.txt` (image `studio-sellerdata-2400d915-20261130`, also tagged
`rollback-import-commas-6f37b960-20261130`).

## Studio AI check judges the current listing (2026-11-30, main 9d1aa3f0)

Backend `studio-sellerdata-2400d915-20261130` = `FROM studio-notes-4986bda3-20261130` with the whole `/app/dist`
replaced by the build of `2400d915`, whose tree equals main `9d1aa3f0` (PR #31 merge). The compiled diff
against live showed exactly one file: `fashion-batch-publish/fashion-enrichment.service.js`. Frontend
unchanged (`studio-unit-dd1669cc-20261130`). No migration. `compose config` differed only in the image line;
the override keeps the Anthropic env lines. Switched 2026-11-30 after the gates; backend healthy, site 200.
Folder `/home/ubuntu/realtrackapp-studio-sellerdata-2400d915-20261130/`. Rollback: recreate the backend with
`compose-args-backend.rollback.txt` (image `studio-notes-4986bda3-20261130`, also tagged
`rollback-studio-sellerdata-2400d915-20261130`).

## Studio notes clear after a fix (2026-11-30, main 928db713)

Backend `studio-notes-4986bda3-20261130` = `FROM publish-source-09f5bb35-20261130` with the whole `/app/dist`
replaced by the build of `4986bda3`, whose tree equals main `928db713` (PR #29 merge). The compiled diff
against live showed exactly two files: `fashion-batch-publish.service.js`, `fashion-studio.rules.js`. Frontend
unchanged (`studio-unit-dd1669cc-20261130`). No migration. `compose config` differed only in the image line;
the override keeps the Anthropic env lines. Switched 2026-11-30 after the gates; backend healthy, site 200.
Folder `/home/ubuntu/realtrackapp-studio-notes-4986bda3-20261130/`. Rollback: recreate the backend with
`compose-args-backend.rollback.txt` (image `publish-source-09f5bb35-20261130`, also tagged
`rollback-studio-notes-4986bda3-20261130`).

## Fashion publish source and single-value aspects (2026-11-30, main dbc2064d)

Backend `publish-source-09f5bb35-20261130` = `FROM studio-unit-dd1669cc-20261130` with the whole `/app/dist`
replaced by the build of `09f5bb35`, whose tree equals main `dbc2064d` (PR #27 merge). The compiled diff
against live showed exactly three files: `catalog-publish-resolver.service.js`,
`listing-builder.service.js`, `verticals/verticals.service.js`. Frontend unchanged
(`studio-unit-dd1669cc-20261130`). No migration. `compose config` differed only in the image line; the
override keeps `ANTHROPIC_API_KEY` / `FASHION_STUDIO_WEB_SEARCH`. Switched 2026-11-30 after the gates; backend
healthy, site 200. Folder `/home/ubuntu/realtrackapp-publish-source-09f5bb35-20261130/`. Rollback: recreate
the backend with `compose-args-backend.rollback.txt` (image `studio-unit-dd1669cc-20261130`, also tagged
`rollback-publish-source-09f5bb35-20261130`).

## Publish Studio measurement-unit control (2026-11-30, main 0f94b7a6)

Backend and frontend `studio-unit-dd1669cc-20261130` = `FROM studio-fixes-9d3d30c6-20261130` with the whole
`/app/dist` (backend) or html root (frontend) replaced by the build of `dd1669cc`, whose tree equals main
`0f94b7a6` (PR #25 merge). The compiled backend diff against live showed exactly two files:
`fashion-publish-studio.service.js`, `fashion-studio.rules.js`. No migration. `compose config` old vs new
differed only in the image line; the backend override keeps `ANTHROPIC_API_KEY` /
`FASHION_STUDIO_WEB_SEARCH`. Switched 2026-11-30 after the gates (no active BullMQ jobs, no open Fashion
batches, no pg_dump); backend healthy, frontend 200. Folder
`/home/ubuntu/realtrackapp-studio-unit-dd1669cc-20261130/` (args, rollback args, `gates.sh`, `cmp/`).
Rollback: recreate each service with its `compose-args-*.rollback.txt` (images
`studio-fixes-9d3d30c6-20261130`, also tagged `rollback-studio-unit-dd1669cc-20261130`).

## Publish Studio fix flow (2026-11-30, main 207dcfd7)

Backend and frontend `studio-fixes-9d3d30c6-20261130` = `FROM main-8fcbe753-20261130` with the whole
`/app/dist` (backend) or html root (frontend, `index-DBHQ9cDd.js
index-DCiOuX_9.js`) replaced by the build of `9d3d30c6`, whose tree
equals main `207dcfd7` (PR #23 merge). The compiled backend diff against live showed exactly four
files: `fashion-publish-studio.dto.js`, `fashion-publish-studio.service.js`, `fashion-studio.rules.js`,
`verticals/vertical.config.js`. No migration. `compose config` old vs new differed only in the image
line; the backend override keeps `ANTHROPIC_API_KEY` / `FASHION_STUDIO_WEB_SEARCH`. Switched
2026-11-30 ~06:38 UTC after the gates (no active BullMQ jobs, no open Fashion batches, no pg_dump);
backend healthy, frontend 200, run `0ed4e9d6` report returns the new `done` / `fixes` fields.
Folder `/home/ubuntu/realtrackapp-studio-fixes-9d3d30c6-20261130/` (args, rollback args, `gates.sh`,
`cmp/`). Rollback: recreate each service with its `compose-args-*.rollback.txt` (images
`main-8fcbe753-20261130`, also tagged `rollback-studio-fixes-9d3d30c6-20261130`).

## Publish Studio compact picker and shared item locations (2026-11-30, main 8fcbe753)

Backend and frontend `main-8fcbe753-20261130` = `FROM main-4a73c39a-20261130` with the whole `/app/dist`
(backend) or html root (frontend, `index-CPi1Hf-f.js`) replaced by main's build. Main `8fcbe753`
carries PR #20 (one dropdown of active stores, compact rows, Location select) and PR #21 (location =
where the items are: all Fashion stores' enabled eBay locations, copied to the publishing store on
eBay at the start of a live run). The compiled diff against live showed only the five Studio files
(`fashion-batch-publish.service`, `fashion-publish-studio.{controller,dto,service}`,
`fashion-studio.rules`); there were no migrations and no dependency changes. The `compose config`
diff showed only the image lines; the backend keeps the `ANTHROPIC_API_KEY` env lines. All gates
passed (`gates.sh` in the release folder). Switched 2026-11-30: backend healthy in about 15 s, key
present, `/`, `/fashion/publish-studio` and `/api/health` return 200, no errors in the log. The
deployed `studioLocations` was run read-only against real eBay data in a one-off container and
returned 9 locations from Artistic Haul, Primewardrobeusa and The Fashion Story, with
`KARACHI_PK` (Karachi Pakistan) on Artistic Haul only and no read errors. Not yet exercised: a live
run that copies a location to another store. Folder `/home/ubuntu/realtrackapp-main-8fcbe753-20261130/`;
rollback with `compose-args-{backend,frontend}.rollback.txt` (images `main-4a73c39a-20261130`, also
tagged `rollback-main-8fcbe753-20261130`).

## Publish Studio multi-store targets and policies (2026-11-30, main 4a73c39a)

Backend `realtrackapp-backend:main-4a73c39a-20261130` = `FROM realtrackapp-backend:main-cbadd5c0-20261129`
with `/app/dist` replaced by main's build (LF checkout, `nest build`). Frontend
`realtrackapp-frontend:main-4a73c39a-20261130` = `FROM realtrackapp-frontend:main-2bc17792-20261129`
with the html root replaced (`index-C8iPdpTq.js`). A compiled diff against live showed exactly the five
changed Studio files (`fashion-publish.entities`, `fashion-batch-publish.service`,
`fashion-publish-studio.{dto,service}`, `fashion-studio.rules`) plus migration `1792300000000`. There
are no dependency changes. The `compose config` diff showed only the image line for each service;
the backend keeps the `ANTHROPIC_API_KEY` env lines (the override is the previous one with the tag
changed). Gates: 0 active jobs, 0 pending/processing targets, 0 open batches, no extra processes, no
`pg_dump`; `migration:show` with the new image listed only `FashionStudioMultiStore1792300000000`
as pending. Switched 2026-11-30 ~04:21 UTC: healthy in about 15 s, the migration ran on boot (the
four columns exist), the key is present, `/`, `/fashion/publish-studio` and `/api/health` return 200,
and the compiled `studioTargets` / `studioPolicies` behave as in the tests. Not yet exercised: a real
multi-store run. Folder `/home/ubuntu/realtrackapp-main-4a73c39a-20261130/`. Rollback:
`compose-args-{backend,frontend}.rollback.txt` (images `main-cbadd5c0-20261129` / `main-2bc17792-20261129`,
also tagged `rollback-main-4a73c39a-20261130`). The migration is additive, so a rollback needs no
down migration.

## Publish Studio report grouping fix (2026-11-29, main cbadd5c0)

Backend `realtrackapp-backend:main-cbadd5c0-20261129` = `FROM realtrackapp-backend:main-2bc17792-20261129`
with `/app/dist` replaced by main's build. A compiled diff against live showed one changed file,
`fashion-batch-publish/fashion-studio.rules.js` (PR #17). There were no dependency changes, and the
frontend was not touched. The `compose config` diff showed only the image line; the
`ANTHROPIC_API_KEY` mapping is kept, because the new override carries the same env lines.
Gates: 0 active jobs, 0 processing targets, 0 open batches, no extra processes, no `pg_dump`.
Healthy in 20 s, the key is present, and `/api/health` returns 200. Verified on the canary run's real
data with the live code: every report group lists each row once (`LOW_CONFIDENCE`: 7 rows, 7 unique).
Folder `/home/ubuntu/realtrackapp-main-cbadd5c0-20261129/`. Rollback: `compose-args-backend.rollback.txt`
(image `main-2bc17792-20261129`).

## Fashion Publish Studio release (2026-11-29, main 2bc17792)

Backend `realtrackapp-backend:main-2bc17792-20261129` = `FROM realtrackapp-backend:main-286f89a9-20261128`
with `/app/dist` replaced by main's whole build. It also copies the 8 new runtime packages brought by
`@anthropic-ai/sdk@1.6.0` (`@anthropic-ai/sdk`, `@babel/runtime`, `@opentelemetry/api`,
`@stablelib/base64`, `fast-sha256`, `json-schema-to-ts`, `standardwebhooks`, `ts-algebra`; all pure JS,
none present before) into `/app/node_modules`, and main's `package.json` / `package-lock.json` into
`/app`. Frontend `realtrackapp-frontend:main-2bc17792-20261129` = `FROM realtrackapp-frontend:main-286f89a9-20261128`
with the nginx html replaced (entry `index-Db1uyXuf.js`, 330,650 bytes, byte-identical to the local build).

Checks before the switch:
- A compiled-JS diff of live vs new (line endings normalised) showed exactly the 13 Studio files.
- An offline smoke test in the image (`--network none`) loaded the SDK and every new module and found
  the new permission.
- The `compose config` diff showed only the image line plus `ANTHROPIC_API_KEY` (from the project
  `.env`) and `FASHION_STUDIO_WEB_SEARCH=on`.
- Gates: 0 active BullMQ jobs, 0 `processing` publish targets, 0 queued or running Fashion batches,
  no runner containers or extra node processes, no `pg_dump`.

After the switch:
- The backend was healthy in 20 s.
- Migration `1792200000000-FashionPublishStudio` ran on boot, and `fashion_admin` got
  `fashion.publish.ai_auto`.
- The key is present in the container, and the `/api/fashion/publish-studio` routes are mapped.
- `/`, `/fashion/publish-studio` and `/api/health` return 200.

Release folder `/home/ubuntu/realtrackapp-main-2bc17792-20261129/` holds the Dockerfiles,
`compose-args-{backend,frontend}.txt` and `.rollback.txt`, and the overrides
`compose-{backend,frontend}-main.yml`. The backend override sets the image plus `ANTHROPIC_API_KEY` /
`FASHION_STUDIO_WEB_SEARCH`, because the base compose on the server predates the mapping. Any later
backend recreate must keep that override, or the Studio loses its key.

Rollback: recreate with `compose-args-*.rollback.txt`, which uses the previous images
`main-286f89a9-20261128`. The migration is additive and can stay.

**Canary (2026-11-29, check-only, Primewardrobeusa EBAY_US, run `6dc287f3-dd5d-4a21-b48f-6dd15f5c20b6`).**
How it was started: there is no production test login, so a one-off script inside the backend
container inserted the run rows exactly as `createBatch` writes them (`mode = 'studio'`,
`dry_run = true`) and queued the jobs for the live worker. The script was removed afterwards.

The run covered 10 SKUs (7 approved, 3 draft, 3+ photos, not live on any store) and finished in
about 150 s:
- **AI checks:** 10 of 10 succeeded. Structured output was accepted together with web search, so no
  fallback was needed. Usage: 529k input tokens, 53k output, 10 web searches, about $0.18 in total
  (about $0.018 per row).
- **Results:** 1 READY: `FA7-712-SU`, which would publish on a live run. 9 NEEDS_REVIEW, flagging real
  problems:
  - Boys/Men department mismatches from seller data (`AV23-6607`, `AV21-5614`, `AV24-7234`, `AVP-MTH-5201`);
  - `SIZE_NOT_ALLOWED` (`AV24-7234` "1-6", Mizuno "O");
  - a stock or model lead photo (`AV21-5614`);
  - medium authenticity risk on a Derrick Rose Bulls jersey (`FA9-1079-SA`) and on a Lauren Ralph Lauren shirt;
  - a label size that contradicts the title (`FA28-6943`: AI reads M, title says L).
- **Writes:** 0 catalogue rows changed, 0 reviews changed, 0 eBay listing jobs.

Found: a row with two `LOW_CONFIDENCE` issues was counted twice in its report group. Fixed on branch
`fix/studio-group-dedupe`, released the same day as main `cbadd5c0` (see above).

## Production rebuilt from `main` (2026-11-22, main f33bbcdf) — current

Production backend `realtrackapp-backend:main-reconcile-20261122-f33bbcdf` and frontend
`realtrackapp-frontend:main-reconcile-20261122-f33bbcdf` carry the whole compiled application from
`main`, not single-file overlays. Each image keeps only the base layers (backend `node_modules`,
whose runtime dependencies are identical to `main`'s, and the nginx base) of the previous live
image. Before the release, every production-only behaviour found by a compiled-file comparison was
ported into `main` (USD→GBP conversion for GBP listings, and B&I intake AI usage fields). Production
and `main` now match for everything shipped; future releases should be built from a `main` commit
the same way.

The release also makes Fashion catalog facets and summary one statement each, and adds the
indexes `idx_catalog_products_org_vertical_created` and `idx_epl_catalog_product_id`. Compose
args, rollback args and Dockerfiles are in
`/home/ubuntu/realtrackapp-main-reconcile-20261122-fd0d767b/`. Rollback tags:
`rollback-main-reconcile-20261122` (backend and frontend). See the
[release record](../operations/MAIN_RECONCILE_RELEASE_2026-11-22.md).

## Auto Parts publish dialog lists stores from every workspace (2026-11-19, main b5dc7649)

Deployed to production on 2026-11-19 as frontend overlay `realtrackapp-frontend:publish-all-stores-20261119-b5dc7649` (bundle `index-DFsxB-xW.js`, CSS unchanged) = `FROM ebay-store-reuse-20261118-8611a1ac` + a new `dist/`. Built from the live frontend recipe (which reproduced the live `index-Dl7uTV6z.js` byte for byte) plus `PublishModal.tsx` and `PublishProgressPanel.tsx` from main `b5dc7649` and only the one added `storeOrganizationIds` line in `CatalogManager.tsx` (live `CatalogManager.tsx` is older than main's). Only the frontend container was recreated; the backend stayed on `order-import-20261119-71fe0d42`. Checked live: the site serves the new bundle, the bundle contains the new strings, `/api/health` returns 200. A signed-in browser check of the dialog was not done. Rollback tag `realtrackapp-frontend:rollback-publish-all-stores-20261119`; release files and `compose-args-frontend.txt` in `/home/ubuntu/realtrackapp-publish-all-stores-20261119-b5dc7649/`.

The live frontend source is now: `c7803e6d` + `FashionStoresPage.tsx`@`daa563fa` + `catalog/shared/CatalogResultsTable.tsx`@`61ead14e` + `EbayStoresSettingsPage.tsx`, `EbayStoreDetailPage.tsx`, `src/lib/ebayIntegrationsApi.ts` (each `git merge-file` of its `c7803e6d` copy, base `9142eaaa`, other `8611a1ac`) + `PublishModal.tsx` and `PublishProgressPanel.tsx`@`b5dc7649` + `CatalogManager.tsx`@`c7803e6d` with the `storeOrganizationIds: params.storeOrganizationIds,` line.

## B&I eBay OAuth callback destination — 2026-11-04

Production backend image `realtrackapp-backend:ebay-oauth-return-20261104-r1`
now follows the vertical-specific destination returned by the eBay OAuth
service. Successful B&I connections return to `/business-industrial/stores`,
which the B&I admin role can access. The release is a one-file overlay on the
active backend image; frontend, PostgreSQL, Redis, PgBouncer, and database
schema were unchanged. The previous image is retained as
`realtrackapp-backend:rollback-ebay-oauth-return-20261104-r1`. See the
[release record](../operations/EBAY_OAUTH_RETURN_2026-11-04.md).

## MotoArk lifecycle and quantity integration — 2026-11-03

The candidate image `realtrackapp-backend:motoark-lifecycle-20261102-candidate`
is a scoped overlay on `ebay-revise-00aad7cd`. It restores missing Primemotive
routes and adds lifecycle/quantity processing while preserving production
PartsSearch. The backend-only rollout completed after full pre-migration
archive verification. Both migrations are applied; local and public health
return 200; unauthenticated MotoArk and legacy sale routes return 401. The
separate lifecycle key is configured, legacy receipt key preserved, and
marketplace stock pushing remains off. The verified release record has the
[backup checksum, image IDs, production API checks, and rollback steps](../operations/MOTOARK_RELEASE_2026-11-02.md).

> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

# Deployment Architecture

## Fashion catalog filter dropdowns (2026-11-04, main 057cfb0f)

Production frontend runs `realtrackapp-frontend:fashion-catalog-filters-20261104-057cfb0f`, built from main commit `057cfb0f` on the live `7fb85299` source lineage. The Fashion catalog presents brand, category, condition, status, stock, and Fashion-specific facets as horizontal dropdowns above results; remaining criteria stay in Advanced Filters. Business & Industrial keeps its desktop filter column.

- **Base and rollback:** the release layers the existing `realtrackapp-frontend:publish-workspace-20261104-7fb85299` image. Rollback image: `realtrackapp-frontend:rollback-fashion-catalog-filters-20261104-r1`.
- **Release folder:** `/home/ubuntu/fashion-catalog-filters-20261104/`.
- **Verification:** public homepage and `/api/health` returned HTTP 200; the public JavaScript bundle `index-DBsuBUAI.js` contains the Fashion filter and workspace-scoped publishing code. Only the frontend was recreated; backend, PostgreSQL, Redis, and PgBouncer container IDs were unchanged. No schema or catalog data changed.
- **Browser check:** an authenticated visual walkthrough was not completed because Windows browser state capture timed out.

## eBay catalog bulk publish workspace scope (2026-11-04, main 7fb85299)

Production frontend only: `realtrackapp-frontend:publish-workspace-20261104-7fb85299` (bundle `index-DqQ7q5aK.js`) layers the main commit `7fb85299` frontend build over the previously live `parts-search-desc-20261027-2bfc2a5d` image. The publish dialog scopes active eBay stores to the selected workspace and passes its `organizationId` through durable bulk-job creation and target polling.

- **Rollback:** `realtrackapp-frontend:rollback-publish-workspace-20261104-7fb85299`, preserving the prior live frontend image. Release folder: `/home/ubuntu/realtrackapp-publish-workspace-20261104-7fb85299/`.
- **Verification:** frontend root and the new bundle returned successfully over HTTP; `/api/health` returned successfully; backend, PostgreSQL, Redis, and PgBouncer container IDs were unchanged. No schema or listing data changes were made.
- **Verification limit:** authenticated browser interaction was not confirmed because Windows computer-use state capture timed out twice. The screenshot's 53-listing batch was already complete at 53/53 on 2026-11-03 and was not submitted again.

## Inventory photo-review status (2026-11-04, main)

Production backend image `realtrackapp-backend:inventory-photo-review-20261104`
contains the main-branch status fix and layers the existing Motoark/Primemotive
production overlay over it. Only the backend was recreated; the frontend,
PostgreSQL, Redis, and PgBouncer stayed running. No schema migration or listing
data update was needed.

- Photo identity failures with at least two saved images report `needs_review`;
  fewer than two images remain a missing-data failure.
- **Verification:** backend health and `/api/health` return HTTP 200. The
  inventory frontend already supports the `Needs review` badge.
- **Rollback:** restore
  `realtrackapp-backend:motoark-lifecycle-20261102-candidate` using the active
  production Compose file list.

## eBay revision stale-readback fix (2026-10-30, main 00aad7cd)

Production backend image `realtrackapp-backend:ebay-revise-00aad7cd` was built
from the clean main release source at `/home/ubuntu/realtrackapp-release-ebay-revise-00aad7cd/`
and deployed by recreating only the backend with the active production Compose
file list. PostgreSQL, Redis, PgBouncer, and the frontend stayed running. No
database migration or listing retry was needed.

- Existing Trading API listing revisions now treat a successful
  `ReviseFixedPriceItem` response as confirmation; an immediate `GetItem`
  readback can lag and must not turn an accepted revision into a failed target.
- **Verification:** the backend container is healthy; `/api/health` returned
  HTTP 200 with database and heap up; the compiled stale-readback helper is
  absent. The eBay publish queue had no active, waiting, or delayed jobs at
  cutover.
- **Rollback:** image `realtrackapp-backend:parts-search-images-20261027-2f2d4755`
  with `/home/ubuntu/realtrackapp-release-ebay-revise-00aad7cd/rollback.yml`.
  The release folder also retains the clean backend source and Compose override.

## Parts Search listing descriptions as sanitized HTML (2026-10-27, main 2bfc2a5d)

Frontend only: production frontend is `realtrackapp-frontend:parts-search-desc-20261027-2bfc2a5d` (bundle `index-Bj8-ZK2t.js`), layered on `parts-search-modal-20261027-3f6e9f4c` (replaces `dist/` only). Rollback: `realtrackapp-frontend:rollback-parts-search-desc-20261027-2bfc2a5d`. Release folder: `/home/ubuntu/realtrackapp-parts-search-desc-20261027-2bfc2a5d/`. Checks: the bundle carries the sandboxed description frame, `/parts-search` and `/parts-search/results` return 200, and the backend and data containers are unchanged.

## Parts Search list-first + part detail modal (2026-10-27, main 3f6e9f4c)

Frontend only: production frontend is `realtrackapp-frontend:parts-search-modal-20261027-3f6e9f4c` (bundle `index-Cs3kmmgc.js`), layered on `parts-search-images-20261027-2f2d4755` (replaces `dist/` only). The backend is unchanged (`parts-search-images-20261027-2f2d4755`): the new part-detail fields come from PartsBazar360 and are passed through.

- **Rollback:** `realtrackapp-frontend:rollback-parts-search-modal-20261027-3f6e9f4c`. Release folder: `/home/ubuntu/realtrackapp-parts-search-modal-20261027-3f6e9f4c/`.
- **Depends on PartsBazar360** `main` 894393a + 0aaaa5b, which is live as `partsbazar360-api:latest` `728b5f918f12` (see PartsBazar360 `docs/apps/api.md`).
- **Checks:**
  - From the backend container with its key, options for `5N1419502B` show it superseded by `5N1419502M`, and the part detail carries `crossReferences` (MPN + 5 superseded) and 7 fitment rows.
  - `/parts-search` and `/parts-search/results` return 200; the options API returns 401 without auth.
  - Backend, PostgreSQL, Redis and PgBouncer containers are unchanged.
  - A signed-in staff session on production was not exercised; the flow was verified locally against production-captured data.

## Parts Search image downloads (2026-10-27, main 2f2d4755)

Production runs backend and frontend `parts-search-images-20261027-2f2d4755` (frontend bundle `index-v28gJd7N.js`). They are layered on `parts-search-options-20261027-22dc97da`, replacing only `dist/src/parts-search/**` and the frontend `dist/`; there is no migration and no environment change.

- **Rollback:** tags `rollback-parts-search-images-20261027-2f2d4755`. Release folder: `/home/ubuntu/realtrackapp-parts-search-images-20261027-2f2d4755/`.
- **Checks:**
  - The image routes are mapped and return 401 without auth.
  - A catalogue original reads from the private bucket as a 2448×2448 JPEG (1.6 MB) through the same S3 client.
  - The backend container fetches eBay 1600 px renditions.
  - PostgreSQL, Redis and PgBouncer are unchanged.

## Parts Search "every sellable option" (2026-10-27, main 22dc97da)

**Production images:**
- Backend `realtrackapp-backend:parts-search-options-20261027-22dc97da`, layered on `parts-search-20261027-4fc25e79`. It adds `dist/src/parts-search/**` and migration `1791600000000-CreatePartsSearchEvents`, which ran at the entrypoint; it was the only pending migration of 71.
- Frontend `realtrackapp-frontend:parts-search-options-20261027-22dc97da` (bundle `index-U27TdzyR.js`), layered on `parts-search-20261027-49d1dfe7`.

**Rollback:** tags `rollback-parts-search-options-20261027-22dc97da` (backend and frontend). Release folder: `/home/ubuntu/realtrackapp-parts-search-options-20261027-22dc97da/` (backend files at the top level, `frontend/` for the frontend).

**Key and configuration:**
- `PARTSBAZAR360_SEARCH_API_KEY` was added to `/home/ubuntu/realtrackapp/.env`, copied server-to-server from PartsBazar360's `REALTRACK_SEARCH_API_KEY`, never printed. Backup: `/home/ubuntu/realtrackapp.env.pre-parts-search-options-20261027`.
- The backend's `compose-override.yml` passes the key through, so later rollouts that reuse the container's Compose file list keep it.

**Checks:**
- Backend healthy; `parts_search_events` exists.
- `/api/parts-search/options` returns 401 unauthenticated; with the key, the container reaches PartsBazar360 internal search `/health` (200).
- The frontend serves the new bundle on `/parts-search`. PostgreSQL, Redis and PgBouncer are unchanged.

**Staff check still needed:** a signed-in end-to-end check by a staff user (sign in at `/parts-search/login`).

## Parts Search portal and Needs Review badge (2026-10-27)

Production now runs backend image `realtrackapp-backend:parts-search-20261027-4fc25e79` and frontend image `realtrackapp-frontend:parts-search-20261027-49d1dfe7`. Both are layered on the previously live images (`fashion-import-recovery-25mp-20261022-1c389779`, `catalog-condition-icon-20261021-r1`); rollback tags `rollback-parts-search-20261027-4fc25e79` and `rollback-parts-search-20261027-49d1dfe7` point at them. Release folders: `/home/ubuntu/realtrackapp-parts-search-20261027-4fc25e79/` and `/home/ubuntu/realtrackapp-frontend-parts-search-20261027-49d1dfe7/` (Dockerfile, Compose override, rollback override, rollout script, recorded Compose args).

- **Backend layer:** adds `dist/src/parts-search/` and main's `app.module.js` (identical to the live file apart from the module import). `rbac/permission-registry.js` was deliberately not replaced: the live file has the Primemotive permissions `published_listings.external_feed` / `published_listings.sales.notify`, which main lacks, and lacks main's `stock.*` permissions. Only the `'parts-search': 'dashboard.view'` sidebar key was patched in. Reconcile that file with main before any full backend rebuild.
- **Frontend:** built from main `49d1dfe7`. Before the switch, the live bundle's user-visible strings were compared with the new build; the only live-only change (the "Needs Review" badge from an uncommitted `dist/`) was committed to main first, so nothing live was dropped.
- **Checks:** backend healthy; `/api/parts-search/*` routes mapped; container reaches `https://partsbazar360.com/api/v1/search`; `/api/parts-search/status` → 401 unauthenticated; `/`, `/parts-search`, `/parts-search/login`, `/auto-parts` → 200 with bundle `index-D15VAWcc.js`; `nginx -t` passes in the running container. PostgreSQL, Redis and PgBouncer containers unchanged.
- `PARTSBAZAR360_SEARCH_API_KEY` is not set yet, so the portal serves the PartsBazar360 buyer view. `docker compose` must run with `sudo` on this host (some override files are root-only).

## Fashion catalogue workbook import completion (2026-10-23)

Production import `a93b9937-2135-4300-b3a2-580ec407f582` for `catalogue-export-2026-10-20 (1).xlsx` completed at `2026-10-23 17:30:44 UTC` with all 13,209 rows processed: 13,162 inserted, 0 updated, 4 duplicates, 43 flagged for review, and 0 invalid. The outcomes reconcile to the workbook total.

The final `catalog_products` aggregate contained 13,135 products with application S3-mirrored image URLs, 27 with no stored image URLs, and 0 with non-empty image URLs outside the mirror. Backend logs contained 218 source-image HTTP 403 mirror-warning entries during the 30-minute completion window; the final aggregate showed no remaining unmirrored URLs. The backend, PostgreSQL, and Redis were healthy, BullMQ active/wait counts were 0, and job progress was 100% at verification.

## Fashion catalogue import recovery (2026-10-22)

Main commit 250b94f7 adds persisted row checkpoints, idempotent resume, bounded BullMQ stalled-job recovery and retry handling, plus a final repair pass for incomplete Fashion image mirrors. Production backend image `realtrackapp-backend:fashion-import-recovery-20261022-250b94f7` was built as an overlay on the existing Fashion catalogue import image and deployed by recreating only the backend service.

The backend became healthy and /api/health returned HTTP 200. The active workbook import resumed from 500 to 750 of 13,209 rows after the worker restart. The frontend, PostgreSQL, Redis and PgBouncer stayed running; no schema migration was needed. The saved backend-only rollback override is in `/home/ubuntu/realtrackapp-fashion-import-recovery-20261022-250b94f7/rollback.yml`; rollback image `realtrackapp-backend:rollback-fashion-import-recovery-20261022-250b94f7`.

Main commit 3b9247f2 added a 20 MP input-pixel cap scoped to Fashion imports after twelve sampled source photos measured 4,284 × 4,284 pixels (18.35 MP), just above the shared image limit. WebP output remains capped at 2,048 pixels with quality 85. Production backend image `realtrackapp-backend:fashion-import-recovery-20mp-20261022-3b9247f2` passed its compiled-code checks and `/api/health` returned HTTP 200. Only the backend was recreated; the frontend, PostgreSQL, Redis and PgBouncer container IDs were unchanged. The active import's worker job was live after restart; the UI still showed processing at 750 of 13,209 rows at the time of verification. Rollback image `realtrackapp-backend:rollback-fashion-import-recovery-20mp-20261022-3b9247f2` and rollback override are retained under `/home/ubuntu/realtrackapp-fashion-import-recovery-20mp-20261022-3b9247f2/`.\n\nMain commit 1c389779 raised the Fashion-only cap to 25 MP after seven remaining photos measured 5,712 × 4,284 pixels (24.46 MP), each below the 25 MB byte cap. Output remains 2,048-pixel WebP at quality 85. Production image `realtrackapp-backend:fashion-import-recovery-25mp-20261022-1c389779` passed compiled-code checks and `/api/health` returned HTTP 200; only the backend was recreated and other container IDs were unchanged. BullMQ reclaimed the active job after its prior lock expired; the UI advanced to 1,250 of 13,209 rows and the import remained processing during verification. Rollback image and override are retained under `/home/ubuntu/realtrackapp-fashion-import-recovery-25mp-20261022-1c389779/`.


## Fashion source catalogue import (2026-10-21)

Commit `b95045cd2ca5731af1db1b40a090625731dac04b` is deployed as
`realtrackapp-backend:fashion-catalog-import-20261021-b95045cd` and
`realtrackapp-frontend:fashion-catalog-import-20261021-b95045cd`. The backend
image layers the Artistic Server import and Fashion export modules over the
active `primemotive-feedback-20261015-r5` image; the frontend layers the new
Fashion import/editor bundle over `publish-workspace-20261020-r3`. Deployment
reused each running service's saved Compose file list and appended the release
override, retaining production environment values and earlier fixes.

Only backend and frontend containers were recreated. PostgreSQL, Redis and
PgBouncer container IDs stayed unchanged. The feature uses the existing
`catalog_products.vertical_attributes` JSONB field, so no database migration
was added or applied. Public homepage, `/fashion/import`, its JavaScript asset,
and `/api/health` returned HTTP 200; the backend is healthy and frontend nginx
configuration is valid. No source workbook was imported during deployment.

Rollback images are
`realtrackapp-backend:rollback-fashion-catalog-import-20261021-b95045cd` and
`realtrackapp-frontend:rollback-fashion-catalog-import-20261021-b95045cd`.
The release directory `/home/ubuntu/realtrackapp-fashion-catalog-import-20261021-b95045cd/`
retains the image overlay files, rollback Compose override, rollout script and
exact pre-deploy Compose arguments. Run
`bash /home/ubuntu/realtrackapp-fashion-catalog-import-20261021-b95045cd/rollout.sh --rollback`
to restore the two previous application images.

## Fashion full screen camera deployment (2026-10-13)

The frontend runs `fashion-fullscreen-camera-20261013-a84fa885`. The backend
observed during this frontend-only rollout was `add-part-recovery-20261013-r1`
and was not recreated. Health and deployed browser scenarios pass, including
portrait, landscape and desktop camera/review coverage and non-sticky Save & Next.
For current recreation/rollback, use the saved Compose arguments under
`/home/ubuntu/realtrackapp-fashion-fullscreen-camera-20261013-a84fa885/`; they
preserve both services' current cumulative overrides. See
[release evidence](../operations/FASHION_CAPTURE_RELEASE_2026-10-13.md).

## Initial Fashion responsive capture rollout (2026-10-13; historical snapshot)

The following original image/override record is superseded by the full screen
frontend and subsequent backend hotfixes above; use the latest release's saved
arguments for recreation.

Production backend runs `fashion-camera-sku-20261013-45d396e4`; the frontend now
runs `fashion-save-flow-20261013-611f1018` after the frontend-only Save & Next
positioning correction. Its retained release directory is
`/home/ubuntu/realtrackapp-fashion-save-flow-20261013-611f1018/`.
The backend layers four Fashion compiled modules onto the prior production
image; the frontend rebuild retains cumulative production source fixes. Existing
environment values and database/cache services are preserved. No migrations ran.
The release is retained at
`/home/ubuntu/realtrackapp-fashion-camera-sku-20261013-45d396e4/`; reuse its saved
Compose arguments and overrides when recreating services. Prior images remain
under `rollback-fashion-camera-20261013` tags. Health, deployed browser scenarios,
the live allocator (rolled back) and real S3/photo serving checks passed. See
[release and rollback details](../operations/FASHION_CAPTURE_RELEASE_2026-10-13.md).

## Catalog condition-filter crash fix (2026-10-21)
Production frontend runs
`realtrackapp-frontend:catalog-condition-icon-20261021-r1`, an overlay on the
active `realtrackapp-frontend:fashion-catalog-import-20261021-b95045cd` image.
Rows returned by condition **New** can have status `needs_review`; the previous
bundle lacked an icon mapping and crashed while reading `cfg.icon`. The release
adds the **Needs Review** shield icon, a fail-closed fallback for unknown
statuses, and a matching label in the inventory detail modal.
The frontend-only Compose override is
`/home/ubuntu/realtrackapp-catalog-condition-icon-20261021-r1/compose-frontend.yml`.
It was appended to the Compose file list recorded on the running frontend, and
only the frontend service was recreated (`--no-deps --no-build --pull never`).
The public homepage, `/auto-parts/catalog`, JavaScript, CSS, and `/api/health`
returned HTTP 200; the served JavaScript contains `needs_review`. Backend,
PostgreSQL, Redis, and PgBouncer container IDs stayed unchanged, and no listing
data changed. Rollback image:
`realtrackapp-frontend:rollback-catalog-condition-icon-20261021-r1`.
## Catalog bulk-publish workspace scope (2026-10-20)
Production frontend image `realtrackapp-frontend:publish-workspace-20261020-r3` fixes catalog publishing across organizations. The publish dialog resolves active eBay primary stores from the selected workspace, then carries the same `organizationId` through job creation and target polling. Previously the poll request omitted the workspace ID; the backend fell back to the user's primary organization and returned `Job not found` for a job created in another workspace. The image also includes the `Needs Review` shield icon and fail-closed status fallback already present in the workspace.
The release was built from the deployed `ae12191b` frontend baseline and uses the existing nginx image and static-asset permissions. The rollback image is `realtrackapp-frontend:rollback-publish-workspace-20261020-r2`, which preserves the prior workspace-scoped frontend. The deployment uses the frontend-only Compose override at `/home/ubuntu/realtrackapp-publish-workspace-20261020/compose-frontend.yml` and recreates only the frontend service with `--no-deps`. Backend, PostgreSQL, and Redis container IDs remain unchanged. Nginx validation, the homepage, the served publish bundle, and `/api/health` return HTTP 200; no listing is retried or published during verification. The previous rollback tags remain available for earlier releases.
## Primemotive integration feedback (2026-10-15)
Production runs backend image
`realtrackapp-backend:primemotive-feedback-20261015-r5`, with rollback image
`realtrackapp-backend:rollback-primemotive-feedback-20261015-r5`. Migration
`1791400000000-PrimemotiveListingChangeFeed` is applied. The pre-migration
database backup is `/home/ubuntu/backups/primemotive-feedback-pre179140-20261015.dump`.
The Primemotive API no longer filters on Mercedes item specifics and returns
active published rows with non-empty eBay item IDs, paginated at up to 200 rows
per page. Its measured total was 91,496, including 10 marked synthetic test
rows. CSV export accepts a page number and returns up to 10,000 rows per page.
The migration-backed change feed captures additions, edits, ended/deleted rows,
and supports incremental polling. HMAC-signed outbound delivery with retries is
deployed but idle until `PRIMEMOTIVE_LISTING_WEBHOOK_URL` and
`PRIMEMOTIVE_LISTING_WEBHOOK_SECRET` are configured.
Ten synthetic rows were seeded for the Primemotive organization, and the
minute simulator is enabled for that organization. Two synthetic update events
were observed after rollout; the simulator mutates only test rows in the local
database mirror and does not call eBay. Local and public health checks,
deployed-file checksums, migration state, protected-route checks, and preservation
of existing runtime settings passed. The API and simulator use the existing
Compose stack; only the two simulator environment variables were added.
## Production catalog status icon runtime fix (2026-10-15)
Production frontend runs `realtrackapp-frontend:catalog-status-icon-20261015-r2`,
an overlay on the prior `realtrackapp-frontend:main-ae12191b` image. The active
backend already returned `needs_review`, but that frontend build did not map it
to an icon. The Auto Parts catalog now displays the review status and treats
unrecognized API statuses as non-publishable review holds. The first overlay's
asset directories were mode 0700, preventing nginx from reading JavaScript and
CSS; r2 applies `chmod -R a+rX /usr/share/nginx/html` in the image build.
The deployment appended
`/home/ubuntu/realtrackapp-catalog-status-icon-20261015-r1/compose-frontend.yml`
to the Compose file list recorded on the running frontend and recreated only
the frontend service (`--no-deps --no-build --pull never`). The public homepage,
catalog route, JavaScript, CSS, and `/api/health` returned HTTP 200; Chrome
rendered the homepage. Backend, PostgreSQL, Redis, and PgBouncer containers
were not recreated. No listing data changed. The base frontend image
`realtrackapp-frontend:main-ae12191b` remains available for rollback.
## Catalog review holds and eBay publish diagnostics (2026-10-14)
Production runs backend image `realtrackapp-backend:catalog-publish-holds-20261014-r2`
and frontend image `realtrackapp-frontend:catalog-publish-holds-20261014-r1`.
The backend is a scoped overlay on the previous live image; the frontend build
adds a **Needs Review** catalog status. Manual-review and protected lifecycle
holds are excluded from **Ready to Publish**, rechecked by the publish
validator, and rejected before an eBay request. The Trading API surfaces the
first `ErrorParameters.Value` for error 240 when eBay returns it. Compose
overrides and runtime environment were preserved. Backend/frontend builds,
local and public health, module checksums, public frontend checksum, and
unauthenticated protected-route checks passed. Rollback backend image:
`realtrackapp-backend:rollback-catalog-publish-holds-20261014-r2-attempt3`.
No failed listing was retried; existing error-240 records still need an
actionable eBay policy reason before retry.
## Add Part recovery rollout (2026-10-13)
The backend now runs `realtrackapp-backend:add-part-recovery-20261013-r1`, a scoped derivative of the active photo-review image. Existing runtime environment and Compose overrides were preserved. Local/public health and isolated runtime regression checks passed; rollback is `realtrackapp-backend:rollback-add-part-recovery-20261013-r1`. See [audit and recovery](../operations/ADD_PART_RECOVERY_2026-10-13.md). Earlier image references below describe historical deployments.
## Topology

Four Docker Compose services (`docker-compose.yml`):

```
            ┌─────────────┐
 browser ──▶│ frontend    │  nginx:1.27-alpine, serves built Vite assets
            │ :8050 → :80 │  reverse-proxies /api → backend (see nginx.conf)
            └──────┬──────┘
                   │ /api
            ┌──────▼──────┐
            │ backend     │  NestJS, node:20-alpine, :4191
            │             │  depends_on postgres+redis (healthy)
            └──┬───────┬──┘
       ┌───────▼─┐  ┌──▼────────┐
       │ postgres│  │ redis     │
       │ :5432   │  │ :6379     │
       │ 16-alp. │  │ 7-alpine  │
       └─────────┘  └───────────┘
   volumes: pgdata, redisdata, uploads
```

## Build

- **Frontend** (`Dockerfile`, root context): multi-stage — `npm run build`
  (`tsc -b && vite build`) → static assets served by nginx (`docker/nginx.conf`).
  Until 2026-10-07 the image ran `vite build` alone, which skipped type-checking.
  (Vite) → static assets served by nginx (`docker/nginx.conf`).
- The frontend nginx image cache also serves the public NAPA image proxy path
  (`/api/storage/napa-image/`) with a 30-day shared cache; the backend route
  only accepts numeric image IDs and fetches from a fixed CDN host.
- **Backend** (`backend/Dockerfile`): multi-stage — install all deps → `nest build`
  → production image with `--omit=dev` deps running `node dist/main.js`.

### Earlier production backend health fix (2026-10-11)

Production's backend heap was 335 MB while the container used about 462 MB RSS
within its 1.8 GB memory limit. The 300 MB heap check therefore returned HTTP
503 and Docker marked the otherwise-responsive backend unhealthy. The backend
initially ran `realtrackapp-backend:health-heap-512-20261011`, layered over
`realtrackapp-backend:health-probe-throttle-20261011`; it exempted `/api/health`
from global throttling and raised the heap check to 512 MB. On 2026-10-11 the
backend later reached 657.85 MB heap and returned HTTP 503 while using about
740 MiB of its 1.8 GB container limit, with no OOM or restart. The health cutoff
was raised to 1 GB in `realtrackapp-backend:health-heap-1024-20261011`, a
derived image from the running backend that changes only the compiled health
controller threshold. The backend container alone was recreated; the earlier
512 MB image remains available for rollback. Node syntax validation passed.
At 07:57 UTC, direct and public `/api/health` returned HTTP 200 with database
and memory up, `/api/health/runtime` and the frontend root returned HTTP 200,
and all five containers were running with the backend healthy.

The active application URL `https://app.omnicoreholding.com/` and its
`/api/health` route return HTTP 200. The configured RealTrack names
`mhn.realtrackapp.com` and `enxi.realtrackapp.com` currently resolve to
`208.91.197.132` instead of the EC2 host, so requests through those public names
fail. Update their A records with the DNS provider before treating those names
as externally available; the containers and local Nginx virtual hosts are
healthy.

**Health regression and recovery (2026-10-11 07:47–07:57 UTC):** heap use rose
from 624.13 MB to 657.85 MB, crossing the 512 MB health cutoff while the
database check and runtime endpoint remained up. The 1 GB threshold follow-up
above resolved the false unhealthy state. Recheck health and memory before
large catalog imports because the earlier process showed increasing heap use.

### Current production Add Part responsiveness fix (2026-10-08)

Production runs `realtrackapp-backend:add-part-responsive-20261008`, layered
over `realtrackapp-backend:title-fitment-20261008-v28`. Its retained build
directory and Compose override are under
`/home/ubuntu/realtrackapp-add-part-responsive-20261008/`. The image replaces
only the compiled eBay Browse client and single-listing form service modules:
interactive MPN lookup returns promptly on eBay 429 responses, a successful
pre-save lookup is not repeated during save, and placeholder-draft enrichment
finishes in the background before optimization is queued.

The frontend `usePartLookup` request now also has a 45-second abort deadline.
On timeout, Add Part displays a retry notice and still permits saving a draft
with its fallback title; the notice remains visible after save.

The frontend fix is preserved in the Compose-referenced local image tag
`realtrackapp-frontend:main-e2e019b` (image
`sha256:ff8fb18dec751465e50b6ac637f814eac7aea32a183d41f8f43d62a42ed85b7e`).
The prior image (`sha256:4f303bc597da031f5e5ba7ac5487409c3cbf11156e0a38c9fdce5af25d5d11fc`)
is retained as `realtrackapp-frontend:rollback-20261008-pre-addpart-timeout`.
The frontend has no bind mount, so this snapshot makes the static hotfix survive
container recreation. The snapshot was captured from the running container;
future source builds must include the tracked 45-second lookup change in
`src/lib/pipelineApi.ts` or they can replace this snapshot.

After the image was preserved, Compose recreated the frontend and its backend
dependency. PostgreSQL, Redis, and PgBouncer remained running. Verification
returned HTTP 200 for the frontend root, `/auto-parts/listings/new`, the new
frontend JS asset, and `/api/health`; the backend health payload reported the
database and memory checks up. All five service containers were running, with
backend/PostgreSQL/Redis/PgBouncer healthy. The three enriched production
listing records and their image, description, tenant scope, and 28 verified
fitments remained present. No listing rows were changed by this container
refresh.

#### Production image and health recheck (2026-10-09)

The running images now report `realtrackapp-backend:add-part-photo-identity-557a9206`
and `realtrackapp-frontend:add-part-photo-identity-217d09e3`, superseding the
image tags above. A read-only production recheck found all five containers
running, with backend, PostgreSQL, Redis, and PgBouncer healthy. `/api/health`
returned HTTP 200 with database and memory checks up, and the frontend returned
HTTP 200. An unauthenticated browser session reached `/auto-parts/login`, so an
authenticated Add Part save was not exercised during this recheck.

### Current production Add Part draft-first fix (2026-10-10)

Production now runs `realtrackapp-backend:add-part-save-timeout-20261010` and
`realtrackapp-frontend:add-part-save-timeout-20261010`. The isolated source copy
is under `/home/ubuntu/realtrackapp-add-part-save-timeout-20261010`; its Compose
override is `/home/ubuntu/realtrackapp-add-part-save-timeout-20261010.override.yml`.
The rollout recreated only backend and frontend. The prior production tags
`realtrackapp-backend:catalog-readiness-20261010` and
`realtrackapp-frontend:add-part-photo-identity-217d09e3` remain available through
the existing Compose overrides for rollback.

Add Part persists and returns the draft before optional Image Drive lookup.
Background attachment re-reads the listing before saving, so a photo uploaded
after draft creation is preserved. Automatic identification starts only after
at least two photos are saved. The frontend aborts its wait after 45 seconds and
asks the operator to check Inventory before retrying, since the draft may exist.

After rollout, the local frontend root and `/api/health` both returned HTTP 200;
the health response reported `status: ok` and database/memory checks up. All five
containers were running; backend, PostgreSQL, Redis, and PgBouncer were healthy.
The browser rendered the production sign-in page, but no authenticated Add Part
submission was made. No catalog/listing rows were imported or changed by this
deployment.

#### Catalog readiness fix and Superior batch (2026-10-10)

The backend now runs `realtrackapp-backend:catalog-readiness-20261010`, built
from the production source snapshot with the catalog readiness correction. The
fitment duplicate gate distinguishes actual configurations (including trim,
engine, platform, body style, and drive type), and the U.S. marketplace image
gate accepts one product photo, consistent with eBay's inventory photo
requirement. The frontend and data-service images were left unchanged.

The production catalog API reports all 600 Superior batch products ready for
catalog use and U.S. marketplace listing, with 85,478 valid fitment rows and no
readiness errors. All 600 prices and shipping policy assignments match the
approved batch values. Through the listing API, 591 drafts were promoted to
`ready`; the final active listing counts are 592 `ready` and 8 `published`, with
600 distinct active SKUs. The backend, PostgreSQL, Redis, and PgBouncer report
healthy, and the local frontend reverse proxy returns HTTP 200 for `/api/health`
and `/auto-parts/listings/new`.

To roll back only the frontend snapshot, restore the saved image tag and
recreate the frontend using the production Compose files:

```bash
docker tag realtrackapp-frontend:rollback-20261008-pre-addpart-timeout realtrackapp-frontend:main-e2e019b
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f /home/ubuntu/realtrackapp-main-e2e019b.override.yml up -d --no-build --pull never frontend
```

The previous backend `realtrackapp-backend:title-fitment-20261008-v28` image
remains the rollback target for the separate backend override; omitting the
Add Part override and recreating only the backend restores it.

### Initial production inventory photo display fix (2026-10-10; superseded)

Production frontend now runs
`realtrackapp-frontend:inventory-photo-fix-20261010`, built from the isolated
release source at
`/home/ubuntu/realtrackapp-inventory-photo-fix-20261010/frontend`. The Compose
override is
`/home/ubuntu/realtrackapp-inventory-photo-fix-20261010.override.yml`. The
Inventory Details modal displays a larger primary part photo using `contain`
and a thumbnail strip for additional photos; `OptimizedImage` explicitly fills
its frame so both `cover` and `contain` render visibly.

The production record reported in the complaint had 18 saved photos. The
frontend root and `/api/health` returned HTTP 200, the backend health payload
reported `ok`, and the served JavaScript bundle contained the photo-gallery
UI. Only the frontend container was recreated; the backend, database, and
listing data were not changed. The previous
`realtrackapp-frontend:add-part-save-timeout-20261010` image and its existing
Compose override remain available for rollback by omitting the new inventory
photo override and recreating only `frontend`.

### Current production eBay publish quantity cap (2026-10-10)

Production backend now runs
`realtrackapp-backend:ebay-quantity-cap-20261010`, built from the retained
production source snapshot at
`/home/ubuntu/realtrackapp-ebay-quantity-cap-20261010/backend`. The Compose
override is
`/home/ubuntu/realtrackapp-ebay-quantity-cap-20261010.override.yml`. The
standard, queued, legacy adapter, and variation-family eBay publish paths cap
submitted available quantity at 10; queued channel records store the capped
value.

Only the backend container was recreated. The frontend remained on
`realtrackapp-frontend:inventory-photo-fix-20261010`; PostgreSQL, Redis, and
PgBouncer were left running. The backend reports healthy, `/api/health` reports
database and memory up, and the compiled quantity utility reports a maximum of
10. No migration or marketplace listing data was changed. The prior
`realtrackapp-backend:add-part-save-timeout-20261010` image remains the rollback
target; omit the new override and recreate only the backend to restore it.

### Current production catalog publication destinations (2026-10-10)

Production frontend now runs
`realtrackapp-frontend:catalog-publication-destination-20261010`, built from the
isolated release source at
`/home/ubuntu/realtrackapp-catalog-publication-destination-20261010/frontend`.
Its Compose override is
`/home/ubuntu/realtrackapp-catalog-publication-destination-20261010.override.yml`.
The catalog shows each publication's marketplace and store destination on
desktop and mobile, with an explicit link to open the listing. The prior
`realtrackapp-frontend:inventory-photo-dedupe-20261010` image remains available
for rollback by omitting the destination override and recreating only `frontend`.

Only the frontend container was recreated. The backend remained on
`realtrackapp-backend:ebay-quantity-cap-20261010`; PostgreSQL, Redis, and
PgBouncer remained running. The frontend root, `/catalog`,
`/auto-parts/catalog`, and `/api/health` returned HTTP 200. The health payload
reported database and memory checks up, and the served JavaScript bundle
contained the destination labels and listing links. No database or listing
data was changed.

### Inventory gallery deduplication fix (2026-10-10; retained in current frontend)

The catalog publication destination release described above is based on the
retained `realtrackapp-frontend:inventory-photo-dedupe-20261010` snapshot, built
from the isolated source at
`/home/ubuntu/realtrackapp-inventory-photo-dedupe-20261010/frontend`. Its
Compose override is
`/home/ubuntu/realtrackapp-inventory-photo-dedupe-20261010.override.yml`. It
removes the redundant “Part pictures” thumbnail strip that duplicated the
existing Product Images gallery. The larger primary-photo preview and the
Product Images gallery/editor remain available.

At its initial rollout, the frontend root and `/api/health` returned HTTP 200 with health status `ok`;
the backend remained on
`realtrackapp-backend:ebay-quantity-cap-20261010` and healthy. The served bundle
contains the Product Images gallery and no longer contains the duplicate strip.
Only the frontend container was recreated; no listing data or database was
changed. The previous
`realtrackapp-frontend:inventory-photo-fix-20261010` image remains the rollback
target: omit the dedupe override and recreate only `frontend`.

### Historical title-fitment v3 rollout (2026-10-08, superseded)

The earlier rollout ran `realtrackapp-backend:title-fitment-20261008-v3`, a small
overlay on `realtrackapp-backend:title-fitment-20261008-v2`. It adds forced
Optimize All reruns for completed or needs-review jobs and optimization
version 8. Its source
bundle and separate Compose override are retained under
`/home/ubuntu/realtrackapp-title-fitment-fix-20261008-v3/`. The override is
loaded after the existing title-fitment override and changes only the backend
image. Version 7 remains the immediate rollback target.

At that earlier rollout, only the backend container was recreated. The frontend stayed on
`realtrackapp-frontend:main-e2e019b`; PostgreSQL, Redis, and PgBouncer stayed
running. Both container and public `/api/health` checks returned `status: ok`.
The previous backend image remains available. Roll back by omitting the new
title-fitment override and recreating only the backend with the existing
`main-e2e019b` override.

That rollout did not run Optimize All or mutate catalog/listing data. Pipeline
`7239edb3-770b-4b18-a60f-288b5bdeba8c` is refreshed over SSH using the
application optimization service after this deployment. Record actual product
counts and resulting state once the pass completes.

### Current production catalog photo and part lookup fix (2026-10-07)

Production now runs `realtrackapp-frontend:catalog-photo-part-lookup-20261007`
and `realtrackapp-backend:catalog-photo-part-lookup-20261007`. The frontend
was built from `/home/ubuntu/realtrackapp-frontend-fashion-ai-20261007`; the
backend was built from the clean `00206b9` backend snapshot at
`/home/ubuntu/realtrackapp-build-catalog-photo-part-fix-20261007`, with the
scoped single-listing lookup change applied. The separate Compose override is
`/home/ubuntu/realtrackapp-catalog-photo-part-fix-20261007.override.yml`.

The rollout recreated only frontend and backend. PostgreSQL, Redis, and
PgBouncer remained running. After rollout, `/api/health` returned
`status: ok`, and both `/catalog` and `/auto-parts/catalog` returned HTTP 200.
The previous frontend `realtrackapp-frontend:fashion-ai-20261007` and backend
`realtrackapp-backend:ebay-quota-880eb325` image tags remain available; omit the
new override to restore those image selections.

### Previous Auto Parts catalog route hotfix (2026-10-06)

The Catalog sidebar path is relative (`/catalog`) because `Shell.tsx` adds
`/auto-parts`. The initial hotfix image was
`realtrackapp-frontend:catalog-route-fix-20261006`, built from
`/home/ubuntu/realtrackapp-main-release-20261005`; that route correction is
carried forward in the current production frontend image above.

## Runtime config highlights

- Backend container: `NODE_ENV=production`, `IGNORE_ENV_FILE=true` (config comes
  from compose `environment`, not a mounted `.env`), `PORT=4191`,
  `PIPELINE_PROJECT_ROOT=/app`.
- `BUSINESS_INDUSTRIAL_ALLOW_UNAPPROVED_PUBLISH` is passed through Compose and
  defaults to `false`; set it explicitly to `true` only for a temporary,
  operator-led B&I publishing window, then disable it and recreate the backend.
- Pipeline path resolution validates that the configured root contains
  `scripts/ebay-enrichment-pipeline.mjs`; if the variable is missing or stale,
  it falls back to the backend working directory and then its parent. This
  keeps Docker runs rooted at `/app` and local `backend/` runs rooted at the
  repository checkout.
- `NODE_OPTIONS=--max-old-space-size=1536` (default, AWS t3.medium / 4 GB RAM) —
  large CSV catalog imports load the file into the V8 heap. Raise on larger
  instances (e.g. `3072` on t3.large). Includes IPv4-first DNS for Docker.
- Postgres container: `shared_buffers=128MB`, `max_connections=50` (t3.medium).
- Redis container: `maxmemory 256mb`, `noeviction`. BullMQ requires
  `noeviction` so queue metadata cannot be silently evicted under cache
  pressure; the production overlay keeps this setting at 512mb, and the
  `redisdata` volume preserves queue state across restarts.
- `JWT_SECRET` is **required** (compose fails fast if unset).
- `DB_MIGRATIONS_RUN=true` by default → migrations run on backend boot.
- Postgres seeds from `listingpro.dump` on first volume init (idempotent-ish;
  `pg_restore` warnings on existing objects are tolerated).
- eBay listing template `.xlsx` files are mounted read-only into the backend.
- Durable eBay bulk publishing uses the existing Redis/BullMQ service and
  `ebay_listing_jobs` tables. `EBAY_DAILY_PUBLISH_TARGET_LIMIT` defaults to and
  is hard-capped at 5,000 listing/store targets per organization per UTC day.
- Production queue consumers must be Compose-managed backend containers named
  `${COMPOSE_PROJECT_NAME:-realtrackapp}-backend-N`. The deployment helper
  `scripts/deploy-production.sh` removes stale Compose one-off backend
  containers before rebuilding and fails if an unexpected backend consumer
  remains; this prevents old code from competing for the same BullMQ publish
  jobs. Horizontal scaling remains supported with `--scale backend=N`.
- Job-scoped incident recovery is dry-run by default through
  `scripts/requeue-ebay-publish-job.mjs`. Apply mode requires the exact job ID
  as a confirmation and requeues only failures covered by the current publish
  normalizers (legacy projection, EPS, invalid legacy fitment, missing UPC, or
  stale generic Engine category), leaving policy/condition/duplicate/unknown
  failures for review.
- Pending catalog fitment publishing uses the `listing-optimization` queue.
  `backend/src/scripts/queue-pending-fitment-publish.ts --apply` enqueues
  forced MVL validation jobs; only validated rows are synchronized to already
  published eBay channels, while rejected/review-only rows remain unpublished.

## Healthchecks

- backend: `wget http://localhost:4191/api/health` (start_period 120s).
- postgres: `pg_isready`; redis: `redis-cli ping`.
- frontend `depends_on` backend healthy.

## Volumes

| Volume | Mount | Purpose |
|--------|-------|---------|
| `pgdata` | postgres data | Persistent DB |
| `redisdata` | redis data | Queue/cache persistence |
| `uploads` | `/app/uploads` | Uploaded files (catalog/images) |
| `./scripts` (ro), `./output` | backend | Pipeline scripts/output |

## Alternative: PM2 (non-Docker)

`ecosystem.config.cjs` runs the built backend (`backend/dist/main.js`) under PM2
(`realtrackapp-backend`, fork mode, 500M restart, logs to `../logs/`). `deploy.sh`
is a shell deploy helper. nginx config also at repo-root `nginx.conf`.

## Domains / CORS

- Production host referenced: `app.omnicoreholding.com` (in default CORS + nginx).
- CORS allow-list from `CORS_ORIGIN` (comma-separated) or built-in defaults
  (`localhost:3911`, `localhost:8050`, `app.omnicoreholding.com`).

### S3 presigned-upload CORS

Browser image uploads use presigned `PUT` URLs directly against the configured
S3 bucket. The bucket CORS policy must allow `PUT`, `Content-Type`, and the
origins served by the frontend. Applied 2026-09-13 after the bucket had
`NoSuchCORSConfiguration` (browser uploads failed as `S3 upload network
error`). The production bucket now allows `PUT`/`GET`/`HEAD` from
`https://app.omnicoreholding.com`, `http://app.omnicoreholding.com`,
`https://mhn.realtrackapp.com`, `http://mhn.realtrackapp.com`,
`https://enxi.realtrackapp.com`, `https://www.enxi.realtrackapp.com`,
`https://renovessa.com`, `https://www.renovessa.com`, and the local
frontend/API origins (`http://localhost:8050`, `http://localhost:3911`,
`http://localhost:4191`). If the application domain changes, update the S3
bucket CORS policy as well as `CORS_ORIGIN`; a missing S3 origin appears in the
browser as a generic `S3 upload network error`.

## Operational runbook

Step-by-step deploy/rollback: [/docs/operations/deployment-runbook.md](../operations/deployment-runbook.md).

The eBay inventory-location reconciliation fix was deployed to the production
backend with a backend-only Docker rebuild on 2026-08-21; the production health
endpoint and running compiled markers were verified afterward.

The Trading API migration runner is packaged in the backend image at
`/app/tools/migrate-recent-ebay-inventory-listings.mjs`. The `/app/scripts`
directory is bind-mounted from the production checkout, so the runner uses a
separate image path that the mount cannot hide. It uses a small
NestJS/TypeORM context with only the eBay clients and required repositories, so
running it does not start the app's queue processors or scheduled jobs. The
two-stage plan/result files live under persistent `/app/output`; see the
[production setup steps](../operations/SETUP.md#convert-recent-inventory-managed-ebay-listings).
Apply runs avoid scanning every seller's full active inventory: normal
conversion verifies each replacement ItemID directly and samples one old
ItemID per account/marketplace group. A full active-list index is loaded only
when recovering a pending migration whose old offer is no longer available.
Verification stops after the first eBay usage-limit response, and an
unresolved rollback or pending listing stops later migration batches.

## Production release checkout safety

The `app.omnicoreholding.com` host has an operator checkout at
`/home/ubuntu/realtrackapp` with local changes and persistent bind-mounted
configuration and data. Do not pull, reset, clean, or switch that checkout during
a routine release. Build from the clean `/home/ubuntu/realtrackapp-release`
checkout pinned to the pushed `main` commit. Keep the established Compose
configuration, `.env`, uploads volume, and host data mounts; use a per-commit
override for the release image tags and build contexts. Recreate only the
application services unless a reviewed change explicitly requires infrastructure
changes. The Fashion quick capture release was deployed this way from `b63261e8`
on 2026-10-09.

### Add Part photo identity release — 2026-10-09

Main commit `217d09e3568e441310fc2e1c0437c08ef720a1ec` was built from a clean
archive at `/home/ubuntu/realtrackapp-add-part-photo-identity-217d09e3`. The
image-only override is
`/home/ubuntu/realtrackapp-add-part-photo-identity-217d09e3.override.yml` and
selects `realtrackapp-backend:add-part-photo-identity-217d09e3` and
`realtrackapp-frontend:add-part-photo-identity-217d09e3`. It was applied with
the active production Compose files using
`up -d --no-deps --no-build --pull never backend frontend`. PostgreSQL, Redis,
and PgBouncer were left running.
Verification returned backend `/api/health` with database and heap up, HTTP 200
for the frontend root and `/listings/new`, and healthy/running application
containers. The prior `main-b63261e` application images remain available for
rollback by selecting those image tags in a rollback override.

### Add Part photo identity reliability follow-up — 2026-10-09

Main commit `557a9206483830294db211adda24701452096b28` was built from the clean
`/home/ubuntu/realtrackapp-release` checkout pinned to that pushed `main` commit.
The per-commit override
`/home/ubuntu/realtrackapp-add-part-photo-identity-557a9206.override.yml`
selects `realtrackapp-backend:add-part-photo-identity-557a9206` and builds from
the release checkout's `backend/` directory. It was applied with the active
production Compose files using `up -d --no-deps --no-build --pull never backend`.
The frontend stayed on `realtrackapp-frontend:add-part-photo-identity-217d09e3`;
PostgreSQL, Redis, and PgBouncer stayed running. No schema change or migration
was part of this release. Verification showed the new backend image running and
healthy, with `/api/health` HTTP 200 and database and heap up. The prior backend
image tag remains available for rollback through an image-only override.
## Business & Industrial deployment note (2026-09-09)
The additive B&I migration must be reviewed before the normal migration-on-boot
path applies it. Set `EBAY_WEBHOOK_SECRET` in the Compose environment only when
the signed local enforcement endpoint is intentionally enabled; empty leaves
that endpoint unavailable. Do not connect a production seller or enable the
vertical flag until sandbox category, shipping, OAuth, and incident paths have
been verified.
## Backend image fonts (2026-09-28)
The backend runner stage installs `fonts-dejavu-core`. sharp/librsvg needs a system font to draw text in Fashion size-chart images and photo banners; `node:20-slim` ships none, so without it those images render with blank text. Migration `1791000000000-CreateFashionIntake` runs with the normal migration step. See docs/architecture/FASHION_QUICK_CAPTURE.md.
## Primemotive Mercedes-Benz listing feed (2026-10-12)
### Production follow-up (2026-10-13; current)
Production now runs `realtrackapp-backend:primemotive-catalog-data-r3-20261013`,
a fitment-validation layer over
`realtrackapp-backend:primemotive-catalog-data-r2-20261013`, the ownership-check
layer over `realtrackapp-backend:primemotive-catalog-data-20261013`, which
layers over `realtrackapp-backend:primemotive-api-fix-20261013` and the original
`realtrackapp-backend:primemotive-external-listings-20261012`.
The runtime initially used the base Compose files without the saved Primemotive
override, so the running container had no Primemotive route even though the
release image and override existed. The corrected Compose launch explicitly
includes `/home/ubuntu/realtrackapp-primemotive-external-listings-20261012/compose-override.yml`.
The prior override is preserved as
`compose-override.yml.backup-20261013` in the same directory.
The underlying API-fix layer updates the query DTO and published-listings service, and
adds migration `1791300000000-PrimemotiveExportPermissionGrant`. The dedicated
feed reads the RealTrackApp database only and always requires the authenticated
organization's Primemotive store, a non-empty eBay item ID, database
`listingStatus=active`, and explicit Mercedes-Benz item specifics. The active,
published, make, and store constraints cannot be broadened by query parameters.
Both `updatedAfter` and the compatibility alias `updateAfter` are supported.
The API URL includes the global prefix:
`https://app.omnicoreholding.com/api/published-listings/primemotive`.
The 2026-10-13 catalog-data layer adds the opt-in query parameter
`includeCatalogData=true` to listing list/detail reads. It batch-loads the
linked `catalog_products` source identifiers, descriptors, attributes, source
category, and explicitly MVL-validated fitment rows; review-only, rejected, and
untagged fitment rows are omitted. It does not map these values to canonical
Partslink24 IDs. It excludes catalog rows owned by another organization and
allows legacy rows without an organization ID. A follow-up filters the
fitment projection to explicitly MVL-validated rows only. No migration was
required. The layer and separate Compose override are retained under
`/home/ubuntu/realtrackapp-primemotive-catalog-data-20261013/`; the ownership
check layer/override are under
`/home/ubuntu/realtrackapp-primemotive-catalog-data-r2-20261013/`; the
fitment-validation layer/override are under
`/home/ubuntu/realtrackapp-primemotive-catalog-data-r3-20261013/`. Removing
only the latest override and recreating the backend rolls back to r2; removing
both follow-up overrides rolls back to
`realtrackapp-backend:primemotive-catalog-data-20261013`.
After rollout, `/api/health` returned HTTP 200, the unauthenticated Primemotive
feed returned HTTP 401, and Docker reported the new backend container healthy.
An authenticated payload check is still pending the external integration
login, including a check of how many eligible listings have a linked catalog
product.
Production migration-on-boot succeeded. The existing
`api_published_listings_reader` role now has `published_listings.view`,
`published_listings.external_feed`, `published_listings.sales.notify`, and
`published_listings.export`. Backend health returned HTTP 200; unauthenticated
requests to the feed with either timestamp spelling returned HTTP 401, which
confirms the route is registered and protected. An authenticated payload check
still requires the external integration login.
The database has 238 active, published Primemotive Mercedes-Benz rows under
the endpoint's required filters. Its Primemotive eBay connection is active;
the latest completed scheduled sync finished 2026-10-11 10:23 UTC with 25,000
processed and 0 failed. Sync-status now uses that latest completed sync log and
production sets `PUBLISHED_LISTINGS_SYNC_STALE_AFTER_HOURS=192` for the weekly
refresh cadence, preventing the older failed run/account watermark from
overriding the successful Oct 11 run.
Store-status review: active accounts with completed Oct 11 refreshes now report
`ok`. `Salvage Auto Parts` remains `stale` because its latest completed refresh
was Oct 4 05:56 UTC (more than 192 hours before this review). Disabled or
`reconnect_required` accounts remain `inactive`, and one generic `eBay store`
has no connected account and remains `never_synced`; these states reflect their
database connection/sync records and are not masked by the Primemotive change.
Across the 21 eBay store records in the Primemotive organization, the resulting
status breakdown is 8 `ok`, 11 `inactive`, 1 `stale`, and 1 `never_synced`.
The Seller Hub report generated 2026-10-07 contains 87,955 US-site item IDs.
At the time of the production DB comparison, 64,257 IDs matched active
RealTrackApp rows, while 238 matched the narrower Primemotive/Mercedes feed
scope. The report predates the database comparison by six days.
### Pre-deployment workspace follow-up (2026-10-14; superseded 2026-10-15)
This entry records the 2026-10-14 candidate that removed the feed's explicit
Mercedes item-specific predicate, added migration-backed listing-change events
and optional signed outbound webhook delivery, and paginated CSV exports in
10,000-row pages. It also added an idempotent 10-row synthetic fixture seed and
an opt-in minute simulator that writes only to the database mirror. The
candidate was deployed on 2026-10-15; see the current deployment record at the
top of this document. The older production counts and behavior recorded above
describe the pre-deployment state.
### Original release record (2026-10-12; superseded runtime)
Production backend runs `realtrackapp-backend:primemotive-external-listings-20261012`,
an image layer over `realtrackapp-backend:health-heap-1024-20261011`. The layer
adds only the Primemotive listing and sale-event routes, their DTO/service code,
the two RBAC registry entries, and migration
`1791200000000-PrimemotiveExternalApiPermissions`. The feed is fixed to the
authenticated organization's Primemotive eBay store and explicit Mercedes-Benz
Make/Brand item specifics before pagination. The sale callback secret is stored
in the production environment and passed to the backend through the saved
Compose override at
`/home/ubuntu/realtrackapp-primemotive-external-listings-20261012/compose-override.yml`.
Migration-on-boot succeeded. It added both permissions and granted them to the
existing `api_published_listings_reader` role. Production's backend health,
frontend root, and direct health endpoints returned HTTP 200; unauthenticated
feed and sale-webhook probes returned HTTP 401. A database check matched 239
current Primemotive rows to the Mercedes-Benz filter. The pre-deploy compressed
backup is `/home/ubuntu/backups/pre-primemotive-20261012T115136Z.dump`.
Rollback the 2026-10-13 follow-up by restoring
`compose-override.yml.backup-20261013` to `compose-override.yml` and recreating
only the backend with the same three Compose files. This returns to the original
Primemotive image while keeping the additive export permission migration
applied. Re-applying the current override requires
`PRIMEMOTIVE_SALES_WEBHOOK_SECRET` to remain in production `.env`.

## 2026-12-26 18:00 UTC: publish to every ready auto parts store (PR #204)

- Images `pubstores-8cfe5070-20261226`, backend and frontend. No migration.
- Backend = `salvswap-e201370a` + 8 compiled files of the eBay multi-store controller, DTO and service (the three live `.js` files matched a build of main `99df37bf`).
- Frontend = the live `automsg` source + the `src` diff of PR #204 (the unpatched source rebuilt all 216 live file names).
- Server dir `/home/ubuntu/realtrackapp-pubstores-8cfe5070-20261226/`; `rollback.sh backend|frontend` returns to `salvswap` / `automsg`.
- Checked after the switch: health 200, site 200, `publish-bulk` without a login 401, no backend errors. Not checked signed in; no real publish yet.

## 2026-12-22 17:28 UTC: AU/UK/DE versions and listing text on Claude Haiku 5.5 (PR #185)

- Live backend and frontend: `haiku-69e2d118-20261222`, built as overlays on `listsite-6d6b83ca-20261222` (41 backend files; frontend = live source plus two files). No migration.
- `mcp/mcp-store-list-tools.js` on the server had a warning text that main does not; the change was merged into the live file, so that text is kept.
- `ANTHROPIC_API_KEY` in the server `.env` was replaced. Previous file: `.env.bak-anthropic-20261222`.
- Rollback: `/home/ubuntu/realtrackapp-haiku-69e2d118-20261222/rollback.sh backend|frontend`. To return to the old key, restore the `.env` backup line before the backend rollback.

## 2026-12-26 18:15 UTC: one inbox for every Fashion store, reply drafts off (PR #205)

- Images `inbox-cb2f84a8-20261226`, backend (healthy 18:15:08) and frontend (18:15:14). Migration `1796000000000` ran on boot.
- Backend = `pubstores-8cfe5070` + 9 compiled files (the 4 changed ones matched a build of main `8cfe5070` in the live image). Frontend = the live `pubstores` source + the `src` diff of PR #205; the unpatched source rebuilt all 216 live files with the same content.
- Test start first, on an empty database and a closed network: healthy, `reply_drafts` defaults to false, the 4 new routes answer 401 without a login.
- Checked live, signed in as a Fashion Admin, reading only: the inbox read all 3 connected Fashion stores (10 questions waiting in 30 days), a question opened, no draft button, "Reply drafts by Claude: off for every store". No drafts row, no store with drafts on, The Fashion Story still on Test run, order poll every minute, no error in the log.
- **Not checked:** a draft for a real question and an answer sent from this page.
- Permissions: `store_workspace.messages.automate` (needed to switch drafts) is still missing on the customised `super_admin` and `admin` roles.
- Server dir `/home/ubuntu/realtrackapp-inbox-cb2f84a8-20261226/`; `rollback.sh backend|frontend` returns to `pubstores` (the new table and column can stay). Next builds go FROM these images. Local frontend source: `F:\apps\.inbox-rel\fe1`.

## 2026-12-26 18:36 UTC: Date Published filter (PR #207)

- Images `datepub-ac444432-20261226` (backend and frontend), built FROM `inbox-cb2f84a8-20261226`. No migration, no config change.
- Backend: 5 compiled files under `dist/src/listings`. Frontend: the live source (`F:\apps\.inbox-rel\fe1`) plus the PR's `src` diff (`F:\apps\.dp-rel\fe`).
- Server folder `/home/ubuntu/realtrackapp-datepub-ac444432-20261226/`; `rollback.sh backend` and `rollback.sh frontend` return to `inbox`.
- Checked after the switch: backend healthy, site 200, new strings served. The filter has not been clicked through in a signed-in browser.

## 2026-12-26 19:05 UTC: item locations and the Fashion warehouse sheets (PR #211)

- Images `whsheets-bd7b4697-20261227`, backend (healthy 19:05:41) and frontend (19:05:59), built FROM `datepub-ac444432-20261226`.
- Migrations on boot: `1793900000000` (item locations, from 2026-12-19) and `1796100000000`. They ran after later ones without trouble: TypeORM picks pending migrations by name. Tested first on a database that already had all migrations of the old image.
- Backend: 11 compiled files (`stock/item-locations.*`, `stock/warehouse-sheet.util`, 2 DTOs, 3 entity files, `stock.module`, 2 migrations). **Left out on purpose:** the PIM Stock Lookup part of `08fef6dc` (`pim.service.js`), `same-part.util` / `store-lists.service`, the Trading liveness pass (PR #58), which are on main and still not live.
- Frontend: the live source (`F:\apps\.dp-rel\fe`) plus 9 files under `src/components/stock`, `src/components/store-lists` and `src/lib` (`F:\apps\.wh-rel\fe`).
- Import at 19:06 UTC: 16,170 items in 5 Fashion warehouses, see [../operations/WAREHOUSE_SHEETS_IMPORT.md](../operations/WAREHOUSE_SHEETS_IMPORT.md#imported-on-production).
- Checked live, signed in as a Fashion Admin, reading only: the Item locations tab, the box on a store's order, the inbox with drafts on for The Fashion Story only. No error in the backend log.
- Server folder `/home/ubuntu/realtrackapp-whsheets-bd7b4697-20261227/`: `before.sql` (warehouse tables before the import), `import.cjs` + `rows.json` (SKU, box, quantity only), `rollback.sh backend|frontend` (returns to `datepub`; the new tables can stay). Next builds go FROM these images.

## 2026-12-26 19:47 UTC: new Fashion orders on the warehouse sheets, every warehouse off (PR #213)

- Images `whorders-27e27ee2-20261227`, backend (healthy 19:47:03) and frontend (19:47:19), built FROM `whsheets-bd7b4697-20261227`.
- Migration on boot: `1796200000000` (two new tables; no existing table changed). Tested first on a database that already had all migrations of the old image.
- Backend: 8 compiled files (`store-lists/warehouse-orders.*`, `google-sheets.client`, `store-lists.module`, `image-drive-sync/google-drive.client`, the migration). **Still left out on purpose:** the PIM Stock Lookup part (`pim.service.js`), `same-part.util` / `store-lists.service`, the Trading liveness pass (PR #58).
- Frontend: the live source (`F:\apps\.wh-rel\fe`) plus 4 files (`F:\apps\.wo-rel\fe`).
- Checked live, signed in as a Fashion Admin, reading only: the page opens, 0 sheets and 0 orders, 3 stores; the inbox opens. No error in the backend log. The photo sync (same Google sign-in code) ran at 19:50 UTC without an error.
- Server folder `/home/ubuntu/realtrackapp-whorders-27e27ee2-20261227/`: `rollback.sh backend|frontend` returns to `whsheets`; the new tables can stay. Next builds go FROM these images.
