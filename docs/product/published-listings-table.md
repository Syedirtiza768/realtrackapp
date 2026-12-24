# Published Listings: edit many listings in the table

**Status (2026-12-25):** built on branch `feat/published-listings-table-edit`; not deployed, not yet tried on a real eBay listing. Title, price and quantity only.

## What it does

**Edit in table** (needs `published_listings.manage`) turns the title, price and quantity of every active or out-of-stock listing into cells. It works for all eBay stores the person may operate, auto parts and fashion.

- Type, paste cells from Excel (down the rows, and across title → price → quantity), Ctrl+D for the value above, Enter and arrows between rows, Esc for the old value.
- Tick rows, on several pages if needed, and fill in one change: price by % or amount, a set price or quantity, or replaced title text.
- Changed cells are coloured and show the old value. Unsaved changes stay in the browser tab (session storage) while paging or reloading.
- **Review and save** lists old → new. Price drops of more than 30% must be ticked as correct. At most 200 listings per save.
- Each row then shows Sending, Updated or eBay's reason. A failed row keeps its typed values. Progress resumes after a reload.
- **Edit history**: the latest 200 changes of the last 90 days, with person, old and new value and result.

## Rules

- Only changed fields are sent. A value eBay already has is not sent.
- Every change is compared with eBay right before sending. If a changed field no longer has the value the person saw (a sale, an edit on eBay), the row is **not sent**; the table shows eBay's current value and the person can save again.
- One open change per listing. One failure does not stop the others.
- Quantity changes that eBay listing only, not Omni stock. The next sale of the part can set it again. Quantity 0 shows as out of stock; whether eBay keeps such a listing depends on the store's out-of-stock setting.
- About 3 Trading calls per listing. A save is refused when it would leave fewer than 1,500 of the shared daily calls.
- eBay itself may refuse a title on a listing with sales, or a price during a sale event. The row shows eBay's text.
- Stores whose eBay login has expired are refused with that reason.

## How it works

`StoreTableEditsController` / `StoreTableEditsService` (`backend/src/store-lists/`) check access and write one `store_live_changes` row per listing under one batch id. The existing `store-live-changes` queue sends them through `StoreLiveService`, which handles listings made with the Trading API and with the Inventory API, and reads the listing back. No new table or permission.

The site used for a call comes from `listing_site`, so a US store's UK listing is edited on eBay UK. The store list's own price is only updated when the listing is on the store's own site.

Frontend: `src/components/published-listings/` — `tableEdits.ts` (rules), `useTableEdits.ts` (drafts and progress), `TableEditPanels.tsx` (cells, bars, panels).

## Changed elsewhere

- The Bulk box no longer has "Set price" and "Set quantity": that path only works for listings with an Inventory offer, which most lack.
- The detail page's "Quick revise" still uses that older path.

## Not included yet

Policies, category, item specifics, photos and description.
