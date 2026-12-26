# Importing item locations from SellerPundit / SalvageOS

**Added:** 2026-12-19 · Design: [../architecture/WAREHOUSE_INVENTORY.md §10a](../architecture/WAREHOUSE_INVENTORY.md#10a-item-locations-2026-12-19)

Item locations record **where each part sits**: warehouse, and optionally rack / shelf / bin and a batch or box number. They are separate from stock quantities: importing or moving a location never changes on-hand stock, a catalogue quantity or an eBay listing.

Fashion warehouses use their own sheets instead: [WAREHOUSE_SHEETS_IMPORT.md](WAREHOUSE_SHEETS_IMPORT.md).

## What SellerPundit and SalvageOS are

SalvageOS is SellerPundit's warehouse and fulfilment side: its PartsBazar360 API (spec PDF from the vendor) uses the same host as SellerPundit, `https://marketplaces.sellerpundit.com`. SalvageOS is the stock source of truth; its order / webhook API carries only `sku` and `stock`, never a location. Locations live in SellerPundit's **Storage Manager** (`app.sellerpundit.com/storage-manager`, `/warehouse-inventory`):

| Level | SellerPundit endpoint (read) | Omni Core |
|---|---|---|
| Warehouse (code, name, address) | `GET /warehouse?pageNo&limit` | `warehouses` (`external_source='sellerpundit'`, `external_id` = SellerPundit id) |
| Rack → Shelf → Bin (code, description, QR) | `GET /racks`, `GET /shelves?rack_id=`, `GET /bins` | `warehouse_locations` with codes `R1`, `R1-S3`, `R1-S3-B1` |
| SKU → warehouse (+ rack/shelf/bin, batch, qty) | `GET /warehouse-sku-mapping?pageNo&limit` (≤ 1,000 per page) | `item_locations` (`external_id` = mapping id) |
| Warehouse → selling accounts | `GET /warehouse-account-mapping` | not imported (store links drive channel quantities in Omni; left out on purpose) |

The inventory-SKU field `warehouseLocation` (`/catalogue/get-all-inventory`) was empty on all 350,873 SKUs on 2026-12-19, so it is not used.

As of 2026-12-19 SellerPundit uses only the warehouse level: 148,276 mappings across Facility 5 (F5W5, 136,968), Facility 1 (KAMRAN, 5,384), Facility 3 (F3W3, 3,399), Facility 4 (F4W4, 2,524) and Facility 2 (F2W2, 1). One mapping has a rack/shelf/bin (test data). `batch_no` is set on 8,783 mappings (49 values such as `13`, `B7`; meaning not confirmed). 11,308 mappings have a stock label (`warehouse_sku`, e.g. `BU2532`) different from the product SKU (`parent_sku`, e.g. part number `0580000025`).

## The export files

The 2026-12-19 export is in `output/sellerpundit-locations-2026-12-19/` (not in git):

- `sellerpundit_inventory_locations_2026-12-19.csv` — one row per mapping. Columns: `parent_sku, title, parent_total_qty, parent_warehouse_count, mapping_id, warehouse_sku, mapping_qty, warehouse_id, warehouse_code, warehouse_name, rack_id, rack_code, shelf_id, shelf_code, bin_id, bin_code, batch_no, mapping_created_at, mapping_updated_at`.
- `sellerpundit_storage_structure_2026-12-19.json` — `{ warehouses, racks, shelves, bins, warehouseAccountMapping, notes }`.

To refresh them, sign in to app.sellerpundit.com in a browser and read the endpoints above with the page's own bearer token (`localStorage.token`); never copy the token anywhere. One mapping (position 140,955 in the default order) makes SellerPundit's own API return 500 and could not be exported.

## Importing (UI)

1. Open **Warehouse stock → Item locations** (`/auto-parts/stock?tab=locations`) in the workspace that should own the locations (Super Admin for the auto-parts stores). Stock setup is not needed for this tab.
2. **Import from SellerPundit** (needs `stock.warehouses.manage`). Choose the CSV, and optionally the structure JSON (creates all warehouses, racks, shelves and bins, including empty ones).
3. **Check (nothing is saved)** runs the whole import as a dry run and shows new / moved / updated / unchanged rows, how many SKUs Omni Core already knows, and problem rows.
4. **Import** saves it, in batches of 1,000 rows. It can be stopped; batches already sent are saved, and running it again only changes what differs.

Re-importing is safe: rows are matched on the SellerPundit mapping id. A location someone changed in Omni Core since the last import is **kept** (counted as "Omni Core changes kept") unless *Replace locations that people changed in Omni Core* is ticked. New warehouses are never made the default warehouse.

The browser reads the file, so the 32 MB CSV never goes to the server in one request. The import routes allow 400 calls a minute and 4,000 an hour per user; the browser waits and retries a batch that is rate-limited.

## Editing in Omni Core

Open a row to move it to another warehouse or bin, change the batch, and add a note. Moving to another warehouse without choosing a bin clears the bin. Bins are created under **Warehouses & channels**. Every change is in the row's history (who, when, from → to). A changed SellerPundit row is marked **Changed here** (`needs_push`) until a sync back to SellerPundit exists. **Add location** records a SKU that is not in the export.

## API

See [../architecture/API_CONTRACTS.md](../architecture/API_CONTRACTS.md#item-locations-apistockitem-locations-2026-12-19).

## Not done yet

- Scheduled pull from SellerPundit / SalvageOS by API, and pushing `needs_push` rows back, once API access is granted.
- Locations on pick lists. (On the store workspace's orders since 2026-12-26.)
- Data quality seen in the export: a SKU literally `#REF!` (a spreadsheet error upstream), some titles with broken characters (`2011�2015`).
