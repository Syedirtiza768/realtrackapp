# Orders from PartsBazar360

**Last reviewed:** 2026-12-22
**Status:** built, not deployed. Closed until `PARTSBAZAR360_ORDERS_API_KEY` is set.

A part sold on partsbazar360.com has to come off eBay. PartsBazar360 sends each order here. Omni Core saves it, lowers the PIM quantity, and ends the part on every eBay store, or lowers the listing if units remain.

Code: `backend/src/integrations/partsbazar-orders/`, `backend/src/orders/cross-store-sale-sync.service.ts`, `backend/src/orders/pim-sale-stock.service.ts`.

## API

Same paths, body and statuses as the SalvageOS order API it replaces. Header `x-api-key`.

| Request | Answers |
|---|---|
| `POST /api/partsbazar/orders` | 201 new, 200 already received; `{ success, data: { internalId, idempotent } }`. 400 invalid, 401 wrong key |
| `POST /api/partsbazar/orders/:orderId/cancel` | 200, also when repeated; 404 unknown; 409 already shipped |
| `GET /api/partsbazar/orders/:orderId` | `status`, `trackingNumber`, `trackingCarrier` |

`orderId` is the PartsBazar360 seller order id and the idempotency key. Added to the SalvageOS body: `sellerId` (matched to the linked PartsBazar360 store) and `paymentMethod` (`card` or `cod`). For a cash-on-delivery order, `paidAt` is only the time of the order. Address fields and a line's SKU may be missing: the sale still has to arrive. A line without a SKU cannot end anything on eBay.

## What happens on eBay

- Every live listing with exactly the same SKU, in every connected store, is read live, then ended or lowered. Flag: `ebay_cross_store_sale_sync`.
- If the ending cannot be queued, the request fails and PartsBazar360 sends the order again. The repeat creates no second order.
- **Not ended:** a listing with the same SKU but a title that describes another part (a warning asks a person to check), a SKU with more than 40 listings, and listings on disconnected eBay accounts (a warning is raised).
- A cancelled order does not restore the PIM quantity and does not relist on eBay.

Results: `GET /api/inventory-sync/ebay/sales`.

## Switching on

1. Deploy Omni Core with its migration, and set `PARTSBAZAR360_ORDERS_API_KEY`.
2. On PartsBazar360 set `SALVAGEOS_ORDERS_TARGET=omnicore`, `SALVAGEOS_API_URL=https://<omnicore-host>/api`, `SALVAGEOS_API_KEY` (the same key), `SALVAGEOS_SELLER_IDS`, `SALVAGEOS_ORDERS_SINCE` (the switch-on time) and `SALVAGEOS_ORDERS_ENABLED=true`.
3. Check the first order under `GET /api/inventory-sync/ebay/sales`.
