# Item locations from the warehouses' own sheets (Fashion)

**Added:** 2026-12-26. **Live since 19:05 UTC; five warehouses imported at 19:06 UTC** (see [Imported on production](#imported-on-production)). Design: [../architecture/WAREHOUSE_INVENTORY.md §10b](../architecture/WAREHOUSE_INVENTORY.md#10b-warehouse-sheets-2026-12-26). The SellerPundit import for Auto Parts is a different one: [ITEM_LOCATIONS_IMPORT.md](ITEM_LOCATIONS_IMPORT.md).

## Import a sheet

**Fashion → Stock → Item locations → Import a warehouse sheet** (needs `stock.warehouses.manage`: Fashion Admin).

1. Choose the Excel or CSV file (in Google Sheets: File → Download → Excel). Omni lists its tabs and ticks the stock tabs. Tabs with orders or returns are not read.
2. Choose the warehouse, or add a new one with a name and a short code.
3. Say whether sold items **are still on the sheet** (then every order in Omni counts) or **have been taken off** (then only orders from the date of the sheet on count).
4. **Check** shows what would happen and saves nothing. **Import** saves it.

Importing the same or a newer sheet again updates the same rows. A box that someone changed in Omni stays, unless *Replace boxes that people changed in Omni Core* is ticked. Items missing from the new sheet are reported; they are only taken out with *Take out items this sheet no longer lists* (use it only with a complete list of that warehouse).

## Imported on production

2026-12-26 19:06 UTC, from the files saved on 2026-12-12, with "sold items are still on the sheet". Fashion workspace only.

| Warehouse (code) | File | Items | In a box | Boxes | In the warehouse | Reserved | Sent | Not in the catalogue |
|---|---|---|---|---|---|---|---|---|
| PrebBiz (`PREBBIZ`) | USA / Artistic Venture _ PrebBiz LLC | 5,354 | 5,353 | 81 | 5,056 | 9 | 298 | 8 |
| KBS Shipping (`KBS`) | USA / KBS Shiping Service | 527 | 527 | 12 | 483 | 1 | 44 | 0 |
| UK stock (`UK`) | UK / Craig, tab "Updated UK Stock" | 469 | 469 | 14 | 466 | 0 | 3 | 2 |
| UAE stock (`UAE`) | UAE / UK FD FINAL (boxes) and the eBay list | 3,972 | 500 | 9 | 3,947 | 2 | 25 | 3 |
| Karachi (`KHI`) | Pakistan / Karachi Pakistan Sku's | 5,848 | 0 | 0 | 5,843 | 0 | 5 | 1 |

- "In the warehouse" includes reserved items and the 4 places to check (2 items in two warehouses, one sold: `AVP-6517-S`, `AVP-MSC-3718-S`).
- The run used the page's own service (`importSheet`), first as a check, then as an import; a repeat found nothing to change. All 12 orders waiting to be sent had a location. No stock ledger entry was written.
- Listed twice on a sheet, first one counted: `AVP-MFC-2199-S` (UK), `AV10-1429`, `FA12-1660`, `FA20-3475` (UAE).
- Assumed, to be confirmed by the owner: KBS is the second US warehouse; "UK FD FINAL" is stock in the UAE. If not, change the warehouse name, or import that sheet into the right warehouse and take the items out of the wrong one.
- The empty `US` warehouse ("US stock") existed before and is not used.

## What Omni does after that

| Status | When |
|---|---|
| Free | On the sheet, not sold |
| Reserved | An order has it and it is still to be sent |
| Sent | Omni's order shows it as shipped. It leaves the default list; choose *Sent* to see it |
| Check | It sits in two warehouses and one was sold. An order does not say which place it leaves from |
| Taken out | A later import with *Take out items…* did not list it |

A cancelled order, a failed payment or a refund before shipping frees the item by itself. An item refunded after shipping stays *Sent*. When it is back on the shelf, open it and choose **It is in the warehouse again**.

The orders of a store (**Store workspace → Orders**) show warehouse and box under each item, for people with `stock.view`. The packing slip does not, because it goes to the buyer.

**Never changed:** eBay listings, catalogue quantities, the stock ledger, and the sheets themselves.

## Sheet layouts that are read

- **List:** a column headed `SKU`, `SKU Number` or `Custom label`, optionally `Box` / `Box Number` and `Qty`. The heading row may be anywhere (PrebBiz's is the last row).
- **Boxes:** one column per box with `BOX 1`, `Box# 29`, `B0X 23`… on top and the SKUs below.

A SKU needs a letter, a digit and a dash. Without a quantity a row is one piece. `FA25 -5511`, `AV10--1424` and `AV1-018-SU` find the catalogue items `FA25-5511`, `AV10-1424` and `AV1-018`.

**Privacy:** the file is read in the browser. Only SKU, box and quantity are sent to the server. Order and return tabs hold buyers' names and addresses; they are recognised by tab name or headings and give no rows.

## The sheets of 12 December 2026, read on a local copy

| Sheet | Items | Boxes | Not in the catalogue |
|---|---|---|---|
| PrebBiz (US), both tabs | 5,354 | 82 and 9 | 8: AV3-002, AVP-WSC-3023-S, AVP-MTH-4079-L, AVP-MLZ-3720, AVP-WLZ-3618, AVP-WLZ-3682, AVP-WLZ-3694, AVP-WXZ-3735 |
| KBS (US) | 527 | 12 | none |
| UK, tab "Updated" | 469 | 14 | 2: AVP-WFC-2013-M, AVP-WSC-2358-M |
| UAE, "UK FD FINAL" with the eBay list | 3,972 | 9 (500 items; the rest without box) | 3: AV13-3701, FA6-688, FA12-1156 |
| Karachi | 5,848 | none | 1: AVP-12969-XL |

- PrebBiz's third column is the **box number**, not a quantity. The first is the page of the list.
- The sheets keep listing sold items: 224 SKUs of PrebBiz's own order tab are still in its stock tab. So choose "are still on the sheet" for these files.
- The box on the sheet equals the box in the warehouse's own order tab in 268 of 270 orders (PrebBiz) and 30 of 31 (KBS).
- With the 422 Fashion order lines of the last 120 days: 375 items sent, 12 reserved, 2 items (4 rows) in two places to check.

**Still to be settled with the team:** whether KBS is the second US warehouse, whether "UK FD FINAL" (kept in the UAE folder) is stock in Dubai, and whether newer sheets exist.
