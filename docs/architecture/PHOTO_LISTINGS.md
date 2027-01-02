# Photo listings: Image Drive folders become catalogue listings

**Last reviewed:** 2026-12-30 · **Status:** live since 2026-12-21 05:55 UTC; first listing made 06:01 UTC

A folder of part photos in Image Drive turns into a finished listing in the catalogue and
PIM, without a spreadsheet. The AI work runs on the owner's PC with Claude Code (owner
decision 2026-12-21: enrichment is done there, not with server AI keys). The server keeps
the queue, checks every answer and does all writing. Nothing is published to eBay.

## Flow

1. **Trigger: a sheet, not the photos** (owner, 2026-12-25). An automotive sheet uploaded in the
   [spreadsheet pipeline](#sheets) queues the Image Drive folders of its rows. A new photo only
   queues its folder when an uploaded sheet names it; every other folder is `held`, and only its
   [stickers are read](#stickers-of-folders-on-hold).
2. **Pick-up.** Windows Task Scheduler runs `tools/photo-listings-worker` every five
   minutes. It claims folders by when their latest photo was added, newest first; for photos
   copied from Google Drive that is when they were put there (`photo_listing_jobs.added_at`). An empty queue costs one request and no AI.
3. **Sticker.** The worker decodes QR codes and barcodes at full size, and once more blurred and
   shrunk when no SKU was found (the printer leaves gaps in the dots). Our white sticker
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

## Stickers of folders on hold

The downloaded sheet needs the SKU before anybody uploads a sheet, so the worker reads the stickers of
`held` folders too (`FolderStickersService`, `worker/stickers/claim`, `…/:id/result`, `…/:id/release`).
Nothing else happens: no item, listing, review or eBay search, and the folder stays on hold.

- When: photos of the folder are newer than the last reading, or than the items found when it was
  processed, and the last photo is five minutes old. Newest folders first, before other work.
- How: codes first. Photos added more than six hours apart are separate units (`photoBatches`): the same
  part number that comes in months later lands in the same folder. Claude (`prompts/labels.md`) looks
  only at batches whose codes name fewer items than were photographed. It shares the daily AI limit and the plan pauses.
- Result: `photo_folder_stickers.skus` (migration `1796600000000`); `read_through` is the newest photo
  read, so later photos are read alone and add to the SKUs. A folder that fails is tried three times.
- Only folders with photos from 2026-12-25 on (`READ_SINCE`). The older ones on hold, about 4,100,
  would cost a large part of the Claude plan; move the date back to read them.

## Sheets

`POST /api/pipeline/upload` emits `pipeline.sheet-uploaded`; `PhotoListingsService.onSheetUploaded`
reads the rows (`sheet.ts`) into `photo_sheet_rows` (migration `1795800000000`, which also puts
folders still queued on hold). A row needs a SKU or a part number. Its folders are found by the
sticker read earlier (items or `photo_folder_stickers`), else by the part number (the sheet's, or the catalogue's for the SKU).

- The rows are [finished on the server](#finishing-an-uploaded-sheet) at the end of the pipeline run. Folders
  with rows left over are claimed by the PC after the run ends (or after six hours).
- Rows with no photos stay `waiting`; arriving photos link and queue them. Only rows uploaded from
  now on are known.
- A newer sheet replaces the rows of the same SKU (or part number, without a SKU). When all rows of
  a folder name SKUs, other items in it are left alone.
- A filled cell wins (title, brand, part type, placement, price, quantity, condition, vehicles, a
  description of 120 characters or more). A blank cell blanks nothing. All cells go to Claude.
- `Weight Major` (kg) replaces the estimated weight. The shipping policy itself is set by the pipeline run
  from the same column and is not changed by the photo step.
- An existing listing is rewritten in catalogue, `listing_records` and PIM. Price and quantity change
  only when the sheet gives them. **Nothing is sent to eBay**, also for a live listing.
- A sheet part number that differs from the one on the part puts the item under review.
- Each row keeps the listing as it was at upload (`before`).
- The "Add older folders" button is gone from the page; its API still queues held folders.

### Sheet download

"Download pipeline sheet" on Image Drive makes the sheet of **one or two dates**, then downloads by itself
(`PipelineSheetBar.tsx`). Without dates, or with more than two days, the page asks for them and the API answers 400
(`oneOrTwoDays`). A search narrows the sheet further. The date is the photo's Google Drive day folder, else the day it was uploaded ([`PHOTO_DATE`](IMAGE_DRIVE_GOOGLE_SYNC.md#date-filter-and-summary)).
A person checks and completes the sheet and uploads it in the pipeline.

- **Only photos of those dates count:** they alone are read, make rows and give the image links (`onlyDays`). When an
  uploaded row is finished, older photos of the same item are added to the listing, unless the person changed the links.
- **Prepared at the end of the day:** `PhotoDraftsService.prepareDay` queues the Pakistan day and the three before (late photos) at 21:15, 22:15, 23:15 and
  00:15 (switch `PHOTO_DRAFTS_DAILY=off`). Photos usually stop at about 21:00; each run reads only what is new. A date
  shows "ready to download without waiting" on the page once it is done.
- **Nothing is paid for twice:** read photos are kept by id (`read_ids`), and items and rows by SKU (`facts`, `drafts`).
  New photos of a known item are read once and join its row (`addFacts`, `draftOf`). A row uploaded again with the same
  facts about the part reuses Sonnet's answer; price, quantity and photos may change (`finishedBefore`, `samePartCells`).
- **SKUs exported before stay in later sheets**, with the dates in `Exported Before`. After an upload the row shows what
  the person wrote then (`writtenBefore`), and still counts as written by a person.
- **Each SKU is in the file once** (`onePerSku`). The same part in several folders becomes one row, folders joined by
  " | ". Of different parts only the one whose sticker names its number keeps the SKU; else both are blank with a note.
  The upload refuses this sheet when a SKU is in it twice (`repeatedDriveSheetSkus`).

`PhotoDraftsService` (switch `PHOTO_DRAFTS=off`, `PHOTO_DRAFTS_PARALLEL`, default 6) does this per folder:

1. **Photos** (`photo-facts.ts`): Claude Haiku 5.5, medium effort, reads our stickers (SKU), the part number,
   brand, part, position, condition, color, material and weight. While this is on, the PC worker no longer
   reads the stickers of folders on hold. It looks at the picture the public link shows (`getShownImage`), not at the
   stored file, which an older upload may have replaced. The server also decodes the QR code and barcode of our sticker
   (`photo-codes.ts`, `zxing-wasm` from `node_modules`, nothing is downloaded at run time). Print and code agree: the
   SKU is certain (`skuFromCode`). They differ: Haiku reads a close-up of the sticker (`settleDoubts`). If that says
   what the code says, the print was misread. If it says the same as the first reading, the sticker is faulty: the
   print is used and Check asks for a new sticker, unless only look-alike digits differ (0 and 8): those are misread
   twice, so the code is used and Check asks to compare. Otherwise the SKU stays open and Check names the options.
2. **eBay, one Browse search per number** (`lookUp`): titles, prices with shipping, descriptions, categories and
   the item specifics other sellers filled in come from the same call (`EXTENDED,ASPECT_REFINEMENTS`).
3. **Row** (`sheet-draft.ts`): Haiku combines both. Vehicles must exist in the MVL, and a vehicle taken from a
   listing needs a listing that shows the number.

**The queue** is `photo_folder_stickers.wanted`: the photos somebody asked for (`want`). `claimWork` hands out only those
still unread: not in `read_ids`, and either newer than the folder's newest listing item, or of a day of which no photo
was read or is in a listing with a part name. A folder holds one unit per day it was photographed, so a listing of one
unit says nothing about the others (until 2027-01-02 their photos counted as read, and the rows stayed blank). One
reading takes up to 40 photos; the rest stay unread and follow in the next. `finish` keeps in `wanted` only photos that pass this same rule (`UNREAD_PHOTOS`), so
photos asked for during the reading stay, and a folder processed from a sheet, or whose photos were deleted or moved,
leaves after one pass. The two must stay in step, or a folder is claimed without end and holds up the others. To have a
folder read again by hand, filling `wanted` is therefore not enough: its photos must count as unread. Without facts
`finish` leaves the rows on record (`drafts`) as they are.

When the day's searches are used up (3,500 for this feature) rows are made from the photos alone and looked up after
the reset at 13:00 Pakistan time. Measured on 40 folders: 65 s with 24
at a time, 105 s with 10, about $0.0043 each.

- **Price** is the middle price of three or more eBay sellers, else the lowest, shipping included (`ebayPrice`),
  also when it is below the house price of $93.99. When eBay has none: the house price. **Check** says which, and what
  the catalogue has now.
- **The number names the part:** two or more listings of the same number that agree decide the part name; the photos
  decide only without them (owner, 2027-01-02: part number first, then the photos).
- **One number, one price:** rows of the same number and condition take the price most sellers stand behind, and fill
  each other's blank vehicles, brand, weight and category (`alikePerNumber`). Uploaded values stay.
- **The catalogue fills nothing** (owner, 2027-01-02): the sheet corrects the catalogue, not the other way round. It is
  asked only whether the SKU is listed, for the quantity of a sold item, and for what an upload would replace.
- **SKU:** only from stickers, one row each, also when the catalogue has another part under it; Check then names that
  part, because the upload writes over it.
  A blank row is added while photos are unread or when no sticker was found.
- **Stickers that are hard to read** (2026-12-31): the label printer leaves a thin white line through the number, so an
  8 looks like a B. After the hyphen there are only digits, so a B there is read as 8 (`stickerSku`). When Haiku is
  still not certain it lists what the sticker may say (`PhotoFacts.skuOptions`), and the sheet settles it (`settleSkus`):
  a SKU is filled in only when one option is left, because no other sticker has it, the catalogue has no other part
  under it, and it lies between clear SKUs of the same days (within 3 on both sides). Check always says
  so. Otherwise the cell stays blank and Check names the options.
- **A unit without a clear sticker is kept** beside the other units of its folder (`readFacts`, `addFacts`), with its
  photos and facts. Its Check names the folder's other SKUs, because it can also be more photos of the same item.
- **Check** lists what a person should look at. `Filled From`, `Already Listed` and `Status` are information.
- The column order is the owner's (2026-12-31, `DRIVE_SHEET_HEADERS`), SKU first; the pipeline's sample sheet follows it.
  Uploads find columns by name: the first heading that contains it. Sheets in the older order still upload.
- What was downloaded is kept per row (`photo_folder_stickers.issued`), so the upload knows which cells a person
  changed.
- The upload refuses this sheet while a row has no Part Number, SKU, Price, Quantity or Description, and names
  the rows: the pipeline would otherwise overwrite that SKU's listing with price 0. It also refuses it while rows
  are hidden (a filter), because hidden rows are not imported. The sheet is recognised by its `#INFO` notice, or
  by the headings `Drive Folder` and `Filled From` when the notice was deleted.
- **It may be saved as `.xlsx` or CSV.** Cells of a CSV stay text (`readUpload`, and `scripts/lib/read-upload.mjs`
  for the script, keep both in step), so part numbers keep leading zeros. Prices such as `$1,250.00` and `95,50`
  are understood (`amount`). A typed SKU may be lower case.
- **The sheet's photos are the listing's photos:** for its rows the pipeline adds nothing from Image Drive
  (`syncPipelineImageDrive`), because a folder may hold several items and a person may have removed photos.
- **A typed SKU stays with its item:** the next sheet finds it by the photos (`withTypedSkus`) and shows no second,
  blank row.

### Photos by sticker SKU

The pipeline finds photos by folder name or linked part number (`syncPipelineImageDrive`). Folder names are typed by
hand, so `StickerPhotosService` (`backend/src/storage/sticker-photos.service.ts`) finds the rest by the SKU read from
the photos: `photo_folder_stickers.facts`, and `photo_listing_items` whose SKU came from a sticker or its QR code.

- **Only for rows without any photo**, after the folder name, and not for rows of an Image Drive sheet.
- **A part number must agree** (`samePart`, O = 0), because a sticker can be misread and a SKU can be on two parts.
  When one side has no number, the SKU must have been seen in one folder only.
- **Only the photos of that item** are taken, not the whole folder.
- **Stickers read later:** `FolderStickersService.saveFacts` calls `fillMissing`, which gives the photos to pipeline
  listings of those SKUs that are not on eBay and still have none (listing and catalogue), and corrects the job's
  `imageDrive.imageCoverage`. The job's output file is not rewritten.
- It reads nothing itself: a folder whose stickers were never read stays unmatched until they are.

### Finishing an uploaded sheet

After the import and before the job is `completed`, `SheetFinishService` finishes each row of an automotive US
upload (switch `SHEET_FINISH=off`, `SHEET_FINISH_PARALLEL` 5, `SHEET_FINISH_MAX_ROWS` 1000; the wizard shows
"Finishing listings (12 / 170)"). Claude Sonnet 5.6, medium effort, gets the row with the person's changes marked, four photos,
the eBay listings of the number, the category's item specifics (Taxonomy) and the model names of the MVL. Code then:

- keeps every cell a person changed, and leaves out vehicles they removed;
- writes a vehicle only when it is in the MVL and is confirmed: by the person, by the part number, by a listing
  that shows the number, or as a sister model of a confirmed car in the same years (S430 beside S600, `splitVehicles`).
  The rest goes into the row's reasons as "May also fit";
- keeps only item specifics the category knows, with allowed values, and part numbers that were in the evidence;
- builds the title (80 characters at most, `composeTitle`) and the HTML page (`finishedDescription`), all text escaped;
- saves catalogue, `listing_records` (`ready`, or `draft` with reasons) and PIM, and writes the same into the job's output file.

All item specifics are kept in `vertical_attributes._itemSpecifics` and sent when the listing is published, on
English-language sites. A column edited later wins over the stored value. Finished rows are skipped by the optimizer and the
PC worker. A row that fails (no credit, refusal, error) keeps the pipeline's listing and goes the old way.
Nothing is sent to eBay. Measured: 14 rows in 33 s, about $0.055 each.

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
| GET | `/api/photo-listings/pipeline-sheet`, `/pipeline-sheet/progress` | image_drive.view |
| POST | `/api/photo-listings/pipeline-sheet/prepare` | image_drive.view |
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
