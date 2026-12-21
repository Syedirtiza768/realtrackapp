# Product Information Management (PIM)

**Added:** 2026-12-13 · **Route:** `/auto-parts/pim` · **API:** `/api/pim` · **Module:** `backend/src/pim/`

For warehouse availability, intake metadata, engine inspections and eBay draft review, open [PIM Operations](AUTOMOTIVE_PIM.md).

## Purpose

One place to hold the auto-parts product master, find any product fast, and answer three
questions about every product without reading it by hand or spending AI tokens:

1. **Is it a sellable eBay listing?** Each product is `ready`, `optimize` or `blocked`, with the reasons.
2. **What is missing or wrong?** Gaps (missing data), anomalies (data that contradicts itself or its peers) and eBay checks.
3. **What can be filled in from data already here?** Enrichment suggestions, applied only on request.

The source is a PIM export, `pim_products.json`: a JSON array with one product per line and
17 fields (`sku`, `title`, `description`, `brand`, `category_id`, `category_name`, `mpn`,
`car_make`, `price`, `currency`, `quantity`, `images`, `item_specifics`, `source`,
`enrichment_source`, `created_at`, `updated_at`). The December 2026 export is 2.8 GB and
holds 103,469 products, all with a distinct SKU.

## What the export looks like (measured 2026-12-13)

- 2.5 GB of the 2.8 GB is description HTML: 89,711 products carry a full eBay listing page
  (up to 104 KB each, 92 distinct store templates). The text about the part itself is
  about 23 MB in total.
- `item_specifics` comes in three shapes: `[{Name, Value, Source}]` (83,078 products),
  `[{Aspect: [values]}]` (4,366) and `[{name, value}]` (9). 16,016 products have none
  (`[]` or `[{}]`). Names appear in English, German, Italian, French and Spanish.
- Two sources: `csku` (81,409 products, listings taken from eBay stores) and `vendor`
  (22,060, supplier feeds such as FEBEST and STELLOX).
- Vendor rows put OE cross-references with the car maker's name in `mpn`
  (`TOYOTA 04465-02061, …`) and the supplier's own number in the MPN item specific.
- There is **no** condition field, no fitment (compatibility) list, no shipping or return
  policy, no weight or dimensions, no cost price and no record of which store a SKU is
  live on. The overview page lists these under "Not in the source data".

## Storage

Migration `1793100000000-CreatePimTables`. All tables are new; nothing existing changes.

| Table | Holds |
|---|---|
| `pim_products` | One row per SKU: source fields, derived fields, quality score, eBay status, search document |
| `pim_product_part_numbers` | Every part number, normalized to upper-case letters and digits, with its kind (`mpn`, `mpn_spec`, `oem`, `interchange`, `superseded`, `upc`) |
| `pim_product_specifics` | Item specifics as rows, with canonical English names and the name as written |
| `pim_product_issues` | One row per finding, with what the rule found (`detail`) |
| `pim_enrichment_suggestions` | Proposed values with rule, confidence and status (`pending`, `applied`, `rejected`) |
| `pim_analysis_runs` | Each analysis run and its digest (`summary` jsonb) |
| `pim_import_batches` | Each import run and its counts |

After the full import the tables take about 900 MB including indexes (`pim_products` 610 MB).

### What is not stored, and why

The description HTML is **not** stored. The importer keeps the text that is specific to the
product (`description_text`), a fingerprint of the store template (`description_template`),
the original length (`description_len`), the length of the part-specific text
(`description_unique_len`) and policy flags (`description_flags`). Storing the HTML would
add 2.5 GB of repeated template CSS to a production database whose disk was 86% full in
November 2026. The export file remains the record of the original HTML.

Template text is recognized by repetition: pass 1 of the import counts each block of
visible text across a third of the HTML descriptions, and a block seen in at least 0.1%
of them (bounded to 8–25 documents) is template. Plain-text descriptions repeated 10 or
more times ("steering tie rod", 283 products) count as generic too.

### Derived columns

Filled by `pim-normalize.ts` from the title, the specifics and the source:
`category_leaf` / `category_root` / `category_depth`, `image_count`, `image_hosts`,
`specifics_count`, `part_type` (Type specific, else a known part-type phrase of two or more
words in the title), `placement`, `country_of_origin`, `item_condition` (from the title, or
`new` for the vendor source) with `condition_basis`, `make`, `year_from` / `year_to`,
`vin`, `donor_id` (PartOut ID), `locale`, `part_numbers`, `primary_part_number` (the MPN
item specific if present, else the first number of `mpn`).

### Indexes and search

`search_tsv` (weighted full text: SKU, part numbers and title first, then brand, make, part
type, category and number, then specific values, then description text) and `search_text`
(lower-cased SKU, title, brand and number) are kept by trigger
`trg_pim_products_search`. The trigger only fires when one of those columns is written, so
an analysis run that updates every score does not rebuild the search document.

A search matches in three ways, each with its own GIN index, combined with OR:

1. words, stemmed (`search_tsv`, `websearch_to_tsquery`: quotes and `-word` work);
2. any fragment of SKU, title, brand or number (`search_text`, trigram);
3. a part number in any notation (`part_numbers` array, exact after normalization:
   `A 202 626 07 11` and `32-10-6-784-716` find `A2026260711` and `32106784716`).

If nothing matches, the search runs once more with trigram word similarity (typo
tolerance) and the response says `fuzzy: true`. Results rank on the title, with a bonus
when the title holds every word. Measured on 103,469 products locally: 20–90 ms for
typical queries, about 300 ms for a brand name that matches 14,000 products.

Other indexes: btree on brand, category id, source, make, part type, price, primary part
number and (eBay status, quality score); GIN on `issue_codes` and `specifics`.

## Products list filters (2026-12-14)

The products list (`/auto-parts/pim?tab=products`) has the filters SellerPundit's PIM offers, where the data allows:

- **Title** — every word must appear in the title, case-insensitive.
- **SKU** and **Part number** — exact, case-sensitive matches. Part number is the `mpn` column.
- **Brand** and **Category** — text contains, case-insensitive. Category matches the full name or the leaf. The dropdowns still give exact values.
- **Price** and **Quantity** — from and to, both ends inclusive.
- **Created** — the day the product entered PIM (`imported_at`), both ends inclusive. This is the import date, not the eBay listing date.
- **Not listed on any eBay account** — `live_listings = 0`.

Backend tests: `backend/src/pim/pim.service.filters.spec.ts`.

### List controls (2026-12-14)

- **Views:** Catalogue (default columns: brand, price, qty, photos, quality, status, findings) and Listing (SKU, price, qty, listed on, status, source, created, updated). URL `view=listing`.
- **Columns:** the Columns menu shows or hides any column. The choice is kept per view in the browser (`pim.products.columns.v1`). Thumbnails are in the Product column.
- **Sorting:** click a heading (SKU, Product, Price, Qty, Quality, Created, Updated). The first click uses the column's first direction, then the arrow toggles it.
- **Selection:** tick rows or the page header. Copy SKUs or export the selection (this page only). The selection is cleared when the filters, sort or page change.
- **Copy SKU:** the copy button next to each SKU. If the browser refuses the clipboard, a "Copy failed" message appears for a few seconds.
- **Columns menu:** closes on a click outside it or on Escape (2026-12-14 fix).
- **Paging:** rows per page (25, 50, 100, 200) and page numbers with the current page marked.
- **CSV export:** `GET /api/pim/products/export.csv` writes every product matching the filters, in id order, up to 100,000 rows, with a byte-order mark for Excel. Formula-like text is prefixed with an apostrophe. Backend tests: `backend/src/pim/pim.service.export.spec.ts`.

Not built: the column-level Image column (thumbnails are shown in the Product column instead).

## Source picker and stock source (2026-12-14)

- **Source picker** (products list): filters `pim_products.stock_source`, the business bucket of each product. Options (until 2026-12-21 a fixed list, now the table `pim_stock_sources`, see below): New vendor, Used vendor, AKAA Own Stock, Blackline Owned Used, 600-car inventory, any source staff add, and Not assigned (NULL). All four buckets and Not assigned are always listed; a bucket with no products shows 0. The picker is built from `STOCK_SOURCE_OPTIONS` in `PimProductsTab.tsx`, and the backend accepts the same values (`PIM_STOCK_SOURCES`, `PimFilterDto.stockSource`).
- **Rule used to fill it** (run on production 2026-12-14, one transaction, no AI): superior_600_batch1 products matched by SKU, and FEBEST brand, → New vendor; NAPA brand and new condition → AKAA Own Stock; used → Blackline Owned Used; other new → New vendor. Result: 83,907 Blackline Owned Used, 31,465 New vendor, 737 AKAA Own Stock, 7,165 not assigned (7,152 with no condition, none of them FEBEST, and 13 remanufactured). No product matched the 600-car rule: no text, import row or live-listing field mentions 600 cars.
- **Feed:** the old `source` values (csku, vendor, catalog-db, febest-folder) keep their meaning. The table and the CSV call the column "Feed". The API still accepts `source`.
- **CSV export:** gains a "Stock source" column after Feed.
- **Not deployed.** Production has the column and the values, but the live Source picker shows feed names until a release. Migration `1793500000000-AddPimStockSource` adds the column with IF NOT EXISTS.
- **Unused:** `catalog_products.pim_stock_source` (created by migration `1793400000000-AddAutomotivePim`) is empty and not read by the PIM.

## Editable stock sources and vendors (2026-12-21)

- **Sources** live in `pim_stock_sources` (not a code list). Five are built in and locked: New vendor, Used vendor, AKAA Own Stock, Blackline Owned Used, 600-car inventory. The daily catalogue sync writes these names, so they cannot be renamed or deleted; staff add more with **Manage sources**.
- **Vendors** live in `pim_stock_vendors`, one list per source ("which new vendor, which used vendor"). A vendor name is unique within its source, ignoring case. Built-in sources take vendors too.
- **On the product:** `pim_products.stock_source` and `stock_vendor` hold the NAMES. Renaming a source or vendor rewrites its products in the same transaction. A vendor needs a source; clearing the source clears the vendor.
- **Picker:** Source lists every source (0 where empty). Choosing one shows a **Vendor** picker (its vendors with counts, and "No vendor"). Counts in the Vendor picker are totals for the source, not narrowed by other filters.
- **Assigning** (`pim.manage`): **Set source / vendor** on the ticked rows (at most 1,000) or on everything matching the filters. The filtered form must send the count shown (`expectedCount`); a different count is refused so a changed filter never rewrites another set. A request with no filter at all is refused. A new vendor name is created under the chosen source.
- **Deleting** a source or vendor is refused while any product uses it (a source also while it has vendors).
- **Clear:** removes source and vendor; the next daily sync may fill the source again by its rule (it never sets a vendor).
- **Sync:** the daily catalogue to PIM sync fills `stock_source` with `coalesce(existing, rule)`, so an assignment is never overwritten. It never sets a vendor.
- **Not built:** a vendor column or editor inside the product drawer; vendor values from imports; per-user history of who changed what (the server log records each assignment).
- Code: `backend/src/pim/pim-stock-sources.service.ts`, `PimStockManager.tsx`, `PimStockAssign.tsx`. Tests: `pim-stock-sources.service.spec.ts`, `pim-stock-sources.int.spec.ts`, `pim.service.filters.spec.ts`.

## Export for eBay Seller Hub (2026-12-15)

The Products tab has an **Export for eBay Seller Hub** button next to **Export CSV**. It downloads a zip of upload-ready listing files for Seller Hub (Reports → Uploads → Upload template).

**What goes in**
- The products matching the current filters, or the selected rows (at most 1,000).
- Up to the export cap of 100,000 products and 100 files per download.

**Rows and columns** (layout of eBay's Motors category template):
- One `Add` row per product on eBay Motors, priced in USD. It carries the SKU, category id and name, title (cut to 80 characters), price, quantity, condition id (new 1000, remanufactured 2500, used 3000), FixedPrice / GTC, and the description.
  - The description is the stored HTML, or plain text wrapped in `<p>`. Line breaks are flattened so each row stays on one line.
- Item location, and the shipping / return / payment policies of the chosen store (see **Store and policies** below).
- **Item specifics:** one `C:` column per specific name, for the 120 most common names among the exported products. Brand, Manufacturer Part Number, OE/OEM Part Number, Type, Placement on Vehicle and Country of Origin always come first. Gaps are filled from the product fields (brand, mpn, primary part number, part type, placement, country). Several values are joined with `|`; values are cut to 65 characters.
- **Photos:** up to 24 per listing, joined with `|`. eBay-hosted photos are switched from the stored 400 px rendition (`$_1`, `s-l400`) to full size (`$_57`, `s-l1600`).
- **Vehicle compatibility:** one child row per vehicle and year (`Relationship = Compatibility`, `Relationship details = Year=…|Make=…|Model=…[|Trim=…][|Engine=…]`). The rows are expanded from `pim_product_fitments` year ranges, deduplicated, and capped at 2,999 per listing. eBay's limit is 3,000, but Seller Hub counts the listing row too, so exactly 3,000 fails with BAF.Error.3 and aborts the rest of the file (found 2026-12-17; constant `EBAY_MAX_COMPATIBILITY`). Policy cells hold the policy names as they appear in Seller Hub, with no ID suffix.

**Store and policies (2026-12-17)**
- Each listing gets its own policies, not one set for the file. For the chosen store (`accountId` + `marketplaceId`), the first source that has a policy wins:
  1. the listing's store override: `listing_store_overrides.policy_overrides` (`fulfillmentPolicyId`, `returnPolicyId`, `paymentPolicyId`), resolved to the policy name;
  2. the catalogue profile names on the same SKU (`catalog_products.shipping_profile`, `return_profile`, `payment_profile`), if the store has a policy with exactly that name for that type;
     A name stored with the policy ID on the end ("BLAP shipping policy 1 KG - (ID: 257561429017)", "… (278451831018)") is matched by that ID first, then by the name without the suffix (2026-12-18, `splitPolicyIdSuffix`). On prod that recovers 815 shipping profiles plus up to 2,599 return and 1,583 payment profiles that the exact match missed.
  3. only with the policy fallback: the store's default policy (`ebay_account_marketplaces.default_*`).
- The file writes the policy **name**, never the ID. A listing with no policy from these sources is left out ("no shipping/return/payment policy stored for this store") unless "Leave out products eBay would reject" is off.
- Pure rules: `backend/src/pim/pim-export-policies.ts` (tests `pim-export-policies.spec.ts`). The README reports how many policies came from each source.
- Coverage check on prod, 2026-12-17 (BLACKLINEAUTOPARTS, EBAY_MOTORS_US, read-only): of 83,582 PIM SKUs, 28,933 are in the catalogue, 24,902 of those have a shipping profile name that BLACKLINE has, and no store override exists for that account yet. So about 24.9k listings get stored policies; the rest need the fallback or new catalogue data.

**Files**
- Each file stays under 14 MB and 140,000 lines (eBay's limits are about 15 MB / 150k).
- A listing and its compatibility rows are never split across files.
- The zip also holds `…-report.csv` (one row per SKU: file, status, problems, warnings, photos, compatibility rows written / in PIM) and `README.txt`.

**Options**
- Item location and country (default Dubai, AE).
- **Store** (required): one of the connected eBay stores, the same list as the catalogue publish dialog (`GET /api/pim/export/stores`). Only stores on EBAY_MOTORS_US can be exported, because the file uses the eBay Motors template. Stores with no account, an expired sign-in or another marketplace are listed greyed out with the reason.
- **Policy fallback** (off by default): for a listing with no stored policy, use the store's default policy for that marketplace.
- Compatibility rows (on by default).
- "Leave out products eBay would reject" (on by default): no category, no price, non-USD price, no stock, no condition, no photo, or no Brand.
- "List out-of-stock products with quantity 1" (off by default).

Measured on 500 production "ready" products (2026-12-15): one 11 MB file with 42,466 rows (500 listings, 42,462 compatibility rows) and 79 `C:` columns, built in 0.3 s. Brand, part numbers and Type were filled on every row.

API: `GET /api/pim/products/export-ebay.zip` (`pim.view`). It takes the product-list filters plus `ids`, `country`, `location`, `shippingProfile`, `returnProfile`, `paymentProfile`, `fitment`, `skipProblems` and `zeroQtyAsOne`. Code: `backend/src/pim/pim-ebay-export.ts` (rules), `PimService.sellerHubFiles`, `src/components/pim/PimSellerHubExport.tsx`. Nothing is sent to eBay; the files are for upload by hand.

## Analysis

`pim-rules.ts` holds 46 rules. Each is one set-based SELECT returning `(product_id, detail)`.
`runPimAnalysis` (`pim-analysis.ts`) replaces the findings, sets `quality_score`
(100 minus the weights of the product's findings), `issue_codes` and `ebay_status`,
rebuilds the suggestions and stores the digest. On the full data set a run takes about
75 seconds. No AI is involved.

`ebay_status`:
- `blocked`: at least one finding with `ebay: 'blocker'` (eBay would reject the listing,
  or there is nothing to sell).
- `optimize`: no blocker, but at least one `ebay: 'optimize'` finding of severity warning
  or critical.
- `ready`: neither. Info-level findings do not hold a product back.

eBay facts the thresholds rest on (ebay.com, Parts & Accessories): titles hold 80
characters; a listing takes 1 to 24 pictures; pictures must be HTTPS; active content
(script, submitting forms, frames) is removed from descriptions; links that leave eBay and
contact details break the links policy; Brand and Manufacturer Part Number are required
item specifics in parts categories. When `ebay_categories` holds the category (the
taxonomy cache filled by part identification), its `required_aspects` and `is_leaf` are
used instead of the Brand + MPN baseline.

Result on the December 2026 export: 6,416 ready (6.2%), 79,177 optimize (76.5%),
17,876 blocked (17.3%); average quality 86.8. The largest blocker is "No item specifics"
(16,016). The largest optimization gaps are "Condition is not stated anywhere" (46,561),
"Description says nothing specific about the part" (33,317) and 'Filed under a catch-all
"Other" category' (19,900).

Calibration notes from the first run (so nobody re-introduces them):
- Bare `<input type="radio">` elements are CSS-only photo galleries and tabs. They are not
  active content. Flagging them marked 39,183 products as blocked by mistake.
- One-word part-type matches from titles are wrong too often ("Liftgate Window Strut"
  became "Liftgate"), so only phrases of two or more words are used.
- A price shared by many products is only flagged when at least 1% of the catalogue has
  it (93.99 is on 15,611 `csku` products).

## Omni Core sources and fitment (added 2026-12-13, later the same day)

The export lacks fitment, condition and many photos, but Omni Core holds them for the same
SKUs. Measured on production: 102,447 of the 103,469 PIM SKUs are in `ebay_published_listings`
(96,896 with a live listing), 34,343 in `catalog_products` and 30,891 in `listing_records`.

`backend/src/pim/pim-sources.ts` (`refreshPimSources`) copies what matches by SKU into
`pim_product_sources` (one row per product and source: `listing`, `catalog`, `record`) and
`pim_product_fitments` (year ranges per make, model, trim and engine). It runs with every
import, every manual "Re-run analysis" and the daily run (see "Catalogue sync" below), not
after an enrichment apply. Since 2026-12-19 it runs in slices of 10,000 products
(`refreshPimSourcesInChunks`), each slice in its own transaction, before and outside the
analysis transaction: the one-transaction rebuild of 5 million fitment ranges ran out of disk
on production three times (15–16 Dec, "No space left on device"). A product is never seen half
refreshed. Same-part fitment is copied only from a donor's own sources (listing, catalogue,
record), so the result does not depend on slice order; a test checks that slices give exactly
the rows of one rebuild.

- **Listing:** of all eBay listings of a SKU (often a dozen across eBay sites), photos come
  from the one with most photos; specifics and category only from an English-language site,
  and specific names in German, Italian, French or Spanish are dropped (some English-site
  listings carry them, e.g. "Platzierung am Fahrzeug", "Fabricant"). Names go through the
  importer's alias table (`SPECIFIC_ALIASES`), so "VIN Number", "vin" and "VIN#" all become "VIN". Condition is the most common one across listings, read in any
  language ("Gebraucht", "Usato", "Occasion" → used).
- **Fitment:** one source per product, the best that has rows: the live eBay compatibility
  list, then catalogue `fitment_rows`, then listing-record `part_fitments`. Catalogue and record
  fitment is trimmed to the years in the title when the title has them: in a 4,000-SKU
  sample, 1,184 of 2,106 such products had catalogue fitment wider than the title (a
  2010–2016 Audi A4 wiper blade listed for 1996–2025). Products with no fitment then take the
  rows of another PIM product with the same primary part number and brand (`same_part`),
  also trimmed to the title years.

  FEBEST products with no other fitment take the vehicles their supplier KTYPE IDs map to in MVL (`febest_ktype`, from `pim_supplier_ktypes`). The MVL title match runs last, for products still with no fitment. A title naming exactly one model (of the product's make) takes that model's years from the US MVL (eBay Motor Vehicle List, active release), limited to the years in the title; source `mvl`, with no trim or engine. Numeric and generic one-word model names, and word-parts of a longer model, are skipped. Titles naming two or more models are left for review.
- **Photos:** two storage hosts do not load for the public. `solarrisebackupbucket.s3.amazonaws.com`
  no longer exists (`NoSuchBucket`; 51,849 export URLs, 2,389 products with no other photo)
  and `solarrisebackupbucket-530142863136…` is private (403). The app serves the same files at
  `<FRONTEND_BASE_URL>/api/storage/serve/<key>` (checked: 21 of 22 sampled files load), so
  those links are rewritten to it. `PIM_IMAGE_BASE_URL` overrides the origin. 48 export
  products also had two links glued into one string; the importer now splits them.

## Enrichment

`PIM_SUGGESTION_RULES` propose values from data the product already has: brand
and part number from item specifics, the Brand / MPN / Type / Placement item specifics from
the fields or the title, the vehicle make from the title, the usual spelling of a brand,
and the full category path or category id from other products of the same category.

From Omni Core (`pim_product_sources`, same SKU): condition, photos (more photos, or working
ones), item specifics, brand, part number, a specific category (id and name together) and the
catalogue's written description for products whose export text is only template. Plus two
photo repairs: "Split glued photo links" and "Working links for photos on app storage".

Categories: the three category rules copy a name only when its root is "eBay Motors"; a category
id with no eBay Motors path gets no suggestion (see the revert script in docs/operations).

Title: `title_append_part_number` appends the primary part number (as written in the export) to a
title that does not name it, when the result is at most 80 characters. Applied titles survive a
re-import. Previous titles are kept in `pim_enrichment_suggestions.current_value`, so the change
can be reverted with SQL.

When a suggestion is applied, other pending suggestions for the same product and field are
marked `superseded`, so a later apply cannot overwrite it (seen in testing: listing photos
replaced by an older rehosted set). The next analysis proposes them again if they still
differ. If an apply arrives while an analysis runs, a second analysis follows it.

Applying (`POST /api/pim/suggestions/apply`, by ids or by rule) writes the product master
only, never eBay. `pim_products.enriched` records which rule filled which field. A later
import does not replace an enriched value with an empty one. A rejected suggestion is not
proposed again. After an apply the analysis re-runs on its own.

## Catalogue sync (2026-12-19)

The PIM was loaded from an export file, so products created later in Omni Core were missing
(343 automotive SKUs between 14 and 19 Dec) and the copy of catalogue data went stale when the
refresh failed. `backend/src/pim/pim-catalog-sync.ts` (`syncCatalogToPim`) closes that:

- **New SKUs:** every automotive `catalog_products` row (vertical null or `automotive`) with a
  SKU and a title whose SKU (trimmed, upper-cased) is not in PIM is added. The row is put in
  the shape of an export line and goes through the importer's normalizer: photos on the
  unreachable bucket point to the app's image route, the category gets the eBay Motors path
  other PIM products use for its id, the catalogue's typed columns become item specifics, the
  catalogue condition wins over the title (`condition_basis = 'catalog'`), and the stock bucket
  follows the 2026-12-14 rule (FEBEST or superior_600 → New vendor; NAPA and new → AKAA Own
  Stock; used → Blackline Owned Used; other new → New vendor). Source `catalog-sync`.
- **Changed products:** products that came from the catalogue (source `catalog-sync`, or
  `catalog-db-…` from the 2026-12-14 copy) are rewritten when their catalogue row changed after
  PIM last took it (`source_updated_at`, else `imported_at`; compared to the millisecond). A
  value marked in `enriched` (an applied suggestion or a by-hand fix) is kept, an existing
  stock bucket is never replaced, and the product keeps its feed (`source`).
- **Not touched:** products of the export file. They get the catalogue's photos, condition,
  specifics, description and fitment through the source refresh, as before; their title and
  price stay those of the file.
- **When:** daily at 01:30 UTC (cron `pim-daily-sync`, one instance via the scheduler lock), as
  one analysis run with trigger `daily`: sync, sliced source refresh, analysis. Every manual
  "Re-run analysis" and `pim:run --refresh` do the same. Each sync writes a
  `pim_import_batches` row named `catalog-sync-<date>` (`stats` = added / updated), and the run's
  `summary` also keeps `catalogSync` and `sourceRefresh` (what the refresh read; `sources` is always
  the by-source list). The page header shows "catalogue synced <time>
  (+N new)"; "from <file>" still names the last export file.
- **Disk guard:** before the sync and before each slice the run checks the server disk; with
  less than `PIM_MIN_FREE_DISK_GB` (8) free it stops with that message and nothing half done.
  Each transaction also caps its temporary files (`PIM_TEMP_FILE_LIMIT`, 5GB), so one query
  cannot fill the disk.
- **File imports keep them:** `pim:import --prune` no longer deletes catalogue products.

## Loading data

```bash
cd backend
npm run pim:import -- /path/to/pim_products.json            # upsert by SKU, then analyse
npm run pim:import -- /path/to/pim_products.json.gz         # same, reading gzip directly
npm run pim:import -- /path/to/pim_products.json --prune    # also delete products missing from the file (catalogue products are kept)
npm run pim:import -- /path/to/pim_products.json --limit=3000 --no-analysis

npm run pim:run -- --refresh                       # catalogue sync + sliced source refresh + analysis
npm run pim:run -- --apply=rule1,rule2 --analyze   # apply whole rules, then analyse
```

`pim:run` (`src/scripts/pim-run.ts`) does from a shell what the page does: one rule per
transaction, in the order given. Order matters for photos: `images_from_omni`, then
`images_split_links`, then `images_rehosted`.

The script (`src/scripts/pim-import.ts`) reads the file as a stream, twice, and needs
little memory. It uses the `DB_*` variables like the migrations and lifts the statement
timeout for its own session. A `.json.gz` file is read directly (the 2.8 GB export is 425 MB
gzipped), so a server never needs the plain file on disk. The full file takes about 5 minutes
locally. Connect it straight to Postgres, not through PgBouncer: it sets session options
(`statement_timeout`, `work_mem`) that transaction pooling would leak to other clients. It is not exposed over
HTTP on purpose: a 2.8 GB upload through the backend would not fit its memory limit.

The export file itself is not committed (2.8 GB).

## Access

- `pim.view` (super admin, admin, manager): the page and all GET endpoints.
- `pim.manage` (super admin, admin): re-run the analysis, apply or reject suggestions.
- The product master is one data set for the installation, not per workspace.

## AI assistants

The MCP connector (`/api/mcp`) has four read-only tools, ordered by cost:
`pim_overview` (the stored digest, about 20 KB of JSON), `pim_aggregate` (grouped metrics as
columns and rows), `pim_search` (only the fields asked for) and `pim_get_product`. An
assistant can analyse the whole catalogue from the first two without reading a product.

## Not done

- Released 2026-12-13 (main `c6e76fe5`): frontend, backend and data are live on production (see docs/architecture/deployment.md). The export on the server is `/home/ubuntu/realtrackapp-pim-c6e76fe5-20261213/pim_products.json.gz`; re-import with `run-import.sh` there.
- The eBay checks use rules and the cached taxonomy; they do not call eBay.
- No AI rewriting of titles or descriptions. The findings say which products need it.
- Fitment is not extracted from description text.
- Catalogue and listing-record photos are linked through the app's image route; eBay
  fetching from that route (it answers with a redirect) is not tested.
