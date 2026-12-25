# Vertical parity and Seller Hub coverage: audit and build (2026-12-25)

**Status:** pull request #191 (branch `feat/vertical-parity-sellerhub`), not merged, not deployed. No change was made on eBay or to production data; production was only read.
**Spec of what was built:** [store-workspace.md](../product/store-workspace.md). **Tests:** [TESTING.md](../operations/TESTING.md).

## The request (owner, 2026-12-25)

> Analyse the whole application in depth. Every vertical should have the same capabilities. Whatever the eBay API grants us, the application should use, so nobody has to go to Seller Hub: complete management of eBay listings and the business from here. Keep everything consistent, break nothing that works. Improve the prompt, fill the gaps, execute.

Added the same day: make it as easy and flexible to use as possible; extend the MCP tools as each capability is built; and add a recommendation engine that shows listing and store health from eBay's rules and good practice, explicit and real, that never gets in the way of work and can be applied in one click.

## The improved brief

> Give Auto Parts, Fashion and Business & Industrial **one store workspace with the same views**: health, live listings, orders, returns, buyer messages, offers, feedback, sales and promoted listings, and money. Build each view once, on the eBay access the stores already have, and open it to a vertical through that vertical's own permissions, so one vertical's people can never open another's stores.
>
> Every change goes to eBay first, is logged with who asked and what eBay answered, and is never reported as done on a guess. Nothing that works today changes its address, its permissions or its behaviour. Where eBay gives outside apps no access, say so and name what is needed.
>
> On top, a **store health** view lists what eBay's rules and good selling practice say about the store right now: each finding counted from real data, with its reason and the listings or buyers it is about, and one safe step where one exists. It advises only. The same reads and changes are offered to AI assistants over MCP, with every change approved in the web app.

What the original request left open, and what was decided:

| Gap | Decision |
|---|---|
| "Same capabilities" for catalogues that differ (parts with fitment, clothes with sizes, industrial items) | The same for everything that happens **after a listing is live**, which is where the verticals had drifted apart. Intake, enrichment and publishing stay each vertical's own; they exist in all three already. |
| Which eBay access counts as "granted" | What each store's login can reach today, tested with a read-only call per API on all 16 connected stores, not what the code asks for. |
| "Complete" | Everything eBay offers outside apps and these logins can reach. Areas that need the stores to be reconnected with more permissions are listed, not built blind. |
| Who may do what in Fashion and B&I | Their roles had no order permissions. Five new keys, with defaults that mirror Auto Parts (operators see and send, managers refund, run sales and see payouts). |
| One click vs safety | One click opens the exact statement of what will happen on eBay; a second confirms. What a click acts on is worked out again on the server. |
| Fashion price floor | A fashion listing is never lowered, put on sale or offered under its MergeKart price (owner rule, 2026-12-16), wherever the change starts. |

## How it was checked

- Code: every eBay call in `backend/src` and every route, menu and screen per vertical in `src`, on `main` `5e774994`.
- Production, read only (2026-12-25): stores per vertical, their listings and orders, and one harmless read per eBay API for each of the 16 connected stores. Samples of eBay's real answers were used to write and check the parsers.
- Every new database query was run on production with a 30-second limit and a read-only connection. This found three faults before release (see "Found while checking").

## What the stores' eBay logins can do

All 16 connected stores (13 Auto Parts, 3 Fashion) gave the same result. Business & Industrial has 2 stores, both waiting to be reconnected.

| eBay area | Reachable | Used before | Now |
|---|---|---|---|
| Listings: create, revise, end, relist (Trading, Inventory) | Yes | Yes | Unchanged; edit, end and relist now also for Fashion and B&I stores |
| Orders, shipping, refunds (Fulfillment) | Yes | Auto Parts only | Every vertical |
| Returns, cancellations, item not received, cases (Post-Order) | Yes | Auto Parts only | Every vertical |
| Buyer questions and the eBay inbox (Trading) | Yes | No | **New:** read, answer, message the buyer of an order |
| Best offers (Trading) | Yes | No | **New:** accept, decline, counter |
| Offers to buyers who watch a listing (Negotiation) | Yes | No | **New** |
| Feedback (Trading) | Yes | No | **New:** read, reply, leave feedback |
| Sales, order discounts, volume pricing, coupons (Marketing) | Yes | No | **New:** list, create and end sales; pause and resume the others |
| Promoted listings (Marketing) | Yes | No | **New:** campaigns, add listings, pause, resume, end |
| Payouts, funds, fees (Finances) | Yes | No | **New:** read |
| Selling limit (Account) | Yes | No | **New:** read, with how much is live |
| Business policies (Account) | Yes | Read, apply, return policy edit | Unchanged; creating shipping and payment policies is still on eBay |
| Traffic, seller level, service metrics (Analytics) | **No (403)** | – | Needs every store reconnected with `sell.analytics.readonly` |
| Payment disputes (Fulfillment) | **No (403)** | – | Needs reconnect with `sell.payment.dispute` |
| Store categories, storefront (Stores API) | **No (403)** | – | Needs reconnect with `sell.stores` |
| eBay's newer Message and Feedback APIs | **No (403)** | – | Not needed: the Trading calls above work |
| Policy violations per listing (Compliance API) | **No (404, empty)** | – | eBay gives these logins no violation report; store health checks its rules itself |
| Shipping labels, sold-price research, bank and tax details, limits, appeals | Not offered to outside apps | – | Seller Hub |

## What each vertical could do after a listing went live

Before this work (from the code, and 26,755 live listings and 400 orders of 90 days in the three Fashion stores on production):

| Capability | Auto Parts | Fashion | B&I |
|---|---|---|---|
| See live, ended and out-of-stock listings of a store | Yes | No | No |
| Edit, reprice, end, relist; bulk price, quantity, policies | Yes | No | End only |
| Orders: send with tracking, cancel, refund, packing slips | Yes | No (a 25-line "latest sales") | No |
| Returns, cancellations, item not received | Yes | No | No |
| Buyer messages, offers, feedback | No | No | No |
| Sales, promoted listings | No | No | No |
| Payouts and fees, selling limit | No | No | No |
| Store health and recommendations | No | No | No |
| Log of what was sent to eBay | Yes | Publish runs only | No |

Now every row is **Yes in all three**, in the same views and through the same code. Two things stay with Auto Parts because they belong to its catalogue: the parts lists ("Parts in this store", "Not live yet", prices, listing designs), and photo templates, which are applied in the Auto Parts publish path.

## What was built

1. **One workspace for every vertical.** New routes `/fashion/store-workspace` and `/business-industrial/store-workspace`, and one API, `/api/store-workspace/:workspace/…`, that runs the existing live-listing, order and return services inside the vertical's scope. Auto Parts keeps `/api/store-lists/…` unchanged; a test proves its store filter is byte for byte the old one.
2. **Messages, Offers, Feedback, Sales & ads, Money** as new views, in all three workspaces including the Auto Parts page.
3. **Store health** with one-click actions (rules below).
4. **MCP:** 3 read tools and 7 actions over the same API (`list_store_workspaces`, `get_store_health`, `read_store_desk`; `apply_store_health_action`, `answer_buyer_question`, `answer_best_offer`, `reply_to_feedback`, `create_store_sale`, `send_offers_to_watchers`, `change_live_listings`). Every action is approved in the web app, as before.
5. **Ease of use:** the same tabs everywhere, kept in the page address; "Read from eBay at … / Read again" on every list; saved replies per store; Ctrl+Enter to send; listings ticked in "Live on eBay" go straight into a sale or an ad campaign; item numbers can be pasted in any layout; each view shows what was sent from it.

No database migration: what is sent is logged in the existing `store_order_actions`.

## Store health rules

Each finding is counted from the store's own data or read from eBay at that moment. A part that cannot be read is named as "could not be checked", never guessed. Points are taken off a score of 100; a finding about a share of the listings costs more the larger the share.

| Finding | Rule or practice behind it | One click |
|---|---|---|
| Returns or requests waiting for our answer | The buyer can ask eBay to step in; eBay then decides and it counts against the seller level | Opens Returns |
| Orders past the date eBay expects them sent; orders due within 24 hours | Late shipment rate is part of the seller level | Opens Orders |
| Buyers waiting for an answer (more than a day = act now) | Communication is rated by buyers; fast answers sell | Opens Messages |
| Offers waiting, expiring within a day | An unanswered offer expires after 48 hours | Opens Offers |
| Negative feedback without a reply | New buyers read it first | Opens Feedback |
| Buyers without feedback from us | Feedback given brings feedback back | **Leave positive feedback** (25 a click) |
| SKUs live more than once on the same eBay site | eBay's duplicate listings policy | **Check on eBay**, then **End the extra copies** |
| Listings live 90 days or more without a sale | eBay's search favours listings that sell | **10% sale for 14 days** (500 a click) |
| Fashion listings under their MergeKart price | The store's own floor rule | – |
| Titles under 40 of eBay's 80 characters | Search matches the title | – |
| Listings with one photo or none | eBay allows 24 free | – |
| Listings without a SKU | A sale can't be matched to stock | – |
| The copy of the listings is older than 8 days | Every count comes from it | **Read all from eBay** |
| Listings with watchers who can get an offer | The buyers closest to buying | **10% offer to watchers** (50 a click) |
| 85% or more of the selling limit taken | At the limit eBay refuses new listings | Opens Money |
| eBay shows a negative amount ready for payout | eBay charges the payment method on file | Opens Money |

Found on production while checking, as examples of what it reports: one Auto Parts store has 107,123 of 119,942 listings without a sale in 90 days and more than 1,263 SKUs that look live twice; the three Fashion stores have 381, 610 and 364 live listings under their MergeKart price; one Auto Parts store shows a negative amount ready for payout.

## Rules that protect what works

- Auto Parts routes, permissions and screens are unchanged; the new API is additional.
- A vertical's route opens only that vertical's stores, and every route checks what the user may do there. Fashion and B&I roles still hold no `orders.*` key, so the unscoped `/api/orders` list stays closed to them.
- Duplicates are never ended on the word of the local copy: a group is ended only after every listing in it was read from eBay within the last day.
- A fashion price is never lowered under its floor; sales and offers leave such listings out and say how many.
- Lists read from eBay are kept for one to two minutes. Reading stops when fewer than 500 of the day's shared Trading calls are left; answers to buyers go on until 50 are left.
- Money back, accepting an offer, a discount above 30%, a whole-store sale and an ad rate above 15% each need their own right or a second confirmation, checked on the server.

## Found while checking against production

| Fault | Fix before release |
|---|---|
| The price-floor lookup read `listing_records`; the floor is kept on `catalog_products` | Corrected in all three places; 256 of 300 sampled floor listings are now caught at 0% |
| Reading how fresh a store's copy is took over 30 s for a store with no recorded full read | A 200-row sample (0.35 s) |
| "Duplicates" can be old rows of the local copy; ending by that copy could end a SKU's only live listing | Check on eBay first; end only confirmed groups |

## Not done

| Item | Why | Needs |
|---|---|---|
| Traffic and seller-level reports, payment disputes, store categories | The logins lack the permission | The owner reconnects each store after the scopes are added to the connect link |
| Create and edit shipping and payment policies | Large forms; policies can be applied to listings from here | A later release |
| Scheduled listings, auctions, variations management | Trading API work per listing type | A later release |
| Health findings that need eBay's own violation report | eBay returns nothing for these logins | – |
| Business & Industrial in practice | Its 2 stores wait to be reconnected (owner, 2026-12-20: not now) | The owner |
| A real change on eBay from any new view | Would change live stores | Listings, a buyer question and a small sale chosen by the owner |
| Listing titles in the local copy contain `&apos;` | Shown correctly since the second batch; the stored values are unchanged and the writer is not found yet | A one-time repair of the stored titles (needs a go-ahead), and the fix at the writer |

## Next steps, in order

1. Merge pull request #191. The database-backed suites (507 tests on PostgreSQL) and a start of the whole backend passed on 2026-12-25.
2. Release (backend and frontend; no migration). The five new permissions are added to roles at start-up; a role customised in Permissions must be given them by hand.
3. With the owner: one real answer to a buyer, one real offer answer, one small sale, on a store of each vertical.
4. Add `sell.analytics.readonly`, `sell.payment.dispute` and `sell.stores` to the connect link and reconnect the stores; then build traffic, seller level and disputes.
5. Policies (create, edit).

## Second batch (same day, branch `feat/store-workspace-discounts-overview`, stacked on pull request #191)

- Volume pricing, order discounts and coupons can now be created and ended, not only paused. Their request shapes were modelled on promotions the stores already run (read from eBay).
- The store page of every workspace opens with what waits in each store, from Omni's own records.
- A whole-store promotion on a fashion store states how many listings it would take under their MergeKart price before it is confirmed.
- Titles stored with XML escapes are shown as written. On production 7,512 of 8,883 live titles of one fashion store and 4,993 of 9,048 of another are stored that way; eBay's own answers show the real titles are correct. The stored values and the writer that leaves them escaped are still open (KNOWN_ISSUES R41).
