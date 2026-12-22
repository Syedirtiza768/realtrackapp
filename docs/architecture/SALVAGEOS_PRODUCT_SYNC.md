# Salvage OS product sync

Every auto part that goes through the pipeline (Studio) is sent to Salvage OS
(`POST /irtza/products`). Code: `backend/src/salvageos-sync/`.

## Rules

- Runs every ten minutes, one instance at a time, up to 500 products a run.
- Source: automotive `catalog_products` with a `pipeline_job_id`, changed on or
  after `SALVAGEOS_SYNC_SINCE` (default 2026-12-22), and untouched for ten minutes.
  Photo listings, warehouse intake and CSV imports have no `pipeline_job_id`, so
  they are not sent.
- A SKU Salvage OS already holds is **left alone**, unless its
  `enrichment_source` is `irtza` (Omni Core sent it earlier).
- A SKU Omni Core sent is sent again when its payload changes. This overwrites
  Salvage OS's title, price, quantity and so on for that SKU.
- A SKU deleted on their side is recorded as `skipped` and not retried.
- Nothing is ever deleted on their side (the API cannot).
- A rejected product is retried only after it changes. A failed request records
  nothing, so the next run takes the same products again.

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
