# Automatic messages to buyers (Fashion)

**Status (2026-12-26):** live 2026-12-26 17:09 UTC (PR #199, images `automsg-95d33092-20261226`). The Fashion Story is on **Test run** since 2026-12-26 17:23 UTC; every other store is off. No message has been sent on real eBay. · **Page:** `/fashion/store-workspace`, view "Automatic messages" · **API:** `/api/store-workspace/fashion/:storeId/auto-messages` · Part of [store-workspace.md](store-workspace.md).

Release 1 of the Fashion requirements from the call of 2026-12-26. It replaces the timed order messages of 3Dsellers, and adds the garment's measurements. Fashion only: measurements and parcel dates exist only there.

## Rules

- **Off until switched on, per store.** `off` sends nothing. `test` writes down what each new order would get and sends nothing. `on` sends. Without a row in `store_message_settings` a store is off.
- **Only orders placed after the switch-on**, and after the message itself was added or switched back on. Switching from test to on starts again, so a buyer of a test order gets nothing.
- **Each message once per order.** One row per order and rule in `store_messages` (unique), claimed before eBay is called.
- **Never for** cancelled, refunded, unpaid or payment-failed orders, or while a buyer asks to cancel. Checked when the message is planned and again when it is claimed.
- **No answer from eBay is never repeated by itself.** It shows as "Not certain"; a person looks on eBay and may send it again. A refusal shows eBay's words.
- **Late messages are dropped**: 3 days after their time, or 7 days for one that waits for something.
- A used-up call allowance or an expired eBay login keeps the messages waiting; they are not lost. Automatic messages stop at 200 Trading calls left for the day.
- No e-mail addresses and no links outside eBay (eBay removes such messages). At most 2,000 characters after the placeholders are filled.

## Events and placeholders

| Event | Time used |
|---|---|
| Order placed | `orders.ordered_at` |
| Order shipped | `orders.shipped_at`, once the whole order is shipped |
| Order delivered | `orders.delivered_at`, once every parcel arrived. Only tracked parcels. |

`{buyer}`, `{items}`, `{order_number}`, `{store_name}`, `{measurements}` work for every event; `{tracking_number}`, `{carrier}` from shipped; `{feedback_link}` from delivered.

## Measurements

- Sent only with at least two values and a unit someone can trust: `measurementsUnit` set, `_measurementUnitReviewRequired` not true, and a unit that is possible for the numbers (largest value at least 25 cm, at most 75 in).
- Values typed on the item win; otherwise the imported `_sourceMeasurements` are used.
- If one garment of an order is not complete, the whole message waits in **Measurements missing**. A person confirms the unit or types the numbers there. They are saved on the catalogue item, so the next order needs nobody.
- Shoes and accessories without measurements are left out of the message; an order with nothing else gets none.

## Parcel dates (`StoreParcelsService`)

- Every 2 minutes, for the Fashion stores only: orders eBay calls shipped but without a shipped date or tracking number are read once from the Fulfillment API (again every 6 hours for 14 days while the tracking number is missing).
- Delivery: Trading `GetOrders`, 20 orders per call, every 3 hours per order, once a day after 30 days, given up after 60. Not below 500 Trading calls left.
- It fills `shipped_at`, `tracking_number`, `tracking_carrier`, `delivered_at` and `order_items.transaction_id`. It never changes `orders.status` and sends no `order.shipped` event, so stock does not move.

## Who may do what

| | Needs (with `fashion.access`) |
|---|---|
| See messages, history, missing measurements | `store_workspace.orders.view` |
| Leave out, send again | `store_workspace.orders.manage` |
| Save measurements | `store_workspace.orders.manage` + `fashion.listings.update` |
| Write messages, switch on and off | `store_workspace.messages.automate` (new; Fashion managers and admins, `admin`, `super_admin`) |

A role customised in Permissions must be given the new key by hand.

## Before the first store is switched on

1. Confirm on one real delivered order that `GetOrders` returns `ActualDeliveryTime` and the `TransactionID` the feedback page needs. Done 2026-12-26: 148 delivery dates on the three stores, none before the shipped date, and three orders compared with eBay's own answer to the second. Still to do: open the feedback link of one of them, signed in as its buyer.
2. Check on production that the sold SKUs are found in the Fashion catalogue of the store's workspace. Done for The Fashion Story: 52 of 52 lines sold in 45 days. Most have no usable measurements: of 41 lines, 31 have none, 6 have no sure unit, 4 are ready, so most Measurements messages wait for a person.
3. Have the wording approved. The five suggested messages are neutral drafts, not the 3Dsellers texts.
4. Run a store on **Test run** for a day and read "Sent and waiting". Running on The Fashion Story. It was started in the database, not on the page (`super_admin` and `admin` do not have the key on production yet), with the five suggested messages and orders from the three days before included.
5. Switch the same messages off in 3Dsellers for that store, then switch it on.

To stop everything at once: `STORE_AUTO_MESSAGES=0` (messages), `STORE_PARCELS=0` (parcel reads).

Not part of this release: the thank-you after positive feedback stays in 3Dsellers.
