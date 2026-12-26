# Environment Variables

> **Source**: Moved from `docs/development/environment-variables.md` (2026-05-29).
> Source of truth: `.env.example` (copy to `.env`).
> **Never commit real secret values.** This file documents variable *names* and purpose only.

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
| `DB_MIGRATIONS_RUN` | `true` | Run migrations on boot |
| `DB_POOL_MAX` / `DB_POOL_MIN` | `10` / `2` (t3.medium) | Connection pool |
| `DB_LOGGING` | `false` | SQL logging |

## Redis

| Var | Default | Purpose |
|-----|---------|---------|
| `REDIS_HOST` | `localhost` (`redis` in Docker) | Redis host |
| `REDIS_PORT` | `6379` | Redis port |
| `REDIS_PORT_EXTERNAL` | `6379` | Host-exposed port |
| `REDIS_PASSWORD` | _(empty)_ | Redis auth (**secret**) |
| `REDIS_SOCKET_ADAPTER` | `false` (dev), `true` in prod overlay | Socket.IO Redis pub/sub for multi-replica |
| `SCHEDULER_LEADER_ENABLED` | `true` | Redis lock so one instance runs cron producers |
| `MAX_CONCURRENT_PIPELINE_JOBS` | `2` | Cap active pipeline jobs (503 when full); also sets BullMQ `pipeline` worker concurrency |
| `MAX_CONCURRENT_CATALOG_IMPORTS` | `2` | Active catalog import cap (503 when full) |
| `PGBOUNCER_PORT_EXTERNAL` | `6432` | Host port when using prod compose overlay |
| `SLOW_REQUEST_MS` | `2000` | Warn in logs when HTTP request exceeds threshold (ms) |

## Auth / RBAC

| Var | Default | Purpose |
|-----|---------|---------|
| `JWT_SECRET` | _(required)_ | JWT signing secret (**secret**) |
| `JWT_EXPIRY_SECONDS` | `14400` (4h) | Access token lifetime in seconds |
| `LEGACY_AUTOMOTIVE_ORGANIZATION_ID` | _(required for legacy Auto Parts data)_ | Limits legacy `NULL`-organization catalog/listing rows to members of one configured organization. New interactive automotive rows are organization-tagged. |
| `ALLOW_PUBLIC_REGISTRATION` | `false` in production | If `true`, `POST /api/auth/register` is allowed; new users get Viewer role |
| `RBAC_SYNC_PERMISSIONS` | `true` | Sync permission registry → DB on startup |
| `SEED_DEMO_USERS` | If `true` (non-prod), seed default users |
| `DEFAULT_SUPER_ADMIN_EMAIL` / `_PASSWORD` | Seed super admin (**secret pw**) |
| `DEFAULT_ADMIN_EMAIL` / `_PASSWORD` | Seed admin |
| `DEFAULT_MANAGER_EMAIL` / `_PASSWORD` | Seed manager |
| `DEFAULT_STAFF_EMAIL` / `_PASSWORD` | Seed staff |
| `DEFAULT_VIEWER_EMAIL` / `_PASSWORD` | Seed viewer |

Publishing access is organization-wide in the current deployment: RBAC sync
adds `listings.publish`, `channels.publish`, and `ebay.publish` to every role,
and active users receive all-store access. Deactivated users remain blocked by
authentication. This is not a secret or an environment override.

## Automatic buyer messages (2026-12-26)

| Variable | Default | Meaning |
|---|---|---|
| `STORE_AUTO_MESSAGES` | on | `0` stops all automatic messages to buyers; nothing is planned or sent |
| `WAREHOUSE_ORDERS` | on | `0` stops the job that fills the warehouses' Google Sheets and reads tracking. Sheets are off until connected on the page |
| `STORE_PARCELS` | on | `0` stops reading tracking and delivery dates of Fashion orders |

## PIM daily catalogue sync (2026-12-19)

| Variable | Default | Meaning |
|---|---|---|
| `PIM_DAILY_SYNC_CRON` | `30 1 * * *` | When (UTC) the daily catalogue → PIM sync, source refresh and analysis runs |
| `PIM_DAILY_SYNC_DISABLED` | off | `true` or `1` turns the daily run off (manual runs still sync) |
| `PIM_MIN_FREE_DISK_GB` | `8` | The sync and each refresh slice stop when the server disk has less free space; `0` turns the check off |
| `PIM_DISK_PATH` | `/` | Path whose disk is checked (in the backend container `/` is the host disk the database shares) |
| `PIM_TEMP_FILE_LIMIT` | `5GB` | Postgres `temp_file_limit` per PIM transaction (sync batch or refresh slice) |
| `PIM_SOURCE_CHUNK` | `10000` | Products per source-refresh transaction (at least 500) |

## MCP connector actions (2026-12-19)

| Variable | Default | Meaning |
|---|---|---|
| `MCP_ACTIONS_ENABLED` | off | `true` enables the assistant's action tools and the approval of their runs. Anything else switches them off, including runs already queued. |
| `MCP_MAX_PRICE_CHANGE_PCT` | `30` | A run refuses, per item, a price change larger than this percentage of the current price. |

## CORS / Network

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
| `OPENAI_CHAT_MODEL` | `minimax/minimax-m3` | Chat model (OpenRouter) |
| `OPENAI_VISION_MODEL` | `minimax/minimax-m3` | Vision model (OpenRouter) |
| `OPENAI_LISTING_MODEL` | `minimax/minimax-m3` | Listing generation model (OpenRouter) |
| `OPENAI_BASE_URL` | `https://openrouter.ai/api/v1` | OpenRouter-compatible API base URL |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | Embeddings model |

## eBay Developer API

## Published listing mirror

| Var | Default | Purpose |
|-----|---------|---------|
| `LISTING_LIVENESS_CRON` | `30 5 * * *` | Daily run that marks listings ended on eBay as ended in Omni (listing mirror + Inventory offers). `off` disables it. |
| `LISTING_LIVENESS_TRADING_CRON` | `30 8 * * *` | Daily Trading pass for listings with no Inventory offer (GetSellerList + SKUArray, 50 SKUs per call), 30 minutes after eBay resets the shared Trading allowance. `off` disables it. (2026-12-16) |
| `LISTING_LIVENESS_TRADING_MAX_CALLS` | `800` | Most Trading calls one Trading pass may make; stores that do not fit wait for the next day (oldest-checked first). About 25 calls per 1,000 listings. |
| `LISTING_LIVENESS_TRADING_MIN_REMAINING` | `2000` | The Trading pass does not start, or stops before the next store, when the shared Trading pool has fewer calls left than this (read from the Analytics rate-limit API, which costs no Trading call). |
| `PUBLISHED_LISTINGS_SYNC_STALE_AFTER_HOURS` | `24` | Hours before a connected store is reported stale in listing sync status. Set to `192` when production's full mirror sync runs weekly (seven days plus one day of grace). This controls status reporting only; it does not schedule or trigger eBay calls. |
| `PRIMEMOTIVE_SALES_WEBHOOK_SECRET` | _(unset)_ | **Secret.** Inbound sale-receipt key. The 2026-11-02 candidate adds missing standard Compose forwarding. Runtime inspection confirmed a value already exists through the deployed configuration; no value was displayed or rotated. |
| `MOTOARK_ORDER_WEBHOOK_SECRET` | _(unset)_ | **Secret.** Separate HMAC key for `/api/integrations/motoark/order-events`; configure for rollout; missing value returns 503 |
| `PRIMEMOTIVE_LISTING_WEBHOOK_ORGANIZATION_ID` | _(unset)_ | Required organization scope for the candidate's outbound listing sender; resolves its Primemotive store and prevents cross-organization delivery |
| `PRIMEMOTIVE_LISTING_WEBHOOK_URL` | _(unset)_ | HTTPS destination for outbound Primemotive listing change events; unset pauses push delivery while the pull change feed remains available |
| `PRIMEMOTIVE_LISTING_WEBHOOK_SECRET` | _(unset)_ | **Secret.** HMAC-SHA256 signing key for outbound listing change webhook requests |
| `PRIMEMOTIVE_SIMULATION_ENABLED` | `false` | When enabled, updates one seeded synthetic Primemotive listing per minute; this path writes only to the local mirror and does not call eBay |
| `PRIMEMOTIVE_SIMULATION_ORGANIZATION_ID` | _(empty)_ | Organization UUID used to scope synthetic Primemotive listing updates |

## B&I image intake pilot

| Var | Default | Purpose |
|-----|---------|---------|
| BUSINESS_INDUSTRIAL_AI_MODEL | openai/gpt-5.6-luna-20260709 | Explicit OpenRouter model for B&I image detection and listing enrichment |
| GOOGLE_DRIVE_API_KEY | — | Secret. Google Drive API key used only by the public-folder B&I pilot importer |

| Var | Default | Purpose |
|-----|---------|---------|
| `EBAY_CLIENT_ID` | — | **Secret.** App ID |
| `EBAY_CLIENT_SECRET` | — | **Secret.** Cert ID |
| `EBAY_DEV_ID` | — | **Secret.** Dev ID |
| `EBAY_ENVIRONMENT` | `SANDBOX` | `SANDBOX` or `PRODUCTION` |
| `EBAY_SANDBOX` | — | Legacy override (takes precedence if set) |
| `EBAY_REDIRECT_URI` | eBay OAuth-enabled RuName | RuName passed to eBay; do not set this to the callback URL. Update the RuName’s Accept URL in the eBay Developer Portal to `https://app.omnicoreholding.com/api/integrations/ebay/oauth/callback`. |
| `EBAY_DEFAULT_MERCHANT_LOCATION_KEY` | `AE_Dubai` | Auto-provisioned inventory location key |
| `EBAY_DEFAULT_INVENTORY_ADDRESS_LINE1` | `Dubai Warehouse` | Ship-from line 1 |
| `EBAY_DEFAULT_INVENTORY_CITY` | `Dubai` | Ship-from city |
| `EBAY_DEFAULT_INVENTORY_STATE` | _(empty)_ | Ship-from state (optional) |
| `EBAY_DEFAULT_INVENTORY_POSTAL_CODE` | _(empty)_ | Ship-from postal code (optional) |
| `EBAY_DEFAULT_INVENTORY_COUNTRY` | `AE` | Ship-from country (ISO) |

## SellerPundit

| Var | Default | Purpose |
|-----|---------|---------|
| `SELLERPUNDIT_API_BASE_URL` | `https://authentication.sellerpundit.com/api/v1` | Login API base |
| `SELLERPUNDIT_MARKETPLACES_URL` | `https://marketplaces.sellerpundit.com` | Policies, tokens, publish API |
| `SELLERPUNDIT_EMAIL` | — | **Secret.** Fallback login email |
| `SELLERPUNDIT_PASSWORD` | — | **Secret.** Fallback login password |
| `SELLERPUNDIT_ENVIRONMENT` | `production` | Stored on imported accounts |
| `SELLERPUNDIT_DEFAULT_MARKETPLACE_ID` | `EBAY_MOTORS_US` | Default marketplace |
| `SELLERPUNDIT_POLICY_SYNC_MAX_AGE_HOURS` | `24` | TTL before re-sync |
| `SELLERPUNDIT_PUBLISH_FALLBACK` | `auto` | `auto` / `direct_ebay` / `sellerpundit` |

## AWS S3

| Var | Default | Purpose |
|-----|---------|---------|
| `AWS_S3_BUCKET` | `solarrisebackupbucket-<account>` in production | Bucket. Live traffic uses the account-qualified name only; the retired `solarrisebackupbucket` hostname is an alias. |
| `AWS_S3_PREFIX` | `mhn/` | Key prefix |
| `AWS_S3_REGION` | `us-east-1` | Region |
| `AWS_ACCESS_KEY_ID` | — | **Secret** |
| `AWS_SECRET_ACCESS_KEY` | — | **Secret** |
| `S3_BUCKET` / `S3_PREFIX` / `S3_REGION` | — | Legacy aliases |

Presigned browser uploads also require the S3 bucket CORS policy to allow the
frontend origins (`https://app.omnicoreholding.com`,
`https://mhn.realtrackapp.com`, and the other production hosts in
`docs/architecture/deployment.md`) with `PUT` and the `Content-Type` request
header. Updating backend `CORS_ORIGIN` alone does not update S3 CORS. The live
bucket had no CORS rules until 2026-09-13.

## Node / Runtime

| Var | Default | Purpose |
|-----|---------|---------|
| `NODE_ENV` | `production` (Docker) | Env mode; gates Swagger |
| `NODE_OPTIONS` | `--max-old-space-size=1280` (t3.medium) | V8 heap; raise on larger instances. Must fit under `BACKEND_MEM_LIMIT` with sharp/native buffers. A host `.env` value overrides the compose default |
| `BACKEND_MEM_LIMIT` | `1800m` | Compose `mem_limit` for the backend container (contains OOMs to the backend instead of the host) |
| `STORAGE_THUMBNAIL_CONCURRENCY` | `3` | BullMQ `storage-thumbnails` worker concurrency (image variant generation) |
| `SHARP_CONCURRENCY` | `1` | libvips threads per sharp operation (process-wide) |
| `SHARP_CACHE_MB` | `32` | sharp operation-cache memory cap in MB (min 8) |
| `IMAGE_UPLOAD_MAX_FILE_MB` | `20` | Per-file limit on in-memory image upload endpoints (HTTP 413 above it) |
| `IGNORE_ENV_FILE` | `true` (Docker) | Ignore host `.env` in container |
| `PIPELINE_PROJECT_ROOT` | `/app` | Root for pipeline scripts/output |
| `PIPELINE_CATEGORY_GUARD_CONCURRENCY` | `8` | Bounded concurrency for the post-enrichment, pre-persistence Motors leaf-category guard |
| `PIPELINE_AI_CONCURRENCY` | `3` (t3.medium) | Max parallel OpenRouter enrichment batches |
| `PIPELINE_AI_BATCH_SIZE` | `6` (t3.medium) | Parts per AI batch |
| `PIPELINE_LOCALIZATION_CONCURRENCY` | `3` | Parallel AU/DE localization |
| `PIPELINE_IMAGE_CONCURRENCY` | `3` | Parallel image-enrichment batches |
| `PIPELINE_CATEGORY_CONCURRENCY` | `2` | Parallel eBay taxonomy lookups |
| `PIPELINE_VIN_BATCH_CONCURRENCY` | `3` | Parallel NHTSA VIN decode batches |
| `PIPELINE_IMAGE_SKU_CONCURRENCY` | `2` | S3 image mirror per SKU |
| `PIPELINE_TITLE_SLOT_MODEL` | `google/gemini-3.1-flash-lite` | OpenRouter model for pipeline title Position + Part Name slots only |
| `PIPELINE_TITLE_SLOT_BATCH_SIZE` | `25` | Parts per Gemini title-slot batch in `ebay-enrichment-pipeline.mjs` |
| `PIPELINE_TITLE_SLOT_CONCURRENCY` | `5` | Parallel Gemini title-slot batches |
| `TITLE_POSITION_PART_NAME_MODEL` | `google/gemini-3.1-flash-lite` | Same lane for enterprise US/AU listing optimization titles |
| `TITLE_POSITION_PART_NAME_BATCH_SIZE` | `25` | Products per title-slot batch in Nest |
| `TITLE_POSITION_PART_NAME_CONCURRENCY` | `5` | Parallel Nest title-slot batches |
| `CATALOG_IMPORT_EBAY_BROWSE_CONCURRENCY` | `2` | eBay browse during CSV import |
| `CATALOG_IMPORT_IMAGE_SKU_CONCURRENCY` | `2` | Image mirror during CSV import |

## Frontend (Vite)

| Var | Purpose |
|-----|---------|
| `VITE_INGESTION_PROVIDER` | Unused since 2026-12-19: only the removed Ingestion page (a client-side mock) read it. Still declared in `src/vite-env.d.ts` |
| `VITE_INGESTION_API_BASE_URL` | Unused since 2026-12-19 |
| `VITE_INGESTION_HEALTH_PATH` | Unused since 2026-12-19 |

> When adding a new env var: add it to `.env.example`, wire it in `docker-compose.yml` if containerized, and document it here.

---

*Reorganized: 2026-06-06.*
| `EBAY_DAILY_PUBLISH_TARGET_LIMIT` | `20000` | Organization-wide UTC-day quota for durable eBay listing/store publish targets; maximum 20,000 (5,000 before 2026-12-16) |

## B&I image intake pilot

| Var | Default | Purpose |
|-----|---------|---------|
| BUSINESS_INDUSTRIAL_AI_MODEL | openai/gpt-5.6-luna-20260709 | Explicit OpenRouter model for B&I image detection and listing enrichment |
| GOOGLE_DRIVE_API_KEY | — | Secret. Google Drive API key used only by the public-folder B&I pilot importer |

## Fashion admin seed variables

| Var | Default | Purpose |
|-----|---------|---------|
| FASHION_SEED_ADMIN_EMAIL | required by seed command | Email for the idempotent Fashion admin seed |
| FASHION_SEED_ADMIN_PASSWORD | required by seed command | Initial password only; minimum 12 characters; never logged or reset on rerun |
| FASHION_SEED_ADMIN_NAME | Fashion Admin | Display name for a newly created seed user |
| FASHION_AI_MODEL | optional | Vision model for Fashion garment identification. Default `google/gemini-3.1-flash-lite` (Jev-selected, see docs/decisions.md 2026-10-07) |
| FASHION_AI_FALLBACK_MODEL | optional | Model retried when the primary errors, returns no JSON or is truncated. Default `google/gemma-4-31b-it`; `none` disables |

Run backend npm run seed:fashion-admin only after reviewing the target database and environment. It is not a production migration or deploy approval.

## Warehouse stock (2026-10-05)

| Variable | Default | Meaning |
|---|---|---|
| `STOCK_ADJUST_APPROVAL_QTY` | `10` | Adjustments / count variances above this many units (absolute) need `stock.adjust.approve` |
| `STOCK_IT_DATABASE_URL` | unset | Test-only: disposable PostgreSQL >= 15 for `src/stock/**/*.int.spec.ts` |
| `STOCK_SCHEMA_DATABASE_URL` | unset | Test-only: restored real schema for the migration round-trip spec |
| `PIM_IT_DATABASE_URL` | unset | Test-only: disposable PostgreSQL 16 database with the repository migrations applied for `src/catalog-import/pim/pim.int.spec.ts` |

WhatsApp assistant (WATI), see [WATI_ASSISTANT.md](../architecture/WATI_ASSISTANT.md#configuration): WATI accounts, tokens and modes are stored in the app (`wati_accounts`, set on `/whatsapp`), not in env. Optional tuning: `WATI_DEBOUNCE_MS` (`3000`), `WATI_CONCURRENCY` (`4`). Uses `ANTHROPIC_API_KEY` and `TOKEN_ENCRYPTION_KEY` (encrypts the WATI tokens).

Feature flag (DB, seeded off): `stock_channel_push` is the global kill switch for pushing quantities to channels.
