# PIM gaps that the Omni Core database can fill — 2026-12-13

Measured read-only on the production database on 2026-12-13 around 14:30 UTC, after the
first round of "Apply all" on the PIM page (brand, part number, category path and
title-based specifics). Products were matched to Omni Core records by SKU.
How PIM uses these sources: [docs/product/pim.md](../product/pim.md).

## Where the 103,469 PIM SKUs exist in Omni Core

| Source | Products matched |
|---|---|
| `ebay_published_listings` (synced eBay listings, any status) | 102,447 |
| … with at least one active listing | 96,896 |
| `catalog_products` | 34,343 |
| `listing_records` | 30,891 |
| Any of the three | 102,616 |

The PIM export is, in effect, a snapshot of the eBay listings, with less in it than the
listings themselves hold.

## Each finding: how many products the database can fix

"Fillable" counts products whose finding has a value for the same SKU in at least one source.

| Finding | Products | Fillable from the database | Where it comes from |
|---|---|---|---|
| Condition is not stated anywhere | 46,561 | 40,492 | eBay listings 39,784 · catalogue 8,765 · listing records 8,510 |
| Description says nothing specific about the part | 33,317 | 14,291 have a catalogue text; 5,110 of them an AI-written description over 300 characters | catalogue `optimized_description` |
| No OE or interchange numbers | 24,424 | 9,903 have eBay item specifics | eBay listings |
| Filed under a catch-all "Other" category | 19,900 | 985 | catalogue category |
| Only one photo | 17,216 | 16,736 (16,692 to four or more) | eBay listings, catalogue |
| Three or fewer item specifics | 16,680 | 6,730 | eBay listings |
| Two or three photos | 11,820 | 10,856 (10,841 to four or more) | eBay listings, catalogue |
| Category comes from a non-US eBay site | 10,719 | 729 | eBay listings (US site), catalogue |
| No Type item specific | 7,449 | 2,502 | eBay listings, catalogue, listing records |
| Title names no vehicle make or year | 2,822 | 202 | catalogue donor vehicle, fitment |
| No part number | 594 | 520 | catalogue, listing records, eBay listings |
| No brand | 355 | 304 | catalogue, listing records, eBay listings |
| No item specifics | 351 | 300 | eBay listings, catalogue, listing records |
| Category has no full path | 241 | 0 (filled by the "Full category path" rule instead) | — |
| Required item specific missing | 206 | 177 | eBay listings, catalogue |
| No photos | 150 | 10 | catalogue |
| No eBay category | 12 | 11 | catalogue |

## Fitment

The export has no fitment at all. In the database:

| Source | PIM products with fitment rows |
|---|---|
| Catalogue `fitment_rows` (1.79 million year rows) | 23,767 |
| Live eBay compatibility lists (633,367 rows over all listings) | 4,756 |
| Listing-record `part_fitments` | 1,329 |
| Any source | 26,579 |

More products get fitment through another SKU with the same part number and brand.
Catalogue fitment is often broader than the part: in a 4,000-SKU sample, 1,184 of 2,106
products with years in the title had catalogue fitment reaching outside them. PIM therefore
uses one source per product (eBay first) and holds catalogue fitment to the title years.

## Problems the first analysis did not see

| Problem | Size | Fix |
|---|---|---|
| Photo links on a deleted S3 bucket (`solarrisebackupbucket`, `NoSuchBucket`) | 51,849 URLs; 2,389 products with no working photo | Rewritten to the app's image route, which serves 21 of 22 sampled files |
| Catalogue and listing-record photos on the private bucket (403) | most catalogue photos | Same rewrite |
| Two photo links glued into one string | 48 products | Split on import; a suggestion repairs existing rows |
| Thirteen "Apply all" clicks within five minutes got one analysis run | the 14:11–14:19 UTC run | A second run now follows an apply made during a run |

## Still not available anywhere

Package weight and dimensions per product, cost price, and the store each SKU is meant for.
Shipping, return and payment policies exist per eBay listing and per store, not in PIM.

## Result on production (2026-12-13, 15:44–16:36 UTC)

Run with the `pim3-38569c9f-20261213` image in one-off containers (`run-pim.sh` in
`/home/ubuntu/realtrackapp-pim3-38569c9f-20261213/`, logs `refresh.log`, `apply1.log`,
`apply2.log`), straight to Postgres. The source sync takes about 9 minutes, an analysis about
3 minutes.

**Source sync:** catalogue 34,343 products, eBay listings 102,447, listing records 30,891.
Fitment for 29,284 products as 618,463 year ranges: catalogue 21,468 products, live eBay
lists 2,370, listing records 561, same part number and brand 4,885.

**Applied** (all whole rules; nothing was written to eBay):

| Rule | Products |
|---|---|
| Item specifics from the eBay listing or catalogue | 58,572 values |
| Photos from the eBay listing or catalogue | 51,288 |
| Condition from the eBay listing or catalogue | 41,015 |
| Part description from the catalogue | 5,111 |
| Specific category (id and name) | 1,264 |
| Full category path | 820 |
| Part number | 445 |
| Split glued photo links | 52 |
| Brand item specific, brand, brand spelling | 105 |

"Working links for photos on app storage" applied to none: every product with dead links
got its live eBay photos first.

**eBay status:**

| | Ready | Optimize | Blocked |
|---|---|---|---|
| Before (14:30, after the first "Apply all") | 8,009 | 94,483 | 977 |
| After the new checks, before the fixes | 2,930 | 97,325 | 3,214 |
| After the fixes | 9,847 | 92,962 | 660 |

Average quality 88.3. Products with a condition: 97,923 (was 56,908). With four or more
photos: 101,823. With fitment: 29,284 (was 0). No photo link on the deleted bucket and no
glued link remains.

| Finding | Before | After |
|---|---|---|
| Condition is not stated anywhere | 46,561 | 5,546 |
| Only one photo | 17,216 | 482 |
| Two or three photos | 11,820 | 1,024 |
| No photo loads | 2,389 | 0 |
| Three or fewer item specifics | 16,680 | 6,262 |
| No Type item specific | 7,449 | 5,217 |
| Description says nothing specific about the part | 33,317 | 28,207 |
| No part number | 594 | 149 |
| No brand | 355 | 0 |
| No item specifics | 351 | 0 |
| Required item specific missing | 206 | 104 |
| Filed under a catch-all "Other" category | 19,900 | 18,844 |
| No vehicle fitment (new) | 103,469 | 74,146 |

**What the database cannot fill** (needs a person, photos or AI): 74,146 products with no
fitment anywhere, 28,207 thin descriptions, 18,844 "Other" categories, 5,546 conditions, 155
missing descriptions, 140 without photos, 149 without a part number.

**Note:** the `pim_*` tables take 2.4 GB after these rewrites (dead row versions); the root
disk has 5.9 GB free. A `VACUUM FULL` of `pim_products` at a quiet time would return most of
it (it locks the table while it runs).

## Second round (2026-12-13, 17:00–17:30 UTC)

Release `pim4-02cfa446-20261213` (main `02cfa446`): the title rule, applied on production
with `run-pim.sh` in `/home/ubuntu/realtrackapp-pim4-02cfa446-20261213/`. 6,383 titles had their
part number appended (within 80 characters). Missing part number: 7,943 → 1,560. Ready
products: 9,847 → 9,879 (optimize 92,930, blocked 660). The backend and frontend switched at
17:26–17:27 UTC; the switch waited for an order-import job to finish (its own guard).

Still open, and why the database cannot fill it:

| Finding | Products | Needs |
|---|---|---|
| No vehicle fitment | 74,146 | No source has it. Same part number and any brand would widen it; a decision |
| Description says nothing specific about the part | 28,207 | Written text (AI or a person) |
| Filed under a catch-all "Other" category | 18,844 | A category decision per part |
| Title without a part number that does not fit in 80 characters | 1,560 | A shorter title, by a person or AI |
| Title too short / vehicle missing from the title | 5,703 / 2,822 | Written titles (AI or a person) |
| Condition not stated | 5,546 | Nothing in the database states it |
| No photo, or one photo | 140, 482 | Photos |
| No description | 155 | Text |
| Mismatched MPN and part-number field | 10,915 | A decision about which number is right |

## Correction (2026-12-13, later)

The non-eBay-Motors category roots were not mostly caused by the PIM rules. The export had 8,484 products under "Vehicle Parts & Accessories", 1,480 under "Auto & Motorrad" and 398 under "Auto e moto" before any enrichment. The rules applied 85 foreign names; those were reverted on production (see CHANGELOG 2026-12-13, "category paths only from eBay Motors"). The remaining 10,322 products keep their export category until someone decides the correct eBay Motors category for each part.
