# Architecture

**MotoArk lifecycle (deployed 2026-11-03):** A dedicated consumer module
adds a durable order-event inbox and transactionally applies scoped order-line
balances through the existing warehouse ledger. Channel pushes remain
asynchronous and separately reported. Primemotive changes gain committed
sequence cursors, listing revisions, and explicit callback organization scope.
See [MOTOARK_ORDER_LIFECYCLE.md](MOTOARK_ORDER_LIFECYCLE.md) and the
[production release record](../operations/MOTOARK_RELEASE_2026-11-02.md).

> **Source**: Consolidated from `docs/architecture/overview.md` (99 lines) and `docs/SYSTEM_OVERVIEW.md` (architectural sections) — 2026-05-29.
> Authoritative high-level map. Update when a module, integration, or major data flow is added/removed.

## What It Is

Omni Core (DB/internal name: **listingpro**) is a multi-channel **listing & operations platform**, with automotive parts as the legacy vertical and additive eBay Business & Industrial and Fashion pilots. It ingests product data (CSV/catalog import, images, spreadsheets), enriches it with AI, manages fitment/compatibility, and publishes/syncs listings to marketplaces (primarily **eBay**), while handling orders, inventory, pricing, dashboards, automation, and audit.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, Vite 6, TypeScript, Tailwind CSS, React Router 7, TanStack Query 5 |
| Backend | NestJS 11 with TypeORM 0.3, Passport JWT |
| Database | PostgreSQL 16 |
| Cache / Queues | Redis 7 + BullMQ |
| Realtime | Socket.IO (`@nestjs/websockets`) |
| AI | OpenAI (chat + vision + embeddings) |
| Storage | AWS S3 (+ presigned URLs), Sharp for thumbnails; nginx proxy_cache for image serving |
| Infra | Docker Compose (postgres, redis, backend, frontend/nginx); PM2 optional |

## Ports

| Service | Port | Notes |
|---------|------|-------|
| Backend (NestJS) | 4191 | Global prefix `/api`; Swagger at `/api/docs` (non-prod) |
| Frontend (Vite dev) | 3911 | Proxies `/api` → `localhost:4191` (`vite.config.ts`) |
| Frontend (Docker/nginx) | 8050 | `FRONTEND_PORT`; serves built assets |
| PostgreSQL | 5432 | `DB_PORT_EXTERNAL` |
| Redis | 6379 | `REDIS_PORT_EXTERNAL` |

## FEBEST trusted import architecture

The pipeline supports a distinct `pre_enriched_febest_v1` mode for source-grounded FEBEST workbooks. The flow is: exact three-sheet validation → source/evidence and pricing quality gates → collision dry-run → draft-only catalog/listing persistence. It does not invoke legacy AI generation, does not overwrite non-idempotent SKU rows, and does not enqueue mandatory optimization or publish to eBay. Approved descriptions remain both plain text and exact HTML; official image URLs are preserved for the existing mirroring/storage flow when a future authorized import is run.

The primary online FEBEST catalog is `https://catalog.febest.eu/`. Its compatibility/OE and “used in vehicles” data is evidence, not eBay Motors fitment, until mapped to the eBay MVL. The enrichment finalizer applies the approved 30% AED markup and Google Finance FX at run time, then separates accepted target-MVL rows from an explicit needs-review audit file. A blocked run never sends the audit rows through the import workbook.

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                        FRONTEND (React 18)                       │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌──────────┐ │
│  │  Dashboard  │  │   Catalog   │  │  Listings   │  │  Orders  │ │
│  └─────────────┘  └─────────────┘  └─────────────┘  └──────────┘ │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌──────────┐ │
│  │   Ingest    │  │   Motors    │  │   Settings  │  │  Audit   │ │
│  └─────────────┘  └─────────────┘  └─────────────┘  └──────────┘ │
└─────────────────────────────────────────────────────────────────┘
                              │ HTTP / WebSocket
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      BACKEND (NestJS 11)                         │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌──────────┐ │
│  │    Auth     │  │   Listings  │  │   Catalog   │  │  Orders  │ │
│  │    RBAC     │  │  Ingestion  │  │   Import    │  │ Inventory│ │
│  └─────────────┘  └─────────────┘  └─────────────┘  └──────────┘ │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌──────────┐ │
│  │ eBay Integ. │  │   Motors    │  │   Storage   │  │  Common  │ │
│  │Multi-Store  │  │ Intelligence│  │    (S3)     │  │ (OpenAI) │ │
│  └─────────────┘  └─────────────┘  └─────────────┘  └──────────┘ │
└─────────────────────────────────────────────────────────────────┘
                              │ SQL / Redis / S3
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      DATA LAYER                                  │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌──────────┐ │
│  │  PostgreSQL │  │    Redis    │  │    AWS S3   │  │  BullMQ  │ │
│  │  (Primary)  │  │  (Cache/    │  │  (Images/   │  │ (Queues) │ │
│  │             │  │   PubSub)   │  │   Assets)   │  │          │ │
│  └─────────────┘  └─────────────┘  └─────────────┘  └──────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

## Deployment Topology (Docker Compose)

```
            ┌─────────────┐
 browser ──▶│ host nginx   │  TLS termination (Let's Encrypt), gzip,
            │ :443/:80     │  image proxy_cache for S3 and NAPA (30-day, 1 GB)
            └──┬───────┬───┘  routes /api → backend, / → frontend
               │       │
       ┌───────▼─┐  ┌──▼──────────┐
       │frontend │  │ backend     │  NestJS, node:20-alpine, :4191
       │:8050→:80│  │             │  depends_on postgres+redis (healthy)
       │nginx    │  └──┬───────┬──┘
       └─────────┘     │       │
                  ┌────▼─┐  ┌──▼──────┐
                  │postgres│ │ redis   │
                  │ :5432  │ │ :6379   │
                  └────────┘ └─────────┘
```

### Image Serving Pipeline

Browser → host nginx → backend (`/api/storage/serve/{s3Key}`) → S3 (us-east-1).
NAPA Genuine Parts images use the same-origin route
`/api/storage/napa-image/{imageId}` → the fixed NAPA Online media host.

Official NAPA catalog images use the same-origin route
`/api/storage/napa-image/{imageId}`. The backend fixes the upstream host to
NAPA Online, validates numeric image IDs and accepted presets, and streams
bounded image responses; nginx caches successful responses for 30 days.

The frontend's `toProxyUrl()` (`src/lib/imageUrl.ts`) rewrites S3 image URLs to
`/api/storage/serve/{key}` proxy paths so the browser reuses its existing
connection to the app origin (no separate DNS/TLS to S3). For supported raster
originals, it first requests the sibling `.webp` key (for example,
`photo.jpg` → `photo.webp`). The backend redirects to the original
extension when that WebP object is unavailable, so the optimization is
opportunistic and never makes an image depend on a generated sibling.
Every non-WebP upload is also processed into a canonical sibling WebP (including sources smaller than the resize threshold). The eBay catalog publish resolver performs a verified sibling check, so new eBay payloads use WebP without emitting a broken URL when a legacy object is incomplete. The original remains preserved for live eBay listings during the storage migration.
The host nginx caches
S3 and NAPA image responses for 30 days (`proxy_cache_path /tmp/nginx-image-cache`,
1 GB, `proxy_cache_use_stale error timeout updating`). First request = MISS
(backend streams from S3 or fetches a NAPA image, ~100ms), all subsequent = HIT
(served from nginx cache). The backend sets `Cache-Control: public,
max-age=31536000, immutable` on image responses; nginx adds `X-Cache-Status`
(MISS/HIT).

Variant derivatives (`_thumb.webp` 200px, `_sm.webp` 320px, `_medium.webp`
800px, `_lg.webp` 1200px) are generated by Sharp via the `storage-thumbnails`
BullMQ queue and stored alongside originals in S3. The frontend's
`OptimizedImage` component requests the appropriate variant based on display
context (thumb for table rows, large for detail modals).

**On-demand self-healing:** if a variant is requested but missing from S3
(e.g. images imported before variant generation ran, jobs lost on a Redis
restart, or `mirrorRemoteImages` `skipExisting` not re-queueing), the
`/api/storage/serve/{key}` endpoint renders **only the requested size** from
the original (`ImageProcessorService.renderVariant()`) and answers with it at
once — no fallback to a multi-MB original. Storing that size and making the
other three plus the canonical WebP (`processImage()` through the
`storage-thumbnails` queue, 15 s later) happens after the answer. Making and
storing all of them first, as before 2026-12-30, kept people waiting about 3 s
per picture. At most `MAX_VARIANT_GEN` (4) renders run at once; up to 60 more
wait their turn, and beyond that, or when S3 fails, the answer is an uncached
503. Only a missing or unusable original gives a 404, which nginx keeps for a
minute. Simultaneous requests for one size share one render, and nginx caches
the resulting 200 for 30 days so each
variant is generated at most once. A bulk backfill
(`scripts/check-and-backfill-variants.js`, DESC `createdAt` order, or
`POST /storage/backfill-catalog-variants`) pre-warms variants via the queue
worker (concurrency 15) so most never hit the on-demand path. The queue uses
`removeOnComplete`/`removeOnFail` (1-day age) so `jobId` dedup doesn't block
legitimate re-queues after a Redis restart or re-import.

External (eBay CDN) image URLs are passed through unchanged — no proxy routing
or WebP rewriting. Raw frontend image tags, including the `ImageZoom` lightbox,
that can receive first-party S3 URLs use the same `toProxyUrl()` utility because
the production bucket is private; local blob/data previews are unchanged.

NAPA Canada and NAPA Online media URLs are rewritten at render time to the
same-origin `/api/storage/napa-image/{imageId}` route. The backend accepts only
numeric Genuine Parts image IDs and fetches from a fixed NAPA Online host; nginx
caches successful responses. Catalog listing detail galleries merge the linked
`listing_records.itemPhotoUrl` sequence with `catalog_products.image_urls`,
keeping stored order and removing duplicate URLs so images saved to either
record remain visible.

The frontend proxies only the application's known S3 bucket hostnames (the
legacy unqualified bucket and its account-qualified production hostname) and
recognized CDN hosts. Other `amazonaws.com` image URLs remain direct because
the storage proxy can read only the configured application bucket. On the
backend, `StorageService` treats the retired bucket hostname as an alias for
the configured bucket and returns a canonical current-bucket URL after
checking the object. The public image proxy prefers a sibling WebP when it
exists and falls back to an available original extension when it does not.
Pipeline mirroring uses the same bucket-aware resolution so old application
image URLs do not get fetched from a retired hostname.

For FEBI/Febi Bilstein and Lemförder products, the catalog import and eBay
publish boundary reduce the source gallery to one primary image. eBay URLs with
embedded dimensions are ranked by resolution (including `s-l` size URLs); S3 or
other URLs without dimension metadata retain their source order. The published
listings API and future published-listings syncs apply the same brand-specific
selection so redundant galleries do not return to the application view. This
does not revise already-live eBay offers; existing live galleries require an
explicit, separately audited marketplace update.

For an automotive eBay listing whose condition is exactly New, the publish
boundary appends three shared WebP assets in F1, F2, F3 order. F1 to F3 are
auto-parts promo cards, so `shouldAppendNewConditionImages` in
`backend/src/channels/ebay/ebay-publish.service.ts` allows them only when the
vertical (from the request, else the catalog product, else the listing record,
defaulting to automotive) is automotive and the store is not fashion-only (its
only enabled vertical is fashion). Fashion and Business & Industrial listings
never get them. For every listing that must not carry them,
`EbayMediaApiService.removeNewConditionImages` strips the cards' S3 source URLs
and any eBay-hosted copy (matched by eBay Picture Services key through
`ebay_hosted_images`) from the gallery before publish, so a gallery copied from
a listing that already had the cards does not send them again; a gallery left
with no other photo fails the publish. (Until 2026-11-24 every New listing got
the cards, fashion included.) The JPEG source files are
converted once; content-addressed S3 keys make the uploaded assets reusable
across listings, while eBay Picture Services URLs are cached per store. The
gallery keeps the required images last and within eBay's 24-image limit. The
`ebay:backfill-new-condition-images` script defaults to a dry run; `--apply`
uploads the shared assets once and updates the application catalog, listing,
and published-listing image fields, saving a JSON backup under
`backend/output/` before database writes. The backfill does not call eBay APIs
or revise live marketplace listings.

### Image Drive Folder List

`GET /api/image-drive/folders` returns every folder (about 0.5 s of server time,
4.7 MB, 0.6 MB compressed for 7,613 folders); sorting and the sync-date filter run in
the browser. `FolderGrid` in `ImageDrivePage.tsx` draws 60 cards at a time and adds
more as the end comes near, and thumbnails use `loading="lazy"`. Keep both: each
thumbnail goes through `/api/storage/serve`, so drawing all cards asked the backend
for about 30,000 images on one page load. Browser find (Ctrl+F) only sees folders
drawn so far; use the page's search box.

### Image Drive Folder-Tree Uploads

The Image Drive UI accepts both the existing flat image upload and a recursive
folder drop/selection. The browser preserves each file's relative path and
sends it to `POST /api/image-drive/upload-folder` in chunks of at most 50 files
(matching the existing multipart limit). The backend normalizes paths, rejects
absolute/parent-traversal paths, and chooses the deepest directory that looks
like an automotive part number (at least two normalized characters and one
digit). Images under that directory are stored in a folder linked to the part
number; nested paths are retained in the asset filename/S3 key. Files without a
part-number directory remain in the selected top-level upload folder so no
images are discarded.

Pipeline finalization looks up Image Drive by normalized manufacturer/OE part
number and inventory SKU. It merges matching Drive URLs into the corresponding
listing and catalog rows, then reconciles those persisted images into generated
CSV/XLSX listing files. The mirror step handles the fast pipeline's CSV output
as well as XLSX files. Each job records image coverage and a bounded sample of
unmatched SKU/part-number pairs in stageDetails.imageDrive.imageCoverage; the
pipeline view surfaces gaps. Existing image URLs are retained. A listing with
no source image in its catalog or Image Drive remains explicitly missing rather
than receiving an unrelated or fabricated image.

## Frontend load path (2026-11-28)

- **Code splitting.** `src/App.tsx` loads every route screen with `React.lazy`. The entry bundle holds the router, `AuthProvider`, `BrandingProvider`, `QueryProvider`, `Shell`, `ProtectedRoute` and `LandingPage`. Nested `Suspense` boundaries inside the Auto Parts, Fashion, Business & Industrial and Parts Search shells keep the sidebar mounted during a page load. Entry bundle: 330 KB raw / 99 KB gzip (it was 2.53 MB / 648 KB). `xlsx` loads only with the pages that import it.
- **Auth bootstrap.** `AuthContext.refreshSession()` starts `GET /api/rbac/roles/sidebar-config/me` together with `GET /api/auth/me`. `ProtectedRoute` shows its spinner until both settle, so a signed-in visit costs one round trip instead of two.
- **Transport.** The host nginx TLS listener (`/etc/nginx/sites-enabled/app.omnicoreholding.com`) did not enable HTTP/2 before 2026-11-28, and `/api/` responses are sent with `Cache-Control: no-store`. From the measuring workstation (round-trip time about 0.28 s), a new connection spent about 0.6 s on TCP and TLS handshakes, so HTTP/2 would remove the per-asset connection cost. Enabled on `app.omnicoreholding.com` on 2026-11-28 with `http2 on;` (verified: ALPN `h2`, `/api/health` 200 over HTTP/2). See `docs/context/CURRENT_STATE.md`.

## Backend Modules (23)

Registered in `backend/src/app.module.ts`: `auth`, `rbac`, `listings`, `health`, `storage`, `ingestion`, `catalog-import`, `fitment`, `channels`, `inventory`, `orders`, `dashboard`, `settings`, `notifications`, `common/scheduler`, `common/feature-flags`, `common/openai`, `pricing-intelligence`, `integrations/ebay`, `client-settings` (`automation`, `templates` and `motors-intelligence` were removed 2026-12-19; see [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md)). Note: `listing-optimization` is imported transitively via `ingestion`, and `sellerpundit` is imported transitively via `integrations/ebay`.

Per-module details: [/docs/backend/MODULE_MAP.md](../backend/MODULE_MAP.md).

## Cross-Cutting Concerns

**Global guards** (order matters), declared in `app.module.ts`:
1. `ThrottlerGuard` (rate limiting: 10/s, 100/min, 1000/hr per endpoint per signed-in user (per IP otherwise); signed-in GETs 30/s, 600/min, 10000/hr)
2. `JwtAuthGuard` (authentication; `@Public()` opts out)
3. `PermissionsGuard` (RBAC; `@RequirePermissions('module.action')`)

- **Validation**: global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`)
- **Compression**: gzip via `compression` middleware
- **CORS**: from `CORS_ORIGIN` (comma-separated) or built-in defaults
- **Raw body** preserved for webhook HMAC verification

## Primary Data Flow (Ingestion → Publish)

After the pipeline persists catalog and listing rows, it enqueues one idempotent
`listing-optimization` job for the pipeline marketplace. Optimization derives and
validates structured fitment before the products enter the eBay publish path; a
pipeline is complete before optimization begins, but is not publish-ready until
that queued optimization has processed its products.

```
Upload / CSV / image
   → catalog-import or pipeline (BullMQ job)
   → AI enrichment (OpenAI: vision/text) + fitment extraction
   → listing-record / catalog-product persisted (Postgres)
   → review/approve (pipeline review, catalog manual-review holds)
   → channels / integrations.ebay publish (BullMQ) → marketplace
   → order import + inventory sync (BullMQ, scheduled) ← marketplace
   → dashboard aggregation + notifications (WebSocket)
```

## Background Processing

BullMQ queues back nearly every heavy operation: `pipeline`, `listing-optimization`, `catalog-import`, `fitment`, `inventory`, `orders`, `dashboard`, `channels`, `storage-thumbnails`, `storage-cleanup`, `ebay-inventory-sync`, `ebay-order-sync`, `ebay-listing-publish`. Scheduled jobs via `@nestjs/schedule` in `common/scheduler`.

Details: [INTEGRATIONS.md](INTEGRATIONS.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

## Database

- PostgreSQL 16, TypeORM 0.3, 82 entities (78 unique tables), 27 migrations
- Schema: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md)
- Entities auto-loaded via `autoLoadEntities`
- `DB_SYNCHRONIZE=false` — schema changes via migrations only
- `DB_MIGRATIONS_RUN=true` runs on boot (default in Docker)

## Auth & RBAC

- JWT bearer tokens (Passport JWT), bcrypt 12 rounds
- 8 system roles, 73 permissions (`module.action` format)
- Source of truth: `backend/src/rbac/permission-registry.ts`
- Full details: [AUTH_RBAC.md](AUTH_RBAC.md)

## Known Structural Risks

- ~~Some controllers declare `@Controller('api/...')` on top of the global `api` prefix → routes resolve at `/api/api/...`~~ Resolved 2026-12-19 (feature flags fixed, export-rule controller deleted)
- Historical schema audit flags TEXT price columns, missing FKs, and tables not created by migrations
- Frontend and backend tests are sparse (24 backend `.spec.ts`, 0 e2e, 0 frontend)
- eBay OAuth token refresh fragility against live API

Full inventory: [/docs/context/KNOWN_ISSUES.md](../context/KNOWN_ISSUES.md).

## Key Domain Concepts

### Listing Lifecycle

| Status | Meaning |
|--------|---------|
| `draft` | Initial state, being edited |
| `ready` | Complete, awaiting publish |
| `published` | Live on marketplace(s) |
| `sold` | Item sold, no longer available |
| `delisted` | Removed from marketplace |
| `archived` | Historical record only |

### B&I image-to-draft branch (2026-09-10)

The B&I image intake path is organization-scoped and separate from the legacy
global Image Drive persistence. The frontend preserves folder-relative paths;
the backend groups final numeric dot-suffix folders into one base part, stores
assets in S3, and queues a sequential vision/OCR worker. The worker resolves
only verified eBay leaf categories and item-specific metadata, then the operator
applies a group into the existing B&I draft/review/publish lifecycle.

### B&I public Google Drive pilot (2026-09-11)

The B&I image intake controller accepts a public Drive folder URL and enqueues
the existing BullMQ intake worker. The worker selects every direct item folder (unless explicitly skipped) and downloads every supported image in each folder; local uploads keep the separate
5,000-image safety limit. Each source is converted to canonical WebP with
Sharp, stored in S3, and all stored assets are carried into the catalog item;
vision sends a bounded 12-image evidence slice to control payload size. The
worker runs explicit GPT-5.6 Luna vision, evidence-bound text enrichment, and
the shared eBay Browse plus pricing-analysis pipeline. AI runs are recorded in
ai_run_logs, so polling can aggregate tokens and estimated USD cost without a
new cost table. Drafts are written to the existing B&I catalog path and mirrored
to listing_records so Catalog and Inventory share the same reviewable SKU.
Drive-source provenance is retained in the catalog optimization payload; when a
different root contains the same folder name, the second source gets a
deterministic `BNI-` collision suffix instead of overwriting the first folder's
listing. Groups left in `processing` for more than 15 minutes are reset to
`pending` on a retry/restart, while fresh work is left untouched. The eBay
publish projection uses only category-approved uncertainty values for missing
required B&I aspects and derives rack-mount/model specifics only from existing
listing evidence, and uses an explicit `Model Not Specified` value when a
required model is absent and the source explicitly says the MPN does not
apply. Type also falls back to structured `partType` evidence. The scoped
repair command is idempotent across listing source-row uniqueness, and the
readiness auditor can validate only the supplied intake job IDs.
GOOGLE_DRIVE_API_KEY is required for the server-side Drive API call; missing
configuration fails the job before any AI spend.

---

*Consolidated & reorganized: 2026-06-06. Updated: 2026-06-11.*

## Fashion capture processing

Fashion photo identification also runs on the BullMQ queue fashion-intake-analysis (worker concurrency 2). Intake records are saved before queueing, so upload and identification are separate operations and failed jobs keep their photos for retry or manual work.
### Shared vertical catalog workspace (2026-09-12)
The common catalog module reads the existing `catalog_products` projection
through one server-side query contract for Fashion and Business & Industrial.
It owns pagination, full-dataset search, suggestions, facets, publication
summaries, CSV export, and cross-record catalog actions. It does not replace
vertical domain services: Fashion and B&I services remain the authority for
validation, review, quarantine, and edit semantics. Automotive keeps its
existing CatalogManager/search path for compatibility with legacy listing rows.
