# Known Issues

**MCP actions: open points (2026-12-19).**
- Live fitment revise matches synced listings by SKU and, since the part-number check
  (mcp5), revises them only when the title shows the product's part number. A listing whose
  title omits the number is skipped even if it is the same part (about 4% on prod).
- Fitment proposals revise live listings only with `reviseLive: true` or `revise_live_fitment`.
  If a run restarts while revising one product's listings, that product's remaining listings
  are not retried; run `revise_live_fitment` for it again. Synced listings come from the weekly
  mirror, so a listing ended mid-week is reported as ended at revise time.
- The fitment release of 2026-12-19 05:20 UTC (`mcp3-140357da`) wrote proposed fitment to
  `fitmentData` only; products with MVL-valid `fitmentRows` kept publishing their old rows.
  Fixed in the next release (both columns are written).
- Photos staged for a proposal that is rejected or expires stay in storage under
  `catalog-images/mcp/` (they may be shared with another proposal of the same image, so
  they are not deleted automatically).
- `StorageService.mirrorRemoteImages` copies `temp/` uploads to durable keys without
  queueing WebP variants (only freshly downloaded images get them). MCP photo runs queue
  them explicitly; other callers of the mirror still have this gap.
- `POST /api/listings/bulk` does not check `listings.revise` or `listings.price_override`;
  MCP edits use `PUT /api/listings/:id`, which does.
- The global throttler runs before JWT and keys on the first `X-Forwarded-For` value, so
  a client that sets that header chooses its own rate-limit bucket. MCP runs use this on
  purpose (`mcp-run:<user>`); for outside clients it is a pre-existing weakness worth
  fixing in nginx (overwrite, do not append, the header).
- `src/storage/image-processor.service.spec.ts` and `processors/cleanup.processor.spec.ts`
  fail on main with stale mocks (`sharp.concurrency`, `buildDurableKey`), unrelated to MCP.

**Inventory (Workbench) routes now scoped (2026-12-19, live 15:52 UTC as `p3s3a-38164438`):** every `/api/inventory` route applies the Catalog's organization / vertical / store boundary (`backend/src/inventory/inventory-access.service.ts`). Before, the Workbench listed fashion and B&I rows and its delete routes reached other organizations' rows. Still whole-database: `GET /api/inventory/alerts/low-stock` and `GET /api/inventory/duplicates/scan` (no prod traffic in 14 days).

**Store scope covers order and dashboard reads only (2026-12-19):** `GET /api/orders*` and the dashboard summary, sales and KPI routes now follow `user_store_assignments` for users without "all stores". Still open: the order write routes (`PATCH /orders/:id/status`, ship, refund, bulk ship/cancel, tracking upload) check the permission but not the store, and the dashboard `activity`, `channel-health`, `inventory-alerts` and `multi-store` routes return whole-business data. On prod (2026-12-19) only the `viewer` and `business_industrial_admin` users are store-limited, and neither has order write permissions. Orders with no `store_id` (240 historical eBay orders) are visible only to users with all stores.

**Fashion insights sync stuck on eBay's 3000-listing window cap (2026-12-17, fixed in the release after 48ca9b7a):** `GetSellerList` refuses a StartTime window with more than 3000 listings ("only 3000 results are supported at a time"). The sync split windows only for the events cap, so `artistichaulusa` (Artistic Haul · eBay US) failed on every run from 2026-12-15 16:20 UTC and its listings watermark stopped moving (the dashboard showed 13,428 stale listings). The sync now halves a window eBay refuses for this reason (`fashion-insights-sync.service.ts`, `applyChanges`) down to 15 seconds, because GetSellerEvents also refuses windows with more than 3000 modified items, and bulk revise runs put 2,000-3,000 changes into one minute. Trading calls that time out (60 s) are halved the same way. Each split costs Trading calls from the shared daily pool. Watch `fashion_market_sellers.last_sync_status` for `artistichaulusa` until it reads `ok`. See CHANGELOG 2026-12-17.

**Fashion catalog crash on a JSON-null attribute (2026-12-17, fixed in the same release):** a product with an attribute stored as JSON null (`AVP-15113-M`, `size: null`) made the catalog facet query return a bucket with no value; the quick-filter sort then threw "Cannot read properties of null (reading 'replace')" and `/fashion/catalog` would not load. Null and blank attribute facet values are now dropped server-side and the frontend tolerates them. The product's `size` is still null in the data and should be fixed at source.

**Trading-only listings are not liveness-checked (2026-12-16):** `ListingLivenessService` asks eBay only about channel rows with an Inventory offer; Trading-only rows (`offer_id` null) rely on the weekly listing mirror, which misses listings ended outside Omni, and the Browse API keeps serving HTTP 200 for items ended weeks ago. On 2026-12-16 a one-off check (GetSellerList + SKUArray, 50 SKUs per call, live = end time from now on; ended = exact ItemID with a non-active status in the last 119 days; 12 of 12 spot-checked with GetItem) found 3,905 such rows still marked live although ended: 122 fashion (116 completed, 6 removed by eBay) and 3,783 auto-parts (Superior Auto Parts 1,542 of 1,561 and K. TOYOTA LEXUS NISSAN 1,381 of 1,406 had nothing live; K. Salvage Dismantlers - DE 487, Salvage Auto Parts 215, BLACKLINEAUTOPARTS 152, others 7). They were marked ended with the service's own SQL (backups `liveness_trading_*_backup_20261216`, `liveness_ap_*_backup_20261216`); 1,993 products stopped counting as published. 366 auto-parts rows could not be confirmed (SKU not found either way) and were left as they are; stores with expired eBay authorization (prime motive, Business & Industrial eBay store, Prime Wardrobe De) were not checked. **Fixed the same day:** the daily liveness run now has this Trading pass (08:30 UTC, at most 800 calls, skipped when the shared pool is below 2,000; see CHANGELOG 2026-12-16). Stores with an expired eBay login are still skipped until reconnected.

**PIM catalogue sync (2026-12-19):** products of the PIM export file keep the file's title and price; only products that came from the catalogue follow catalogue edits. 409 catalogue rows without a SKU never reach PIM. The daily run stops when the server has less than 8 GB free disk (`PIM_MIN_FREE_DISK_GB`); production had 21–23 GB on 19 Dec. The sliced refresh takes about 38 minutes (the eBay-listing join is about 60 s per slice), so the whole daily run takes about 45 minutes.

**PIM rollout gaps (2026-12-13):** The WATI event mapping and connector account, the complete sales-team roster and the authoritative chassis fitment feed are open. Historical stock sources, intake dates and engine conditions require verified input. Review exact SKU overlaps and obtain store approval before using a replacement batch. See [the PIM workflow](../product/AUTOMOTIVE_PIM.md).


**2026-11-05 API integration authentication:** The historical Published Listings
Reader credential failed with 401. A user-approved password reset resolved
reader login and listing/feed API checks (HTTP 200). The replacement credential
is in protected production environment storage. Consumer configurations must
be updated before their own authentication/ingestion is verified; the first
server's previously configured integration login failed before rotation.
See the [operational record](../operations/PRIMEMOTIVE_US_RECONCILIATION_2026-11-05.md).

> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Source**: Moved from `docs/KNOWN_GAPS_AND_RISKS.md` (2026-05-29).
> This is the master file for known issues, risks, and technical debt.
> For prioritized action items, see [NEXT_STEPS.md](NEXT_STEPS.md).

---

## Critical Issues (Fix Immediately)

### MotoArk sale receipt does not synchronize orders or stock

**Reviewed:** 2026-11-02

**Severity:** High before enabling external stock effects

**Status:** Local implementation candidate; production rollout and stock initialization outstanding

The Primemotive sale webhook accepts only `listing.sold` and records a log.
It does not implement MotoArk cancellations, returns, refunds, or quantity
effects. Standard Compose omits the inbound secret, and the log's lookup/insert
deduplication is not atomic under concurrent retries. Listing push also needs
per-listing ordering and organization-scoped subscriptions before wider reuse.
The internal stock ledger supplies reusable reservation/release/channel-sync
primitives, but the durable external adapter and linked return workflow are
missing. See the [evidence, remediation order, and acceptance checks](../integrations/motoark-order-lifecycle-gap-analysis.md).
Subsequent SSH inspection confirmed the legacy sales secret configured, push
disabled, and 0 stock mappings in a 200-row sample. The active image lacks the
Primemotive routes/sender despite retaining the October migration. The
[candidate](../architecture/MOTOARK_ORDER_LIFECYCLE.md) addresses the source
gaps and restores those routes; production configuration/data remain unchanged.

### Exact-MPN title evidence can be widened by generic platform expansion

**Type**: Bug
**Severity**: Medium
**Status**: Needs code fix

**Description**: On the 2026-10-06 UPL-235 retry, exact OEM catalog rows were
stored as title-only review evidence, but generic MVL platform/sibling
expansion produced wider title ranges for Toyota Corolla, Audi A4, and Audi Q7.
The affected production titles and generated compatibility rows were corrected
or removed. Future forced optimization of these SKUs could repeat the widening
until title selection gives exact part-number evidence priority.

**Affected Areas**: `backend/src/listing-optimization/fitment-discovery.service.ts`,
`backend/src/ingestion/enterprise-listing-intelligence.service.ts`
**Mitigation**: The five researched UPL-235 titles are source-corrected and kept
in manual review; do not force-retry them until title selection is fixed.

**2026-10-13 recovery evidence:** `BU1-16336`, `BU1-16349`, and `BU1-16394` inherited Volkswagen Golf context during inline recovery despite lacking exact part-to-vehicle evidence. Their unsupported active fitment/title claims and cached optimization payload were withdrawn after full backups, and unpublished records were returned to manual review. Do not force optimization of these SKUs until supported fitment is supplied. See [Add Part recovery](../operations/ADD_PART_RECOVERY_2026-10-13.md).

### R45: Reply drafts: what the first comparison found
- **What:** on for The Fashion Story since 2026-12-26 18:25 UTC, off elsewhere. Of 24 real past questions 7 got a draft: 4 ready to send, 2 true but no help, 1 wrong; 17 were left to a person. No drafted answer has been sent to a buyer yet. Details: `docs/product/store-inbox.md`.
- **Not fixed:** the buyer's first name in our own earlier messages goes to Claude; 11 waist values in the Fashion catalogue look like tag sizes and are called "Waist (flat)", also in the automatic measurement message; a general word in the listing ("Button") can give a wrong answer to "buttons or snaps?".
- **Limits:** the words that send a message straight to a person are English; in other languages Claude does the sorting. Many listings have no usable measurements, so size questions often go to a person. After an answer eBay may keep the buyer's older message about the same item as unanswered.

### R44: Automatic buyer messages are untried on real eBay
- **What:** live since 2026-12-26 17:09 UTC; The Fashion Story is on Test run, every other store is off; no message has been sent on real eBay. The delivery date (`ActualDeliveryTime` in Trading `GetOrders`) and the sale number arrive from real orders and equal eBay's own answer; that the feedback link opens the right page is untried. A buyer gets every message twice if the same messages stay on in 3Dsellers.
- **Before the first store goes on:** the five steps at the end of `docs/product/auto-messages.md`.

### R43: Store workspace of 2026-12-25 is untried on real eBay
- **What:** the workspace for every vertical, its Messages, Offers, Feedback, Sales & ads and Money views and Store health passed unit tests, the database-backed suites on PostgreSQL (507 tests) and a start of the whole backend, and every new query was run read-only on production. No change has been made on real eBay from any of the new views, and the format of each change request follows eBay's documentation only.
- **After release:** one real answer to a buyer, one offer answer and one small sale per vertical, on listings the owner picks.

### R42: Traffic, seller level, payment disputes and store categories are refused by eBay (403)
- **What:** checked on all 16 connected stores on 2026-12-25. The stores' logins lack `sell.analytics.readonly`, `sell.payment.dispute` and `sell.stores`. eBay's Compliance API (policy violations per listing) answers 404 with nothing.
- **Fix:** add the scopes to the connect link (`EBAY_SCOPES` / `EbayAccountTokenService`), then every store has to be reconnected by its owner. Store health checks its rules itself meanwhile.

### R41: Listing titles in the synced copy are stored with XML escapes
- **What:** `ebay_published_listings.title` holds `Men&apos;s` and `&amp;` instead of `Men's` and `&`. Counted on production 2026-12-25: 7,512 of 8,883 live titles in one fashion store, 4,993 of 9,048 in another, 1 of 9,058 in an auto parts store (fashion titles have far more apostrophes). eBay's own answers show the live titles are correct, so buyers are not affected.
- **Done 2026-12-25:** the store workspace shows them as written ("Live on eBay", health findings, promotion lists) through `plainTitle`.
- **Open:** the stored values, and which writer leaves them escaped: `parseItems` and the GetItem reader both decode. Other screens that read this table still show the escaped form. Fix at the writer, then repair the stored titles once (a production data change: ask first).

### R39: eBay switches off cancellation, inquiry and case calls on 2027-06-30
- **What:** the store page's Returns view uses eBay's Post-Order API v2. eBay marks its cancellation, inquiry and case calls as deprecated and removes them on 2027-06-30. The return calls were not marked on 2026-12-21.
- **Replace with:** eBay's Cancellation API and Order Inquiry API (GraphQL). All calls are in `backend/src/channels/ebay/ebay-post-order-api.service.ts`.
- **Also:** sellers registered in the EU or UK must sign refund and cancellation requests (eBay "Digital Signatures"). Omni does not sign. eBay then refuses the request and the page shows its reason; nothing is paid.

### R40: `POST /api/orders/:id/ship` marks an order shipped although eBay refused
- **What:** `OrderFulfillmentService.markShipped` logs eBay's refusal and still saves the tracking number, so the caller sees success. The bulk and CSV versions use it too. No page calls these endpoints; the store page has its own service, which reports the refusal.
- **Fix:** return eBay's error, or remove the endpoints.

### R1: Double `/api` Prefix Routing

**Type**: Bug  
**Severity**: Medium
**Status**: Resolved 2026-12-19 — `FeatureFlagController` now declares `feature-flags` (served at `/api/feature-flags`); `ExportRuleController` had no callers and was deleted (`ExportRuleService` kept). See [docs/audits/2026-12-19-app-coherence-audit.md](../audits/2026-12-19-app-coherence-audit.md).

**Description** (historical): Two controllers declared paths with `api/` prefix that combines with global prefix:
- `feature-flag.controller.ts`: `@Controller('api/feature-flags')` → `/api/api/feature-flags`
- `export-rule.controller.ts`: `@Controller('api/export-rules')` → `/api/api/export-rules`

**Affected Areas**: API routing, frontend API clients  
**Suggested Fix**: Verify frontend clients, fix controllers to remove `api/` prefix, update clients if needed.  
**Files**: `backend/src/common/feature-flags/feature-flag.controller.ts`, `backend/src/listings/export-rule.controller.ts`

### R3: Production Secrets as Defaults

**Type**: Security Concern  
**Severity**: High  
**Status**: Ongoing risk

**Description**: `.env.example` contains default credentials (`DB_PASSWORD=postgres`, `JWT_SECRET=CHANGE_ME`). Risk of production deployments using weak credentials.

**Affected Areas**: Security  
**Suggested Fix**: Add validation script, enforce pre-deploy checklist.

### R3b: DEBUG JWT Logging

**Type**: Security Concern  
**Severity**: High  
**Status**: Resolved (2026-06-17)

**Description**: `auth.service.ts` and `jwt.strategy.ts` logged JWT secret prefixes and full tokens to console with `[DEBUG]` markers.

**Resolution**: Debug logging removed from auth service, JWT strategy, and auth module factory.

### R3c: Open Public Registration

**Type**: Security Concern  
**Severity**: High  
**Status**: Mitigated (2026-06-17)

**Description**: `POST /api/auth/register` was public and assigned Staff role.

**Resolution**: Gated by `ALLOW_PUBLIC_REGISTRATION` (default off in production/Docker); self-registered users get Viewer role; login UI hides register link when disabled. Admin invite via `POST /api/rbac/users` remains the production path.

---

## High Priority Issues

### Live auto-parts listings located "Dubai, United States"

**Type**: Data (live eBay listings)
**Severity**: High
**Status**: Open (found 2026-12-17); Omni's own publish path fixed the same day

**Description**: A Browse API sample on 2026-12-17 (60 random live USD listings per store) found listings whose item location is city Dubai with country US. None had an Omni publish record (`ebay_listing_channels`); they came from Seller Hub or third-party uploads. Share of the sample: K. Southern Cross Auto Parts - AU ~50 % (started 2026-09-20 to 2026-11-27), VW & RR ~20 % (2026-12-08), K. TOYOTA LEXUS NISSAN ~12 % (2026-12-07), Salvage Auto Parts ~7 % (2026-12-08), BLACKLINEAUTOPARTS ~3 % (2026-12-08). Not sampled (Browse rate limit): Heritage uk, outbackprecisionspecialists AUS, K. Brit Auto Depot - UK, K. Salvage Dismantlers - DE. Omni-published listings sampled all read Dubai, AE; recent Parts Bazar 360 / outbackprecisionspecialists ones show the location name ("Parts Bazar 360 - Dubai") as the city, the Omni bug fixed on 2026-12-17 (see CHANGELOG).

**Fix needed**: revise `Country` to AE on each affected listing. Through the Trading API that is one ReviseItem per listing against the shared 5,000/day pool (also used by the 1-minute order poll), so it must be batched over days; a Seller Hub revise upload does not use the API pool. Count the affected listings first with `GetSellerList` (`OutputSelector` ItemID, Location, Country; 200 per call).


### R20: Bulk Publish Progress Marked Running Listings as Failed After One Network Blip

**Type**: Reliability bug (UI reporting)
**Severity**: High
**Status**: Resolved in code (2026-12-08), not yet released

**Description**: `PublishProgressPanel` polls `GET /api/ebay/listing-jobs/:id/targets` every 3 s while the durable BullMQ job publishes. Any single failed read (Wi-Fi drop, sleep, proxy restart) ended the loop and marked every unfinished listing "failed — Could not read publish progress", although the server kept publishing. On 2026-12-08 this showed 149 of 190 listings failed for a job that published 372 of 380 store targets. Separately, a successful or already-live target was marked failed when `catalog_products.ebay_item_id` (unique) was already held by another catalog row.

**Resolution**: Retry progress reads with backoff; give up only on a permanent 4xx or 15 min without contact, and then show "Not confirmed", not failed. Count already-live `skipped` targets as published. Make the item-id write in `EbayListingPublishProcessor.linkCatalogEbayItemId` ignore unique violations (23505).

**Files**: `src/components/catalog/PublishProgressPanel.tsx`, `src/lib/publishApi.ts`, `backend/src/integrations/ebay/processors/ebay-listing-publish.processor.ts`

### R19: Catalog Bulk Publish Used the User's Default Workspace

**Type**: Reliability bug
**Severity**: High
**Status**: Resolved (2026-11-04)

**Description**: The Auto Parts catalog publish dialog could show an eBay store from the currently selected workspace, but the durable bulk-publish request omitted `organizationId`. For a user in multiple workspaces, the API then resolved the user's oldest workspace and rejected the valid store with `selected store(s) are not active eBay stores in this organization` before creating a job.

**Resolution**: Scope the publish dialog's store list to active eBay accounts in the selected workspace, pass its `organizationId` to durable job creation, and include the same ID when polling job targets. No backend or schema change is required.

**Update (2026-11-19)**: Workspace-only scoping hid most stores (users in the Business & Industrial workspace saw only "prime motive"). The dialog now lists stores from every workspace the user belongs to and sends one bulk job per owning workspace, each with that workspace's `organizationId`.

**Files**: `src/components/catalog/CatalogManager.tsx`, `src/components/channels/PublishModal.tsx`, `src/components/catalog/PublishProgressPanel.tsx`, `src/lib/publishApi.ts`

### R18: eBay Publish Changed Reviewed Titles and Business Policies

**Type**: Data-integrity bug
**Severity**: High
**Status**: Resolved (2026-07-15)

**Description**: Durable bulk targets canonicalized listing IDs to `catalog_products`, and the worker did not retain the exact source listing row. `buildEbayListingTitle` then recomposed every non-empty title from structured fields. `ListingBuilderService` started with marketplace defaults and ignored row-level shipping/payment/return profile names. Finally, `EbayPublishService` persisted the policy IDs resolved for each listing back into `ebay_account_marketplaces.default_*`, so concurrent targets could race and change the defaults used by other listings. Production pipelines `1c3a0f2a`, `5d5c2413`, and `6e30444a` exposed the combined failure.

**Resolution**: Durable targets retain `sourceListingId`; the resolver prefers that exact row; stored titles are authoritative; named profiles resolve per target account and refresh from eBay on cache misses; missing/incompatible names block instead of falling back; and request-scoped resolved policy IDs no longer mutate account defaults. Explicit zero stock is also preserved instead of being coerced to quantity `1`, and transient eBay revise/availability propagation errors use the durable worker's retry policy. Regression coverage spans title construction, source resolution, durable target identity, listing building, final policy enrichment, transient classification, and zero-stock publishing.

**Production remediation**: Created the two exact missing Primemotive fulfillment policies (`331303545021` and `331303546021`), deployed the fix, and republished all 1,960 affected channels across BLACKLINEAUTOPARTS and Primemotive. Two temporary eBay propagation failures succeeded through a targeted retry. A complete live Inventory API readback found all 1,960 inventory items and offers; title, category, price, and all three policy IDs matched. It exposed one additional zero-stock mismatch on two channels, which was fixed and republished; the final targeted live readback reported zero mismatches. Database audit: 1,960 distinct successfully repaired channels, zero unresolved named-profile assignments, zero recomposed-title warnings, and unchanged marketplace defaults.

**Files**: `backend/src/channels/ebay/ebay-listing-text.util.ts`, `backend/src/channels/ebay/ebay-publish.service.ts`, `backend/src/integrations/ebay/services/catalog-publish-resolver.service.ts`, `backend/src/integrations/ebay/services/listing-builder.service.ts`, `backend/src/integrations/ebay/processors/ebay-listing-publish.processor.ts`

### R17: Catalog Bulk Publish Exhausted Authenticated-User Throttle

**Type**: Reliability bug  
**Severity**: High  
**Status**: Resolved (2026-07-11)

**Description**: Bulk publish issued one authenticated `publish-by-listings` request per listing at concurrency 5. Large, consecutive page batches could exhaust the global 1,000-request/hour user bucket. SellerPundit also intermittently returned `Product not found` immediately after inventory creation or Core Inventory HTTP 500 responses. Targeted retry jobs reused mounted `PublishProgressPanel` state, which could show a stale 100-row summary for a smaller retry.

**Resolution**: `PublishProgressPanel` sends chunks of five listing IDs through the existing backend batch endpoint, reducing a 100-listing page from 100 authenticated requests to 20. It recognizes SellerPundit timing/500 and application throttle errors and retries only failed store IDs with exponential backoff. `CatalogManager` keys the panel by publish-job ID so each retry receives fresh state. Successful store results are never resubmitted by the automatic retry path.

**Files**: `src/components/catalog/PublishProgressPanel.tsx`, `src/components/catalog/CatalogManager.tsx`

### R19: Stale eBay Inventory Location Keys Caused Publish Error 25002

**Type**: Integration reliability bug
**Severity**: High
**Status**: UAE-only hardening deployed and verified in production (2026-09-03)

**Description**: The publish path trusted `ebay_account_marketplaces.default_inventory_location_key` and only checked eBay for a location when the database value was empty. If eBay deleted or disabled that location independently, offer creation succeeded but `publishOffer` failed for every listing with error 25002: `Location information not found`. A persisted `USA`/legacy US key could also be accepted merely because the eBay location was enabled, even though the seller's registered and dispatch country is UAE.

**Resolution**: The final publish boundary now verifies the configured key against eBay, filters disabled locations and non-UAE addresses, normalizes legacy `USA`/US placeholders, selects an enabled UAE location or provisions the Dubai default `AE_Dubai`, caches the account-level verification briefly during bulk jobs, and persists a repaired marketplace default. When eBay cannot verify or provision a UAE location, the request fails closed without an unverified location key. The original reconciliation fix was rebuilt and restarted in production on 2026-08-21; the UAE-only hardening was rebuilt, restarted, and verified in production on 2026-09-03. The affected Superior Auto Parts offer read back with an enabled UAE location (AE_Sharjah, UAE), which is acceptable for this account.

**Files**: `backend/src/channels/ebay/ebay-inventory-api.service.ts`, `backend/src/channels/ebay/ebay-publish.service.ts`

### R20: Account-Scoped eBay SKU Collisions Could Cross-Project Listing Data

**Type**: Data-integrity bug
**Severity**: Critical
**Status**: Fixed in code; production repair batch in progress (2026-08-24)

**Description**: eBay Inventory SKUs are scoped to the seller account, not to
an individual catalog product. A reused SKU could therefore point at an
unrelated remote item. The old compatibility fresh-SKU recovery copied that
remote item, which could publish the wrong title, images, aspects, and
description for the requested part.

**Resolution**: The publish boundary now performs a fail-closed remote SKU
ownership check before either direct Inventory API or SellerPundit writes. A
A canonical valid-SKU collision deterministically tries up to four bounded
alternate candidates (preserving the postfix-free `BLAP-<suffix>` first
candidate for legacy BLA SKUs) only after proving that eBay has no item or offer
under each candidate; if all candidates collide, the target remains a hard
failure. A successful
publish is also read back and checked for title, description, image count,
policy IDs, location, and compatibility. Fresh-SKU recovery now requires a
canonical local inventory payload and refuses to derive one from a remote item
after a collision. The read-only production audit is
  `backend/src/scripts/audit-add-part-ebay.ts`; it covers individual Add Part/New
  listings while excluding pipeline, FEBI/FEBI Bilstein, and Lemförder/Lemforder.
  Internal warehouse-bin values such as `BL2A-R3-ZC-S5-L-B8` are deliberately
  treated as inventory metadata rather than eBay merchant addresses; the audit
  validates the configured eBay location key (`AE_Dubai`) separately.

The production repair runner is serial and dry-run by default. Its apply mode
persists the effective `BLAP-` SKU and new eBay offer/listing IDs transactionally,
retries bounded eBay availability-propagation failures, and removes only
unpublished/no-listing partial recovery offers/items that were proven to be
created by that run. Published or ambiguous remote offers are never deleted.

**Files**: `backend/src/channels/ebay/ebay-publish.service.ts`,
`backend/src/channels/ebay/ebay-compatibility-reconciliation.service.ts`,
`backend/src/scripts/audit-add-part-ebay.ts`,
`backend/src/scripts/repair-add-part-ebay.ts`

### R22: eBay Blocked Overseas-Warehouse Inventory by Seller-Country Policy

**Type**: External policy / integration handling
**Severity**: High
**Status**: Action required on affected eBay accounts

**Description**: eBay rejects inventory when the merchant location country differs from the seller account registered address. The observed error carries reference 1276646 and code SRM_HIS_WH_Location_Mismatch_Inventory_Block. Its outer message includes Cannot revise listing, which previously caused durable publish retries and bulk revise jobs to hide the useful eBay detail behind a generic HTTP 400.

**Resolution**: The publish worker now classifies this exact policy block as permanent, and direct/SellerPundit publish plus published-listing bulk revise paths return actionable guidance. The operator must configure a real enabled merchant location in the seller registered country, or request eBay authorization for forward-deployed inventory through whappeals@ebay.com. The application must not rewrite a physical warehouse country merely to bypass this policy.
### R21: Legacy FEBI Publish Rows Reached eBay with Invalid Category, Fitment, UPC, or Image Data

**Type**: Integration reliability bug
**Severity**: High
**Status**: Deployed and verified in production (2026-09-03)

**Description**: The 2026-08-26 Superior Auto Parts publish batches contained
status-blind Mercedes/BMW fitment rows, blank UPC values, generic `Engine`
categories for non-engine parts, and a literal PartsFinder `{col}` image
template. eBay rejected these as invalid compatibility, missing UPC,
miscategorized listings, or an undownloadable EPS image. A separate set of
legacy projection errors returned Trading API `21919474`.

**Resolution**: Both durable and single-listing publish paths now require
explicitly validated fitment rows, supply `Does not apply` for missing UPC,
replace stale generic Engine categories with Motors leaf `9886` unless the
title clearly identifies a complete engine, and expand the known PartsFinder
template to its stable `details/01` image while rejecting other unresolved
templates. The existing SellerPundit-to-Inventory fallback handles the
`21919474` projection error without issuing an unsupported Trading revise.

When eBay returns error `25002` with `All compatibilities are invalid` after
Inventory API compatibility readback succeeds, publish retries once with the
validated core Make/Model/Year rows and refreshes the offer projection. This
handles catalog Trim/Engine values whose vocabulary is not valid for the eBay
US Motors marketplace while keeping the listing blocked if the core rows also
fail eBay validation.

A legacy Superior Auto Parts row exposed a second cause of the same error:
category `177983` is a leaf under the live Motorcycle & Scooter Parts tree,
not the Car & Truck category. The final publisher boundary now applies
deterministic listing keywords to legacy rows and maps coolant hoses to live
car leaf `33601` (`Coolant Hoses`), persisting the repair across the catalog
and SKU-linked source rows before compatibility is submitted.

**Follow-up (2026-09-15):** FEBEST catalog rows (for example `1921-G01LH`)
still failed 25002 because the retry rewrote the same European Trim/Engine
payload and also sent `Submodel`. The retry now strips to unique
Make/Model/Year, and `fitmentDataToCompatibilityPayload` omits `Submodel`.

**Files**: `backend/src/channels/ebay/ebay-listing-images.util.ts`,
`backend/src/channels/ebay/ebay-listing-aspects.util.ts`,
`backend/src/channels/ebay/ebay-publish-category.util.ts`,
`backend/src/fitment/fitment-mvl.util.ts`,
`backend/src/channels/ebay/ebay-publish.service.ts`,
`backend/src/integrations/ebay/services/listing-builder.service.ts`

### R16: Empty ebay_category_mappings Caused Invalid Category Publishes

**Type**: Bug  
**Severity**: High  
**Status**: Resolved (2026-07-10)

**Description**: The `ebay_category_mappings` table was empty on production because seed migration `1709769600000-MotorsIntelligenceSystem` was never run (not in `typeorm_migrations`). Combined with `isMotorsCategory()` returning `true` for unmapped categories by default, the AI taxonomy suggestion API (using tree `'0'` = all eBay US, not Motors-specific) returned non-automotive categories (e.g. "Lincoln Memorial" cat 31373, "Other Educational Toys" cat 2518, "Other Welding Equipment" cat 11774) that passed validation. These bad category IDs were stored in `listing_records.categoryId` and caused eBay `publishOffer` to fail with errorId 25005 ("invalid category ID").

**Resolution**: (1) `isMotorsCategory()` in `enterprise-listing-intelligence.service.ts` now returns `false` for unmapped/unknown categories, forcing taxonomy re-resolution. (2) Seeded `ebay_category_mappings` with 15 known Motors categories. (3) Production follow-up on 2026-07-11 showed that category `6000` is a non-publishable root; `getFallbackLeafCategory()` now uses verified leaf `9886` (`Other Car & Truck Parts & Accessories`) only when live subtree leaf discovery fails. (4) Repairs update both `listing_records` and `catalog_products` so stale category data cannot re-enter the publish path. (5) Follow-up on 2026-07-15 added a generic-identity guard: rows whose extracted type is only `Part`, `Not Specified`, `Miscellaneous`, `Automotive`, or similar cannot keep or request a specific taxonomy category unless a trusted deterministic keyword confirms the part family; they fall back to `9886` and can be marked for manual review.

**Files**: `backend/src/ingestion/enterprise-listing-intelligence.service.ts`, `backend/src/migrations/1709769600000-MotorsIntelligenceSystem.ts`

### R2: Low Test Coverage

**Type**: Technical Debt  
**Severity**: High  
**Status**: Confirmed

**Description**: 24 backend `.spec.ts` files (unit only), 0 e2e tests, 0 frontend tests. Regressions go undetected, especially in auth/RBAC and eBay paths.

**Suggested Fix**: Add tests for auth/RBAC, eBay OAuth flow, eBay publish/sync, catalog import pipeline, permission enforcement.

### R9: No JWT Revocation

**Type**: Security Concern  
**Severity**: Medium
**Status**: Confirmed

**Description**: Logout is client-side only — tokens remain valid until expiry. No server-side token blacklist or versioning.

**Suggested Fix**: Implement short expiry + refresh tokens, or token blacklist (Redis), or token versioning.

### R10: eBay OAuth Fragility

**Type**: Risk  
**Severity**: High  
**Status**: Needs monitoring

**Description**: eBay token refresh against live API can fail due to network issues, API downtime, token expiry edge cases. Risk of integration disruption and failed publishes.

**Suggested Fix**: Monitor `EbayApiError` logs, implement exponential backoff retry, add token refresh alerting, test refresh path regularly.

---

## Medium Priority Issues

### R33: Typed Catalog searches scan every listing row

**Type**: Performance
**Found**: 2026-12-19 (Phase 3 slice 3f)
- **What:** the text match in `SearchService` uses `similarity(title, q) > 0.15`, which no index can serve. On prod the filter alone takes ~3 s, and the facets with a query take ~6 s.
- **Tried:** trigram GIN indexes do not help at a 0.15 threshold (~25k candidate rows to recheck).
- **Options:** raise the threshold, or move fuzzy matching to `word_similarity` (`<%`, as PIM does). Both change which listings a search finds, so they need an owner decision.

### R38: Category 33626 used for engine parts (it is eBay's "Vacuum Pumps") — FIXED 2026-12-20 (data 16:29 UTC, code live 16:37 UTC)

**Type**: Data + mapping
**Found**: 2026-12-20 (Southern Cross AU test publish)
- **What:** 503 automotive products / 664 listing rows were stored as "Engines & Components" with id 33626, which eBay Motors and eBay AU call "Vacuum Pumps". Omni swapped them to 9886 at publish, and complete engines would have listed as vacuum pumps.
- **Fixed in data** 16:29 UTC (see CHANGELOG and `docs/decisions.md`, 2026-12-20; backups `cat33626_cp_backup_20261220`, `cat33626_lr_backup_20261220`). The code that produced 33626 (AI category prompt, German mapper, generic-engine rule) is fixed in PR #104, live 16:37 UTC (backend `cat33626-d2c39097-20261220`).
- **Still open:**
  - Live eBay listings already in Vacuum Pumps (e.g. Outback AU 206753803429) keep their categories until revised (eBay writes, need a yes). Southern Cross AU 820505458013 was moved on owner request at 17:46 UTC (ReviseItem: PrimaryCategory 9886 → 179847 plus the same 79 AU fitment rows; read-back category 179847 "Wiring Harnesses, Cables & Connectors", 82 fitment rows, Active, unsold, AUD 464.98).
  - 280 catalogue products carry the name "Engines & Components" with no category id; the name-only generic-engine rule still sends their non-engine parts to 9886 at publish.

### R37: Southern Cross AU publishes rejected for an invalid shipping policy — RESOLVED 2026-12-20

**Type**: Configuration + matching
**Found**: 2026-12-20
- **What:** all 1,844 publish targets to K. Southern Cross Auto Parts - AU (2026-12-12 to 12-14) failed with eBay 21917327.
- **Cause:** its EBAY_AU defaults were VW & RR's US policy ids, copied on 2026-07-20. The parts' own profile names did not match the account's eBay-renamed policies.
- **Fix:** defaults set to the account's own AU policies, and a nearest-weight-band fallback for shipping (see `docs/decisions.md`, 2026-12-20).
  - Code live 07:47 UTC (backend `shipband-39d6929b-20261220`, PR #84). Defaults changed 07:49 UTC: shipping `269767439017` (BLAP 3 KG), payment `262105760017`, return `265123121017`; old values in prod table `sc_au_policy_backup_20261220`.
  - Read-only simulation over the automotive catalogue's shipping profiles against this account's 39 AU policies: 2,714 rows match by name, 42,462 get a nearest band, 4,286 (no profile, or no weight in the name) use the 3 KG default, 1,300 (40, 50 and 60 KG profiles) are blocked.
  - The 1,844 failed targets were not retried; publish them again to use the fix. No real publish to this store has been checked since the fix.
  - The first test attempt (2026-12-20, not sent) showed the Publish dialog pre-selecting "GearBox BLAP 800$" shipping and "Auction Style Listing" payment: the dialog sent arbitrary store policies as an explicit choice. Fixed by the "Automatic" change (see `docs/decisions.md`, 2026-12-20), live 08:43 UTC (PR #89).
  - The second test check (2026-12-20, draft BLAP-20229, not sent) showed return policy "Salvage Auto Parts Return Policy (Free 4 Buyer - Temp- 1/5/26)" instead of the default: the builder picked a return policy over the store default whenever none was requested. Fixed so the store default wins (see `docs/decisions.md`, 2026-12-20), live 13:30 UTC (PR #92, backend `retdef-0bc0a9ca-20261220`); checked on prod policy rows: Southern Cross AU now resolves the default `265123121017`.
  - Third test (2026-12-20 15:28 UTC, BMW-X5-4619-EN-H, the right part) failed with eBay 21917327: Southern Cross deleted 17 shipping policies on eBay after the 00:01 UTC policy sync, including the 15 KG band used and the 3 KG default. Re-synced at 15:38 UTC (22 real shipping policies) and default shipping set to 262105806017 "Salvage Speedpak shipping policy - 2.1 to 4KG" (backups `sc_au_policy_backup2_20261220`, `sc_au_mp_backup2_20261220`). The band picker then had to stop limiting itself to the BLAP family (see `docs/decisions.md`, amended entry); live 15:44 UTC (PR #96, backend `bandall-91b805b8-20261220`). Ties between same-weight bands go by name, so 3 KG parts get "2.1 to 4 KG" (AUD 84) rather than the default "2.1 to 4KG" (AUD 70).
  - **Verified 2026-12-20 16:19 UTC:** BMW-X5-4619-EN-H published to Southern Cross AU (job `b87a1805`), eBay item 820505458013. Browse read-back (EBAY_AU): seller southern_cross_autoparts, AUD 464.98, 20 images, eBay SpeedPAK Express AUD 138 (the 9.5–10.5 KG band), 30-day returns buyer pays, location Dubai AE, in stock.
  - **Seen on that publish:** Omni swapped category 33626 for the generic 9886 (fixed: R38), and eBay rejected the 82-row fitment list because eBay AU needs a Variant per row, so the listing went up without fitment. Fixed by the AU fitment translator (see `docs/decisions.md`, 2026-12-20), live 17:30 UTC (PR #107, backend `aufit-eaf67a23-20261220`). The live listing was revised on owner request at 17:41 UTC: Trading ReviseItem with only `ItemCompatibilityList` (ReplaceAll), 79 AU Make/Model/Year/Variant rows from the translator, Ack Success; GetItem read-back shows 82 compatibility rows (eBay adds Submodel), still Active, unsold, category 9886 unchanged.
  - **Retry of the old failures sized 2026-12-21, not run (owner: publish later, not now):** 1,562 catalogue products last failed on Southern Cross AU (1,405 old invalid shipping policy, 90 missing "0.1 - 2KG" profile, 52 photo upload, 15 other). 158 are already live on the store from another tool (retrying would duplicate them) and 3 lack stock or a category, leaving 1,401 eligible, about AUD 504k at AU prices (median AUD 146). About 127 carry 40–70 KG profiles and would be blocked (heaviest band 30 KG). eBay reported AUD 245k of selling limit left for December on this account, so a full retry would stop part-way on the limit. Eligible SKU list kept in `output/southern-cross-retry-2026-12-21/` (not in git). There is no bulk "retry failed targets" endpoint for auto parts; a retry means a new publish job for those SKUs.
  - **Still a risk:** a store can delete policies on eBay at any time; Omni only learns at the next daily sync, and a publish in between fails with 21917327.
- **Still true:** parts over 30 KG cannot be published to this store until it has a heavier shipping policy on eBay.

### R35: AU / DE listings published from US rows at the US-dollar number — RESOLVED 2026-12-20

**Type**: Pricing (found while building slice 4)
**Found**: 2026-12-20
- **What:** until slice 4 the durable publish job sent the selected row's price to every store unconverted (only GB was converted).
- **Prod, 60 days to 2026-12-20 (successful targets):**
  - 591 US rows to eBay AU, 2026-12-12 to 12-14, at the US-dollar number: ~35% under the ×1.55 AU rule.
  - 1,416 US rows to eBay DE, 2026-12-07 to 12-17: ~9% over the ×0.92 DE rule.
  - 288 AU rows to eBay US, 2026-10-27 to 12-08, with the AU title (channel prices have changed since for most).
- **Fixed going forward** by slice 4 (D6). The listings already live keep their prices until someone reprices them; check them live (Browse / GetItem) before changing anything.
- **Live check 2026-12-20** (Trading GetSellerList by SKU; the weekly mirror and Browse were stale): of the 1,905 distinct eBay items behind those targets (including 3 AU rows sent to eBay DE), 1,083 had already ended on eBay (12-12, 12-15 and 12-18, outside Omni; the mirror still showed them active), 37 were not found or sold out, and 91 were already at the converted price.
- **Repriced (owner's yes, 2026-12-20):** 285 listings revised with `ReviseFixedPriceItem` (price only) and read back from eBay at the target price:
  - A: 199 on outbackprecisionspecialists AUS raised to USD base ×1.55 (AUD 20,244.10 → 31,377.50);
  - B: 83 on K. Salvage Dismantlers - DE lowered to ×0.92 (EUR 24,145.81 → 22,214.08);
  - D: 3 on Parts Bazar 360 (eBay US) lowered from the AU ×1.55 number to the USD base (USD 1,193.44 → 769.97).
  - Backup and per-item result: prod table `r35_price_backup_20261220` (old price, target, live price after). Undo = revise each `item_id` back to `old_price`.
- **US flat 93.99 (owner's yes, 2026-12-20):** 178 older US listings on BLACKLINEAUTOPARTS (134) and Salvage Auto Parts (44) that an AU-row publish had revised sat at a flat 93.99 whatever the SKU's base. All lowered to the USD base (USD 16,730.22 → 11,845.78) and read back at target; same backup table, group `E`.
  - 77 were Trading listings (`ReviseFixedPriceItem`).
  - 101 BLACKLINE listings are Inventory API listings (Trading answers 21919474). `bulk_update_price_quantity` set the offer price but the live listing stayed at 93.99; re-saving each offer unchanged with `PUT /sell/inventory/v1/offer/{offerId}` revised the listing. Each offer was saved before (server `/home/ubuntu/r35-20261220/offers_backup/`), and all 100 re-saved listings kept their title. See R36.
  - They may still carry the AU title (not checked).
- **DE at 87.99 (owner's yes, 2026-12-20):** 231 K. Salvage Dismantlers - DE listings that someone had repriced to 87.99 after publish (USD base 93.99) were lowered to the rule price 86.47 EUR (EUR 20,325.69 → 19,974.57). All are Trading listings, all revised OK and read back live at 86.47; same backup table, group `C`. Nothing from R35 is left unrepriced.

### R36: Inventory API bulk price update did not reach live BLACKLINE listings

**Type**: eBay sync (found during the R35 repricing)
**Found**: 2026-12-20
- **What:** for 101 Inventory API listings on BLACKLINEAUTOPARTS, `POST /sell/inventory/v1/bulk_update_price_quantity` returned 200 per offer and the offer showed the new price, but GetSellerList and Browse still showed the old listing price 5+ minutes later. 4 of those offers already had a different price from their listing before the run. `PUT /offer/{offerId}` with the same offer revised the listing within a minute.
- **Why it matters:** `EbayInventoryApiService.bulkUpdatePriceQuantity` is what the cross-store sale sync (`orders/cross-store-sale-sync.service.ts`), stock sync (`stock/channel-stock-sync.service.ts`), published-listings actions and `ebay-publish.service.ts` use. If quantity updates also stop at the offer, a sold item can stay buyable on other stores.
- **Not yet known (at logging):** whether quantity behaves the same, whether other stores are affected, and why (eBay gives no error). Check one listing's quantity after a bulk update before relying on it.
- **Numbering:** PR #84 also used R36 (Southern Cross AU shipping, above). This entry keeps R36 because CHANGELOG, memory notes and the R35 record point here.

**Investigation 2026-12-20 (read-only; no eBay writes).** Offers and inventory items read with `GET /offer/{id}` and `GET /inventory_item/{sku}`; live listings read with Trading `GetSellerList` (SKUArray) and confirmed with `GetItem`. Scripts and raw output are on the server in `/home/ubuntu/r36-20261220/` (`cmp.cjs`, `cmp.out`, `gi.out`).

- **Quantity through the bulk call does reach live listings, as far as anyone has used it.**
  - The only prod use so far: the 2026-12-12 fashion takedown sent `availableQuantity: 0` for 251 offers on Artistic Haul, Primewardrobeusa and The Fashion Story (EBAY_US). 250 went out of stock, read back with `GetItem` that day.
  - Re-read today: every one still active is at 0 (34 AH, 25 PWUSA, 21 TFS). The rest have ended.
  - `GetSellerList` showed 1 for 5 PWUSA listings that `GetItem` shows at 0: the known lag on GetSellerList, not drift. Confirm quantity with `GetItem`.
  - **Untested:** a bulk quantity change on an eBay Motors offer (`EBAY_MOTORS`). That is the marketplace where the price change failed.
- **Omni's own syncs have never used the bulk call for quantity in production:**
  - Stock sync: flag `stock_channel_push` is off and no store has `store_stock_policies.push_enabled`. Every `channel_stock_sync_state` row is `shadow`, `no_target` or `pending`.
  - Cross-store sale sync (`ebay_cross_store_sale_syncs`, 2026-11-20 to 12-20):
    - All 86 `set_quantity` rows went through Trading `ReviseFixedPriceItem`, with a `GetItem` read-back. Their mirror rows had no `offer_id`.
    - The 17 `end` rows that had an offer used `withdrawOffer`. A sale that leaves 0 always ends the listing; it never sends quantity 0.
  - Exposure: about 11,400 mirror rows on Motors stores now carry an `offer_id` (BLACKLINE, Primemotive, Salvage, GMCadi). A partial sale (quantity above 1) of one of those SKUs would take the unverified bulk path in `CrossStoreSaleSyncService.setQuantity`.
- **Offer price differs from the live price on other stores too.** Random sample of 40 active Inventory listings per store and marketplace; `GetItem` confirmed every mismatch:

  | Store (marketplace) | Active in sample | Offer ≠ live price | Pattern |
  |---|---|---|---|
  | GMCadiFordRover4*4 Parts (Motors) | 38 | 24 | live 93.99, offer 69.99–89.99 (one 134.46 vs 94.99) |
  | Salvage Auto Parts (Motors) | 40 | 20 | live 93.99, offer 79.99–91.99 |
  | Primemotive (Motors) | 40 | 7 | live 93.99, offer 59–89.48 |
  | Primewardrobeusa (US) | 40 (12 with an offer price) | 8 of 12 | live = offer × 0.90 |
  | BLACKLINEAUTOPARTS (Motors and US) | 79 | 0 | the 101 were re-saved by `PUT /offer` today |
  | Artistic Haul, The Fashion Story (US) | 80 | not comparable | published offers return an empty `pricingSummary` |

  - Rough scale, if the sample holds: about 400 of 663 GMCadi, 700 of 1,431 Salvage and 850 of 4,879 Primemotive offer rows. Not counted in full.
  - Business & Industrial eBay store was not read: its eBay authorization has expired (reconnect needed).
  - **The Motors 93.99 listings show the R36 pattern.** The listing went out at 93.99 (mirror price 93.99), and the offer later took a lower price that never reached the listing. Omni has no log of which call changed those offers: `ebay_api_audit_logs` is empty.
  - **A refused bulk call still changes the offer.** PWUSA ran a "10% Winter Markdown" with `blockPriceIncreaseInItemRevision` until 2026-12-19 07:59 UTC. On 2026-12-16 the MergeKart floor raised AVP-MTH-6063-S from 20.99 to 65 by bulk call; eBay refused it with 25019 (`/home/ubuntu/karachi-browse-20261216/floor_locked.jsonl`). Today its offer says 65.00 and the listing is still 20.99.
    - The other 19 PWUSA gaps are not on the Karachi lists. Their live price is exactly 90% of the offer, with no discount on the listing now. Those offers most likely took a raise during the sale that the listing refused. Not proven.
- **Quantity drift seen once, not from Omni's bulk call:** GMCadi `CHEV-CAM-3152-EN-K` (item 287519231977).
  - Inventory item quantity is 0 and the offer reports the listing `OUT_OF_STOCK`.
  - `GetItem` says Active, quantity 1, sold 0, not hidden.
  - That was 1 of about 400 active listings compared for quantity. Who set the item to 0 is unknown.
- **Why it matters beyond syncs:** any later `PUT /offer` re-save puts the offer's stored price live. That includes Studio create-or-update, a description edit through `updateOffer`, and a retry. On the stores above, that would silently:
  - lower many Motors listings from 93.99 to the offer price;
  - raise PWUSA listings by about 11%.
  
  Under the owner's rule, each of those is a price change that needs approval. Nothing was changed.
- **Proposed code change (not made; needs the owner's yes):**
  - In `CrossStoreSaleSyncService.setQuantity` and `ChannelStockSyncService.push`, read the listing back after a bulk call, the way the Trading path already does with `GetItem`.
  - If the live quantity did not change, re-save the offer with `PUT /offer/{offerId}`, sending the new `availableQuantity`. Before sending, set the offer's price to the live price, so the re-save cannot change the price.
  - Treat any per-offer 4xx (e.g. 25019) as "the offer may have changed anyway": re-read the offer, and record the gap.
  - Same for the price paths (`published-listings-action.service.ts`, `EbayPublishService.updatePriceQuantity`).
- **Built 2026-12-20 for the quantity paths (owner: "Build the bulk update read-back fallback"; PR #112 from `fix/r36-bulk-readback`, merged `f94d5c20`, live 2026-12-20 18:58 UTC as backend `qtyrb-f94d5c20-20261220`):**
  - New `setOfferQuantitiesVerified` (`channels/ebay/ebay-offer-quantity.util.ts`), used by `CrossStoreSaleSyncService.setQuantity` and `ChannelStockSyncService.push`.
  - It sends the bulk call (quantity only, 25 offers per call), then reads each listing back with GetItem after 3 s and again after 10 s.
  - A 4xx on an offer is kept but still verified, because eBay may have applied it anyway.
  - If the listing still shows another quantity, the offer is re-read and re-saved with `PUT /offer` (the GET body without `offerId`, `listing` and `status`, plus the new `availableQuantity`), then read back once more.
  - **Changed from the proposal:** the re-save does not rewrite the offer's price to the live price. Under a markdown sale, GetItem's price may already be the discounted one, so copying it could stack the discount. Instead the re-save runs only when the offer's price equals the live price. Otherwise the call fails with "would change the live price …", and the listing is left for a person.
  - Sale sync: when the offer path fails on a listing that has an item number, it still tries the Trading revise, as before. For an Inventory listing that revise fails (21919474), and the recorded error carries both messages.
  - Stock sync: offer targets now carry the item number and marketplace. A failed offer fails the push, so the mirror is not updated and the sweep retries.
  - **Cost:** one or two GetItem calls per offer from the shared Trading pool (three with a re-save). The stock push is still off (`stock_channel_push`), and the sale sync lowers quantity rarely.
  - **Not covered at first:** the price paths (`published-listings-action.service.ts`, `EbayPublishService.updatePriceQuantity`) still used the bulk call without a read-back. PR #115 below covers them.
- **Price paths built 2026-12-21 (owner: "Add read-back to the price update paths"; PR #115 from `fix/r36-price-readback`, merged `48c53406`, live 2026-12-20 19:24 UTC as backend `pricerb-48c53406-20261220`):**
  - The helper becomes `updateOffersVerified`: a price and/or a quantity per offer. `setOfferQuantitiesVerified` stays as the quantity-only wrapper.
  - Now used by `PublishedListingsActionService.revise` (price/quantity edit on a published listing) and `EbayPublishService.updatePriceQuantity` (`PATCH /api/channels/ebay/offers/price-quantity`).
  - **Price is read back as GetItem `StartPrice`.** A markdown sale lowers `CurrentPrice`, so comparing that would look like a missed update.
  - **A price re-save never changes quantity.** It sends the offer's own `availableQuantity`, or the live available quantity when the offer has none (published offers usually omit it), and checks the quantity after.
  - **A refused update is undone on the offer.** When a requested price never shows on the listing (e.g. eBay refuses the re-save with 25019 during a markdown), the offer's price is set back to the live price with a price-only bulk call, so the offer and the listing don't disagree. That bulk call carries the price buyers already see, so it cannot change the listing.
  - **Errors:** both endpoints answer **502** with eBay's reasons instead of reporting success. `PATCH …/offers/price-quantity` now returns `{ results: [...] }`, one verified result per offer, instead of eBay's raw bulk response. No frontend code reads it.
- **Parser bug found and fixed:** `parseTradingGetItemResponse` returned `price` 0 for every fixed-price listing, because eBay sends `<BuyItNowPrice>0.0</BuyItNowPrice>` and the parser read that tag first (seen on live listings 2026-12-21). Two consequences:
  - In the live R36 quantity code (`qtyrb-f94d5c20`), the "offer price equals live price" guard compared against 0, so the `PUT /offer` fallback could never run. It failed safe: the update failed for a person and no price changed.
  - The relist path (`toTradingRelistInput`, `details.price ?? …`) would have relisted at price 0.
  
  A zero `BuyItNowPrice` is now skipped, and the parser returns a new `startPrice`.
- **Partial `PUT /offer` bodies (fixed 2026-12-21, PR #118, live 03:51 UTC as backend `offerbody-65d5f87b-20261221`):** eBay's updateOffer "does a complete replacement of the existing offer object" (Inventory API spec).
  - Two callers sent only their own field: `PublishedListingsActionService.revise` sent `{ listingDescription }` on a description edit, and `AutoRepriceService.repriceProduct` sent `{ pricingSummary }`.
  - On a published offer eBay would most likely reject that (price, quantity, category, location and policies are required to revise), after the inventory-item change had already gone through. Where eBay accepted it, optional fields such as store categories, Best Offer and the per-buyer limit would be cleared.
  - No damage found on prod: no screen sends a description edit or calls `POST /api/pricing/reprice`. The 3 bulk `update_description` jobs (52 listings, 2026-07-16) all failed before the offer step, as did the title-only jobs that day. `ebay_published_listing_revisions` is empty, and `ebay_offers` (what the repricer reads) is empty.
  - Both now read the offer and send it back whole with one field changed (`offerReplaceBody`, `backend/src/channels/ebay/ebay-offer-body.util.ts`). The repricer also skips a non-USD offer, because its suggestion is a USD figure (R35).
- **Still open:**
  - Whether a bulk quantity change reaches a Motors listing. Testing it needs one eBay write on a quantity-above-1 listing, with the owner's yes.
  - Whether to align the drifted offers to the live price (no live change) or the live listings to the offers (a price change). Both need the owner's yes.

**Full enumeration 2026-12-20 (read-only).** The owner chose, in the R35 session: "Set the drifted offers back to the live price". Every Inventory offer on the three Motors stores was compared with its live listing:
- **Method:** list every inventory item, then `GET /offer?sku=`, then GetSellerList by SKU.
- **Trading calls:** 28 (GMCadi), 57 (Salvage), 117 (Primemotive).

| Store | Offers with a listing | Live and equal | Live, offer ≠ live price | Of which live 93.99 | Listing ended or not live |
|---|---|---|---|---|---|
| GMCadiFordRover4*4 Parts | 2,762 | 231 | **416** | 387 | 2,115 |
| Salvage Auto Parts | 4,748 | 953 | **782** | 782 | 3,013 |
| Primemotive | 7,700 | 4,764 | **1,062** | 906 | 1,874 |
| **Total** | 15,210 | 5,948 | **2,260** | 2,075 | 7,002 |

- **Promotions on these accounts:** only order discounts (Primemotive) and paused volume discounts (Salvage). Neither changes the listing price. None of the 2,260 has a markdown on the listing, and on each one the current price equals the start price.
- **Offer says ACTIVE, listing ended:** 1,846 offers still say ACTIVE (GMCadi 1,342, Salvage 21, Primemotive 483), but their listings ended on eBay outside Omni (GetItem: Completed, mid-November). They are not buyable, and the reset leaves them alone.
- **Primewardrobeusa: no reset.** Its "10% Winter Markdown" (all inventory, price increases blocked) is still running and was extended to 2027-01-01. The PWUSA gap (live = offer × 0.90) is that markdown, so the offer holding the full price is correct. Resetting it could take another 10% off. The PWUSA full scan was stopped part-way.
- **Reset done 2026-12-20, 16:04–16:39 UTC (owner's yes, in the R35 session: "Run the 2,260-offer price reset").** All 2,260 offers now equal their live listing price. No live price changed.
  - **Script:** `/home/ubuntu/r36-20261220/reset.cjs`. It uses `bulk_update_price_quantity`, price only, setting each offer to its live start price. Quantity is never sent.
  - **Before the write:** a fresh GetSellerList read of all 2,260 SKUs. All 2,260 were still Active at the target price, with stock and sold counts unchanged.
  - **Pilot:** 3 offers, one per store, with GetItem checks before and after. Each offer reached the live price, and the live price, quantity and status were unchanged.
  - **The other 2,257:** run with `LIVECHECK=none` to spare the shared Trading pool. Each was backed up as full offer JSON (`BACKUP` lines) before any write, and read back with GET offer. All 2,257 came back at the live price (HTTP 200).
  - **Read-back:** a GetSellerList rescan (53 calls). All 2,260 are Active at the same live price as before.
  - **Stock moved on 4 listings, not from this run:** CHEV-CAM-3152-BP2-J, TOY-CAM-9731-DR1-KIGBC, BLA-18564 and BLA-18835 (0→1, 1→0, 0→1, 1→2 available). Every other listing of those SKUs in the same account changed stock and price in the same window, including Trading listings this run never touched. Something else changed those SKUs.
  - **Where things are:** server `/home/ubuntu/r36-20261220/reset_run/`. Local copies are in `outputs/r36-offer-reset-20261220/run/`. Earlier full-offer backup: `backups/offers_before_reset.jsonl`.
  - **Operational lesson:** three backend redeploys by other sessions (15:15, 15:44 and 16:07 UTC) killed runs that used `docker exec` inside `realtrackapp-backend-1`. A one-off `docker run --rm` from the backend image survives a redeploy: use `--network realtrackapp_default`, an env file built from `docker inspect`, and `--entrypoint node`. Delete the env file afterwards.

**Motors quantity test (owner: "Allow one quantity test on a Motors listing", 2026-12-20): not possible as specified.**
- The test needs a Motors Inventory listing with more than 1 in stock and no price drift. There isn't one.
- All 8,206 live Inventory listings on GMCadi, Salvage and Primemotive have 1 available (or 0).
- The mirror shows no active Motors offer listing above 1 on any store, BLACKLINE included.
- **Other ways to test (owner to choose):**
  - **1 → 0 → 1:** the listing is out of stock for a minute or two. If the account's out-of-stock control is off, eBay ends the GTC listing instead, and that cannot be undone. Check the setting first.
  - **1 → 2 → 1:** two show as available for a minute or two. A buyer could order two of a single used part.
  - **Wait** until a Motors listing with stock above 1 exists.
- No eBay write was made.
- **Owner's decision (2026-12-20): "Wait for a Motors listing with stock above 1".** Don't run 1→0→1 or 1→2→1. The test is still open. Run it once a live Motors Inventory listing has more than 1 in stock:
  - one quantity change, owner's yes in the session that runs it;
  - back the offer up first;
  - check with GetItem;
  - put the quantity back and verify.

### R34: Direct single-item publish endpoints have no app caller since slice 4

**Type**: Dead code
**Found**: 2026-12-20
- **Endpoints:** `POST /api/channels/ebay/publish`, `/publish-batch` and `/publish-by-listings`. The app now publishes only through `POST /api/ebay/listings/publish-bulk`.
- **Before removing:** check prod access logs and other callers (MCP tools, PartsBazar360, scripts) the way slice 3f-3 did.

### R31: Product editor publish sends the opened row's id on every marketplace tab — RESOLVED 2026-12-20

**Type**: Data integrity (slice 4)
**Found**: 2026-12-20, building Phase 3 slice 3e
- **What:** `CatalogProductDetail.handlePublish` sends `listingId: id`, the row the page was opened with (usually the US version), while the title, description and price come from the tab shown.
- **Effect:** publishing from the AU tab can stamp the AU item id on the US row. This is how 339 AU rows came to carry US item ids, cleared 2026-12-20 with backup `au_item_clear_backup_20261220`.
- **Fix:** slice 4 (one Publish dialog) should publish the tab's own listing id.
- **Resolved (slice 4):** the editor opens the Publish dialog with the open tab's row, and the job picks each store's own marketplace row (D6), so the item id lands on the row that was published.

### R32: Backend editor endpoints have no UI caller since slice 3e — RESOLVED 2026-12-19

**Type**: Dead code
**Found**: 2026-12-20
- **Endpoints:** `GET/PUT /api/inventory/:id/editor` (`InventoryEditorService`) and `POST /api/inventory/:id/publish` (`InventoryPublishService`).
- **Why unused:** they served the retired `InventoryListingEditor`, and nothing in the frontend calls them now.
- **Next:** remove them with slice 3f, which retires `/api/inventory/listings`. Check prod access logs first: 0 calls in the 14 days before 2026-12-19.
- **Resolved (slice 3f-3):** removed together with the workbench list, facets, filter-value and delete routes. Prod logs showed 0 calls to the editor routes over the 14 days before removal.
- **Left behind:** the `inventory.delete` permission no longer guards any route. It stays in `permission-registry.ts` so roles keep their assignments; Catalog deletes check `listings.delete`.

### R30: Fashion size labels are not checked against eBay before publish

**Type**: Validation gap
**Severity**: Medium
**Status**: Open — found during the Primewardrobeusa Fashion publish, 2026-11-23

**Description**: Fashion sizes are written to eBay as the catalogue has them, and eBay rejects them
only when the Inventory publish runs. On 2026-11-23 (UTC), 34 rows in batch `999ba901` failed on eBay's
size rules. Each carried the message "The product aspects for this category no longer support custom
values for Size", some with a detail such as "Regular is not a valid Size Type for the Size 36". In the
26 rows reviewed so far, the size label was not one that eBay's Taxonomy accepts for the listing's Size
Type in that category, for example a bare `42` where the list has `EU 42` or `IT 42`. Fifteen had the
label changed: 13 then published, `AV21-5538` published after its category also moved to Skirts, and
`AV20-5246` is held for a content review and has not been retried. The other 19 still need a decision:
11 are held for a size or size-type decision and 8 have not been reviewed. A failed row creates no
listing, so no data is lost; it needs a manual size decision and a new attempt.

**Affected Areas**: the Fashion publish projection in `backend/src/verticals/verticals.service.ts`,
which checks required aspects but not allowed values; `backend/src/fashion-batch-publish/`.
**Suggested Fix**: validate the size against the category's Taxonomy values (the Size values allowed for
each Size Type) before publish, and show the reason in the batch review. Record: the 2026-11-24
"Fashion retry" and "Fashion publish: WebP photo fix, size labels" entries in `CHANGELOG.md`.

### R29: Some already-validated fitment may be wrong

**Type**: Data quality
**Severity**: Medium-High
**Status**: Open — found by the fitment accuracy test, 2026-09-21

**Description**: Re-deriving fitment for 24 rows that already had validated fitment gave conflicts on a
few of them. SKF-BR930263K is recorded as Ford F-150 2000-2011, but 18 comparable listings name Ford Focus
and eBay's compatibility check confirms Focus 2000-2011 on two independent sellers' listings (that part
number is very likely a Focus hub). The earlier stage (exact-eBay-listing evidence + an LLM + the vehicle
list) only checked that the vehicle *exists*, not that the part fits it. Those vehicles are now in the
DB and in the SEO titles/descriptions of the 147 rows written on 2026-09-21.

**Affected Areas**: `catalog_products.fitment_data`, titles/descriptions built from it.
**Suggested Fix**: run `fitment-from-ebay-compat.mjs --include-verified --state audit.json` (about 1,300
calls) over all validated rows, list rows whose confirmed vehicles do not overlap the recorded ones, and
review those by hand before posting them. Do not auto-change fitment.

### R28: Napa "comparables" are mostly other brands' products

**Type**: Data limitation
**Severity**: High
**Status**: Mitigated 2026-09-21 (brand required in comparables); root cause remains

**Description**: For Napa house-brand part numbers, the eBay listings that share the number are
overwhelmingly other manufacturers' parts (457 of 490 listing rejections were `brand_mismatch`). Prices
and fitment derived from them describe a different product. Rows with no comparable naming the brand are
now left unpriced instead.

**Affected Areas**: ~85 Napa rows that were priced before the brand rule; all Napa pricing going forward.
**Suggested Fix**: NAPA's own price list / catalog export, or a licensed parts-pricing feed.

### R27: Production host is memory-starved and OOM-kills the backend

**Type**: Operational risk
**Severity**: High
**Status**: Open — observed 2026-09-21

**Description**: The EC2 host has 3.8 GB RAM and **no swap**; about 3.4 GB is in use and ~110 MB
is free at rest. The kernel OOM-killer has fired repeatedly: 2026-09-20 08:03 (x2), 09:02,
10:03 (x2), 10:27, 10:54 and 2026-09-21 07:07, 07:14. The two on 09-21 killed the Nest backend
(container `realtrackapp-backend-1`, restart count 61); Docker restarts it and it recovers on its
own, but in-flight requests and BullMQ jobs are interrupted. Pipeline scripts run with
`docker exec` inside that container add roughly 100-250 MB each and coincided with both 09-21
kills, so they very likely tipped a host that was already at the edge (the 09-20 kills predate
any of that work).

**Affected Areas**: production availability; every ad-hoc `docker exec node ...` job.
**Update 2026-09-21 08:2x UTC**: the backend restarted twice more (restart count 61 -> 63, latest OOM
kill 08:22:46) while nothing heavy of ours was running on the host, only `ssh`/`psql` one-liners. The host
therefore crashes the backend every 30-60 minutes on its own; the earlier ad-hoc jobs were a contributing
factor on one occasion, not the root cause. Available memory at rest was about 250 MB.

**Mitigation applied 2026-09-21 12:04 UTC (partial)**: activated a 4 GB swap on the host. `/swapfile` (4 GiB,
root:root 0600, a valid swap signature created 2026-07-06 22:17 but never activated or listed in fstab) was
enabled with `swapon`, `/swapfile none swap sw 0 0` was appended to `/etc/fstab` (backup
`/etc/fstab.bak-before-swap-20260921-120434`) and `vm.swappiness=10` was set in `/etc/sysctl.d/99-swap.conf`.
Undo: `sudo swapoff /swapfile`, remove that fstab line, delete `/etc/sysctl.d/99-swap.conf`. Swap is a safety net,
not a fix: RAM is still fully used, so the container memory limits and instance size below remain open. Check
whether the OOM kills and backend restarts stop before closing this item.

**Update 2026-09-21 ~16:00 UTC (diagnosis; code-side fix deployed 16:17 UTC)**: Since the swap went live the
last kernel OOM kill was 12:04:04 and nginx has logged no 502s after 12:10 (before that: 533 of 6,435 requests
502'd on 09-21, mostly 08:00-11:00). Backend restart count is 107 in total, and the journal shows about 450 kills in 10
days (221 the backend `node`, 84 `mariadbd` from the `compose-*` ERP stack, 11 `postgres`, 11 renovessa `next-server`). So swap
appears to have stopped the kills, but the host is still at ~1 GB available with ~1.6 GB of swap in use (slow, not
crashing). Every 502 burst in `/var/log/nginx/error.log` ("upstream prematurely closed" / "connection reset") lines up
with an OOM-kill timestamp: the backend is down while Docker restarts it.
Likely in-app memory drivers (from code, not yet profiled under load): `thumbnail.processor.ts` ran 15 parallel
sharp jobs inside the API process (now `STORAGE_THUMBNAIL_CONCURRENCY`, default 3); sharp had no
concurrency/cache cap (now `SHARP_CONCURRENCY=1`, `SHARP_CACHE_MB=32` in `image-processor.service.ts`); image upload
endpoints buffered up to 50 files in RAM with no size limit (now `IMAGE_UPLOAD_MAX_FILE_MB`, default 20, via
`storage/upload-limits.ts`); and the backend had no container memory limit with a 1536 MB heap (compose now
`mem_limit: ${BACKEND_MEM_LIMIT:-1800m}`, heap 1280). Heap trade-off: the 1536 MB heap was chosen for large catalog
CSV imports (the file is loaded into the JS heap); 1280 MB leaves less headroom for those.
**Done 2026-09-21 16:2x UTC**: Docker build cache pruned (disk 81% -> 37%), and the renovessa stack (which also leaked
~128 zombie `next-server` processes) was stopped and removed, so the host now runs two stacks (realtrack and the
`compose-*` ERP). **The ERP stack (`/opt/traders/compose`, nginx `enxi.realtrackapp.com` -> `127.0.0.1:8080`) was then
also stopped** (`docker compose -p compose stop`; containers and 5 volumes kept; restart policy `unless-stopped`, so it
stays down across reboots). Restart: `cd /opt/traders/compose && sudo docker compose -p compose up -d`. That host name's
DNS points at 208.91.197.132, not this server, and this server saw only 4 bot requests for it (2026-09-07). The host now
runs only the realtrack stack. Still open: the box is a `t3.medium` (2 vCPU/4 GB); with one stack left, a resize is optional.
**Renovessa removal details**: `docker compose down` (no `-v`), image removed, nginx `sites-enabled/renovessa.com`
symlink deleted (`sites-available/renovessa.com` and the S3 CORS origins kept). Kept for restore/deletion later: volumes
`renovessa_postgres_data` (69 MB) and `renovessa_bathroom_uploads` (1 MB), `/opt/renovessa`, and the archive
`~/renovessa-archive-20260921/` (`renovessa-db.sql.gz`, `uploads.tgz`, `opt-renovessa-src.tgz`). Restore: relink the
nginx site, `cd /opt/renovessa && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`.

**Suggested Fix**: add swap (done, see above) or move to a larger instance; set container memory limits/reservations
so one container cannot take the host down; stop running batch jobs inside the production
container. Interim rule: run pipeline stages on another machine and only copy results to the
host (`scripts/pricing-retry-local.sh`). `scripts/pricing-retry-watcher.sh` is deprecated for this
reason.

### R26: Napa house-brand fitment has no automated source (updated 2026-09-21)

**Update**: the eBay compatibility route (CATALOG_PIPELINE, "Fitment from eBay's own compatibility check")
found fitment for only 3 of 114 target rows once cross-brand collisions were excluded, and for 0 of 107
Napa rows. It works for Mevotech and SKF, not for Napa.

### R26 (original entry): Napa house-brand fitment has no automated source

**Type**: Data gap
**Severity**: High
**Status**: Open — measured 2026-09-21

**Description**: Only 147 of 866 rows have validated fitment (Napa 53/765). Web search plus page
verification found none for 6/6 Napa pilot rows; captured eBay listing text produced candidates
for 2/41 rows. Without fitment a row cannot be posted, so this — not price — caps the number of
postable listings (44 today).

**Affected Areas**: ~700 Napa rows; `Fitment Status = fitment_pending`.
**Suggested Fix**: Obtain supplier ACES/PIES fitment data or a NAPA catalog export, or build the
Trading-API item-compatibility route (`GetItem` + `IncludeItemCompatibilityList` on the ~16
exact-MPN comparable listings each priced row already carries, requiring agreement across
sellers, then eBay vehicle-list validation).

### R25: OpenRouter credit balance is nearly exhausted and shared with production

**Type**: Operational risk
**Severity**: High
**Status**: Open — observed 2026-09-21

**Description**: The account behind `OPENAI_API_KEY` had about $1.19 of credit left
($537 purchased, $535.81 used); after a $10 top-up it stood at about $7.89 on 2026-09-21. The same key drives the application's AI pipelines (listing
generation, fitment, enrichment), so exhausting it stops those too, not just the pricing
research (which already halted on HTTP 402). Cost data is on the OpenRouter account
(`GET /api/v1/credits`); this repo cannot top it up.

**Affected Areas**: all OpenRouter-backed AI calls; `scripts/price-web-research.mjs`.
**Suggested Fix**: Add credit before the next AI run, and consider a separate, capped key
for batch/pricing scripts so they cannot starve production (`--max-cost` only bounds one
run, not the balance).

### R24: Catalog lists reman-prone parts as New

**Type**: Data quality / listing-policy risk
**Severity**: High
**Status**: Open — surfaced by the 2026-09-21 web-pricing pass, not yet resolved

**Description**: The source catalog sets `Condition = New` (eBay condition 1000) for every
row, including brake calipers, starters and alternators. Web research found the exact
NAPA official page describing at least one caliper (NAPA 1425XB) as remanufactured.
Publishing a remanufactured part as New is an eBay item-condition violation.

**Affected Areas**: `catalog_products.condition_id`, all reman-prone rows in the
PartsBazar360 exports. Rows are flagged `conditionConflict` in the pricing evidence and
listed in `partsbazar360-pricing-review-queue.csv`.
**Suggested Fix**: Confirm the true condition per part type with the supplier before
publishing any caliper/starter/alternator/axle row; correct `Condition` in the source
sheet; never price these as New until confirmed.

### R23: Pipeline pricing has no sold-listing comparables

**Type**: External constraint
**Severity**: Medium
**Status**: Open — mitigated and disclosed

**Description**: `scripts/price-enrich-catalog.mjs` must prefer completed/sold
comparables, but the eBay OAuth grant is `buy.browse` only
(`backend/src/channels/ebay/ebay-auth.service.ts`), which returns ACTIVE listings.
Sold comparables need the Marketplace Insights API, granted by application only.
Active-listing medians run above realised sale prices, so recommended prices skew
high.

**Mitigation in place**: the stage never emits `pricing_verified_exact_match`,
records the method on every row, and notes on each priced row that the
comparables were active listings. See
[decisions.md](../decisions.md) (2026-09-20) and
[operations/CATALOG_PIPELINE.md](../operations/CATALOG_PIPELINE.md#pricing-enrichment).

**Affected Areas**: catalog pricing, PartsBazar360 exports
**Suggested Fix**: Apply for eBay Marketplace Insights access, then swap the
comparable source in `buildAttempts`/`browseSearch`.


### R6: TEXT-Typed Price Columns

**Type**: Technical Debt  
**Severity**: Medium
**Status**: Partially fixed

**Description**: `listing_records` has TEXT columns for prices/quantities (`startPrice`, `quantity`). `Phase3PriceTypesMigration` added numeric columns (`startPriceNum`, `quantityNum`). Application should prefer `*Num` columns.

**Suggested Fix**: Confirm all code uses `*Num` columns, plan migration to drop TEXT columns.

### R7: Missing Foreign Keys

**Type**: Technical Debt  
**Severity**: Medium
**Status**: Historical issue

**Description**: Some tables lack FK constraints: `listing_revisions` → `listing_records`, `order_items` → `orders`, `sales_records`, `inventory_events` → `inventory_ledger`. Risk of orphaned rows and data integrity issues.

**Suggested Fix**: Audit all entity relationships, add missing FK constraints via migration, clean up orphaned data.

### R8: Weak Tenant Isolation

**Type**: Security Concern  
**Severity**: High  
**Status**: Confirmed

**Description**: `organizationId` columns added but row-level enforcement is inconsistent. Risk of data leakage between organizations.

**Suggested Fix**: Check all service methods filter by `organizationId`, verify repository queries include org filter, test cross-org data access.

### R11: Dual Channel Tables

**Type**: Technical Debt  
**Severity**: Medium
**Status**: In progress

**Description**: Two channel mapping tables: `channel_listings` (deprecated) and `listing_channel_instances` (new). `Phase3DeprecateChannelListings` started consolidation.

**Suggested Fix**: Verify code uses new table, complete data migration, drop old table.

### R12: Non-eBay Channels are Scaffolding

**Type**: Risk  
**Severity**: Medium
**Status**: Confirmed

**Description**: Shopify/Amazon/Walmart integrations are scaffolding only. eBay is the only fully-developed channel. Risk of user confusion and incomplete features.

**Suggested Fix**: Complete implementations or hide/disable UI.

---

## Low Priority Issues

### R4: Catalog CSV Import OOM

**Type**: Risk  
**Severity**: Medium
**Status**: Mitigated

**Description**: Large CSV imports can cause out-of-memory errors. Mitigated with `NODE_OPTIONS=--max-old-space-size=8192` in Docker and concurrency caps.

### R5: Migration Failure on Boot

**Type**: Risk  
**Severity**: High  
**Status**: Mitigated

**Description**: Auto-run migrations on boot can fail and block startup. Mitigated with `migrationsTransactionMode: 'each'` and health checks.

### R13: Uncommitted Working Tree

**Type**: Risk  
**Severity**: Medium
**Status**: Needs triage

**Description**: Large number of modified files in working tree (per `git status` snapshot 2026-05-29). Risk of lost work and merge conflicts.

**Suggested Fix**: Review, commit in coherent chunks, document what each commit contains.

### R14: Legacy Branding Inconsistency (Resolved)

**Type**: Bug  
**Severity**: Low  
**Status**: Confirmed

**Description**: The application previously showed inconsistent RealTrackApp/ListingPro names across the shell, login, and client settings.

**Resolution**: Standardized all user-facing branding on "Omni Core". The internal database identifier remains `listingpro` for compatibility.

### R15: Documentation Drift

**Type**: Risk  
**Severity**: Medium
**Status**: Ongoing

**Description**: Documentation can drift from code over time. Mitigated by Continuous Documentation Protocol in CLAUDE.md/AGENTS.md.

---

## Local environment issues found 2026-09-28

- **Local S3 key invalid.** The `AWS_ACCESS_KEY_ID` in `backend/.env` (same value in the local `realtrackapp-backend-1` container) is rejected by AWS: "The AWS Access Key Id you provided does not exist in our records"; `HeadBucket` returns 403. Local photo uploads, Fashion size-chart and banner images cannot be stored until a valid key is configured.
- **Local database missing `stores.vertical_config`.** The local Docker backend's `published-listings-sync` jobs fail with "column Store.vertical_config does not exist" — the local `listingpro` database's last applied migration is `1789200000000`, so every later migration (including `1790300000000-AddProductVerticals`) is missing.

## Risk Matrix Summary

| Risk | Likelihood | Impact | Priority |
|------|-----------|--------|----------|
| R1: Double /api prefix | Medium | Medium | Critical |
| R2: Low test coverage | High | High | Critical |
| R3: Default secrets | Medium | High | Critical |
| R3b: DEBUG JWT logging | High | High | Critical |
| R8: Weak tenant isolation | Medium | High | High |
| R9: No JWT revocation | Medium | Medium | High |
| R10: eBay OAuth fragility | Medium | High | High |
| R6: TEXT price columns | Medium | Medium | Medium |
| R7: Missing FKs | Medium | Medium | Medium |
| R13: Uncommitted work | Medium | Medium | Medium |
| R4: CSV OOM | Medium | Medium | Low (mitigated) |
| R5: Migration failure | Low | High | Low (mitigated) |
| R11: Dual channel tables | Low | Medium | Low |
| R12: Non-eBay scaffolding | Medium | Medium | Low |
| R14: Legacy branding inconsistency | High | Low | Resolved |
| R15: Doc drift | High | Medium | Ongoing |

---

*Last updated: 2026-06-11. Reorganized: 2026-06-06.*
**Production verification**: The exact failed target for SKU `FEBI-103451` was
repaired from category `177983` (Motorcycle & Scooter Parts → Radiators) to
live Car & Truck Motors category `33601` (`Coolant Hoses`) in both source
tables. The rebuilt backend corrected the existing offer and the targeted retry
succeeded with listing `206532194968`; eBay read back category `33601` and all
9 compatibility rows. The offer used the account’s enabled UAE location
(AE_Sharjah, UAE), which the account has confirmed is acceptable.

## R29: eBay vertical pilot requires migration and sandbox validation

**Type**: Operational / rollout risk
**Severity**: Medium
**Status**: Open — pilot scaffolding only

The additive vertical schema migration `1790300000000-AddProductVerticals` has
not been run by this change, and no live eBay publish was attempted. Before a
production pilot, review/apply the migration through change control, enable the
`multi_vertical_catalog` flag only for a sandbox or approved pilot store, and
read back category metadata, Inventory API offers, and item groups. Legacy
cross-vertical global SKU/UPC uniqueness can still reject a database insert;
duplicate detection is scoped by organization and vertical but does not remove
that historical constraint.

**Files**: `docs/architecture/EBAY_VERTICALS.md`, `backend/src/migrations/1790300000000-AddProductVerticals.ts`
