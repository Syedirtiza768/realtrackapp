# Store lists: teams pick from PIM, price, enrich, template and publish

> **2026-12-21, later the same day:** the owner asked for the whole of Seller Hub's daily work here. Photo templates and live listing management come first, in [store-workspace.md](store-workspace.md). Description templates followed as [store-designs.md](store-designs.md). The MCP tools followed as release 5 (see [store-lists.md](store-lists.md)). The manager overview followed as release 6, which also removed My Store.

**Status:** agreed 2026-12-21 (shared stock: yes). Release 1, release 2 (prices and publishing) and release 3 (export and import) are live since 2026-12-21; see [store-lists.md](store-lists.md). "Suggest to PIM" was left out of release 3. Release 4 (listing designs) is live since 2026-12-21; see [store-designs.md](store-designs.md). Release 5 (assistant tools) and release 6 (overview for managers, My Store removed) are live since 2026-12-21. All six releases are done. Auto Parts first. Replaces "My Store" ([virtual-stores.md](virtual-stores.md)), which had 0 items on production on 2026-12-21.

## The request (owner, 2026-12-21)

Several teams run several eBay stores from one shared PIM. Each team chooses items for its stores and sees its chosen items separately. The team sets its own prices and publishes. Before publishing it can export any SKUs, have Claude or another tool enrich them, or use our MCP connector. Each store can have its own listing templates.

## The improved brief

> Build **store lists** in Omni Core. PIM stays the one shared source of parts. Each eBay store gets its own list, worked on by the team assigned to that store.
>
> 1. **Pick.** From PIM, a team member selects parts (one, many, or everything matching a filter) and adds them to one of their stores. Adding never changes the PIM record.
> 2. **See.** The team sees only its stores' lists. Each part shows its stage: Picked, Needs work, Ready, Publishing, Live, Failed, Sold out or Ended.
> 3. **Price.** The team sets the store's price per part, in bulk or by a store rule, in the store's currency. Other stores and the PIM base price don't change.
> 4. **Enrich.** The team exports any selected SKUs to a file, has Claude or any other tool improve it, and imports it back. It sees every change before saving. The same work can be done through the Omni MCP connector.
> 5. **Template.** Each store has its own listing template. The team previews a real part in it before publishing.
> 6. **Publish.** The team publishes to that store. Parts that aren't ready are held back with the reason.
> 7. **Oversee.** Managers see every store's list, who picked, priced and published what, and what is stuck.
>
> A team's text, price and template affect only its own store. Stock is always shared, so a sale in one store updates the others.

## What exists today (checked 2026-12-21)

| Need | Today | Gap |
|---|---|---|
| Shared PIM | 50,924 auto parts in the catalogue | None. Only catalogue parts can be published; a product found only in the PIM product-data tables can't. |
| Teams | 10 teams with members | A team can't own stores. Stores are assigned to people, and only 3 of the 12 team members have one. |
| Separate view | `store_access_all = false` limits a person to assigned stores | 22 of 24 active users have access to all stores, so nobody is really separated. |
| Own list | "My Store": one person's reserved units, unused | Per person rather than per store. Reserves units, so a one-unit part can be held by one person only. |
| Own price and text | `listing_store_overrides` holds price, title, description, category, condition, photos, fitment and policies per store, and publishing already reads it | No screen for text. Price only inside My Store. |
| Export | PIM CSV and Seller Hub zip | No export of a chosen store list, and no way to import the result back. |
| MCP | Can propose details, fitment and photos, and publish, each with approval in the web app | Edits the shared record, not one store's version. |
| Templates | The old Templates page was removed on 2026-12-19 as unused | Nothing per store. Publishing also strips `<style>` blocks and cuts descriptions at 4,000 characters, which would break a designed template. |

**The stock fact that shapes the design.** 43,989 of the 50,924 parts have exactly one unit. 29,629 of those single-unit parts are already live in two or more stores. A rule of "one team per part" would contradict how the business already sells.

## Gaps filled (proposed rules)

### Lists and access
- A list belongs to a **store**, not to a person. Everyone on the store's team sees the same list. Each row shows who added it.
- A team is given one or more stores. Its members get those stores through the team; assigning a store to one person still works.
- Before teams are really separated, their members are switched from "all stores" to their team's stores (not done by the release). Managers and admins keep all stores. Each name is confirmed with the owner.
- When a part is already live or listed by another store, PIM shows the store's name. It is a notice, not a block.
- Removing a part from a list is allowed only when it isn't live there, or after its listing is ended with a confirmation.
- Parts already live in a store are added to its list as Live, so the list is complete from day one.

### Stock
- The same part can be in several stores' lists. Nothing is reserved.
- A sale lowers the shared quantity, and the existing cross-store sync updates the other stores.
- A store whose eBay login has expired can't be synced. Its list shows a warning, because its listings can oversell.

### Prices
- The PIM base price (USD) stays the reference. Without a store price, the current conversion applies (AU ×1.55, DE ×0.92; GBP as it is converted today).
- A store rule can set a percentage up or down, a fixed amount, rounding (such as .99) and a minimum.
- A typed price wins over the rule. Rule prices follow the base when it changes; typed prices don't, and are flagged when the base moves.
- A price more than 30% below the base asks for confirmation. It doesn't block.
- Changing the price of a live part shows old and new, and is sent to eBay only when the user confirms.

### Export, enrich, import
- Export the selected SKUs, a filter result or the whole list, as Excel or CSV, one row per part.
- Columns come in two groups. **Reference:** SKU, brand, part numbers, photo links, base price, required eBay specifics, fitment summary. **Editable:** title, description, item specifics, category, condition note, price. Fitment has its own sheet.
- The Excel file has an instruction sheet that tells an AI tool the rules: 80-character title, required specifics, never invent part numbers or fitment, leave unknowns blank.
- On import, a blank cell means "no change". A row is matched by SKU, store and version.
- Before saving, the team sees counts, a before/after for each part, and the refused rows with reasons. Refused: unknown SKU, over-long title, invalid category, fitment not in eBay's vehicle list. If someone edited the part after the export, the row is shown as a conflict.
- Imported text goes to **that store's version only**. "Suggest to PIM" sends a correction for the shared record to the PIM owners.
- An import can be undone as a whole while its parts haven't been published.

### MCP
- New tools: list a store's items, add parts, propose text and prices for one store, and publish that store's ready parts.
- They follow the existing rules: Claude prepares, the user approves in the web app, and access is the signed-in user's own stores.

### Templates
- A template belongs to a store. A store can have several: one default, and others chosen by category.
- It holds the page design plus fields filled from the part: title, description, specifics, fitment, photos, part number, shipping and returns text, and store name.
- It also holds the store's defaults: eBay policies, item location, price rule and title pattern.
- Editing is by blocks (header, photos, description, specifics, shipping, returns, footer) with an HTML view for advanced users. Starter designs are included, and a template can be copied to another store.
- Preview uses a real part, on desktop and phone.
- Scripts, forms and outside links are refused, because eBay doesn't allow active content. Styles are written inline so eBay keeps them.
- The 4,000-character cut stays for the plain product text and is lifted for the templated description. eBay's limit for that field is confirmed during the build.
- Templates are versioned. Changing one affects new listings only; updating live listings is a separate, confirmed action.

### Publishing
- Uses the existing publish job, with the store's price, text and template. There is no second publish path.
- **Ready** means: photo, valid title, leaf category, required specifics, condition, price, stock, policies, and fitment where eBay requires it.
- Publishing the same part from the Catalog page to that store uses the store's version as well, so both routes give the same listing.
- Team members publish directly. Requiring a manager's approval can be a per-store switch.

## Screens

1. **PIM / Catalog:** select parts, then "Add to store list". A column shows which stores have the part.
2. **Store lists** (`/auto-parts/store-lists`, replacing My Store): a store picker, a tab per stage, and a table with bulk price, export, import, preview and publish.
3. **Part editor:** the shared value beside the store's value for each field, with "Use shared value".
4. **Store setup:** team, templates, price rule, policies and location.
5. **Overview for managers:** per store, how many are picked, ready, live, failed and sold, and by whom.

## Data

- New: `store_list_items` (store, part, stage, added by, enriched by and when, template), `team_stores`, `store_listing_templates` with versions, `store_price_rules`, `store_list_imports` with per-row before and after.
- Reused: `listing_store_overrides` for the store's price, text, category, fitment and photos; the publish job; the cross-store sale sync; the MCP approval flow.
- Retired once the new page is live: `virtual_store_*` (all empty).

## Effect on earlier decisions

- **D1 (shared price):** stays as the base. A store list may set its own price.
- **D2 (text per marketplace):** stays as the default. A store list may hold its own text.
- **D7 (no per-store overrides in the Publish dialog):** stays. Overrides are made in the store list, not in the dialog.
- **Virtual stores rules 1 to 5 and 13 (units reserved, publish only from My Store):** dropped.

## Build order

Each step is released on its own.

1. Team stores, store lists, "Add to store list" from PIM, and existing live listings brought in.
2. Store prices and price rules, readiness, and publishing from the list.
3. Export and import with preview and undo.
4. Store templates with preview.
5. MCP tools for store lists.
6. Manager overview, then removal of My Store.

## Decision taken (owner, 2026-12-21)

- **The same part can be in several stores' lists, with shared stock.** One store per part would have conflicted with the 29,629 single-unit parts already live in two or more stores.

The other rules above are defaults the owner can change at any step.
