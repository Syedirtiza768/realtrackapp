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

## Result on production

Filled in after the release below.
