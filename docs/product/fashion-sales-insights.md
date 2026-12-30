# Fashion sales insights (2026-12-06)

**Where:** Fashion workspace → **Sales insights** (`/fashion/insights`), permission `fashion.dashboard.view`.
Loading a baseline and "Sync from eBay now" need `fashion.import`.

## What it shows

For every Fashion eBay seller, per marketplace (e.g. Artistic Haul on eBay US and eBay UK), with a store
filter and a 30 / 90 / 180 / 365-day / all-time period:

- **Headline:** sales (order value incl. shipping and tax, cancelled excluded) and average order; profit before
  cost of goods (3Dsellers' figure — only baseline orders carry it); eBay fees and fee rate (orders with a
  known fee); active listings and listed value; sell-through; orders to ship, returns, cancellations, refunds.
- **Sales over time** per day / week / month (empty buckets shown as zero), hover for orders and recorded profit.
- **Profitability** (added 2026-12-06, user ask "give overall picture of profitability"): kept orders only
  (not cancelled, not refunded) — sales, eBay fees, "shipping, item cost and tax" (sales − fees − profit), profit,
  margin, profit per order, loss-making and refunded orders; a sales split bar; per-store and top-15-brand tables
  (brand profit = order profit split by line value). Profit is the figure recorded at sale: after eBay fees and
  shipping, and after item cost only where one was entered (most Artistic Haul US orders, ~40% margin; The Fashion
  Story / Primewardrobeusa ~84% because no item cost is on record). Live orders carry no fee or profit, so they are
  estimated from the same store's recorded fee rate and margin (all-store rate when the store has none) and flagged
  "N of M orders estimated". Code: `buildProfitability` in `fashion-insights.service.ts`.
- **Unique SKUs** (added 2026-12-06, user ask: "SKUs are repeated across stores"): SKUs normalised as upper-case
  without spaces; listings at quantity 0 left out. Unique SKUs in stock and listings per SKU, stock value counting one
  unit per SKU at its lowest price (vs every listing), SKUs sold and sell-through by SKU, SKUs on 2+ stores priced
  > 5% apart, stores-per-SKU bars, per-store table (only here / also elsewhere / share of shared-SKU sales) and a
  **"sold in this period but still listed"** list (oversell check). With a store selected, the section covers the SKUs
  that store lists or sold, across every store. First look (90 days): 9,541 SKUs behind 22,786 in-stock listings
  (2.39 per SKU), ≈ $475K stock value vs ≈ $1.19M counting every listing, 12 sold SKUs still live on another store.
  Code: `buildSkuSummary`.
- **Stores** table: active, listed value (≈ USD and local currency), sold, sell-through, orders, sales, fees,
  profit, average order, to ship, and whether the store is *Live*, *Baseline only*, needs a reconnect or failed.
- **What sells** by brand, item type, category, department, size, colour and condition: items sold in the
  period (order lines, plus listings the export marks sold that no order line explains), sales, still listed,
  average list price and sell-through = sold ÷ (sold + still listed).
- **Sell-through by price band** (USD), **days since listed or relisted** in 0–7 / 8–14 / 15–30 / 31–90 / over 90
  day bands (eBay restarts a GTC listing's start on each relist, so this is not true stock age; on 2026-12-06 about
  17,400 of the 23,299 active listings had started in the week of 23 Nov, after the late-November relists), **order status**, **repeat buyers**, **ship-to states**,
  **stock location** (item location country: US / AE / PK / GB), **listing health** (missing brand, size,
  colour, department, type, SKU; under 3 photos; 3Dsellers "Low Views" / "stale check" tags), **latest sales**.
- **Store by store** (added 2026-12-06, user ask: "along with consolidated section also provide store wise section
  with every store's own listings and numbers"): one panel per store (seller × eBay site) that has listings, below the
  consolidated sections — active listings (in stock / quantity 0), unique SKUs (only here / also elsewhere), listed
  value and average price, sold and sell-through, orders and sales, eBay fees, profit and margin (same estimate rules),
  to ship / returns, top 5 brands and item types (sold, sales, still listed), listing health (no size / colour / brand,
  under 3 photos, Low Views, watchers, listed in the last 7 days, median days since listed), ships-from countries and
  the 5 latest sales. "Show only this store" sets the page's store filter. Order-only site rows (e.g. Artistic Haul ·
  eBay Germany) are a one-line note. Code: `buildStoreViews` + the `storeViews` field.
- **Data and sync:** how many listings/order lines were imported vs. live, last sync, per-store sync errors.
  Since 2026-12-06 (user ask) the page never names 3Dsellers and the reload panel and loaded-files list are hidden;
  the upload only appears while the tables are empty. `POST /api/fashion/insights/import` still works.

USD totals use the same reference exchange rates as Store performance (`OVERVIEW_FX_USD_<CUR>` /
`EBAY_FX_USD_<CUR>` override them).

## Where the data comes from

1. **Baseline — 3Dsellers export** (`listings_<seller>_<US|UK>_<active|ended>.csv`, `orders_<seller>_<site>_all.csv`).
   Uploaded on the page, one file per request (`POST /api/fashion/insights/import`), streamed from disk in
   500-row batches (the server has 3.8 GB RAM; a whole-CSV-in-heap import crashed prod before). The upload is
   deleted after loading. The browser sends each file's date as `exportedAt`, which becomes the seller's
   `baseline_at`: the live sync replays eBay changes from one hour before it. Reloading a file is idempotent; an
   **active** file marks that seller+site's earlier baseline listings that are missing from it as ended.
2. **Orders, live** — copied from Omni's own eBay order poll (every minute, user rule) for every Fashion store,
   no extra eBay calls. The same eBay order id + item id is one line whichever source wrote it (older Omni
   orders carry no item id: it is taken from the baseline line of the same order and SKU, else from the seller's
   listing with that SKU, so the order is not counted twice): the live poll
   owns status, shipping and refunds; the export keeps fee, profit and return status.
3. **Listings, live** — `fashion-insights-sync.service.ts`, hourly at :20 (`FASHION_INSIGHTS_SYNC_CRON`), for
   each Fashion eBay store whose account is connected:
   - `GetSellerEvents` from the watermark to now in ≤ 24 h windows (split further if a window nears eBay's
     3,000-item cap): every listing listed, revised, sold or ended;
   - `GetSellerList` by start time for the same window: new listings with item specifics, category and photos;
   - listings still lacking a brand borrow item specifics from Omni's listing mirror.
   About 2 Trading calls per seller per hour. A seller with no baseline, a watermark older than 30 days, and the
   weekly full run (Mon 04:40, `FASHION_INSIGHTS_FULL_SYNC_CRON`) pull every live listing instead (~1 call per
   200 listings) and mark active listings not returned as ended.
   The shared listing mirror and its weekly schedule are not touched.

The eBay seller login links a store to its baseline: `connected_ebay_accounts.ebay_username` when real, else one
`GetUser` call (most prod accounts store an `unknown_<ts>` placeholder). Disable the sync with
`FASHION_INSIGHTS_SYNC_DISABLED=1`.

## Privacy

Order files contain buyers' names, addresses and phone numbers. None of it is stored: order lines keep only the
ship-to country and state and a 16-hex SHA-256 of seller + buyer login (to count repeat buyers). The uploaded file
is deleted as soon as it is loaded.

## Tables (migration `1792800000000-FashionMarketInsights`)

`fashion_market_listings` (item_id PK), `fashion_market_order_lines` (line_id = `<order id>:<item id>`),
`fashion_market_sellers` (seller login → Omni store, baseline and sync watermarks, last sync status),
`fashion_market_imports` (one row per uploaded file). See [DATABASE_MAP.md](../DATABASE_MAP.md).

## Known limits

- Profit exists only for orders in the 3Dsellers export; Omni's poll records no eBay fee for most orders, so the
  fee rate is computed on orders that have one.
- The 3Dsellers export only reaches back to mid-August 2026 for orders; older sales need eBay Seller Hub order
  reports (not loaded).
- Listing age is since the current listing started (relists reset it).
- A store whose eBay login has expired keeps its orders flowing only if Omni's order poll still works for it;
  its listings stay at the last sync until it is reconnected.

## First load (2026-12-06)

First live sync 00:20 UTC: 38 listing changes across the three stores; Prime Wardrobe De reported as needing a
reconnect. It also showed 193 orders counted twice (Omni lines keyed by SKU, see above) — fixed in the next release
by the item-id fallback; the SKU-keyed rows were deleted and the orders recopied.


All 12 files of the 2026-12-06 export (4 sellers/sites: artistichaulusa US + UK, thefashionstory US,
primewardrobeusa US): 49,275 listing rows (48,977 distinct items, 23,308 active) and 298 order lines, 0 rows
rejected. A dry run on a scratch database loaded them in ~40 s with < 160 MB memory; the insights query answers
in < 1 s.

## Loading speed (2026-12-30)

The page runs about 25 aggregate queries (4-7 s). `FashionInsightsService` keeps each result in memory per
period and account (`insights-cache.ts`): up to 1 minute it is returned as is, up to 10 minutes it is returned
at once while a new one is computed, after that the request waits. "Sync now" and an import clear it; the
hourly background sync does not, so figures can be up to 10 minutes behind it.
