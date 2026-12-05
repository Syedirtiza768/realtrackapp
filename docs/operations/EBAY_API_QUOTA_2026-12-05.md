# eBay API quota audit and reductions (2026-12-05)

Read-only audit of production eBay API use for eBay's Application Growth Check,
followed by code changes that cut calls the app did not need. Released
2026-12-05 16:58 UTC as backend `ebay-quota-6a254788-20261205` (main `6a254788`).

## What calls eBay

- Only the Omni Core backend calls eBay. PartsBazar360 holds no eBay keyset and
  reaches eBay through Omni's API. An old copy of this backend on the
  PartsBazar360 host has an empty keyset, so its schedulers fail before any
  eBay call (its container log had grown to ~2.6 GB of those errors).
- **No per-call counter exists.** `EbayApiAuditService.record()` is never called,
  so `ebay_api_audit_logs` and `ebay_api_errors` stay empty. Volumes below come
  from backend log lines (container logs only reach back to the last recreate)
  and from rows in `ebay_hosted_images`, `ebay_listing_job_targets` and
  `ebay_cross_store_sale_syncs`.

## Measured volume (estimates)

| API | Source | Per day |
|---|---|---|
| Sell Fulfillment `getOrders` | log, 2026-12-04: 19,994 store polls | ~20,000 (order poll runs every minute, `ORDER_IMPORT_CRON=* * * * *`) |
| Commerce Media image upload | `ebay_hosted_images` rows | ~4,100 avg, 32,250 peak (2026-12-04) |
| Sell Inventory | log + publish targets | ~2,000–5,000 |
| Trading | publish targets, cross-store sync, weekly mirror | ~1,000–2,500, peaks at the ~5,000 daily allowance |
| Sell Account (policies) | log | ~500–1,000; ~3,500 on 2026-12-04 |
| OAuth refresh | log | ~560 + one app token per Browse/Taxonomy/Analytics call |

Rate limits seen:

- Trading **518** ("exceeded usage limit on this call"): 235 `AddFixedPriceItem`
  on 2026-10-06; 60 cross-store live SKU lookups on 2026-11-26/27.
- Commerce Taxonomy **429**: 432 `get_item_aspects_for_category` failures on
  2026-12-04/05, the same few categories fetched again and again by fashion
  enrichment (one category 176 times).

## Changes (branch `perf/ebay-quota-20261205`)

| Waste | Change | Where |
|---|---|---|
| Every Browse / Taxonomy / Analytics call minted a new app token | `getApplicationToken` caches the client_credentials token until 10 min before expiry and shares one in-flight request; Browse/Taxonomy drop it on a 401 | `channels/ebay/ebay-auth.service.ts` |
| Default category tree id fetched on every request | Cached per marketplace for the process | `channels/ebay/ebay-taxonomy-api.service.ts` |
| Item aspects fetched per product → 429s | Cached per tree + category for `EBAY_TAXONOMY_ASPECTS_CACHE_HOURS` (default 24), concurrent callers share one request, callers get copies | same |
| 429 on aspects/tree id was hit again at once | 30 s cool-down (or `Retry-After`) during which Taxonomy calls fail fast without reaching eBay | same |
| Publish re-fetched the store's 3 policy lists for every listing whose requested policy name was missing (1,000 refreshes = 3,000 calls in one run) | Policy lists shared per store + marketplace for 10 min; after eBay rejects policies, only a fetch from the last minute is reused | `channels/ebay/ebay-publish.service.ts` (`loadAccountPolicyLists`) |
| Analytics allowance check on every publish submission | Reused for 60 s | `integrations/ebay/services/ebay-trading-quota.service.ts` |
| A retried cross-store sale sync searched every store again | Successful per-store SKU lookups of an order line are reused for an hour; a retry asks eBay only for the stores that failed | `orders/cross-store-sale-sync.service.ts` |
| Queue jobs retried immediately | Default exponential backoff from 5 s | `app.module.ts` |
| 2-hourly generic inventory sync refreshed eBay tokens (401s from revoked connections) and would write a placeholder quantity 1 | eBay connections are skipped (StockModule owns eBay stock); other channels refresh tokens only when they have listings to push | `channels/channels.service.ts` |

## Left as is, on purpose

- **Order polling stays every minute for every store** (user rule, 2026-12-05:
  "no compromise on order polling"). It is the largest single consumer.
- **Image uploads stay per seller account.** 51,952 of 128,181 uploads in the
  last 30 days reused a source image already hosted for another store, but
  `ebay_hosted_images` is account-scoped by design (see the entity comment).
- Not changed yet, worth a look later: native policy sync skips accounts by the
  published-listings watermark instead of a policy timestamp
  (`common/scheduler/scheduler.service.ts`); post-publish verification reads
  (getItem + getOffer + getCompatibility, up to 3 times); the dead
  `listing-refresh-48h` job; the daily host cron `node /app/browse-enrich.js`,
  which fails with MODULE_NOT_FOUND.
