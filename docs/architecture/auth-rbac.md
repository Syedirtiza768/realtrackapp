> ⚠️ MOVED → [/docs/architecture/AUTH_RBAC.md](AUTH_RBAC.md) (2026-06-06)

# Auth & RBAC

> This expands and supersedes the short `docs/RBAC.md`. Keep both in sync; this is
> the architecture-level reference.

## Authentication

- **Scheme**: JWT bearer tokens via Passport (`@nestjs/passport`, `passport-jwt`).
  Header `Authorization: Bearer <token>`.
- **Password hashing**: `bcrypt`, 12 salt rounds (`auth.service.ts`).
- **Token issue**: `JwtService.sign({ sub: userId, email, role })` on login/register.
- **Frontend storage**: JWT in `localStorage` key `mk_auth_token`
  (`src/lib/authApi.ts`). On HTTP 401 the client clears the token and redirects
  to `/login`.

### Login / session flow

1. `POST /api/auth/login` → `AuthService.validateAndSign` looks up active user by
   lowercased email, `bcrypt.compare`, updates `lastLoginAt`, signs JWT.
2. Client stores token; subsequent requests attach the bearer header
   (`fetchWithAuth`).
3. `GET /api/auth/me` returns the RBAC auth profile (effective permissions) +
   internal organizations.
4. `POST /api/auth/logout` is audit-only — the client discards the token (no
   server-side session/blacklist).
5. Registration (`POST /api/auth/register`) creates the user with legacy
   `role='user'`, ensures a default organization, and assigns the `staff` RBAC role.

## User model

`backend/src/auth/entities/user.entity.ts` (`users` table):
`id` (uuid), `email` (unique), `passwordHash` (`select:false`), `name`, `role`
(legacy enum: `super_admin|admin|manager|user|viewer`), `active`, `lastLoginAt`,
`createdAt`.

The legacy `role` column is bridged to RBAC slugs via `LEGACY_USER_ROLE_TO_SLUG`
in `permission-registry.ts`. Real authorization uses the RBAC tables, not this
column.

## RBAC model

Tables (rbac module): `Role`, `Permission`, `RolePermission`,
`UserRoleAssignment`. Plus internal `Organization` / `OrganizationMember` (auth).

- **Source of truth**: `backend/src/rbac/permission-registry.ts` —
  `PERMISSION_REGISTRY` (permission keys + default roles) and `ROLE_DEFINITIONS`.
- **Seeding**: `RbacSeedService.syncFromRegistry()` upserts roles/permissions
  (enabled via `RBAC_SYNC_PERMISSIONS=true` on startup; see `seed-rbac.ts`).

### Roles (8 system roles)

| Slug | Name | Scope |
|------|------|-------|
| `super_admin` | Super Admin | Everything incl. client settings / white-label |
| `admin` | Admin | Broad ops, no branding controls |
| `manager` | Manager | Ops management across listings/orders/channels |
| `staff` | Staff | Day-to-day listing/catalog ops (default for new users) |
| `viewer` | Viewer | Read-only |
| `catalog_manager` | Catalog Manager | Catalog import + product mgmt |
| `listing_manager` | Listing Manager | Listing create/publish/sync |
| `ops_user` | Operations User | Orders/inventory/fulfillment |

### Permissions

~90 keys named `module.action` (e.g. `listings.view`, `catalog.import`,
`ebay.publish`, `client_settings.manage`). Default-role buckets in the registry:
`READ_ONLY`, `READ_WRITE`, `MANAGER_UP`, `ADMIN_UP`, `SUPER_ADMIN_ONLY`,
`ALL_OPERATIONAL`. Client-settings + role management are **super-admin only**.

Full list: read `permission-registry.ts` (do not duplicate it here — it drifts).

## Enforcement

### Backend (global guards, in `app.module.ts`)

Order: `ThrottlerGuard` → `JwtAuthGuard` → `PermissionsGuard`.

- `@Public()` (`auth/decorators/public.decorator.ts`) bypasses JWT — used for
  login, register, health, branding, OAuth callbacks, webhooks.
- `@RequirePermissions('module.action')` (controller or method) is checked by
  `rbac/guards/permissions.guard.ts`.
- `@CurrentUser()` injects the authenticated user.

### Frontend

- `src/components/auth/ProtectedRoute.tsx` gates routes via a `permissions` prop
  (see `App.tsx` route table).
- `src/lib/permissions.ts` + `hooks/usePermissions.ts` + a `<Can permission="…">`
  component hide UI elements.

### Parts Search portal gate (2026-10-26)

`/parts-search` (SPA) and `/api/parts-search/*` both require **`dashboard.view`** — the
same permission as the Auto Parts workspace — rather than a new permission.
`RbacService.syncFromRegistry` skips roles with `isCustomized = true`, so a newly
registered permission would never reach edited roles and those users would lose the
portal while keeping Auto Parts. Reusing the permission keeps "can use Auto Parts ⇔ can
use Parts Search" true for every role. `/parts-search/login` calls login with
`vertical: 'automotive'`, so non-Auto-Parts accounts are refused at sign-in too.

## Protected / admin areas

- `/settings/users`, `/settings/permissions` — RBAC admin (`users.*`, `roles.*`).
- `/settings/client` — white-label, **super-admin only** (`client_settings.*`).
- eBay integration management — `ebay.manage` / `ebay.publish`.

## Known gaps (Needs verification)

- No server-side token revocation/blacklist — logout is client-side only.
- No refresh-token rotation; JWT expiry config not asserted here (check
  `auth.module.ts` `JwtModule` registration).
- Row-level tenant/org isolation enforcement is inconsistent per prior audit.
- Some routes (e.g. `/settings/client`, `/settings/users` in `App.tsx`) lack an
  explicit `permissions` prop on the route element — verify the page-level guard
  covers them.

## Fashion Publish Studio permission (2026-11-29)

New permission `fashion.publish.ai_auto` ("Start Publish Studio runs that publish AI-checked Fashion
listings without a human approval"). Default role: `fashion_admin` only (`FASHION_ADMIN_ONLY` in
`backend/src/rbac/permission-registry.ts`). It is checked in `FashionBatchPublishService.createBatch`
for live Studio runs; check-only runs need only `fashion.publish`. Report fixes need
`fashion.listings.update`. The RBAC sync on boot adds the permission to `fashion_admin` unless that
role has `is_customized = true`, in which case grant it by hand. AI approvals are written to
`fashion_reviews` with `approval_source = 'ai_auto'` and notes starting `[ai_auto_approved]`. See
[FASHION_PUBLISH_STUDIO.md](FASHION_PUBLISH_STUDIO.md).

## Store workspace in every vertical (2026-12-25, not deployed)

- New keys: `store_workspace.orders.view` and `store_workspace.orders.manage` (every Fashion and B&I role), `store_workspace.orders.refund` (their managers and admins), `store_workspace.promotions.manage` (managers and admins of every workspace), `store_workspace.money.view` (admins and managers). `syncFromRegistry` adds them at start-up; a role with `isCustomized` is skipped and must be given them in Permissions.
- `store_workspace.messages.automate` (live 2026-12-26): write and switch automatic buyer messages of a Fashion store. Default: Fashion managers and admins, `admin`, `super_admin`; customised roles need it by hand.
- **Reply drafts by Claude** (live 2026-12-26 18:15 UTC; on for The Fashion Story since 18:25 UTC, off elsewhere): the same key switches them per store, off by default. Getting a draft needs the right to answer and access to operate the store. The question, earlier messages, listing and order facts go to Anthropic; the buyer's name, address, e-mail and user name are not added, but our own earlier messages are sent as written and often greet the buyer by first name (found 2026-12-26, not fixed). Clear return, refund, cancellation, address, authenticity and complaint messages are not sent there. Buyer text cannot trigger an action: a draft only fills a text box. See `docs/product/store-inbox.md`.
- **Orders on the warehouse sheets** (live 2026-12-26 19:47 UTC, every warehouse off): sending uses the store's right to ship; connecting or switching a sheet also needs `stock.warehouses.manage`. Buyers' name, address and phone go to the Google Sheet of the warehouse that has the item, readable by everyone who can open it. Automatic tracking acts in the name of the person who switched it on and stops when that person loses the right. `docs/product/warehouse-orders.md`.
- `/api/store-workspace/:workspace/…` lets in anyone with at least one workspace key; each route then checks the capability for that workspace (`STORE_WORKSPACE_PERMISSIONS` in `backend/src/store-lists/store-vertical.scope.ts`) and runs inside the workspace's scope, so only that vertical's stores can be opened. Store access (`view` / `operate`) is checked as before.
- Fashion and B&I roles still hold no `orders.*` key: `/api/orders` is not scoped by workspace and stays closed to them.
- Auto Parts routes and keys are unchanged.
- Details: [store-workspace.md](../product/store-workspace.md).

## Team stores and store lists (2026-12-21)

- `StoreAccessService` counts a person's own `user_store_assignments` plus `operate` on the stores of every active team they belong to (`team_stores`); the higher level wins. `store_access_all` still means every store.
- `PUT /api/teams/:id/stores`, `PUT /api/teams/:id/members` and reactivating a team need `teams.manage` and `admin` access to the stores concerned, because they give people store access.
- `pim.claim` now means "Pick parts from PIM into store lists". Sidebar module `my-store` became `store-lists`.
- The publish guard no longer sends people limited to assigned stores to My Store; they may publish auto parts to the stores they operate.
- Details: [docs/product/store-lists.md](../product/store-lists.md).

## Virtual stores and store access on publish (2026-12-15)

> **Removed 2026-12-21** with store lists release 6. What stays: people limited to assigned stores can publish only to stores they have at `operate` or higher (`StoreAccessService.assertStores` and `assertAccounts`), and the key `virtual_store.view_all`, now "See what each person did in the store lists" (managers and up, supervisor). `virtual_store.manage` left the registry; its row stays in `permissions` without any effect.

- New permissions: `pim.claim` (READ_WRITE roles + listing_user + supervisor), `virtual_store.view_all` and `virtual_store.manage` (MANAGER_UP + supervisor). Sidebar module `my-store` → `pim.claim`.
- `user_store_assignments` is now enforced on the server for eBay publishing. A user with `store_access_all = false` needs `operate` or `admin` on the target store for catalog publish, bulk publish, `/api/channels/ebay/*` publish/price-quantity/end, and `POST /api/stores/publish-multi-store` (`VirtualStorePublishGuard` and `StoreAccessService.assertStoreAccess`). Before, only the publish dialog hid other stores.
- `users.store_access_all` still defaults to `true`, so store assignments limit nobody until an admin turns it off for that user (Settings → Store access).
- Details: [docs/product/virtual-stores.md](../product/virtual-stores.md).
