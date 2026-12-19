> ⚠️ MOVED → [/docs/context/KNOWN_ISSUES.md](context/KNOWN_ISSUES.md) (2026-06-06)

# Known Gaps and Risks

> Comprehensive inventory of known issues, risks, and technical debt.
> For prioritized next steps, see `/docs/handover/next-steps.md`.
> For risk register, see `/docs/handover/risk-register.md`.

---

## Critical Issues (Fix Immediately)

### R1: Double `/api` Prefix Routing

**Status**: Needs verification  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: Two controllers declare paths with `api/` prefix that combines with global prefix:
- `feature-flag.controller.ts`: `@Controller('api/feature-flags')` → `/api/api/feature-flags`
- `export-rule.controller.ts`: `@Controller('api/export-rules')` → `/api/api/export-rules`

**Verification Needed**:
- Check if frontend clients call `/api/api/...` or `/api/...`
- Verify Swagger docs show correct paths

**Fix Strategy**:
1. Check frontend API clients in `src/lib/*Api.ts`
2. If clients use `/api/api/...`, fix controllers to remove `api/` prefix
3. Update clients to use correct paths
4. Update `/docs/architecture/api-map.md`

**Files to Check**:
- `backend/src/common/feature-flags/feature-flag.controller.ts`
- `backend/src/listings/export-rule.controller.ts`
- `src/lib/featureFlagsApi.ts` (if exists)
- `src/lib/exportRulesApi.ts` (if exists)

---

### R3: Production Secrets as Defaults

**Status**: Ongoing risk  
**Likelihood**: Medium  
**Impact**: High

**Issue**: `.env.example` contains default credentials:
- `DB_PASSWORD=postgres`
- `JWT_SECRET=CHANGE_ME_to_a_random_secret`

**Risk**: Production deployments may use weak credentials.

**Mitigation**:
- [ ] Add validation script to check for defaults
- [ ] Add pre-deploy checklist enforcement
- [ ] Document strong secret generation

**See**: `/docs/operations/security-checklist.md`

---

## High Priority Issues

### R2: Low Test Coverage

**Status**: Confirmed  
**Likelihood**: High  
**Impact**: High

**Issue**: 
- 9 backend `.spec.ts` files
- 1 e2e test
- No meaningful frontend tests

**Risk**: Regressions go undetected, especially in auth/RBAC and eBay paths.

**Priority Test Coverage**:
1. Auth/RBAC (login, permissions, guards)
2. eBay OAuth flow
3. eBay publish/sync
4. Catalog import pipeline
5. Permission enforcement

**Files to Create**:
- `backend/src/auth/auth.service.spec.ts` (expand)
- `backend/src/rbac/rbac.service.spec.ts` (expand)
- `backend/src/integrations/ebay/*.spec.ts` (new)
- `src/components/auth/*.test.tsx` (new)

---

### R9: No JWT Revocation

**Status**: Confirmed  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: Logout is client-side only. Tokens remain valid until expiry.

**Current Flow**:
1. Client calls `POST /api/auth/logout` (audit only)
2. Client clears `localStorage`
3. Token still valid server-side

**Solutions**:
1. **Short expiry + refresh tokens** (recommended)
2. **Token blacklist** (Redis-based)
3. **Token versioning** (increment version on logout)

**Implementation**:
- Add `tokenVersion` to User entity
- Include version in JWT payload
- Validate version on each request
- Increment version on logout

---

### R10: eBay OAuth Fragility

**Status**: Needs monitoring  
**Likelihood**: Medium  
**Impact**: High

**Issue**: eBay token refresh against live API can fail due to:
- Network issues
- eBay API downtime
- Token expiry edge cases

**Risk**: Integration disruption, failed publishes.

**Update 2026-11-12**: Reconnecting used to create a second connection, store and
account for the same seller (the old one stayed `reconnect_required` with its
listing mirrors). The callback now refreshes the existing account in place when
started from a Reconnect action. It also called eBay's Identity API on
`api.ebay.com` instead of `apiz.ebay.com`, so every native connection stored an
`unknown_<ms>` seller ID and the duplicate-seller guard never fired. Connections
made before the fix keep their placeholder IDs until they are reconnected.
**Still open:** the Business & Industrial stores page has no Reconnect button,
and nothing alerts when a token refresh fails.

**Update 2026-11-18**: Sign in with eBay (every vertical) now re-authorizes a
seller the workspace already has instead of creating a store, matching by eBay
user ID/username or, for placeholder-ID accounts, by cached business-policy IDs;
it no longer saves a store under an `unknown_<ms>` ID. The Auto Parts stores and
store detail pages have a Reconnect button. The Business & Industrial page still
has none, but its Connect button now reuses the existing store.
**Still open:** production already holds duplicate stores for the same seller
(Superior Auto Parts ×2, K. Salvage Auto Parts ×2 plus "Salvage Auto Parts",
Business & Industrial eBay store ×3, Primemotive/"prime motive", "eBay store" ×2,
plus an orphan "eBay store" row with no account). They are not merged; a
placeholder-ID seller with no cached policies still cannot be matched.

**Mitigation**:
- [ ] Monitor `EbayApiError` logs
- [ ] Implement exponential backoff retry
- [ ] Add token refresh alerting
- [ ] Test refresh path regularly

**Files**:
- `backend/src/integrations/ebay/services/ebay-integrations-oauth.service.ts`
- `backend/src/integrations/ebay/entities/ebay-api-error.entity.ts`

---

## Medium Priority Issues

### R17: `POST /api/channels/webhooks/ebay` does not verify signatures (found 2026-12-06)

The controller takes the `x-ebay-signature` header but never checks it: any unsigned POST is logged to `channel_webhook_logs` and passed to `InventorySyncService.processEbayInventoryWebhook`. Confirmed on prod 2026-12-06 (an unsigned `{}` returned 200 and wrote one log row, id `3ecff398-…`). Nothing legitimate appears to call it (that was the only eBay row ever logged). Fix: verify like `/api/ebay/account-deletion` does, or remove the route.

### R19: Login lockout and client-IP limits (2026-12-19, not yet deployed)

Since 2026-12-19 `POST /api/auth/login` locks an IP + email pair for 15 minutes after 5 failures, and every
rate limit / audit IP comes from Express `trust proxy` instead of the client-controlled first
`X-Forwarded-For` value. Remaining gaps: (1) one email attacked from many IPs gets 5 tries per IP (no
per-account lock, on purpose, so an attacker cannot lock a real user out from anywhere); (2) the backend
port 4191 is published on `0.0.0.0` on the prod host, and Docker's port proxy hides the source, so a
caller that could reach it directly could still set `X-Forwarded-For` (today the AWS security group
blocks it; binding `127.0.0.1:4191` would close it); (3) the global throttler runs before `JwtAuthGuard`,
so it is per IP, not per user; (4) `integrations-ebay.controller.ts` still records the raw
`X-Forwarded-For` header as the audit IP for policy changes and disconnects.

### R18: eBay account deletion erasure not implemented (2026-12-06)

`/api/ebay/account-deletion` queues notifications but nothing erases data yet; the plan in `docs/operations/EBAY_ACCOUNT_DELETION.md` awaits approval. Until it runs, buyer usernames and addresses for deleted eBay users stay in `orders` and `merge_backup_20261118_orders`.

### R6: TEXT-Typed Price Columns

**Status**: Partially fixed  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: `listing_records` table has TEXT columns for prices/quantities:
- `startPrice` (TEXT)
- `quantity` (TEXT)
- `buyItNowPrice` (TEXT)

**Fix**: `Phase3PriceTypesMigration` added numeric columns:
- `startPriceNum` (numeric)
- `quantityNum` (int)
- `buyItNowPriceNum` (numeric)

**Verification Needed**:
- [ ] Confirm all application code uses `*Num` columns
- [ ] Verify DB trigger syncs TEXT → numeric
- [ ] Plan migration to drop TEXT columns

**Files**:
- `backend/src/listings/entities/listing-record.entity.ts`
- `backend/src/migrations/1709251200000-Phase3PriceTypesMigration.ts`

---

### R7: Missing Foreign Keys

**Status**: Historical issue  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: Some tables lack FK constraints:
- `listing_revisions` → `listing_records`
- `order_items` → `orders`
- `sales_records` (verify)
- `inventory_events` → `inventory_ledger`

**Risk**: Orphaned rows, data integrity issues.

**Action**:
- [ ] Audit all entity relationships
- [ ] Add missing FK constraints via migration
- [ ] Clean up orphaned data

---

### R8: Weak Tenant Isolation

**Status**: Confirmed  
**Likelihood**: Medium  
**Impact**: High

**Issue**: `organizationId` columns added but row-level enforcement inconsistent.

**Risk**: Data leakage between organizations.

**Verification Needed**:
- [ ] Check all service methods filter by `organizationId`
- [ ] Verify repository queries include org filter
- [ ] Test cross-org data access

**Pattern to Follow**:
```typescript
// In every service method
const listings = await this.listingRepo.find({
  where: { organizationId: user.organizationId }
});
```

---

### R11: Dual Channel Tables

**Status**: In progress  
**Likelihood**: Low  
**Impact**: Medium

**Issue**: Two channel mapping tables exist:
- `channel_listings` (deprecated)
- `listing_channel_instances` (new)

**Migration**: `Phase3DeprecateChannelListings` started consolidation.

**Action**:
- [ ] Verify all code uses new table
- [ ] Complete data migration
- [ ] Drop old table

---

### R12: Non-eBay Channels are Scaffolding

**Status**: Confirmed  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: Shopify/Amazon/Walmart integrations are scaffolding only. eBay is the only fully-developed channel.

**Risk**: User confusion, incomplete features.

**Options**:
1. **Complete implementations** (high effort)
2. **Hide/disable UI** (quick fix)
3. **Document as "Coming Soon"** (intermediate)

**Files**:
- `src/components/settings/EbayStoresSettingsPage.tsx` (only eBay visible)
- `backend/src/channels/` (has generic channel abstraction)

---

## Low Priority Issues

### R4: Catalog CSV Import OOM

**Status**: Mitigated  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: Large CSV imports can cause out-of-memory errors.

**Mitigation Applied**:
- `NODE_OPTIONS=--max-old-space-size=8192` in Docker
- Concurrency caps in processor

**Monitoring**:
- Watch memory usage during imports
- Consider streaming processing for very large files

---

### R5: Migration Failure on Boot

**Status**: Mitigated  
**Likelihood**: Low  
**Impact**: High

**Issue**: Auto-run migrations on boot can fail and block startup.

**Mitigation**:
- `migrationsTransactionMode: 'each'` (each migration commits independently)
- Health checks verify DB connectivity before starting backend

**Best Practice**:
- Run migrations manually before deploy
- Have rollback plan

---

### R16: Typed search depends on `catalog_products` triggers (2026-11-22)

**Status**: Accepted
**Likelihood**: Low
**Impact**: Medium

**Issue**: The typed catalog search reads `search_text` and `search_trgm_count`. The trigger `trg_catalog_products_search_text` fills those columns. Rows written with triggers disabled have no search document and are missing from typed search:
- `ALTER TABLE ... DISABLE TRIGGER`
- `session_replication_role = replica`, used by some bulk loads and restores

Separately, a Postgres, Alpine/musl or locale upgrade can change how pg_trgm splits words, which leaves the stored trigram counts stale.

**Mitigation**:
- Never disable triggers on `catalog_products`. After a raw restore, run the backfill step of migration `1792000000002`.
- After an image or locale upgrade, set `search_trgm_count = NULL` in batches (the trigger recomputes it) and `REINDEX CONCURRENTLY idx_catalog_products_search_text_trgm`.
- Drift check, which must return 0: `SELECT count(*) FROM catalog_products WHERE search_text IS DISTINCT FROM concat_ws(' ', sku, title, brand, mpn, category_id, category_name, description, part_type, source_file, location, vertical_attributes::text)`.

**Remaining cost**: one- and two-character queries have no indexable trigram and scan the organisation's rows (about 1.5 s on Fashion).

---

### R13: Uncommitted Working Tree

**Status**: Needs triage  
**Likelihood**: Medium  
**Impact**: Medium

**Issue**: Large number of modified files in working tree (per `git status`).

**Risk**: Lost work, merge conflicts.

**Action**:
- [ ] Review all modified files
- [ ] Commit in coherent chunks
- [ ] Document what each commit contains

---

### R14: Branding Inconsistency

**Status**: Confirmed  
**Likelihood**: High  
**Impact**: Low

**Issue**: The application previously showed inconsistent legacy names across the shell, login, and client settings.

**Impact**: Minor user confusion.

**Fix**:
- Resolved by standardizing user-facing branding on "Omni Core"; `listingpro` remains an internal identifier.
- Update login screen
- Consider DB rename (careful!)

---

### R15: Documentation Drift

**Status**: Ongoing  
**Likelihood**: High  
**Impact**: Medium

**Issue**: Documentation can drift from code over time.

**Mitigation**:
- Continuous Documentation Protocol in `CLAUDE.md`/`AGENTS.md`
- Update docs with every meaningful change
- Periodic documentation audits

---

## Feature Gaps

### eBay Sales Arrive by Polling Only

**Status**: Deployed 2026-11-18 (backend `ebay-sale-push-20261118-f99d6dd0`); all 12 active native accounts subscribed 2026-11-21 (backend `sale-push-subscribe-20261121-0befd9ad`)
**Priority**: Medium

**Current State**:
- Until an account is subscribed, a sale reaches Omni only through the scheduled order import (`EbayOrderImportService`, Fulfillment API `getOrders`, `ORDER_IMPORT_CRON`, default every 5 minutes, was 15) and the published-listings sync (`quantity_sold`, status).
- *Status 2026-11-24: subscribed but never delivered. eBay only notifies the app that created/revised a listing; see "Cross-store sale sync limits".* Added 2026-11-18: eBay Platform Notifications for sales. An admin subscribes a connected account with `POST /api/integrations/ebay/accounts/:id/order-notifications` (Trading `SetNotificationPreferences`: `FixedPriceTransaction`, `AuctionCheckoutComplete`, `ItemSold`). eBay then posts signed SOAP to the public `POST /api/integrations/ebay/platform-notifications`, which checks `NotificationSignature` (10-minute freshness), finds the account by the seller's eBay username and queues the same order import on the `ebay-order-sync` queue. Notifications for one account inside a 10-second window share one import job, so a sale shows up about 15 seconds later. The poll stays as the safety net.
- Production check (2026-11-18, read-only): `EBAY_DEV_ID`, `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` are set and eBay runs in PRODUCTION; `EBAY_PLATFORM_NOTIFICATION_URL` is not set. 14 native-OAuth accounts are active; 12 of them store no eBay username (only `unknown_<timestamp>`), which subscribing now fills in from `GetUser`. The live backend still polls every 15 minutes (`*/15`, compiled in): the 5-minute poll and the import hardening above are not deployed either.
- Subscribed 2026-11-21 at the user's request (so the cross-store sale sync runs seconds after a sale): all 12 active native-OAuth accounts — Artistic Haul, BLACKLINEAUTOPARTS, GMCadiFordRover4*4 Parts (`jlrworld`), Heritage uk (`heritagepartscompany`), K. Southern Cross AU (`southern_cross_autoparts`), Primemotive and prime motive (both `primemotive`), Primewardrobeusa, Salvage Auto Parts, Superior Auto Parts (`superiorcarautoparts`), The Fashion Story, outbackprecisionspecialists AUS. Subscribing first failed on every account: eBay answers `GetNotificationPreferences` with error 12209 until something was set, which the pre-check treated as a failure (fixed in `0befd9ad`). No eBay app URL was set before, so no other system lost its notifications. Accounts that are `reconnect_required` or `disabled` are not subscribed and stay on the poll until reconnected (then subscribe them). Each notification now also queues a second import pass 30 s later. Deployed 2026-11-18 with `EBAY_PLATFORM_NOTIFICATION_URL` set. The production `super_admin` and `admin` roles are customized, so `ebay.notifications.manage` was not auto-granted; it was granted to both by hand on 2026-11-18.
- Limit: eBay keeps one notification `ApplicationURL` per eBay app, shared by every seller on it. Subscribing refuses to move a URL that already points elsewhere unless `replaceApplicationUrl: true` is sent. Unsubscribing only turns the seller's events off and leaves the URL.
- Limit: accounts connected through SellerPundit cannot be subscribed (their token belongs to SellerPundit's eBay app); they stay on the poll.
- `POST /api/channels/webhooks/ebay` is unchanged and still handles only inventory/item topics.
- Fixed 2026-11-18: an order that failed to import was skipped for good (the store watermark moved past it). The watermark now holds at the earliest failed order for up to 7 days, and the order plus its lines save in one transaction.
- Fixed 2026-11-18: active connected eBay accounts are polled even when their Omni store row is paused or suspended (archived stores are still skipped).

**Action**:
- [x] Subscribe accounts to eBay Platform Notifications and handle the signed SOAP payloads, then trigger an import for that store (code, 2026-11-18).
- [x] Deploy with `EBAY_DEV_ID` + `EBAY_PLATFORM_NOTIFICATION_URL` (2026-11-18).
- [x] Grant `ebay.notifications.manage` to the customized `super_admin`/`admin` roles (2026-11-18).
- [x] Subscribe each native-OAuth production account (2026-11-21, 12 accounts).
- [ ] Subscribe accounts as they are reconnected (K. Euro Japan, VW & RR, K. Brit, K. Salvage DE, K. TOYOTA LEXUS NISSAN, Prime Wardrobe De, B&I store).
- [ ] Once accounts are subscribed and sales arrive by push, consider a slower `ORDER_IMPORT_CRON`.
- [ ] Order lines imported before 2026-11-18 have no `external_listing_id`; backfill would need eBay `getOrder` calls.

### Forgot Password Flow

**Status**: UI exists, backend unverified  
**Priority**: Medium

**Current State**:
- Frontend: `/forgot-password` page exists
- Backend: Reset endpoint not confirmed

**Action**:
- [ ] Verify backend has password reset endpoint
- [ ] If missing, implement or hide UI

### Refresh Token Rotation

**Status**: Not implemented  
**Priority**: Medium

**Current State**: Single JWT with fixed expiry.

**Solution**: Implement refresh token flow:
1. Short-lived access token (15 min)
2. Long-lived refresh token (7 days)
3. Rotate refresh token on use
4. Detect refresh token reuse (possible theft)

### Frontend Tests

**Status**: None  
**Priority**: Low

**Recommendation**: Add at minimum:
- Auth flow tests (login, logout, 401 handling)
- Permission-based UI tests
- Critical path E2E tests

---

## Technical Debt

### Database

| Item | Priority | Notes |
|------|----------|-------|
| Complete price column migration | Medium | Drop TEXT columns |
| Add missing FKs | Medium | Data integrity |
| Tenant isolation audit | High | Security |
| Complete channel table consolidation | Low | Cleanup |
| Add composite indexes | Low | Performance |

### Code

| Item | Priority | Notes |
|------|----------|-------|
| Fix double /api prefix | High | Routing |
| Add comprehensive tests | High | Quality |
| Implement JWT revocation | Medium | Security |
| Standardize error handling | Low | Consistency |
| Add request logging | Low | Observability |

### Documentation

| Item | Priority | Notes |
|------|----------|-------|
| API endpoint DTO documentation | Medium | Developer experience |
| Frontend component docs | Low | Maintenance |
| Deployment runbook expansion | Low | Operations |

---

### Warehouse stock (updated 2026-10-05)
- **Fixed in code (not yet deployed):** importing an order never deducted stock. The old `order.new` → `reconcile` handler had an empty `listingIds` list. `StockModule` now reserves stock on `order.new`, deducts it on `order.shipped` and releases it on `order.cancelled`.
- **Risk — pushing wrong quantities:** channel push is off by default (the global `stock_channel_push` flag plus a per-store switch). Compare shadow quantities before enabling it.
- **Risk — eBay Trading listings at quantity 0:** these end unless Out-of-Stock Control is enabled on the seller account.
- **Risk — sourced (supplier) quantity is advertised:** this applies to on-demand/stock + source SKUs, from manually entered supplier availability. It is capped per store (`max_sourceable_qty`, default 5). Keep supplier availability current.
- **Gap:** no automatic supplier availability feed, no FIFO cost, and no Shopify/Amazon quantity adapters. Legacy inventory tables are not dropped.

## Risk Matrix

| Risk | Likelihood | Impact | Priority |
|------|-----------|--------|----------|
| R1: Double /api prefix | Medium | Medium | Critical |
| R2: Low test coverage | High | High | Critical |
| R3: Default secrets | Medium | High | Critical |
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
| R14: Branding inconsistency | High | Low | Low |
| R15: Doc drift | High | Medium | Ongoing |

---

## Related Documentation

- **Risk Register**: `/docs/handover/risk-register.md`
- **Next Steps**: `/docs/handover/next-steps.md`
- **Security Checklist**: `/docs/operations/security-checklist.md`
- **Architecture**: `/docs/architecture/overview.md`

---

*Last updated: 2026-05-29*

## Cross-store sale sync limits (2026-11-20)

- A sale reaches Omni only through the order poll. Since 2026-11-24 production polls every minute (`ORDER_IMPORT_CRON=* * * * *`, about 35 s average and 65 s worst case from sale to takedown); before that it was every 5 minutes (median about 140 s, max about 290 s from sale to import), so another store can still sell the part in that window. The eBay Platform Notifications subscribed on 2026-11-21 never fire. eBay sends them only for listings created or revised by Omni's own app (checked 2026-11-24: 0 notifications for all 12 accounts). The fix options are the Commerce Notification API `ORDER_CONFIRMATION` (sellers must reconnect once for the `commerce.notification.subscription` scope) or a 1-minute poll (`ORDER_IMPORT_CRON`).
- Stores whose eBay login has expired are skipped by the order poll and retried hourly (or at once after a reconnect) since 2026-11-24. Their sales do not reach Omni until they are reconnected, and they are not covered by the cross-store sale sync. On reconnect, the first import reads back to the store's old watermark (e.g. 2026-09-08 for K. TOYOTA LEXUS NISSAN), and the cross-store sync then acts on those weeks-old sales too. Check what that would end before reconnecting a store that has been down for months.
- Read-only scripts must not connect through pgbouncer with `default_transaction_read_only` in the startup options. In transaction pooling the server connection keeps that setting and is reused by the app, whose writes then fail (incident 2026-11-23 20:59–21:21 UTC). Connect such scripts directly to postgres. Hardening option: add `options` to pgbouncer `ignore_startup_parameters`, so the setting is dropped; scripts must then verify `SHOW default_transaction_read_only` themselves.
- Listings on disconnected eBay accounts (on 2026-11-20: K. Brit Auto Depot - UK, K. Euro Japan Auto Parts, K. Salvage Dismantlers - DE, K. TOYOTA LEXUS NISSAN, VW & RR, Prime Wardrobe De, Business & Industrial eBay store) cannot be ended. A notification lists them; reconnect the account and re-run `POST /api/inventory-sync/ebay/sales/run`.
- The same-item title check is conservative. A translated copy whose title shares only the brand (e.g. a German "Kapuzenpulli" for an English "Zip Hoodie" with no size in the German title) is skipped with reason `unrelated_title` and stays live.
- The listing mirror is refreshed weekly in production. Since 2026-12-10 it is the full sync (Sunday 03:00, `PUBLISHED_LISTINGS_FULL_SYNC_CRON`), which also marks ended listings; the delta is `off`. Before that only the delta ran, from late October, so nothing was marked ended (decisions 2026-12-10). Between runs the mirror can be up to a week stale. A listing that sells or ends mid-week stays `active` in the mirror until Sunday. The cross-store sale sync asks eBay live, but other readers do not, including the PartsBazar360 feed. Rows under a store's second marketplace (for example Blackline `EBAY_US`) are never pruned, because the sync covers only the store's own marketplace. The prune asks eBay (by SKU) before ending an unseen listing; a listing with no SKU, or one past `PUBLISHED_LISTINGS_PRUNE_VERIFY_MAX`, stays `active` until a later run sees it (decisions 2026-12-10).
- Matching needs a SKU on both listings. Listings without a SKU, or with a SKU shorter than 3 characters, are never synced.

## Fashion Publish Studio risks (2026-11-29)

- **Multi-store runs (2026-11-30)** run targets one after another; a stuck target (all items finished but the batch not marked completed, for example after a crash at the wrong moment) leaves the later targets `waiting`. A non-home marketplace publish switches the store's `ebay_marketplace_id` (existing publisher behaviour). See [FASHION_PUBLISH_STUDIO.md](architecture/FASHION_PUBLISH_STUDIO.md) "Known limits".

- **AI approval replaces a human authenticity check** for Studio live runs (operator decision
  2026-11-29). The gate requires high confidence and low authenticity risk, always holds counterfeit
  signs, the wrong item in photos and placeholder-only photos, and marks approvals `ai_auto`. Photos
  can show a contradiction but never prove an item genuine, so a fake with clean photos can still
  publish. Only `fashion_admin` can start live runs.
- **Not yet exercised against production APIs.** Verified locally without Anthropic, S3 or eBay
  credentials. Run a check-only canary first.
- **Runs without the AI check (2026-12-03)** have no photo check at all: a fake, a wrong photo or a wrong brand that no
  earlier check flagged can go live. The person who starts the run confirms authenticity.
- **No Stop button** for a Studio run; stopping is done on the server.
- **Create or update (2026-12-03)** has not run against real eBay yet. A live run now changes live listings
  by default (title, description, item specifics, photos). A wrong SKU match would change the wrong listing;
  the earlier state is in `fashion_listing_pipeline.live_snapshot` (latest update only). If the Trading lookup
  fails for a SKU Omni never listed, a listing made elsewhere could be duplicated (`LIVE_CHECK_PARTIAL`).
  Outdated: the 2026-11-29 note that an update re-sends price and policies, and fails in a sale.
- **Store title/description overrides win** over the enriched canonical on that store
  (`STORE_OVERRIDE_TEXT`, info only).
- **Expired store token** makes every row stop at `LIVE_CHECK_FAILED` (safe, but nothing runs).
- **Cost**: about $0.024 per new check with two web searches; a reused result costs nothing. HTTP 402
  or credit errors pause the rows (`PAUSED`) instead of failing them.

## Virtual stores (2026-12-15)

- `users.store_access_all` defaults to `true`, so everyone counts as assigned to every store until an admin turns it off per person.
- Other routes that call eBay and were not part of this change (for example Fashion Studio, `/api/channels/publish` by channel connection, published-listings bulk actions) still do not check store assignments on the server.
- A cancelled or refunded order does not return its units to the claim.
- The bulk publish claim check matches `listingIds` against catalog product ids only.
- Listings published before this feature have no claim. A product already live outside virtual stores blocks a My Store publish to that store until a manager ends the listing.
