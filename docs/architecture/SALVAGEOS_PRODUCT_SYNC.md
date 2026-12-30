# Salvage OS product sync

Every auto part that goes through the pipeline (Studio) is sent to Salvage OS
(`POST /irtza/products`). Code: `backend/src/salvageos-sync/`.

## Rules

- Runs every ten minutes, one instance at a time, up to 500 products a run.
- Source: automotive `catalog_products` with a `pipeline_job_id`, changed on or
  after `SALVAGEOS_SYNC_SINCE` (default 2026-12-22), and untouched for ten minutes.
  Photo listings, warehouse intake and CSV imports have no `pipeline_job_id`, so
  they are not sent.
- Products of a pipeline run wait until the whole run is over (or has been silent
  for six hours), so an uploaded sheet arrives finished, not row by row.
- Item specifics: the catalogue's columns first, then the catalogue's other
  specifics (`vertical_attributes._itemSpecifics`, which the finishing step of an
  uploaded sheet fills), then PIM's.
- A SKU Salvage OS already holds is **left alone**, unless its
  `enrichment_source` is `irtza` (Omni Core sent it earlier).
- A SKU Omni Core sent is sent again when its payload changes. This overwrites
  Salvage OS's title, price, quantity and so on for that SKU.
- A SKU deleted on their side is recorded as `skipped` and not retried.
- Nothing is ever deleted on their side (the API cannot).
- A rejected product is retried only after it changes. A failed request records
  nothing, so the next run takes the same products again.

## Shipping, return and payment policies

- Each product carries `shipping_policy`, `return_policy` and `payment_policy`,
  taken from the catalogue's `shipping_profile`, `return_profile` and
  `payment_profile`.
- The names come from `GET /irtza/seller-profiles`, read once per run: the
  policies of the reference (Blackline) accounts on eBay Motors US. When a draft
  is pushed to eBay, Salvage OS finds the policy by this name on the destination
  account, or copies it there.
- Matching ignores case, extra spaces and the ` - (ID: 123)` Omni Core adds to
  some names. The name sent is the one from the list.
- "Salvage Auto Parts payment Policy" is not in the list, so
  "BL Auto Payment Policy 1" is sent for it (owner, 2026-12-26; `SUBSTITUTES` in
  `salvageos-payload.ts`). The catalogue keeps the original name, which Omni Core
  publishes to eBay with.
- Any other name that is not in the list is left out and logged as a warning, because
  Salvage OS rejects the whole product over an unknown name. A policy that is not
  sent keeps its earlier value there.
- If the list cannot be read, nothing is sent and the next run tries again.
- Products sent before this change get their policies only when they change. To
  send them all again (this also overwrites their title, price and quantity in
  Salvage OS):

```sql
UPDATE salvageos_sync SET source_updated_at = 'epoch' WHERE status = 'sent';
```

## State

Table `salvageos_sync`: `sku`, `status` (`sent`, `exists`, `skipped`, `error`),
`payload_hash`, `error`, `source_updated_at`, `sent_at`, `checked_at`.

```sql
SELECT status, count(*) FROM salvageos_sync GROUP BY 1;
```

## Settings (backend environment)

| Variable | Meaning |
|----------|---------|
| `SALVAGEOS_IRTZA_API_KEY` | The sync is off while this is empty. |
| `SALVAGEOS_IRTZA_URL` | Default `https://marketplaces.sellerpundit.com` (no `/api/v1`). |
| `SALVAGEOS_SYNC_SINCE` | Earliest product change to look at. |

The one-time send of 2026-12-22 (team uploads missing from the PIM file) was run
from a PC and is not recorded in this table.
