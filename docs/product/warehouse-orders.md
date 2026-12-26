# New orders on the warehouse sheets, tracking back to eBay (Fashion)

**Status (2026-12-26):** **live since 19:47 UTC, every warehouse off, no sheet connected** (PR #213; release notes in `docs/architecture/deployment.md`). Release 4 of the Fashion plan from the meeting of 2026-12-26. Off for every warehouse until someone connects its sheet and switches it on.

Page: `/fashion/warehouse-orders` (menu "Warehouse orders"). Code: `StoreWarehouseOrdersPage.tsx`, `warehouseOrdersApi.ts`; `backend/src/store-lists/warehouse-orders.*`, `google-sheets.client.ts`; migration `1796200000000`.

## What it does

1. Every two minutes Omni looks for new paid orders of the Fashion eBay stores.
2. It looks up in which warehouse the SKU is (Stock → Item locations) and adds a row to the order tab of that warehouse's Google Sheet, with the box number.
3. It reads the tracking number and carrier the warehouse types in that row.
4. A person confirms the number on the page; only then is the order marked as sent on eBay.

One row per order line, as the team does it by hand.

## Setting up a warehouse

1. The Google Sheets API has to be switched on in the Google project of the service account (`GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY`, the same key as the photo sync).
2. The file has to be a **real Google Sheet**. An Excel file opened in Google Sheets can't be written: File → Save as Google Sheets, then use the link of the new file. The page says so when it meets one.
3. Share the sheet with the address shown on the page, as **Editor** (Viewer is enough for a test run).
4. Page → Sheets → Connect a sheet: warehouse, link, **Check the sheet**, choose the tab, choose the mode, Save.

| Mode | What happens |
| --- | --- |
| Off (default) | The sheet is not touched. |
| Test run | The sheet is only read. The page shows what would be written, and whether the team put the order on the same sheet. |
| On | New orders are added. Tracking is read. |

**Only orders placed after switching on** are taken. Earlier ones stay with the team, so nothing is written twice when it starts.

**Columns are found by their heading**, in any order, anywhere in the first rows: Order ID, SKU, Customer Details, Tracking and Carrier are needed; S.No, Item Name, Box#, Status and Reason are used when they are there. Other columns are left alone.

## Which warehouse

- In exactly one warehouse: that one. If its sheet is not connected or is off, the order is not on this page and stays with the team.
- In two warehouses, on no warehouse sheet, already sent according to Omni, or without a SKU: **Needs a person**. Choose the warehouse, or "I take care of it".
- "Needs a person" also lists orders with a SKU Omni doesn't know at all, whichever warehouse has them.

## Never twice

- The sheet is read again right before every write. An order that is already there, typed by the team or by Omni, is followed and not added.
- Each line is claimed in the database before Google is called. If Google's answer gets lost, the line waits; it is written again only after 10 minutes and only if the row is not on the sheet.
- At most 20 orders per warehouse and run.
- eBay is asked about the order just before writing: a cancelled or already sent order is not added.
- Rows go below the last filled row, as plain text. Omni never changes or deletes an existing row.

## Tracking

- Omni accepts what the warehouse types, with or without spaces, and names what looks wrong: no carrier, two numbers, a number the sheet shortened (`9.4E+21`, which can't be sent at all), a number used for another order, a number on only one row of an order with several items.
- **A person confirms each parcel.** Carrier and number can be corrected; items that are not in the parcel can be unticked.
- If eBay refuses, its reason is shown and Omni does not try again by itself.
- **Automatic** is a separate switch per warehouse, off by default: numbers without any doubt go to eBay in the name of the person who switched it on. Switch it on only after the confirmed numbers have been right for a while.
- If the warehouse writes "Canceled" or a reason such as "Not Found", the order goes to **Needs a person**. Nothing is cancelled on eBay.
- An order marked as sent elsewhere moves to Done.

## Cancelled after the warehouse got it

The order gets **Do not send** and appears in the text for the warehouse. The row stays; the warehouse or the team marks it.

## Telling the warehouse

Omni sends no message. The page has a ready text per warehouse (order numbers, SKUs, boxes, rows, link to the sheet; no buyer names or addresses) to paste into the group, and "The warehouse knows" to tick it off. Which app the groups use is still open; WhatsApp allows group messages by software only for Official Business Accounts.

## Buyers' data

Name, address and phone come from eBay at the moment of writing and go only to the sheet of the warehouse that has the item. Everyone who can open the sheet can read them. Omni's new tables hold no buyer data; the page shows the address only while the order has not been handed over.

## Rights

- See the page: `fashion.stores.view`, and only the stores the user may see.
- Choose a warehouse, tick off, confirm tracking: the right to ship orders of that store.
- Connect and switch a sheet: that right plus `stock.warehouses.manage`.
- No new permission. `WAREHOUSE_ORDERS=0` stops the whole job.

## Good to know

- Changing the sheet or tab while orders are open marks them as "row not on the sheet any more", because the new tab doesn't have them.
- If someone renames a needed heading, that sheet stops with a message; the others go on.
- A row deleted from the sheet puts the order under Needs a person. Omni does not add it again.
- UAE and Karachi have no order tab yet (sheets of 2026-12-12). They need one with the headings above.

## Checked

See `docs/operations/TESTING.md`. The tracking reader was tried on the real PrebBiz sheet, counting only: 248 of 248 numbers read without a doubt, 12 rows recognised as refused. **Not tested:** real Google Sheets and real eBay. On production only the empty page was opened.
