> ⚠️ MOVED → [/docs/operations/ENVIRONMENT_VARIABLES.md](../operations/ENVIRONMENT_VARIABLES.md) (2026-06-06)

> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

# Environment Variables

Source of truth: `.env.example` (copy to `.env`). Docker passes these via
`docker-compose.yml` `environment` (container ignores host `.env` because
`IGNORE_ENV_FILE=true`). The backend CLI/migrations read `backend/.env`
(`data-source.ts`).

> **Never commit real secret values.** This file documents variable *names* and
> purpose only.

## Database (PostgreSQL)

| Var | Default | Purpose |
|-----|---------|---------|
| `DB_HOST` | `localhost` (`postgres` in Docker) | DB host |
| `DB_PORT` | `5432` | DB port (internal) |
| `DB_PORT_EXTERNAL` | `5432` | Host-exposed port |
| `DB_USER` | `postgres` | DB user |
| `DB_PASSWORD` | `postgres` | DB password (**secret**) |
| `DB_NAME` | `listingpro` | Database name |
| `DB_SYNCHRONIZE` | `false` | TypeORM auto-sync (keep false) |
| `DB_MIGRATIONS_RUN` | `true` | Enable migration runner (Docker entrypoint + optional Nest boot) |
| `DB_MIGRATIONS_AT_ENTRYPOINT` | `true` | Run migrations in container entrypoint before API start |
| `DB_MIGRATION_HOST` | `postgres` | Direct Postgres host for DDL (bypasses PgBouncer in prod overlay) |
| `DB_POOL_MAX` / `DB_POOL_MIN` | `10` / `2` (t3.medium) | Connection pool |
| `PIM_IMAGE_BASE_URL` | `FRONTEND_BASE_URL`, else `https://app.omnicoreholding.com` | PIM: origin that photo links on the old storage buckets are rewritten to (`<origin>/api/storage/serve/<key>`) |
| `DB_LOGGING` | `false` | SQL logging |

## Redis

| Var | Default | Purpose |
|-----|---------|---------|
| `REDIS_HOST` | `localhost` (`redis` in Docker) | Redis host |
| `REDIS_PORT` | `6379` | Redis port |
| `REDIS_PORT_EXTERNAL` | `6379` | Host-exposed port |
| `REDIS_PASSWORD` | _(empty)_ | Redis auth (**secret**) |

## Auth / RBAC

| Var | Purpose |
|-----|---------|
| `JWT_SECRET` | **Required.** JWT signing secret (**secret**) |
| `LEGACY_AUTOMOTIVE_ORGANIZATION_ID` | UUID of the organization authorized to access pre-tenancy Auto Parts rows whose `organization_id` is `NULL`. Required while legacy rows remain unbackfilled. |
| `RBAC_SYNC_PERMISSIONS` | If `true`, sync permission registry → DB on startup |
| `SEED_DEMO_USERS` | If `true` (non-prod), seed default users |
| `DEFAULT_SUPER_ADMIN_EMAIL` / `_PASSWORD` | Seed super admin (**secret pw**) |
| `DEFAULT_ADMIN_EMAIL` / `_PASSWORD` | Seed admin |
| `DEFAULT_MANAGER_EMAIL` / `_PASSWORD` | Seed manager |
| `DEFAULT_STAFF_EMAIL` / `_PASSWORD` | Seed staff |
| `DEFAULT_VIEWER_EMAIL` / `_PASSWORD` | Seed viewer |

## CORS / network

| Var | Default | Purpose |
|-----|---------|---------|
| `CORS_ORIGIN` | localhost:8050, app.omnicoreholding.com | Comma-separated allow-list |
| `FRONTEND_BASE_URL` | `https://app.omnicoreholding.com` in production; `http://localhost:3911` otherwise | Base URL used by the eBay OAuth callback. Set explicitly for non-standard deployments. |
| `PORT` | `4191` | Backend listen port |
| `FRONTEND_PORT` | `8050` | Docker frontend host port |
| `BACKEND_PORT_EXTERNAL` | `4191` | Docker backend host port |

## OpenAI

| Var | Default | Purpose |
|-----|---------|---------|
| `OPENAI_API_KEY` | — | **Secret.** OpenAI key |
| `OPENAI_MODEL_DEFAULT` | `openai/gpt-4.1-mini` | Default full enrichment lane |
| `OPENAI_MODEL_FLAGSHIP` | `google/gemini-2.5-flash` | High-value / fitment-critical lane |
| `OPENAI_MODEL_BULK` | `deepseek/deepseek-chat-v3-0324` | Bulk overnight lane |
| `OPENAI_MODEL_TEXT` | `openai/gpt-4o-mini` | Text-only cleanup (no fitment) |
| `OPENAI_MODEL_ESCALATION` | `google/gemini-2.5-flash` | One retry after hard validation fail |
| `OPENAI_CHAT_MODEL` | alias → `OPENAI_MODEL_DEFAULT` | Legacy chat model env |
| `OPENAI_VISION_MODEL` | `google/gemini-2.5-flash` | Vision model (OpenRouter); router avoids bulk/text-only models |
| `OPENAI_LISTING_MODEL` | `openai/gpt-4.1-mini` | Listing generation model |
| `OPENAI_BASE_URL` | `https://openrouter.ai/api/v1` | OpenRouter-compatible API base URL |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | Embeddings model |
| `OPENAI_TIMEOUT_MS` | `120000` | Chat completion timeout (ms) |
| `OPENAI_MODEL_FLAGSHIP_MIN_PRICE` | `200` | Price threshold for flagship lane |
| `AI_LOW_VALUE_MAX_PRICE` | `50` | SKUs below this use compact enrichment (no LLM fitment) |
| `OPENAI_VISION_DETAIL` | `auto` | Default vision image detail: `low`, `auto`, or `high`. Add Part/ECU label identification explicitly requests `high` so this default does not reduce label detail. |
| `AI_FITMENT_MIN_ROWS` | `5` | Soft-fail threshold for fitment rows |
| `AI_AUTO_APPROVE_MIN_SCORE` | `85` | Min validator score for auto-approve learning |
| `AI_ROUTING_POLICY_PATH` | `config/ai-routing-policy.json` | Learned routing policy file |
| `AI_OPTIMIZER_ENABLED` | `false` | Nightly optimizer cron |
| `AI_OPTIMIZER_CANARY_PERCENT` | `10` | % of SKUs on new policy first |
| `AI_LEARNING_MIN_SAMPLES` | `20` | Min outcomes before optimizer changes segment |
| `AI_PROMPT_VERSION` | `enrichment-v1` | Logged on every `ai_run_logs` row |
| `AI_RUN_MODE` | `default` | Pipeline run mode: `default` \| `bulk` |
| `AI_TAXONOMY_VALIDATION_ENABLED` | `false` | When `true`, validate category leaf + required aspects from cached `ebay_categories` |

## eBay Developer API

| Var | Default | Purpose |
|-----|---------|---------|
| `EBAY_CLIENT_ID` | — | **Secret.** App ID |
| `EBAY_CLIENT_SECRET` | — | **Secret.** Cert ID |
| `EBAY_DEV_ID` | — | **Secret.** Dev ID. Also needed to verify eBay Platform Notification signatures (`Base64(MD5(Timestamp + DevId + AppId + CertId))`, with AppId = `EBAY_CLIENT_ID` and CertId = `EBAY_CLIENT_SECRET`); while it is unset, `POST /api/integrations/ebay/platform-notifications` answers 503 and subscribing is refused. |
| `EBAY_PLATFORM_NOTIFICATION_URL` | _(unset)_ | Public **https** URL of `POST /api/integrations/ebay/platform-notifications`, for example `https://app.omnicoreholding.com/api/integrations/ebay/platform-notifications`. Sent to eBay as the app's `ApplicationURL` when an admin subscribes an account to sale notifications (`POST /api/integrations/ebay/accounts/:id/order-notifications`). eBay keeps one such URL per eBay app, shared by every seller on it. Forwarded by `docker-compose.yml`. Added 2026-11-18. |
| `EBAY_ENVIRONMENT` | `SANDBOX` | `SANDBOX` or `PRODUCTION` |
| `EBAY_SANDBOX` | — | Legacy override (takes precedence if set) |
| `EBAY_LISTING_API_MODE` | retired | Ignored since 2026-10. New standard single-item listings use Trading API, except Fashion listings, which use Inventory API (2026-11-24). |
| `EBAY_REDIRECT_URI` | eBay OAuth-enabled RuName | RuName passed to eBay; do not set this to the callback URL. Update the RuName’s Accept URL in the eBay Developer Portal to `https://app.omnicoreholding.com/api/integrations/ebay/oauth/callback`. |
| `EBAY_DEFAULT_MERCHANT_LOCATION_KEY` | `AE_Dubai` | Key used when auto-provisioning an inventory location |
| `EBAY_DEFAULT_INVENTORY_ADDRESS_LINE1` | `Dubai Warehouse` | Ship-from line 1 for auto-created locations |
| `EBAY_DEFAULT_INVENTORY_CITY` | `Dubai` | Ship-from city |
| `EBAY_DEFAULT_INVENTORY_STATE` | _(empty)_ | Ship-from state/province (optional; unused for AE) |
| `EBAY_DEFAULT_INVENTORY_POSTAL_CODE` | _(empty)_ | Ship-from postal code (optional; unused for AE) |
| `EBAY_DEFAULT_INVENTORY_COUNTRY` | `AE` | Ship-from country (ISO) |
| `EBAY_FX_USD_GBP` | _(unset)_ | USD→GBP rate applied to catalogue prices (stored in USD) when building a listing for a GBP marketplace (`EBAY_GB`), for example `0.79`. No default: when unset or not a positive number, GBP listings are blocked with a build error instead of being listed at the USD number. A per-store `priceOverride` is taken as already in GBP. The pattern is `EBAY_FX_USD_<CURRENCY>` (`backend/src/integrations/ebay/services/ebay-fx-rate.util.ts`). Set in production through the backend Compose override since 2026-11-17. |
| `EBAY_DAILY_PUBLISH_TARGET_LIMIT` | `20000` | Organization-wide UTC-day quota for listing/store publish targets; hard-capped at 20,000 (5,000 before 2026-12-16) |
| `PUBLISHED_LISTINGS_SYNC_CRON` | `*/15 * * * *` | Cron for the **delta** published-listings refresh (upserts the live set, never prunes ended listings). `off` disables it. Production: `off` since 2026-12-10. Before that it was `0 3 * * 0`, which collided with the full sync and starved it (see decisions 2026-12-10). |
| `PUBLISHED_LISTINGS_FULL_SYNC_CRON` | `0 3 * * 0` | Cron for the **full** published-listings sync: GetSellerList live set, prunes unseen listings as ended, and advances `lastSuccessfulSyncAt`. It prunes only when GetSellerList paged to the end. `off` disables it. |
| `PUBLISHED_LISTINGS_PRUNE_VERIFY` | `on` | Full sync looks unseen listings up on eBay by SKU before ending them; `off` ends every unseen active listing without asking. |
| `PUBLISHED_LISTINGS_PRUNE_VERIFY_MAX` | `60000` | Most rows the pre-prune SKU check covers per account (active rows first). Rows over the cap stay as they were. |
| `PUBLISHED_LISTINGS_PRUNE_REVIVE_DAYS` | `8` | The SKU check also covers listings ended this many days back, and sets live ones back to `active`. `0` disables it. |
| `PUBLISHED_LISTINGS_DEFAULT_STORE_SLUGS` | `salvagea,blackline` | Default `storeSlug` scope for `GET /published-listings` when neither `storeId` nor `storeSlug` is provided. Set to `all` (or empty) to disable. |
| `PUBLISHED_LISTINGS_ENRICH_MAX_PER_SYNC` | `500` | Max enrichments per sync run (Browse / optional scrape / optional Trading GetItem). Leftover budget after the live-list upsert pass is spent on thin active rows. |
| `PUBLISHED_LISTINGS_SKIP_TRADING_ENRICH` | `0` | When `1`, enrichment skips Trading GetItem (use while SellerList usage limits are exhausted). Browse + optional page scrape still run. |
| `PUBLISHED_LISTINGS_SCRAPE_ENRICH` | `0` | When `1`, last-resort fetch of the public `listingUrl` HTML to backfill gallery / description / specifics / fitment. Bounded by `PUBLISHED_LISTINGS_SCRAPE_RPS` (default `0.5`). |
| `PUBLISHED_LISTINGS_ON_DEMAND_ENRICH` | `0` | When `1`, `GET /published-listings/:id` (and store-scoped detail) backfills thin rows via Browse + scrape (no Trading) and persists the result. |
| `PUBLISHED_LISTINGS_SCRAPE_RPS` | `0.5` | Max public-page fetches per second when scrape enrich is enabled. |
| `PUBLISHED_LISTINGS_SCRAPE_TIMEOUT_MS` | `15000` | HTTP timeout for listing-page scrape. |
| `PUBLISHED_LISTINGS_SYNC_DISABLED` | `0` | When `1`, cron still registers but the job body no-ops. |
| `ORDER_IMPORT_CRON` | `*/5 * * * *` | Cron for the eBay order import (Fulfillment API `getOrders`). For accounts subscribed to eBay sale notifications (see `EBAY_PLATFORM_NOTIFICATION_URL`) a sale is pushed within about 15 seconds and this poll is the safety net; for every other account it is still how a sale reaches Omni, so it sets the worst-case delay before a sale shows on **Orders**. Forwarded by `docker-compose.yml`. Was a fixed `*/15` before 2026-11-18. |
| `FASHION_INSIGHTS_SYNC_CRON` | `20 * * * *` | Fashion sales insights live sync: Omni orders + eBay listing changes (GetSellerEvents/GetSellerList, ~2 Trading calls per Fashion seller per run). Independent of the listing mirror. (2026-12-06) |
| `FASHION_INSIGHTS_FULL_SYNC_CRON` | `40 4 * * 1` | Weekly full pull of every live Fashion listing (~1 Trading call per 200 listings); marks listings eBay no longer returns as ended. |
| `FASHION_INSIGHTS_SYNC_DISABLED` | `0` | `1`/`true` turns both Fashion insights crons into no-ops (the page and manual sync still work). |
| `FASHION_INSIGHTS_UPLOAD_DIR` | OS temp `/fashion-insights` | Where an uploaded 3Dsellers file sits while it loads; deleted right after. |
| `PUBLISHED_LISTINGS_SOURCE` | `trading` | Sync data source: `trading` (legacy GetSellerList / ActiveList — quota-limited) or `browse` (Browse API seller search — avoids Trading usage limit). Browse mode forces `skipTrading: true` on enrichment. |
| `PUBLISHED_LISTINGS_SYNC_ACCOUNT_IDS` | _(empty)_ | Comma-separated `connected_ebay_accounts.id` values. When set the scheduled sync only enqueues these accounts (in listed order). Use to restrict to specific stores. |
| `PUBLISHED_LISTINGS_BROWSE_COUNTRY` | `US` | ISO country code passed as `itemLocationCountry` filter to Browse seller search. |
| `EBAY_BROWSE_SELLER_<accountId>` | — | Per-account eBay seller username override for Browse `seller` search when `store.config.ebayUserId` is a placeholder or absent. |

Per-store override: set `stores.config.shipFromAddress` (object with the same
field names) or `stores.location_key` / `config.locationKey`.

## SellerPundit (optional eBay connection source)

Used when importing eBay stores via SellerPundit instead of native OAuth.
Org-level credentials can override env via `PUT /api/integrations/ebay/sellerpundit/config`.

| Var | Default | Purpose |
|-----|---------|---------|
| `SELLERPUNDIT_API_BASE_URL` | `https://authentication.sellerpundit.com/api/v1` | Login API base |
| `SELLERPUNDIT_MARKETPLACES_URL` | `https://marketplaces.sellerpundit.com` | Policies, tokens, publish API |
| `SELLERPUNDIT_EMAIL` | — | **Secret.** Fallback login email |
| `SELLERPUNDIT_PASSWORD` | — | **Secret.** Fallback login password |
| `SELLERPUNDIT_ENVIRONMENT` | `production` | Stored on imported accounts |
| `SELLERPUNDIT_DEFAULT_MARKETPLACE_ID` | `EBAY_MOTORS_US` | Default marketplace when mapping |
| `SELLERPUNDIT_POLICY_SYNC_MAX_AGE_HOURS` | `24` | TTL before publish re-syncs policies |
| `SELLERPUNDIT_PUBLISH_FALLBACK` | `auto` | `auto` = try SP bulk-create then fall back to direct eBay on platform SQL error; `direct_ebay` = skip SP publish; `sellerpundit` = SP only |

## PartsBazar360 publishing (push channel)

Publishes listings into partsbazar360.com. Feature is off until the key is set. See
[integrations/partsbazar360-publish.md](../integrations/partsbazar360-publish.md).

| Var | Default | Purpose |
|-----|---------|---------|
| `PARTSBAZAR360_API_KEY` | — | **Secret.** Must equal `REALTRACK_PUSH_API_KEY` on partsbazar360.com. Unset ⇒ Settings shows "not enabled" and publishes fail fast |
| `PARTSBAZAR360_API_URL` | `https://partsbazar360.com/api` | API base (nginx strips `/api`). Point at a staging host for trials |
| `PARTSBAZAR360_IMAGE_BASE_URL` | `FRONTEND_BASE_URL` | Public origin of this app; first-party photos are sent to PartsBazar360 as `<origin>/api/storage/serve/<key>` (the route is public). Must be reachable from the internet |
| `PARTSBAZAR360_MIRROR_IMAGES` | `true` | Download external photos, convert to WebP and store them in S3 before publishing. `false` = send external URLs as-is |
| `PARTSBAZAR360_TIMEOUT_MS` | `30000` | Per-request timeout |
| `PARTSBAZAR360_MAX_ATTEMPTS` | `3` | Attempts on 429/502/503/504 or network errors (`Retry-After` honored) |
| `PARTSBAZAR360_RETRY_BASE_MS` | `1000` | Exponential backoff base |
| `PARTSBAZAR360_CONFIRM_TRIES` | `5` | Status polls inside the publish job before handing off to the delayed re-check |
| `PARTSBAZAR360_CONFIRM_INTERVAL_MS` | `3000` | Gap between those polls |
| `PARTSBAZAR360_ORDERS_API_KEY` | — | **Secret, 32+ characters.** Key PartsBazar360 sends as `x-api-key` with its orders (its `SALVAGEOS_API_KEY`). Unset or shorter ⇒ every request is refused. See [partsbazar360-orders.md](../integrations/partsbazar360-orders.md) |

## Signed B&I enforcement webhook

| Var | Default | Purpose |
|-----|---------|---------|
| `EBAY_WEBHOOK_SECRET` | — | Shared HMAC secret for `POST /api/business-industrial/webhooks/ebay-enforcement`; empty disables the endpoint |

## Primemotive external sale webhook

| Var | Default | Purpose |
|-----|---------|---------|
| `PRIMEMOTIVE_SALES_WEBHOOK_SECRET` | — | **Secret.** HMAC-SHA256 secret for `POST /api/published-listings/primemotive/webhooks/sales`; empty disables sale-event receipt |
| `MOTOARK_ORDER_WEBHOOK_SECRET` | _(unset)_ | **Secret.** Separate key for signed MotoArk lifecycle events; missing value returns 503; forwarded by Compose and configured in production 2026-11-03 |
| `PRIMEMOTIVE_LISTING_WEBHOOK_ORGANIZATION_ID` | _(unset)_ | Organization UUID required by the outbound sender; it resolves and restricts delivery to that organization's Primemotive store; not configured in production |
| `PRIMEMOTIVE_LISTING_WEBHOOK_URL` | _(unset)_ | HTTPS callback that receives `listing.added`, `listing.updated`, and `listing.removed` events; empty disables outbound delivery |
| `PRIMEMOTIVE_LISTING_WEBHOOK_SECRET` | _(unset)_ | **Secret.** HMAC-SHA256 signing key for outbound listing-change deliveries |
| `PRIMEMOTIVE_SIMULATION_ENABLED` | `false` | When `true` or `1`, changes one seeded synthetic Primemotive listing's price or quantity each minute; no eBay API calls are made |
| `PRIMEMOTIVE_SIMULATION_ORGANIZATION_ID` | _(empty)_ | Organization UUID containing the Primemotive store and the synthetic test listings to update |

## AWS S3 / storage

| Var | Default | Purpose |
|-----|---------|---------|
| `AWS_S3_BUCKET` | `solarrisebackupbucket-<account>` in production | Bucket. Live traffic uses the account-qualified name only; the retired `solarrisebackupbucket` hostname is an alias. |
| `AWS_S3_PREFIX` | `mhn/` | Key prefix |
| `AWS_S3_REGION` | `us-east-1` | Region |
| `AWS_ACCESS_KEY_ID` | — | **Secret** |
| `AWS_SECRET_ACCESS_KEY` | — | **Secret** |
| `S3_BUCKET` / `S3_PREFIX` / `S3_REGION` | — | Legacy aliases |

Presigned browser uploads require S3 bucket CORS (`PUT` + `Content-Type`) for
the same frontend origins as `CORS_ORIGIN`. Backend CORS alone is not enough.

## MCP server (AI assistant connector, 2026-12-07)

All of these are optional.

| Variable | Default | Purpose |
|---|---|---|
| `MCP_PUBLIC_BASE_URL` | `FRONTEND_BASE_URL`, then `https://app.omnicoreholding.com` in production (`http://localhost:$PORT` otherwise) | Public origin used for the OAuth issuer, the resource (`<base>/api/mcp`) and every metadata URL. Must be the https URL that clients reach. |
| `MCP_OAUTH_REDIRECT_HOSTS` | `claude.ai,claude.com,chatgpt.com,chat.openai.com` | Hosts (and their subdomains) accepted for https redirect URIs at client registration. Loopback is always allowed. `*` allows any https host. |
| `MCP_ACCESS_TOKEN_TTL_SECONDS` | `3600` | Lifetime of MCP access tokens. |
| `MCP_REFRESH_TOKEN_TTL_DAYS` | `30` | Lifetime of MCP refresh tokens (rotated on each use). |
| `MCP_INTERNAL_API_BASE` | `http://127.0.0.1:$PORT/api` | Where tool calls send their in-process API requests. |

## Node / runtime

| Var | Default | Purpose |
|-----|---------|---------|
| `NODE_ENV` | `production` (Docker) | Env mode; gates Swagger |
| `NODE_OPTIONS` | `--max-old-space-size=1536` (t3.medium) | V8 heap; raise on larger instances |
| `IGNORE_ENV_FILE` | `true` (Docker) | Ignore host `.env` in container |
| `PIPELINE_PROJECT_ROOT` | `/app` | Root for pipeline scripts/output |
| `PIPELINE_TARGET_MARKETPLACE` | (from job) | Set by the pipeline worker from upload provisioning (`US` \| `UK` \| `AU` \| `DE`). When set, only that marketplace is category-mapped, localized, exported, and imported. Omit on legacy jobs to generate all four outputs. |
| `PIPELINE_AI_CONCURRENCY` | `3` (t3.medium) | Max parallel OpenRouter enrichment batches |
| `PIPELINE_AI_BATCH_SIZE` | `6` (t3.medium) | Parts per AI batch (structured JSON) |
| `PIPELINE_LOCALIZATION_CONCURRENCY` | `3` (t3.medium) | Parallel AU/DE localization batches |
| `PIPELINE_LOCALIZATION_MODE` | `copy` | `copy` = AI title + description; `titles_only` = AI titles only; `ai` = all fields + description; `rule` = rule-based only |
| `PIPELINE_LOCALIZATION_MODEL` | `openai/gpt-4o-mini` | OpenRouter model for AU/DE localization (faster than enrichment model) |
| `PIPELINE_LOCALIZATION_BATCH_SIZE` | `8` | Parts per localization AI batch (smaller when descriptions included) |
| `PIPELINE_FAST_MODE` | `0` | `1` = rule localization + skip image validation + skip marketplace backfill |
| `PIPELINE_SKIP_IMAGE_VALIDATION` | `true` | Skip slow HTTP validation of image URLs after fetch |
| `PIPELINE_SKIP_IMAGE_FETCH` | `0` | Use source/upload images only — no image API |
| `PIPELINE_MIRROR_IMAGES` | `true` | Mirror listing images to S3 after pipeline (backend) |
| `PIPELINE_SKIP_MVL_ON_IMPORT` | auto | When unset: validate on import if local MVL is loaded (`npm run mvl:import`); set `true` to skip, `false` to force |
| `MVL_VALIDATION_CONCURRENCY` | `6` | Max concurrent canonicalization lookups during batched MVL validation (store branch). Existence checks are batched into ~3–5 queries regardless; this caps parallel canonicalization for non-matching makes/models. Keep `× MAX_CONCURRENT_PIPELINE_JOBS ≤ DB_POOL_MAX − 2` |
| `EBAY_MVL_DATA_DIR` | `../drive-download-20260706T171856Z-3-001` | Allowed root for `POST /api/fitment/ebay-mvl/import` and `npm run mvl:import` |
| `EBAY_MVL_WORKBOOK_PASSWORD` | — | Password for UK/US eBay MVL `.xlsx` files (requires Python `msoffcrypto-tool`) |
| `FITMENT_EXPANSION_MODE` | `hybrid` | `mvl` \| `hybrid` \| `ai` — deterministic MVL fitment vs legacy AI `compatibility[]` in enrichment prompt |
| `FITMENT_AI_INTERCHANGE` | `auto` | `off` \| `auto` \| `always` — micro-call when MVL row count is below `FITMENT_MIN_MVL_ROWS` |
| `FITMENT_MIN_MVL_ROWS` | `5` | Minimum valid MVL rows before skipping interchange micro-call |
| `FITMENT_SIBLING_EXPANSION` | `conservative` | `off` \| `conservative` \| `aggressive` — sibling model expansion from local MVL |
| `FITMENT_MVL_REQUIRED` | `true` | When local MVL release missing, flag `needs_review` instead of silent platform-only fitment |
| `PIPELINE_EXPORT_MAX_FITMENT_ROWS` | `80` | Max compatibility rows per listing in export templates |
| `PIPELINE_DESC_MAX_FITMENT_ROWS` | `30` | Max fitment rows embedded in listing description HTML |
| `MAX_CONCURRENT_PIPELINE_JOBS` | `2` | Max jobs **actively processing** (not queued `pending`); upload returns 503 when full |
| `PIPELINE_JOB_STALE_MINUTES` | `360` | Auto-fail stuck processing jobs with no DB progress (frees upload slots) |
| `PIPELINE_IMAGE_CONCURRENCY` | `3` (t3.medium) | Parallel image-enrichment API batches |
| `PIPELINE_CATEGORY_CONCURRENCY` | `2` (t3.medium) | Parallel eBay taxonomy lookups (capped at 2; rate limiter is primary throttle) |
| `PIPELINE_CATEGORY_MODE` | `auto` | `auto` = eBay Taxonomy per marketplace (US/AU/DE trees) → Gemini AI → keyword+Taxonomy fallback |
| `PIPELINE_CATEGORY_AI_MODEL` | `google/gemini-2.5-flash` | OpenRouter model for AI category tier; resolves AU/DE IDs via Taxonomy on trees `15`/`77` (see `docs/model-comparison/category-benchmark/REPORT.md`) |
| `PIPELINE_CATEGORY_AI_BATCH_SIZE` | `12` | Parts per AI category batch |
| `PIPELINE_CATEGORY_AI_MIN_CONFIDENCE` | `0.55` | Min AI confidence before keyword fallback |
| `PIPELINE_TAXONOMY_RPS` | `2` | Max eBay Taxonomy API requests per second |
| `PIPELINE_TAXONOMY_DAILY_QUOTA` | `4800` | Daily Taxonomy API budget (eBay Tier-1 limit is 5,000/day) |
| `EBAY_TAXONOMY_RPS` | `2` | Backend Taxonomy API rate limit (requests/second) |
| `ORDER_STATUS_BACKFILL_ON_BOOT` | on | `0` stops the order history backfill that runs 2 minutes after boot for stores without `stores.config.orderHistoryBackfilledAt` (last 90 days; past orders imported for the record only) |
| `OVERVIEW_FX_USD_<CUR>` | reference rate | Units of `<CUR>` per USD for the Store performance page's approximate USD totals (falls back to `EBAY_FX_USD_<CUR>`, then a built-in reference rate) |
| `EBAY_TAXONOMY_ASPECTS_CACHE_HOURS` | `24` | How long item aspects per category stay cached in memory before eBay is asked again |
| `EBAY_TAXONOMY_CACHE_PATH` | `config/.ebay-taxonomy-suggestions-cache.json` | Shared persistent category suggestion cache |
| `PIPELINE_VIN_BATCH_CONCURRENCY` | `3` (t3.medium) | Parallel NHTSA VIN decode batches |
| `PIPELINE_MVL_IMPORT_CONCURRENCY` | `8` | Parallel MVL fitment validation during post-enrichment catalog import (store-based; DB-bound) |
| `PIPELINE_CATEGORY_GUARD_CONCURRENCY` | `8` | Parallel category normalization before pipeline catalog/listing persistence; unrelated, parent, or unresolved categories are remapped to a verified Motors leaf, with `9886` as the emergency fallback |
| `PIPELINE_IMAGE_SKU_CONCURRENCY` | `2` (t3.medium) | Parallel S3 image mirror per SKU |
| `CATALOG_IMPORT_EBAY_BROWSE_CONCURRENCY` | `2` (t3.medium) | eBay browse calls during CSV import |
| `CATALOG_IMPORT_IMAGE_SKU_CONCURRENCY` | `2` (t3.medium) | Image mirror concurrency during CSV import |
| `OPENAI_CONCURRENCY` | — | Alias for `PIPELINE_AI_CONCURRENCY` |

## Frontend (Vite) — optional ingestion provider

| Var | Purpose |
|-----|---------|
| `VITE_INGESTION_PROVIDER` | Unused since 2026-12-19: only the removed Ingestion page (a client-side mock) read it. Declaration removed from `src/vite-env.d.ts` |
| `VITE_INGESTION_API_BASE_URL` | Unused since 2026-12-19 |
| `VITE_INGESTION_HEALTH_PATH` | Unused since 2026-12-19 |

> When adding a new env var: add it to `.env.example`, wire it in
> `docker-compose.yml` if containerized, and document it here.

## Fashion admin seed

| Var | Purpose |
|-----|---------|
| FASHION_SEED_ADMIN_EMAIL | Required by backend npm run seed:fashion-admin |
| FASHION_SEED_ADMIN_PASSWORD | Required initial password, minimum 12 characters; never reset or logged on rerun |
| FASHION_SEED_ADMIN_NAME | Optional display name for a newly created user |
| FASHION_SEED_ADMIN_ORGANIZATION_NAME | Optional name for a newly created workspace |
| FASHION_AI_MODEL | Fashion vision model (default `google/gemini-3.1-flash-lite`) |
| FASHION_AI_FALLBACK_MODEL | Fashion fallback model (default `google/gemma-4-31b-it`; `none` disables) |

## Business & Industrial admin seed

| Var | Purpose |
|-----|---------|
| BUSINESS_INDUSTRIAL_SEED_ADMIN_EMAIL | Required by backend npm run seed:business-industrial-admin |
| BUSINESS_INDUSTRIAL_SEED_ADMIN_PASSWORD | Required initial password, minimum 12 characters; never reset or logged on rerun |
| BUSINESS_INDUSTRIAL_SEED_ADMIN_NAME | Optional display name for a newly created user |
| BUSINESS_INDUSTRIAL_SEED_ADMIN_ORGANIZATION_NAME | Optional name for a newly created workspace |


## Temporary Business & Industrial publish bypass

| Var | Default | Purpose |
|-----|---------|---------|
| `BUSINESS_INDUSTRIAL_ALLOW_UNAPPROVED_PUBLISH` | `false` | When `true`, B&I eBay publish endpoints and bulk policy/profile edits allow operator-authorized users to work with listings whose compliance review is not approved or is marked for manual review. Review records remain unchanged. This is temporary and should be disabled after the operator-led publishing window. |
| `BUSINESS_INDUSTRIAL_DEFAULT_DISPATCH_LOCATION` | `United States` | Dispatch location applied to image-intake drafts when no explicit value was detected or supplied. |
| `BUSINESS_INDUSTRIAL_DEFAULT_SHIPPING_COVERAGE` | `United States` | Shipping coverage applied to image-intake drafts when no explicit value was supplied. |

## One-time PrimeMotive API verification (2026-11-05)

RECON_VERIFY_EMAIL and RECON_VERIFY_PASSWORD are operational environment variables used by workspaces/primemotive-us-reconciliation-20261105/verify-api.cjs. The generated production credential is stored only in a protected server-side environment file (see the production reconciliation record); never commit its value. RECON_RESET_MODE selects prepare/apply for the explicitly authorized one-time reset helper, and RECON_RESET_BACKUP_CONFIRMED=1 is required before apply. These are maintenance-process variables, not application or Compose configuration. The authorized reset has completed and must not be rerun without fresh authorization.

## Google Drive → Image Drive sync (2026-12-21)

| Var | Default | Purpose |
|-----|---------|---------|
| `GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY` | empty | Service account key: the JSON file, or that file in base64. Secret; server only. |
| `WAREHOUSE_ORDERS` | on | `0` stops the order sheets job (`docs/product/warehouse-orders.md`). It uses the service account key above, with the Google Sheets API switched on in that project. |
| `GOOGLE_DRIVE_SYNC_FOLDER_ID` | empty | The Drive folder to copy from, shared with the service account as Viewer. The sync is off unless both are set. |
| `PHOTO_LISTINGS_WORKER_TOKEN` | empty | Key of the PC that enriches photo folders, 32 characters or more. Its routes are closed while empty. Secret. |
