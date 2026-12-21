# Personal virtual stores ("My Store")

> **Superseded 2026-12-21** by [store lists](store-lists.md). The page and menu entry are gone and its address redirects. The API, the hourly upkeep and the tables still exist (0 rows on production) and are removed in the last store lists release. The last sentence of rule 13 no longer holds: people limited to assigned stores may publish auto parts from the Catalog.

**Added:** 2026-12-15 · **Route:** `/auto-parts/my-store` · **API:** `/api/virtual-stores` · **Code:** `backend/src/virtual-stores/`, `src/components/virtual-stores/`

## Why

The business assigns eBay stores to people. One person can have several stores, and one store can be shared by several people. Before this feature, anyone who could publish could list any PIM product on any store. Stock was a single number per SKU, and nothing recorded who was working on which units. Two people could list the same units, and someone limited to certain stores was kept out of the others only because the UI hid them.

A virtual store is a person's own workspace. They pick units from PIM into it, then publish those units to any eBay store assigned to them.

## Words

| Term | Meaning |
|---|---|
| PIM product | A `catalog_products` row on the PIM Operations page (`/auto-parts/catalog/pim`). Auto parts only. |
| Assigned store | A store with a `user_store_assignments` row at `operate` or `admin`. `view` is read-only. A user with `users.store_access_all = true` counts as assigned to every store. |
| Claim (item in My Store) | One person holding N units of one product (`virtual_store_claims`). A person has at most one open claim per product. |
| Store listing | The part of a claim listed on one eBay store (`virtual_store_listings`). |

## Business rules

1. **Units are exclusive, the SKU is not.** Several people may hold the same SKU (for example 3 + 2 of 5), but the units held never add up to more than `catalog_products.quantity`. Each claim change locks the product row, so two clicks at the same moment cannot over-claim.
2. **Only publishable stock can be picked.** `pimPublishBlock()` decides this: donor_600 and used_vendor stock is offline-only, engines and Catalog Listings need inspection approval, ENG WD is held. The PIM page shows the reason and disables the button.
3. **A person needs at least one active, connected eBay store** assigned at `operate` or `admin` before they can pick stock.
4. **Expiry.** An item with no live or publishing listing returns to PIM after **14 days** (`CLAIM_TTL_DAYS`). The holder gets a reminder **2 days** before (`CLAIM_REMIND_DAYS`). The clock stops while anything is listed and restarts when the last listing ends or fails.
5. **Split across stores.** One item can be listed on several of the holder's stores. The quantities across all of them may add up to at most the units held, and at most 10 per store (`EBAY_MAX_PUBLISH_QUANTITY`). The split is the user's choice. Publishing to a store already in the split replaces that store's quantity.
6. **One owner per SKU per eBay account.** eBay allows one SKU per seller account, so a store listing is refused when:
   - another person's virtual store already lists that SKU on that store, or
   - the SKU is live there outside virtual stores (an existing `ebay_listing_channels` row). Ask a manager to end that listing first.
7. **Per-store price.** An optional price per store is saved to `listing_store_overrides.price_override`, and the quantity to `quantity_override`. The PIM master data is not changed.
8. **Publishing path.** Publishing uses the normal multi-store pipeline (`EbayMultiStoreListingService.createPublishJob`): same validation, Trading allowance check, worker and Inventory/Trading logic as the catalog publish dialog. A store listing stays `pending` until the job target succeeds (`live`) or fails (`failed`, with eBay's reason).
9. **Sales.** An eBay order line (`order.new`) whose store and SKU match a live store listing reduces the holder's units, that listing's quantity and `catalog_products.quantity`. Each order line is applied once (`virtual_store_sales`). The item is "sold out" when no units are left. The holder is notified. The cross-store sale sync leaves virtual-store listings alone, because their units belong to that store alone.
10. **PIM stock goes down.** When catalog quantity falls below the units held (stock count, damage, an offline sale), the hourly upkeep takes units back from the newest item first. Unlisted units go first, then listings, largest first. Lowered listings are re-published with the new quantity; a listing that reaches 0 is ended. Holders are notified.
11. **Store access removed.** A listing on a store its holder is no longer assigned to is never ended automatically. Workspace owners and admins get one notification asking them to reassign the item or end the listing.
12. **Release and move.** A holder can release units, which ends any live listings after a confirmation. A manager (`virtual_store.manage`) can release or move anyone's item. Moving keeps the listings and reports stores the new holder is not assigned to.
13. **Other publish routes.** Once any units of an auto-parts product are in a virtual store, that product can be published only from My Store. The catalog publish dialog and bulk publish refuse it and say who holds the units. Users limited to assigned stores (`store_access_all = false`) always publish auto-parts stock from My Store. Fashion and Business & Industrial publishing are unaffected.
14. **Store access on publish routes (security fix).** Every eBay publish, bulk-publish, price/quantity and end route now checks on the server that a user limited to assigned stores operates the target store. Before this change, only the UI hid the other stores.

## Permissions

| Key | Default roles | Grants |
|---|---|---|
| `pim.claim` | super_admin, admin, manager, staff, catalog_manager, listing_manager, ops_user, listing_user, supervisor | My Store, picking from PIM, publishing your own items |
| `virtual_store.view_all` | super_admin, admin, manager, supervisor | Team and All items views, history of anyone's item |
| `virtual_store.manage` | super_admin, admin, manager, supervisor | Release or move anyone's item, list workspace people |

Publishing also needs `ebay.publish`, which every role has. Production roles that were customised by SQL need these keys granted the same way.

## Screens

- **PIM Operations** (`/auto-parts/catalog/pim`): a **Units** column ("2 free of 5 · You hold 1 · 2 in other stores", or the block reason) and an **Add to my store** button that opens a drawer to enter the quantity.
- **My Store** (`/auto-parts/my-store`):
  - Totals: items, units held, listed, sold and value.
  - Filters: search, store and status.
  - Each row shows its store listings with their status, eBay link and error.
  - Row actions: **Publish / Change listings** (store split with optional price), **Quantity**, **Release**, **History**, and **Move** for managers.
  - The page refreshes every 15 seconds while anything is publishing.
  - Managers also see a **Team** tab (one row per person, with items expiring within 2 days) and an **All items** tab.

## API

All routes are under `/api/virtual-stores` and take `organizationId` (query for GET, body for writes).

| Method | Path | Permission | Purpose |
|---|---|---|---|
| GET | `stores` | pim.claim | My publishable stores (active, connected, assigned) |
| GET | `availability?ids=a,b` | catalog.view | Held, free and mine per product, plus the block reason (at most 200 ids) |
| GET | `claims` | pim.claim | My items. With `scope=all` (needs view_all): everyone's, filtered by `userId`, `storeId`, `status` (`open` default, `sold_out`, `released`, `expired`) and `q` |
| POST | `claims` | pim.claim | `{ items: [{ catalogProductId, qty }] }`. Picks units; one result per item |
| PATCH | `claims/:id` | pim.claim | `{ qty }`. Change units held (not below what is listed; 0 releases) |
| POST | `claims/:id/release` | pim.claim | `{ endListings }`. Release to PIM |
| POST | `claims/:id/reassign` | virtual_store.manage | `{ toUserId }` |
| POST | `claims/:id/publish` | pim.claim + ebay.publish | `{ targets: [{ storeId, qty, price? }] }` |
| POST | `listings/:id/end` | pim.claim + ebay.publish | End one store listing (units stay held) |
| GET | `claims/:id/history` | pim.claim | Audit events |
| GET | `team` | virtual_store.view_all | Per-person summary |
| GET | `people` | virtual_store.manage | Workspace members, for Move |

## Data

Migration `1793700000000-CreateVirtualStores` adds new tables only:

- `virtual_store_claims`: one partial unique index per (user, product) for open claims, plus indexes for expiry and per-product held units.
- `virtual_store_listings`: partial unique indexes for one open owner per (product, eBay account, marketplace) and one open listing per (claim, store).
- `virtual_store_sales`: keyed by `order_item_id`, so a sale is applied once.
- `virtual_store_events`: the audit trail.

## Not done

- A cancelled or refunded order does not give its units back to the claim.
- No "adopt" action yet to bring a SKU that is already live outside virtual stores into one. A manager ends it and the holder publishes again.
- No per-store title or description override from My Store; price and quantity only.
- The Product Info page (`/auto-parts/pim`, table `pim_products`) has no "Add to my store". Only catalog products can be published, so picking happens on PIM Operations.
