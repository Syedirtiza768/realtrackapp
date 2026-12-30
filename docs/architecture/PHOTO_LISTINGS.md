# Photo listings: Image Drive folders become catalogue listings

**Last reviewed:** 2026-12-21 · **Status:** live since 2026-12-21 05:55 UTC; first listing made 06:01 UTC

A folder of part photos in Image Drive turns into a finished listing in the catalogue and
PIM, without a spreadsheet. The AI work runs on the owner's PC with Claude Code (owner
decision 2026-12-21: enrichment is done there, not with server AI keys). The server keeps
the queue, checks every answer and does all writing. Nothing is published to eBay.

## Flow

1. **Trigger: a sheet, not the photos** (owner, 2026-12-25). An automotive sheet uploaded in the
   [spreadsheet pipeline](#sheets) queues the Image Drive folders of its rows. A new photo only
   queues its folder when an uploaded sheet names it; every other folder is `held`.
2. **Pick-up.** Windows Task Scheduler runs `tools/photo-listings-worker` every five
   minutes. It claims folders by when their latest photo was added, newest first; for photos
   copied from Google Drive that is when they were put there (`photo_listing_jobs.added_at`). An empty queue costs one request and no AI.
3. **Sticker.** The worker decodes QR codes and barcodes at full size. Our white sticker
   holds the SKU (`BU1-17425`) and usually the part number. When no code is readable and we have
   an item with this number, Claude reads the sticker first (`prompts/labels.md`). For a number we
   do not have, the part is new: the sticker is read in the enrichment run, so it takes one run.
4. **Lookup.** The server says whether each SKU already has a listing for this part. If all
   do, the folder is finished without further AI.
5. **Enrichment.** For the rest the server searches eBay for the number, and Claude looks at
   all photos and fills a fixed answer format (`prompts/enrich.md`, `schemas.mjs`). It may search
   the web only when the vehicles are not settled yet (see Vehicles).
6. **Checks and writing.** `PhotoListingsService.decide` creates the listing, adds photos to
   an existing one, or puts the item under review.

## Sheets

`POST /api/pipeline/upload` emits `pipeline.sheet-uploaded`; `PhotoListingsService.onSheetUploaded`
reads the rows (`sheet.ts`) into `photo_sheet_rows` (migration `1795800000000`, which also puts
folders still queued on hold). A row needs a SKU or a part number. Its folders are found by the
sticker read earlier, else by the part number (the sheet's, or the catalogue's for the SKU).

- The pipeline run itself is unchanged. The folders are claimed only after it ends (or after six
  hours), so the photo pass writes last.
- Rows with no photos stay `waiting`; arriving photos link and queue them. Only rows uploaded from
  now on are known.
- A newer sheet replaces the rows of the same SKU (or part number, without a SKU). When all rows of
  a folder name SKUs, other items in it are left alone.
- A filled cell wins (title, brand, part type, placement, price, quantity, condition, vehicles, a
  description of 120 characters or more). A blank cell blanks nothing. All cells go to Claude.
- An existing listing is rewritten in catalogue, `listing_records` and PIM. Price and quantity change
  only when the sheet gives them. **Nothing is sent to eBay**, also for a live listing.
- A sheet part number that differs from the one on the part puts the item under review.
- Each row keeps the listing as it was at upload (`before`).
- The "Add older folders" button is gone from the page; its API still queues held folders.

### Sheet download

"Download pipeline sheet" on Image Drive (`GET /api/photo-listings/pipeline-sheet?q=&from=&to=`,
`image_drive.view`, `pipeline-sheet.ts`) writes the GridX upload columns plus `Drive Folder`,
`Filled From`, `Already Listed` and `Status`. Only `Part Number` and `SKU` are filled.

- Folders: every one the page's search or sync dates match (all without a filter), processed ones too.
  `Status` says where photo processing stands. A folder without a number has a blank `Part Number`.
- SKU: the ones read from the stickers (one row each), else the catalogue's when exactly one SKU
  has the part number, else blank. A catalogue SKU is a match by number, not a reading of the part.
- The upload refuses this sheet (recognised by its `#INFO` notice) while a row has no SKU, Price or
  Description: the pipeline would otherwise overwrite that SKU's listing with price 0. The check is
  lost if the rows are copied into another file.

## Outcomes

| Outcome | When |
|---|---|
| `created` | New SKU, part identified. One `catalog_products` and one `listing_records` row (US), `ready` when nothing is left to fix, otherwise `draft` with the reasons |
| `existing` | The SKU already has a listing with the same part number. Photos are added only when the listing has none, or was made here, and is not live on eBay |
| `review` | No readable SKU, part not identified, number and folder disagree, or **the SKU already belongs to a different part**. Nothing is written until a person decides |
| `dismissed` | A person closed the review |

Without a sheet row, an existing listing's text, price and category are never changed here.

## Rules

- **One folder can hold several items** of the same part number, each with its own SKU
  sticker. Each gets its own listing and its own photos. A sticker Claude found but
  did not describe goes to review, so no item disappears.
- **Same part photographed twice** shows as copies of a file name (`photoSeries`). With fewer
  QR codes than series, Claude also reads the stickers, so no item is missed.
- **Other part numbers** must be on the part itself. The number of the part for the other
  side (8R0827280 for 8R0827279) is removed in code.
- **Same part** (`samePart`): letters and digits only, O = 0, I = 1, and up to three extra
  characters on the longer number (31357757 / 31357757AA).
- **Title:** the app's structure (`buildStructuredEbayTitle`): years, make, model, position,
  part, number, "OEM Used".
- **Price:** $93.99, the house price, or what other sellers ask for the same used part when that
  is higher: the median of three or more sellers, else the lowest of one or two. Never lower,
  because prices include worldwide shipping. When Claude picked fewer than three comparables,
  used listings that show the number in their title count too (no sets, pairs or damaged ones).
- **Category:** the one comparable eBay listings use; when nobody else sells the number, the
  one most sellers use for the brand and part name (`votedCategory`). If they disagree, the
  app's resolver guesses and the listing stays a draft with "Check the eBay category".
- **Vehicles:** always as rows of our copy of eBay's vehicle list (MVL), found in this order (owner, 2026-12-21: MVL first, Claude only when that finds nothing):
  1. *eBay titles.* The list has no part numbers, so `vehiclesFromTitles` takes the models other sellers name for the number: a model counts when two independent sellers agree. All our own older titles are one voice; titles this feature wrote are none. Models that are ordinary words in parts titles (`WORD_MODELS`: Chevy, Volt, Spark …) are not read from titles.
  2. *The number itself.* `carCodeVehicles` knows the codes that name a car (`4L0` Audi Q7, `C1BB` Ford Fiesta). Only codes that matched what sellers list for our parts are in the table; `1K0`, `8P0`, `8E0` and the like went into many cars and are left out. For Volkswagen group body parts this comes before Claude; for electronics and engine parts, which cars share, after it.
  3. *Claude while describing the part*, from the photos, the listings and a web search.
  4. *A search of its own* for listings that still have none (`prompts/vehicles.md`): Claude gets the number and the model names it may use, and says for each vehicle whether a page, the same number with another suffix, or only the number supports it. One search per part number, shared by all its items; two tries at most.
  Whatever the source, only models and years that stand in the list are written. `vertical_attributes._photoVehicleBasis` says `vehicle list` or `Claude`; why nothing was found is in `photo_listing_items.data.vehicleSearch.done`. The first vehicle is named in the title. No vehicle is better than a guessed one. Model names are spelled as the list spells them ("Sierra 2500HD" = "Sierra 2500 HD"); trailing trim words are dropped when the list has only the shorter model ("Continental GT" = "Continental"). A make the US list lacks (Citroën from 2020) stays empty.
- **Listings already made** go through steps 1, 2 and 4 as well (`vehicles/claim`, before new folders): those without vehicles, and once those from before the list came first. Title, vehicles and status change; description, price, category and photos do not. A title a person changed is kept, and a published listing is never touched.
- **Older listings found in a photo folder** (`existing`) without vehicles get them the same way since 2026-12-21 (owner), with one eBay search per number. Only the vehicles are written: their title, price, description and photos stay as they are. Not when they are or were on eBay. First run 2026-12-21: 228 of 242 filled (195 from the vehicle list, 33 by Claude), no title changed; 14 whose old title names another car went to the owner as a list.
- **Shipping profile:** `BLAP shipping policy N KG` from the estimated packed weight, 3 kg at
  least. Return and payment profiles, location (Dubai, AE) and team (Team Studio) are the
  ones the import pipeline uses.
- **Description:** facts from the photos in the pipeline's page layout. Sentences about our
  stickers, folders or sources are removed in code (`buyerText`).
- **Text file:** a `.txt` in the part folder is kept in `image_drive_folders.notes` and given
  to Claude as information about the part.
- **PIM:** new products are synced within half a minute (`PimService.syncCatalogProducts`);
  readiness scores follow with the nightly analysis.
- **New photos later** queue the folder again. Known SKUs only get the extra photos, without AI. The PC
  remembers what it read per folder (`data\seen`), so only the new photos are downloaded.

## Google Drive date

The studio sorts its Drive by shift and day (`STUDIO IMAGES/MORNING SHIFT/14 DEC 2026/<part number>/`).
`photo_listing_items.production_days` holds the day folders of an item's photos
(`production-days.ts`, set whenever a folder is finished; migration `1795100000000`). It is the
folder's day, not the upload day: in 403 of the folders they differ, by up to 21 days. A part folder can
hold units photographed on different days; an older listing, of which only the sticker was read,
gets the latest day before it entered the catalogue.

PIM filters by it: **Google Drive from / to** (`driveFrom`, `driveTo` on `/api/pim/products`, its
facets and exports), with the column "Google Drive date" shown while the filter is on and in the
CSV export. Items under review have no product yet and are not in PIM.

## Safety

- The worker key (`PHOTO_LISTINGS_WORKER_TOKEN`, 32 characters or more) opens only
  `/api/photo-listings/worker/*`. Those routes are closed while it is empty.
- Every claim has its own token. If photos arrive while a folder is being worked on, the
  old answer is refused and the folder is done again.
- Claude gets the tools `Read` and `WebSearch` only, no settings and no connectors, and
  runs in a folder that holds one job.
- Its answer is data: photo ids, eBay ids and SKUs are checked in the worker and again on
  the server, and text is escaped.
- Limits: 300 Claude runs a day (`aiCallsPerDay`; the owner's PC is set to 3,000), 3,500
  eBay searches a day (eBay gives the whole app 5,000, renewed at 08:00 UTC; a new part takes one
  or two). When they are used up, the queue waits for the next day.
- The runs use the owner's Claude plan, which their own work shares. Claude Code reports with every
  run how full its limits are; at 85% of the 5-hour or 90% of the weekly limit (`planLimits`) the
  worker takes no more folders until that limit is renewed, and the page says until when.
- Three failed attempts mark a folder failed. A signed-out Claude or a reached limit gives
  the folder back without counting, and the page says what to do.

## Page and API

`/auto-parts/image-drive/listings` ("Listings from photos", linked from Image Drive):
review with editable SKU, part number, brand and part; made, already listed, dismissed and
failed; and **Add older folders** for folders uploaded before this existed.

| Method | Path | Permission |
|---|---|---|
| GET | `/api/photo-listings/summary`, `/items`, `/failed` | image_drive.view |
| POST | `/api/photo-listings/queue-existing`, `/failed/retry`, `/items/:id/resolve` | listings.create |
| POST | `/api/photo-listings/worker/…` (`claim`, `jobs/:id/…`, `vehicles/claim`, `vehicles/:id/result`, `heartbeat`) | worker key |

Tables: `photo_listing_jobs` (one per folder), `photo_listing_items` (one per SKU found, with
the full answer in `data`). Migration `1794400000000`.

## The PC

```
powershell -ExecutionPolicy Bypass -File tools\photo-listings-worker\install.ps1 -TokenFile <file with the worker key>
```

Installs to `%LOCALAPPDATA%\OmniPhotoListings` and creates the scheduled task "Omni photo
listings". Run it again to update; `-Uninstall` removes the schedule. Settings are in
`data\config.json` (`model`, `effort`, `aiCallsPerDay`, `parallel`, `minFreeMemory`,
`planLimits`), the log in
`data\worker.log`. It needs Node 22 or later and a signed-in Claude Code (`claude`), and runs
while the user is signed in to Windows.

**Pace.** Up to eight folders at a time (`parallel`); each slot takes the next folder as soon as
its last one is done. A folder takes about 45 seconds, nearly all of it waiting for Claude (about
230 MB of memory per run). Below 1.2 GB of free memory no further folder is started. A run lasts
53 minutes, so the next scheduled one follows within a minute or two. On 2026-12-21 this went from about
100 folders an hour (two at a time, in lockstep) to about 600; the Google Drive copy brings in about 440.

## Measured on 2026-12-21

- 48 random folders: 26 stickers readable by code, 22 only by eye. Two folders held two items.
- Of 26 SKUs read by code, 19 had the right listing and 7 had none.
- Haiku 5.5 on six folders: SKU, number and part right in all; about one minute each.
- Two of four other SKUs checked by eye (BU1-17425, BU1-17673) carry a different part in the
  catalogue than on the shelf. Those go to review.
