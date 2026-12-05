# Store performance (per vertical)

**Status:** built 2026-12-05 (branch `feat/all-verticals-overview-20261205`).
**Pages (each vertical sees only its own stores):**

| Vertical | Route | Sidebar | Permission |
|---|---|---|---|
| Automotive | `/auto-parts/store-overview` | Store performance | `dashboard.view` |
| Fashion | `/fashion/store-overview` | Store performance | `fashion.dashboard.view` |
| Business & Industrial | `/business-industrial/store-overview` | Store performance | `business_industrial.dashboard.view` |

**API:** `GET /api/dashboard/store-overview?vertical=automotive|fashion|business_industrial&days=7|30|90|365`.
The caller needs the dashboard permission of the vertical asked for (403 otherwise). Fashion and
B&I roles do not hold `orders.view`, so order figures are shown to whoever may open that vertical's
dashboard.

## The request, filled in

> An overview that shows how every connected store is doing: active listings per eBay
> marketplace, inventory value, how many orders were placed and what state they are in —
> shown separately in every vertical, for its own stores (user, 2026-12-05).

What the original request left open, and what was decided:

| Gap | Decision |
|---|---|
| Which stores | The vertical's own non-archived stores on every channel (eBay and PartsBazar360): a store belongs to the vertical in `stores.vertical_config.defaultVertical` (no config = Automotive). Disconnected eBay accounts stay visible with their status, so dead stores are not hidden. Warehouse stock is limited to `inventory_items.vertical`. |
| "Marketplace" | The eBay **site** a listing is live on, not the account's default marketplace. The mirror's `marketplace_id` is the account default (one store holds GBP, EUR, AUD and CAD listings under `EBAY_MOTORS_US`), so the site comes from the listing URL domain (`ebay.co.uk`, `ebay.de`, `ebay.com.au`, …) and, failing that, from the currency. Euro listings whose URL is `ebay.com` are shown as "EUR site (not recorded)". |
| "Active listings" | Rows of the published-listings mirror with `listing_status = 'active'`, not test listings. The mirror is refreshed weekly, so every store shows **when its listings were last synced** and is flagged stale after 8 days. PartsBazar360 stores count their linked channel listings. |
| "Inventory value" | Two figures: **listed value** = Σ price × available quantity of active listings (per currency), and **warehouse stock** = units on hand and value at unit cost from the Stock module (only where unit costs exist; none do in production today, which the page says). |
| Currencies | Shown per currency. A USD total is an approximation at reference rates (`OVERVIEW_FX_USD_<CUR>` overrides, e.g. `OVERVIEW_FX_USD_GBP=0.79`, meaning 1 USD = 0.79 GBP); the page states the rates used. |
| "Orders placed" | Orders created in the chosen period (7 / 30 / 90 / 365 days): count, units, revenue per currency, average order value, last order, compared with the previous period of the same length. |
| "Status of orders" | Every imported order was stored as `pending`: the importer never recorded what happened on eBay. It now records eBay's own state per order — awaiting payment, awaiting shipment, partly shipped, shipped, cancel requested, cancelled, refunded, partly refunded, payment failed — in new columns (`channel_status`, `channel_status_detail`, `channel_updated_at`). The internal lifecycle `status` is left alone. Orders imported before this change show "Not tracked yet" until refreshed. |
| eBay quota | No extra eBay calls on page load. Listing figures come from an hourly snapshot (the aggregation over ~1.5M mirror rows takes ~30 s, so it is never run per request). Order polling keeps its one-minute cadence and its one call per store: it now asks for orders **modified** since the watermark instead of **created**, so status changes arrive in the same call. Older orders are filled in by the order history backfill: once per store (after boot, or on a new store's first poll) its last 90 days of eBay orders are read; known orders get their status and missing ones are imported for the record only, without stock allocation or cross-store sale sync. `POST /api/orders/import/ebay/refresh-status?days=90` (`orders.import`) re-reads statuses on demand and never imports. |
| Performance | Store performance = orders, units, revenue and average order value in the period, trend against the previous period, open orders awaiting shipment, active listings and listed value. eBay views/watchers are not in the mirror for most rows and are left out. |

## Page layout (`src/components/dashboard/StoreOverviewPage.tsx`, prop `vertical`)

1. Period picker (7 / 30 / 90 / 365 days), Refresh, and a freshness line (listing snapshot time, orders live, FX note).
2. Totals: stores (and how many need attention), active listings, listed value (≈ USD), orders with units, revenue and trend, open orders awaiting shipment.
3. Order status on eBay for orders placed in the period.
4. Active listings by eBay marketplace (site).
5. Store table: channel, connection state, active listings with last sync (stale flag), marketplace split, listed value, orders with trend, revenue and units, average order, to ship, last order.
6. Warehouse stock block (items and units on hand, value at unit cost for `stock.valuation.view`, un-costed items).

Previewed 2026-12-05 against a mock API (no local database): all three pages, the period switch, and desktop and phone widths.
