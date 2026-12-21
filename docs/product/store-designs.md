# Listing design per store

**Status:** live since 2026-12-21 12:16 UTC as release 4 of [store lists](store-lists.md). Tried on one real listing the same day (see "Tried on eBay" below). · **Where:** Store lists → a store → "Listing design" · **API:** `/api/store-lists/:storeId/designs` · **Code:** `backend/src/channels/ebay/store-design.util.ts` (rendering), `store-designs.service.ts` (publishing), `backend/src/store-lists/store-list-designs.service.ts` (managing), `src/components/store-lists/StoreDesigns.tsx`

## Why

Each store should present parts its own way. Until now a part's stored description decided the look, in every store. On 2026-12-21, 44,262 of 52,250 auto-parts descriptions were already wrapped in one of four older layouts. Those layouts carry fixed payment, shipping and return terms ("14-day returns") that can contradict the store's real policy. The one used by 9,653 parts also shows Blackline's banner, whichever store lists the part.

## Business rules

1. **A design is a list of blocks** filled from the part when it is published: store header, title, photos, description, condition, item specifics, vehicles, shipping, returns, own text, own HTML. A block with nothing to show is left out. The description block is required.
2. **A store can have up to 20 designs.** One can be the default. A design can be tied to eBay categories; it then wins over the default there. Two designs of a store cannot claim the same category.
3. **No default means no change.** The listing gets the plain description, as before.
4. **It applies to every publish to the store**, from the list, the Catalog or the MCP connector, because it is applied in `EbayPublishService.publishToStore`. That includes publishing a part again whose listing is already on eBay.
5. **Listings already on eBay do not change** when a design is saved or made the default. There is no "apply to live listings" yet.
6. **Only the product text of the stored description is used.** Older layouts are taken apart: banners, "tested by …" promises, payment, shipping and return terms, and vehicle tables (when the design shows vehicles itself) are left out. Only simple formatting survives. If nothing would be left, the whole text is kept. The stored description is not changed.
7. **Return terms and handling time come from the policy the listing is published with**, so the text cannot contradict it. When the policy is not known, the page says "See the return policy of this listing". The store adds its own words below. Most parts name a return policy, and that one wins over the store's default. The same policy name can mean 14 days in one store and 30 in another. The preview uses the store's default policies, so its terms can differ from the listing's.
8. **Words follow the eBay site.** eBay Germany gets German headings and sentences. Other sites get English. Every heading can be typed over.
9. **eBay's rules are checked when saving and previewing:** no scripts, forms, frames or video; pictures over https only; links to eBay pages only.
10. **A design never stops a publish.** If it fails, the plain description is sent and the reason is in the log.
11. **Logo and banner** are uploaded here, reduced to 1,200 pixels wide, and served from the app's public photo address. Every buyer who opens a listing loads them from there. A copy to another store leaves them out, and the copy is not in use until somebody makes it the default there.

## Limits

- eBay allows 500,000 characters in a listing description, markup included; synced listings of our stores have over 100,000. The inventory item's own description field allows 4,000 and keeps the plain text.
- At most 60 vehicle rows are shown, with years as ranges; the rest are in the listing's compatibility list.
- Text fields can use `{title} {sku} {mpn} {brand} {store} {condition} {returns} {handling}`.

## API

Reading and previewing need `pim.claim` and view access to the store. Changing needs `pim.claim`, `ebay.publish` and `operate` access. All take `organizationId`.

| Method | Path under `/api/store-lists/:storeId` | Purpose |
|---|---|---|
| GET | `designs` | The store's designs and three to start from |
| POST, PUT, DELETE | `designs`, `designs/:id` | `{ name, look: { accent, font }, blocks, categoryIds }`; each save raises the version |
| PUT | `designs/default` | `{ id }` or `{ id: null }` |
| POST | `designs/preview` | An unsaved design on a part of the list; `search` picks the part |
| POST | `designs/:id/copy` | `{ targetStoreId }` |
| POST | `designs/upload` | Multipart `file`; returns the public address |

## Data

`store_designs` (migration `1795000000000`): store, name, `look`, `blocks`, `is_default` (one per store), `category_ids`, `version`. Adding, changing, deleting and choosing a default are in `store_list_events`.

## Not included

- Editing only the product text of a live listing. "Edit" in "Live on eBay" shows the description as eBay has it, so with a design it shows the whole designed page. To change the text, change it for the store (import) or in the PIM and publish the part again.
- Applying a design to listings that are already live.
- A design chosen for one single part.
- A title pattern per store. Default policies and the price rule are set where they were before.

## Tried on eBay (2026-12-21)

One part, `BMW-8214-WHITE-D5-H`, was published from Store lists to Salvage Auto Parts at 12:30 UTC with the "Store header" design, tied to category 179850: eBay item 920278992376. Compared on eBay's own page:

- The header, title, photo (from eBay's own picture address), product text, item specifics, vehicles, own text, shipping and returns all show, on desktop and at phone width.
- Handling time ("within 3 business days") and returns (14 days, buyer pays) match the listing's policies. The preview had shown the store default's 30 days (rule 7).
- eBay holds 72 compatible vehicles. Its public page showed them only about ten minutes after publishing, so a missing compatibility table right after a publish is not a fault.

The test listing was ended from "Parts in this store" at 12:38 UTC, at the owner's request. Blackline's listing of the same part and the stock did not change. The design is still saved in the store.

Not tried on eBay yet: a logo or banner, a German listing, own HTML, and a publish through the Inventory API (this one went through the Trading API).

Seen, not fixed: the vehicle table can end with a row without trim and engine (here "2006 BMW 325i") although fuller rows cover that year. And "Live on eBay" does not show a part right after it is published, because that tab reads the synced copy of eBay; use "Parts in this store" until the next read.
