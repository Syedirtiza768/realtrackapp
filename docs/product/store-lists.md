# Store lists

**Added:** 2026-12-21, live since 05:29 UTC (release 1 of 6; the plan is in [store-lists-design.md](store-lists-design.md)) · **Route:** `/auto-parts/store-lists` · **API:** `/api/store-lists` · **Code:** `backend/src/store-lists/`, `src/components/store-lists/`

## Why

Several teams run several eBay stores from one PIM. Each team chooses the parts its stores sell and needs to see them apart from everyone else's. Store lists replace [My Store](virtual-stores.md), which held units for one person and was never used on production.

## Business rules

1. **A list belongs to a store.** Everyone who can use the store sees the same list. Each part shows who added it.
2. **Stock is shared (owner's decision, 2026-12-21).** The same part may be in any number of lists. Adding a part reserves nothing and changes nothing on the part.
3. **Teams run stores.** An admin ticks a team's stores in Settings → Teams. Every member of an active team then has `operate` access to those stores, everywhere in Omni Core, not only in store lists. Assigning a store to one person still works; the higher level wins.
4. **Only a store's admin can hand it to a team.** Changing a team's stores, or the people of a team that has stores, needs `admin` access to those stores (or access to all stores), besides `teams.manage`.
5. **All-store access is unchanged.** A person with `users.store_access_all = true` still sees every store. To limit someone to their team's stores, an admin switches that off for them.
6. **Some parts can't be added.** `pimPublishBlock()` decides (offline-only stock, inspection not approved, and so on). The refusal shows the reason.
7. **Stages.** *Live*: an active eBay listing for the SKU in this store. *Sold out*: not live and no stock. *Ended*: was live, isn't now, still has stock. *Picked*: everything else.
8. **Live parts can't be removed.** End the listing first. Other parts can be removed at any time; they stay in the catalogue.
9. **Parts already live are brought in.** Every night at 04:25 UTC, and on demand with "Bring in live listings", catalogue parts with an active listing in the store are added and marked "Already on eBay".
10. **Auto parts only.** Stores owned by another vertical (`stores.vertical_config`) have no list.

## Where "live" comes from

A part is live when either is true for its SKU and the store:
- `ebay_published_listings` has an active row (the synced copy of eBay, refreshed weekly in full);
- `ebay_listing_channels` has a `published` row (what Omni published, checked daily by `ListingLivenessService`).

The parts on screen are re-checked against these tables each time a page of the list is opened. Nothing here calls eBay, so a listing ended outside Omni can show as live until those syncs notice.

Matching is by exact SKU. A SKU reused for a different part would match too.

## Publishing

Release 1 has no Publish button in the list; publish from the Catalog or the part's page as before. People limited to certain stores can now do that for auto parts too (until 2026-12-21 they had to use My Store). They can publish only to stores they may operate.

## Permissions

| Key | Use |
|---|---|
| `pim.claim` | Open store lists; add, remove and sync in stores with `operate` access. The key is kept from My Store so that customised production roles need no change. |
| `catalog.view` | See which lists a part is in |
| `teams.manage` | Set a team's stores (with rule 4) |

## API

All routes take `organizationId` (query for GET, body for POST).

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/store-lists/stores` | The user's stores with teams, stage counts, `canEdit` and `connected` |
| GET | `/api/store-lists/products?ids=a,b` | Lists each part is in, its stock and why it is blocked (at most 200 ids) |
| GET | `/api/store-lists/:storeId/items` | 50 parts per page; `stage`, `source`, `q`, `offset` |
| POST | `/api/store-lists/:storeId/items` | Exactly one of `catalogProductIds`, `listingIds` (at most 1,000) or `filter` (the PIM page's filters, at most 5,000 matches) |
| POST | `/api/store-lists/:storeId/items/remove` | `{ catalogProductIds }`; returns `removed` and `stillLive` |
| POST | `/api/store-lists/:storeId/sync` | Bring in live parts, in the background |
| PUT | `/api/teams/:id/stores` | `{ storeIds }`; replaces a team's stores |

`GET /api/teams` now also returns each team's `stores`.

## Data

- `team_stores`: team and store, unique together.
- `store_list_items`: one row per store and product, with `source` (`picked` or `existing`), `added_by` and a copy of the eBay state (`live_status`, `ebay_item_id`, `live_price`, `live_currency`, `live_quantity`, `live_checked_at`).
- `store_list_events`: who added or removed what.
- `idx_epl_store_sku_active` on `ebay_published_listings`: partial index over active listings. Without it, matching the largest store passed 45 seconds on production; with it, 240,000 listings against 50,000 products took 2 seconds locally.

Migrations `1794300000000-CreateStoreLists` (new tables only) and `1794300000001-PublishedListingsStoreSkuIndex` (built concurrently, so it doesn't block writes).

## Not in this release

Store prices and rules, publishing from the list, export and import, templates, MCP tools and the manager overview. See the build order in the design.
