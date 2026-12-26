> ⚠️ MOVED → [/docs/architecture/AUTH_RBAC.md](architecture/AUTH_RBAC.md) (auth) and [/docs/architecture/SECURITY.md](architecture/SECURITY.md) (security) (2026-06-06)

# RBAC and Security

> Authentication, authorization, and security model for Omni Core.
> For implementation details, see `backend/src/auth/` and `backend/src/rbac/`.

---

## Authentication

### JWT Token Authentication

**Scheme**: Bearer token authentication via Passport JWT

```
Authorization: Bearer <jwt_token>
```

### Token Lifecycle

1. **Issuance**: On successful login/register via `AuthService.validateAndSign()`
2. **Storage**: Client stores in `localStorage` (key: `mk_auth_token`)
3. **Validation**: `JwtAuthGuard` validates on every request
4. **Expiry**: Configured in `auth.module.ts` (verify current setting)
5. **Logout**: Client-side only — token discarded, no server revocation

### Token Contents

```typescript
{
  sub: userId,      // User UUID
  email: string,    // User email
  role: string      // Legacy role (for backward compat)
}
```

### Password Security

- **Hashing**: bcrypt with 12 salt rounds
- **Storage**: `passwordHash` column with `select: false`
- **Comparison**: `bcrypt.compare()` in `AuthService.validateAndSign()`

### Login Flow

```
POST /api/auth/login
    ↓
Lowercase email lookup
    ↓
bcrypt.compare(password, hash)
    ↓
Update lastLoginAt
    ↓
Sign JWT
    ↓
Return { accessToken, user }
```

---

## Authorization (RBAC)

### Role-Based Access Control Model

```
User → UserRoleAssignment → Role → RolePermission → Permission
```

### System Roles (8)

| Slug | Name | Description | Scope |
|------|------|-------------|-------|
| `super_admin` | Super Admin | Full system access | Everything |
| `admin` | Admin | Broad operational access | No client settings |
| `manager` | Manager | Operations management | Listings/orders/channels |
| `staff` | Staff | Day-to-day operations | Default for new users |
| `viewer` | Viewer | Read-only access | View everything |
| `catalog_manager` | Catalog Manager | Catalog focus | Import + products |
| `listing_manager` | Listing Manager | Listing focus | Create/publish/sync |
| `ops_user` | Operations User | Orders/inventory | Fulfillment |

### Permission Naming Convention

```
module.action
```

Examples:
- `listings.view`, `listings.create`, `listings.update`, `listings.delete`
- `catalog.import`, `catalog.compliance`
- `ebay.publish`, `ebay.manage`
- `users.create`, `roles.manage`

### Permission Categories (~90 total)

| Module | Permissions |
|--------|-------------|
| auth | `auth.session` |
| users | `users.view`, `users.create`, `users.update`, `users.deactivate`, `users.reset_password` |
| roles | `roles.view`, `roles.manage`, `roles.assign_permissions`, `roles.assign` |
| client_settings | `client_settings.view`, `client_settings.manage`, `client_settings.branding`, `client_settings.theme`, `client_settings.whitelabel` |
| dashboard | `dashboard.view` |
| listings | `listings.view`, `listings.create`, `listings.update`, `listings.delete`, `listings.publish`, `listings.import`, `listings.export`, `listings.generate` |
| pipeline | `pipeline.view`, `pipeline.run`, `pipeline.manage`, `pipeline.review`, `pipeline.export` |
| catalog | `catalog.view`, `catalog.update`, `catalog.import`, `catalog.clear`, `catalog.export`, `catalog.compliance` |
| inventory | `inventory.view`, `inventory.enrich`, `inventory.delete` (guards no route since 2026-12-19, slice 3f-3; deletes use `listings.delete`), `inventory.adjust`, `inventory.allocate`, `inventory.reconcile` |
| orders | `orders.view`, `orders.update`, `orders.ship`, `orders.refund`, `orders.import`. In the store workspace everything that gives money back needs `orders.refund`: refunds, partial offers, cancelling, and accepting a cancellation |
| channels | `channels.view`, `channels.connect`, `channels.publish`, `channels.sync`, `channels.manage` |
| stores | `stores.view`, `stores.manage` |
| ebay | `ebay.view`, `ebay.connect`, `ebay.sync`, `ebay.publish`, `ebay.manage`, `ebay.audit`, `ebay.notifications.manage` |
| settings | `settings.view`, `settings.manage` |
| notifications | `notifications.view`, `notifications.manage` |
| audit | `audit.view` |
| fitment | `fitment.view`, `fitment.manage` |
| storage | `storage.view`, `storage.upload`, `storage.manage` |
| pricing | `pricing.view`, `pricing.manage` |
| feature_flags | `feature_flags.view`, `feature_flags.manage` |

> **Removed 2026-12-19:** `ingestion.view/create/manage`, `motors.view/manage/review`, `automation.view/manage` and `templates.view/manage` were deleted from `permission-registry.ts` together with their features (never used in production; see [docs/audits/2026-12-19-app-coherence-audit.md](audits/2026-12-19-app-coherence-audit.md)). Migration `1794000000000-RemoveUnusedFeatures` deletes those `permissions` rows (role grants cascade). `catalog.clear` still exists, but `POST /api/catalog-import/clear-all` is gone; it now gates the catalog-product maintenance endpoints only.

### Default Role Assignments

| Permission | Default Roles |
|------------|---------------|
| `super_admin` only | `client_settings.*`, `roles.assign_permissions`, `feature_flags.manage` |
| `admin` and up | `users.*`, `catalog.clear`, `settings.manage`, `inventory.reconcile` |
| `super_admin` + `admin` (default) | `listings.delete`, `inventory.delete` (soft-delete; reassignable in Roles UI) |
| `super_admin` + `admin` | `ebay.notifications.manage` (2026-11-18) — subscribing an account to eBay sale notifications changes the seller's settings on eBay, and the delivery URL is shared by every seller on the eBay app. The endpoints also require an org role that can connect eBay (owner/admin/editor). On production both roles are customized (`roles.isCustomized`) and the registry sync skips customized roles, so it was granted to both by hand on 2026-11-18; any future permission key needs the same manual grant there. |
| `manager` and up | `users.view`, `roles.view`, `pipeline.manage`, `catalog.import`, `inventory.adjust`, `orders.refund` |
| `read_write` | `listings.create`, `listings.update`, `catalog.update`, `orders.update`, `orders.ship` |
| `read_only` | All view permissions |

### Source of Truth

**File**: `backend/src/rbac/permission-registry.ts`

```typescript
export const PERMISSION_REGISTRY: PermissionDefinition[] = [
  // All permissions defined here
];

export const ROLE_DEFINITIONS = [
  // All roles defined here
];
```

**Seeding**: `RbacSeedService.syncFromRegistry()` upserts roles/permissions on startup when `RBAC_SYNC_PERMISSIONS=true`.

---

## Guard Stack

Applied in order in `app.module.ts`:

### 1. ThrottlerGuard

```typescript
ThrottlerModule.forRoot([
  { name: 'short', ttl: 1000, limit: 10 },      // 10/sec
  { name: 'medium', ttl: 60000, limit: 100 },   // 100/min
  { name: 'long', ttl: 3600000, limit: 1000 },  // 1000/hr
])
```

### 2. JwtAuthGuard

- Validates JWT token from the `Authorization` header only (query-string tokens are rejected; the Motors SSE `?token=` exception was removed 2026-12-19)
- Skipped with `@Public()` decorator
- Attaches user to request

### 3. PermissionsGuard

- Checks `@RequirePermissions()` decorator
- Validates user has required permission
- Returns 403 if unauthorized

---

## Decorators

### @Public()

Skip authentication for endpoint:

```typescript
@Public()
@Get('health')
health() { }
```

**Used for**:
- `/api/health`
- `/api/auth/login`
- `/api/auth/register`
- `/api/integrations/ebay/callback`
- `POST /api/integrations/ebay/platform-notifications` — eBay sale notifications (SOAP). No JWT and no throttling (`@SkipThrottle`); trust comes from `NotificationSignature` = `Base64(MD5(Timestamp + EBAY_DEV_ID + EBAY_CLIENT_ID + EBAY_CLIENT_SECRET))`, compared in constant time, plus a 10-minute window on `Timestamp` against replays. A valid notification only queues an order re-import (idempotent), never writes order data from the payload.
- `GET`/`POST /api/ebay/account-deletion` — eBay Marketplace Account Deletion (2026-12-06, not yet deployed). No JWT, no throttling. GET answers eBay's challenge with SHA-256(challenge + `EBAY_VERIFICATION_TOKEN` + endpoint URL); fails closed (503) without a valid token. POST verifies `x-ebay-signature` (ECDSA over the body with eBay's public key from the Notification API, cached 1 h, unknown key ids remembered 5 min so forged ids do not fan out into eBay calls) and answers 412 when it does not verify. Valid notifications only insert a `pending` row; nothing is erased. Personal data in the payload is stored, never logged.
- `/api/client-settings/branding/public`

### @RequirePermissions(...)

Require specific permissions:

```typescript
@RequirePermissions('listings.create')
@Post()
create() { }

@RequirePermissions('listings.update', 'listings.delete')
@Put(':id')
update() { }
```

### @CurrentUser()

Inject authenticated user:

```typescript
@Get('me')
me(@CurrentUser() user: User) {
  return user;
}
```

---

## Frontend RBAC

### Permission Checking

**Hook**: `usePermissions.ts`

```typescript
const { can, permissions } = usePermissions();

if (can('listings.delete')) {
  // Show delete button
}
```

**Component**: `<Can>`

```tsx
<Can permission="listings.delete">
  <DeleteButton />
</Can>
```

**Route Protection**: `ProtectedRoute.tsx`

```tsx
<ProtectedRoute permissions={['listings.create']}>
  <SingleListingPipeline />
</ProtectedRoute>
```

### Permission Storage

Permissions returned from `GET /api/auth/me`:

```typescript
{
  user: { id, email, name, role },
  permissions: ['listings.view', 'listings.create', ...],
  organizations: [...]
}
```

---

## Security Best Practices

### Environment Variables

| Variable | Security Level | Notes |
|----------|---------------|-------|
| `JWT_SECRET` | Critical | Strong random string, never commit |
| `DB_PASSWORD` | Critical | Change from default `postgres` |
| `REDIS_PASSWORD` | High | If set, used for auth |
| `EBAY_CLIENT_SECRET` | Critical | eBay API secret |
| `EBAY_DEV_ID` | Critical | eBay developer ID |
| `OPENAI_API_KEY` | High | OpenAI API access |
| `AWS_SECRET_ACCESS_KEY` | Critical | S3 access |

### CORS Configuration

```typescript
// From CORS_ORIGIN env var or defaults
defaultCorsOrigins = [
  'http://localhost:3911',    // Vite dev
  'http://localhost:8050',    // Docker frontend
  'https://app.omnicoreholding.com',
  'http://app.omnicoreholding.com',
];
```

### Input Validation

Global `ValidationPipe`:

```typescript
new ValidationPipe({
  whitelist: true,              // Strip unknown properties
  forbidNonWhitelisted: true,   // Error on unknown properties
  transform: true,              // Auto-transform types
  transformOptions: { enableImplicitConversion: true },
})
```

### Rate Limiting

- 10 requests/second
- 100 requests/minute
- 1000 requests/hour

Applied globally via `ThrottlerGuard`.

---

### Parts Search portal (2026-10-26)

- Gate: `dashboard.view` on `/parts-search` routes and on `PartsSearchController` (class-level). See [architecture/auth-rbac.md](architecture/auth-rbac.md#parts-search-portal-gate-2026-10-26) for why no new permission was added.
- `PARTSBAZAR360_SEARCH_API_KEY` is a secret: it unlocks PartsBazar360 data the public search hides (all sellers, offer statuses, source keys, seller base prices, warehouse stock). It never reaches the browser; Omni Core calls PartsBazar360 server-side. It is separate from the publish key (`PARTSBAZAR360_API_KEY`) so either can be rotated alone.
- Anyone with `dashboard.view` (including `viewer`, `listing_user`, `supervisor`) sees the internal view when the key is configured.
- Rate limits: query 5/s and 120/min, suggest 20/s and 400/min, part detail 10/s, per user. Options 5/s and 120/min, VIN 2/s and 30/min, requests 3/s.
- (2026-10-27) Options, sourcing requests, request status changes and the demand report are all gated on `dashboard.view`. Omni Core warehouse stock in options results is limited to the caller's organizations (`UserOrganizationService.listForUser`). `parts_search_events` stores user id/email per search for the audit trail.
- (2026-10-27) Image downloads (`/api/parts-search/parts/:id/images*`, `/omni/:itemId/image/download`) are gated on `dashboard.view`.
  - **Callers can only name a part id and an image index;** the image URL always comes from PartsBazar360 / Omni Core data.
  - **Our private bucket** is read with the server's S3 credentials, so no public bucket URL is exposed.
  - **Other hosts are fetched server-side** under these controls (`parts-search-images.service.ts`), which prevent requests to internal or cloud-metadata addresses: http(s) only, ports 80/443, DNS resolved and private/loopback/link-local/metadata addresses rejected at every redirect hop, `image/*` only, ≤ 25 MB, 15 s timeout.
  - **Rate limits:** download 5/s and 120/min, zip 1/s and 20/min.
  - **Responses** are `private, no-store` with `nosniff`.
- (2026-10-27) Parts Search part descriptions are third-party seller HTML. They are never injected into the app DOM: `ListingDescription` sanitizes them with DOMPurify (scripts, frames, forms, inputs, `base`/`meta`/`link` and event handlers removed; `<style>` kept) and renders them in an iframe with `sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"`. Without `allow-scripts` nothing in it can run; `allow-same-origin` only lets the app measure its height. Links open in a new tab, and the listing CSS cannot restyle the app.

## API / integration users

Custom-role, narrow-permission service accounts (no separate API-key mechanism — same
JWT login flow as any user, just a role with a minimal permission set instead of a
built-in one). See [docs/operations/api-users.md](../operations/api-users.md) for the
current list and the (currently DB-only) steps to create one.

### R10: No admin endpoint to attach a custom role to a user

- **Issue**: `POST /api/rbac/users` and `PATCH /api/rbac/users/:id/role` both validate
  `roleSlug` against the fixed system role enum (`ROLE_SLUG_VALUES`), so a custom role
  created via `POST /api/rbac/roles` can only be attached to a user via a direct
  `user_roles` table update.
- **Impact**: Creating a scoped API/integration user requires DB access, not just the
  admin API.
- **Mitigation**: Restrict access to trusted operators (already required for DB access).
  Fix would be to validate `roleSlug` against the `roles` table instead of the enum.

## Known Security Gaps

### R9: No JWT Revocation

- **Issue**: No server-side token blacklist
- **Impact**: Tokens remain valid until expiry even after logout
- **Mitigation**: Short token expiry, implement refresh token rotation

### R8: Weak Tenant Isolation

- **Issue**: Row-level org scoping inconsistent
- **Impact**: Potential data leakage between organizations
- **Mitigation**: Audit all queries for org filtering

### R3: Default Credentials

- **Issue**: `.env.example` has defaults like `postgres/postgres`
- **Impact**: Production deployments may use weak credentials
- **Mitigation**: Enforce strong secrets in production checklist

### R10: eBay OAuth Fragility

- **Issue**: Token refresh against live eBay API can fail
- **Impact**: Integration disruption
- **Mitigation**: Monitor `EbayApiError` logs, implement retry logic

---

### Warehouse stock (2026-10-05)
- `stock.*` permissions and warehouse scoping are described in [architecture/AUTH_RBAC.md](architecture/AUTH_RBAC.md#warehouse-stock-permissions-2026-10-05).
- Channel quantity push is protected by two switches: the global `stock_channel_push` flag and the per-store `push_enabled`. Both default off.
- Private serials are returned only with `stock.serials.private`. Costs are returned only with `stock.valuation.view`.
- The ledger is append-only, enforced by a DB trigger.

## Security Checklist (Pre-Deploy)

- [ ] Change `JWT_SECRET` from default/placeholder
- [ ] Change `DB_PASSWORD` from `postgres`
- [ ] Set `REDIS_PASSWORD` if Redis exposed
- [ ] Verify `EBAY_ENVIRONMENT` is `PRODUCTION` (not `SANDBOX`)
- [ ] Set strong eBay credentials
- [ ] Set `NODE_ENV=production` (disables Swagger)
- [ ] Verify `DB_SYNCHRONIZE=false`
- [ ] Review CORS origins
- [ ] Enable Redis password if external access
- [ ] Verify S3 bucket permissions

See `/docs/operations/security-checklist.md` for full checklist.

---

## WhatsApp assistant permissions and webhook (2026-12-18)

- `whatsapp.view` (inbox `/whatsapp`) and `whatsapp.manage` (hand back, take over, dry run that calls Claude), default roles super_admin and admin. Prod super_admin and admin are customised roles, so the registry sync does not add these: grant them by SQL on release.
- `POST /api/wati/webhook/:secret` is `@Public()`; WATI does not sign webhooks, so each account's random 32-character secret path segment (stored encrypted, looked up by SHA-256; 404 otherwise) is the only check.
- WATI API tokens are entered on `/whatsapp` (`whatsapp.manage`), stored AES-256-GCM encrypted and never returned. The endpoint must be https on a public host name (no IPs, localhost or credentials), because the backend calls it with the token.
- Customer-facing part data comes only from the public PartsBazar360 endpoint; customer messages are treated as data in the prompt.

## Related Documentation

- **Permission Registry**: `backend/src/rbac/permission-registry.ts`
- **Auth Implementation**: `backend/src/auth/`
- **RBAC Implementation**: `backend/src/rbac/`
- **API Map**: `/docs/API_MAP.md`
- **Security Checklist**: `/docs/operations/security-checklist.md`
- **Risk Register**: `/docs/handover/risk-register.md`

---

*Last updated: 2026-05-29*

## Fashion Publish Studio permission (2026-11-29)

New permission `fashion.publish.ai_auto` ("Start Publish Studio runs that publish AI-checked Fashion
listings without a human approval"). Default role: `fashion_admin` only (`FASHION_ADMIN_ONLY` in
`backend/src/rbac/permission-registry.ts`). It is checked in `FashionBatchPublishService.createBatch`
for live Studio runs; check-only runs need only `fashion.publish`. Report fixes need
`fashion.listings.update`. The RBAC sync on boot adds the permission to `fashion_admin` unless that
role has `is_customized = true`, in which case grant it by hand. AI approvals are written to
`fashion_reviews` with `approval_source = 'ai_auto'` and notes starting `[ai_auto_approved]`. See
[FASHION_PUBLISH_STUDIO.md](architecture/FASHION_PUBLISH_STUDIO.md).

Security notes: the Anthropic key is read from the backend environment only (compose maps
`${ANTHROPIC_API_KEY:-}`); the model is pinned in code because an API key cannot be limited to one
model. Photos go to Anthropic as base64 from the private S3 bucket and are never made public. The
model's description HTML is sanitised to a small tag list before it is stored.

## Store workspace in every vertical (2026-12-25, not deployed)

- New keys: `store_workspace.orders.view` and `store_workspace.orders.manage` (every Fashion and B&I role), `store_workspace.orders.refund` (their managers and admins), `store_workspace.promotions.manage` (managers and admins of every workspace), `store_workspace.money.view` (admins and managers). `syncFromRegistry` adds them at start-up; a role with `isCustomized` is skipped and must be given them in Permissions.
- `store_workspace.messages.automate` (live 2026-12-26): write and switch automatic buyer messages of a Fashion store. Default: Fashion managers and admins, `admin`, `super_admin`; customised roles need it by hand.
- **Reply drafts by Claude** (live 2026-12-26 18:15 UTC; on for The Fashion Story since 18:25 UTC, off elsewhere): the same key switches them per store, off by default. Getting a draft needs the right to answer and access to operate the store. The question, earlier messages, listing and order facts go to Anthropic; the buyer's name, address, e-mail and user name are not added, but our own earlier messages are sent as written and often greet the buyer by first name (found 2026-12-26, not fixed). Clear return, refund, cancellation, address, authenticity and complaint messages are not sent there. Buyer text cannot trigger an action: a draft only fills a text box. See `docs/product/store-inbox.md`.
- **Orders on the warehouse sheets** (live 2026-12-26 19:47 UTC, every warehouse off): sending uses the store's right to ship; connecting or switching a sheet also needs `stock.warehouses.manage`. Buyers' name, address and phone go to the Google Sheet of the warehouse that has the item, readable by everyone who can open it. Automatic tracking acts in the name of the person who switched it on and stops when that person loses the right. `docs/product/warehouse-orders.md`.
- `/api/store-workspace/:workspace/…` lets in anyone with at least one workspace key; each route then checks the capability for that workspace (`STORE_WORKSPACE_PERMISSIONS` in `backend/src/store-lists/store-vertical.scope.ts`) and runs inside the workspace's scope, so only that vertical's stores can be opened. Store access (`view` / `operate`) is checked as before.
- Fashion and B&I roles still hold no `orders.*` key: `/api/orders` is not scoped by workspace and stays closed to them.
- Auto Parts routes and keys are unchanged.
- Details: [store-workspace.md](product/store-workspace.md).

## Team stores and store lists (2026-12-21)

- `StoreAccessService` counts a person's own `user_store_assignments` plus `operate` on the stores of every active team they belong to (`team_stores`); the higher level wins. `store_access_all` still means every store.
- `PUT /api/teams/:id/stores`, `PUT /api/teams/:id/members` and reactivating a team need `teams.manage` and `admin` access to the stores concerned, because they give people store access.
- `pim.claim` now means "Pick parts from PIM into store lists". Sidebar module `my-store` became `store-lists`.
- The publish guard no longer sends people limited to assigned stores to My Store; they may publish auto parts to the stores they operate.
- Details: [docs/product/store-lists.md](product/store-lists.md).

## Virtual stores and store access on publish (2026-12-15)

> **Removed 2026-12-21** with store lists release 6. What stays: people limited to assigned stores can publish only to stores they have at `operate` or higher (`StoreAccessService.assertStores` and `assertAccounts`), and the key `virtual_store.view_all`, now "See what each person did in the store lists" (managers and up, supervisor). `virtual_store.manage` left the registry; its row stays in `permissions` without any effect.

- New permissions: `pim.claim` (READ_WRITE roles + listing_user + supervisor), `virtual_store.view_all` and `virtual_store.manage` (MANAGER_UP + supervisor). Sidebar module `my-store` → `pim.claim`.
- `user_store_assignments` is now enforced on the server for eBay publishing. A user with `store_access_all = false` needs `operate` or `admin` on the target store for catalog publish, bulk publish, `/api/channels/ebay/*` publish/price-quantity/end, and `POST /api/stores/publish-multi-store` (`VirtualStorePublishGuard` and `StoreAccessService.assertStoreAccess`). Before, only the publish dialog hid other stores.
- `users.store_access_all` still defaults to `true`, so store assignments limit nobody until an admin turns it off for that user (Settings → Store access).
- Details: [docs/product/virtual-stores.md](product/virtual-stores.md).
