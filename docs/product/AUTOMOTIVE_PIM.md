# Auto Parts PIM

Open **PIM Operations** in the Auto Parts sidebar to classify product records, review stock and measure production. Open **Stock Lookup** for sales inquiries. The separate [Product Info (PIM)](pim.md) workspace retains the supplier product master and enrichment tools. The existing catalog product editor owns titles, photos, fitment, listing condition and price. The Stock workspace owns physical counts, reservations, warehouse locations and picking.

## Intake and pricing

PIM opens the session workspace if it contains accessible automotive catalog records. Otherwise it selects the first accessible workspace with automotive records. Use **PIM workspace** to select another workspace. The chosen workspace applies to Stock & review, production, reconciliation and the Stock lookup link. Existing catalog rows can be reviewed as **Unclassified** before a verified stock source or intake date is assigned. Historical rows with no organization are visible only in the configured legacy automotive workspace.

Enrich the incoming file before uploading it through **Catalog → CSV Import**. The import maps rows into `catalog_products` and retains the source filename. In PIM, use **Stock & review** to verify the mapping. Existing rows without reliable source or date information remain unclassified.

| Stock source | CSV value | Workflow |
| --- | --- | --- |
| Blackline owned used | `blackline` | Studio photography and vehicle-derived Catalog intake. |
| AK owned new | `owned_new` | Own-stock prices and warehouse receipts, including purchased vendor inventory once received by the business. |
| 600-car inventory | `donor_600` | Offline and WATI inquiries. |
| New vendor | `new_vendor` | Import and refresh cleaned supplier sheets. Name the vendor in the source filename. |
| Used vendor | `used_vendor` | Reserved for a later phase (this is the older catalogue tag, `catalog_products.pim_stock_source`). The Product data page's Source picker is separate and has had Used vendor since 2026-12-21: see [pim.md](pim.md). |

Tagged CSV rows require `SKU` and `Stock Source`. Optional columns are `Production Type` (`Studio Listing` or `Catalog Listing` for Blackline), `Produced On`, `Stocked On` (both `YYYY-MM-DD`), `SellerPundit Bin Reference`, and `Vendor Discount Percent`. Keep the original supplier sheet as the price evidence. For new-vendor intake, an explicit discount sets the catalog and listing price to sheet price × (1 − discount / 100), rounded to cents. With a pre-calculated selling price, supply the price and leave the discount blank. Blackline and AK prices use the supplied selling price.

A tagged refresh requires the same exact SKU and existing stock source. A supplied production type must agree with the stored type. An untagged CSV cannot overwrite tagged products. Refreshes preserve already-recorded production and stock dates. The PIM editor permits authorized corrections. Daily production counts current records with explicit production dates by source and type over the last 31 Pakistan calendar days. Marketplace status changes are independent of these dates.

Use the QR or bin reference to locate the photographed Studio item. Confirm it against the warehouse bin before picking. Vendor-reported quantity is a sourcing lead. A physical receipt through **Stock** establishes pickable availability. A vendor sheet without a row leaves the previously imported row intact. Reconcile removals explicitly when a supplier sends a full replacement feed.

## Inspection and owner review

Use the **Engines** and **Bumpers** views to review explicit part classes. For unclassified records, the filters recognize exact product-type labels such as *Engine Assembly* and *Bumper Cover*. Engine bushes are outside the engine filter unless a user explicitly classifies one as an engine.

Open the product to compare the photos and details with the actual part. Record the part class, source and inspection note. For an engine, record its own condition independently of the donor vehicle. `ENG OK` represents a usable engine, `ENG PO` a parts-only engine and `ENG WD` recorded water damage. Water-damaged engines are held out of eBay until the business confirms their selling group. The owner uses a separate account with `pim.review.approve` to verify the submission. Catalog Listing review also requires positive catalog quantity and photos.

The eBay wizard can validate a selected product against the store settings. Integrated eBay preflight and publishing hold unreviewed Catalog Listings and classified engines. Parts-only engines require listing condition 7000. Stock from the 600-car and used-vendor sources stays offline. Edits to identity, condition, photos or fitment reopen a prior inspection. Price filters can isolate candidates around $93.99 or any other investigation range. Evaluate sold comparables and first-photo evidence during review.

## Offline sales and the connector

Staff with `pim.stock.lookup` can look up an exact MPN or OE part number. Spaces, hyphens and case differences are ignored. An optional 17-character VIN uses the existing decoder and checks decoded make, model and year on the same stored fitment row. Verify trim or engine details when applicable. Stock is shown in green only when the warehouse ledger reports available units in an accessible, active, sellable warehouse and a pickable bin where a bin exists. Vendor-reported availability appears in amber. Warehouse staff can follow a pickable result to the item in **Stock**.

Configure the WATI cloud connector to POST an opaque inquiry event ID, extracted part number and optional VIN to `/api/pim-operations/inquiries?organizationId=<workspace-id>` with a bearer JWT from a dedicated account granted `pim.inquiries.receive`. The response contains the event ID and current matches. The inbox polls every 15 seconds and rechecks availability when a rep opens an inquiry. The PIM inbox stores the part number and decoded vehicle when supplied. The WATI event and payload mapping, service-account setup, additional chassis formats and the full shift roster still require confirmation.

## Store reconciliation and rollout

In **Store reconciliation**, choose a store, upload a CSV or XLSX with a first-sheet SKU column, or paste SKUs one per line. Compare up to 25,000 rows against the current mirror. The preview exposes repeated incoming SKUs, exact overlaps, mirror counts by status, marketplace and current prices. Download the workbook for review with the owner. The exact-SKU comparison is preliminary evidence and can miss alternate SKU namespaces or imported rows without a SKU.

Select **Stage compared SKUs** to make local review drafts for the selected store. Only SKUs present in PIM are staged. Comparing and staging the same unique SKU set again adds any newly imported matches and keeps prior review notes. Open a draft to inspect its current first photo and price, record evidence, exclude a row or open the existing eBay validation wizard scoped to the selected store. The listing build still uses the target marketplace's configured policies. Significant catalog edits reopen reviewed drafts.

Users with `orders.view` can see exact-SKU sales evidence in the draft. It groups prices by currency from the selected store's imported eBay orders over 365 days. It includes confirmed payment or fulfillment evidence for single-unit lines and excludes cancellations, refunds and disputes. An empty result reflects available order history. See the [local pricing review](../operations/PIM_PRICE_REVIEW_2026-12-13.md) for the export bands and review queue.

Pick the rollout stores and batches after confirming physical identity, recent mirror sync counts, inactive-listing treatment, list limits, fees and the replacement order. Draft review is a local planning workflow. Publication and takedown use the existing eBay controls after approval. A market-wide sold-comparable audit and an approved representative-photo policy remain open. Use the actual first photo when it identifies the item. Confirm usage rights and marketplace policy before adopting any representative photo workflow.
