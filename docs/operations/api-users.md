# API integration users

Read-only (or otherwise scoped) service accounts for external integrations, monitoring, or
BI tools that need programmatic access to a narrow slice of the API — without the broad
default permissions a normal `staff`/`viewer` account carries.

There is no separate API-key mechanism; these are regular `users` rows authenticated via
`POST /api/auth/login` like any other account, but assigned a **custom RBAC role** with only
the permissions the integration needs.

## Published Listings Reader

> **Credential rotation completed 2026-11-05:** The user approved resetting
> this account's password after the historical credentials failed. The current
> credential is stored on the production host in
> `/home/ubuntu/.config/realtrack/api-reader-20261105.env` (mode `0600`, parent
> directory `0700`), not in this document. Authenticated listing-state and
> dedicated PrimeMotive feed checks passed with HTTP 200. Roles/permissions
> were preserved. Provision this credential through protected consumer
> configuration; do not copy the historical password examples below.

> **Password reset 2026-12-16 15:47 UTC:** With user approval, a credential-recovery session
> reset this account's password and updated the file above (`auth.admin_password_reset` audit
> row, source `user-authorized-credential-recovery`).

> **The 2026-12-16 reset broke PartsBazar360; it now has its own account (2026-12-19):**
> PartsBazar360's production `worker` and `api` (host 3.217.241.37) logged in with this reader
> account (`REALTRACK_API_EMAIL` / `REALTRACK_API_PASSWORD` in `/home/ubuntu/PartsBazar360/.env`),
> and nobody updated them after the reset. Its last good login was 2026-12-16 12:34 UTC. From
> 16:35 UTC its enrichment worker failed about 944 logins an hour (64k `auth.login_failed` rows,
> about two thirds of all prod API traffic), and PartsBazar360's Omni-backed enrichment stalled.
> The global throttle (1,000 an hour per IP) never stopped it.
> With user approval, PartsBazar360 got its own service account,
> **API - PartsBazar360 Bridge (service)** (user `6b618daa-a92e-4102-b49b-28ccecd8c245`). It is a
> copy of this account's `user_roles` and `organization_members` rows (same
> `api_published_listings_reader` role, viewer in the Super Admin workspace, `store_access_all`).
> It has a random 48-character password, bcrypt cost 12, and an `auth.service_account_created`
> audit row. The credential is only in `/home/ubuntu/.config/realtrack/pb360-service-20261219.env`
> (mode `0600`) on the Omni host and in PartsBazar360's `.env`. The previous `.env` was kept as
> `.env.bak-pre-omni-svc-20261219`. After the PartsBazar360 `worker` and `api` were recreated, login
> returned 201, `/auth/me` returned the reader role, and the failed logins stopped (2026-12-19 12:44 UTC).
> This reader account is unchanged and is still used by the external Python clients.
> **Before rotating either account, find every consumer first** (successful-login IPs in
> `audit_logs`) and update them in the same change.

> **Outdated credentials — verified 2026-11-05:** With explicit user approval,
> the documented reader login below was tested against production and returned
> HTTP 401. The account exists and is active, with no password-change-required
> flag. Treat the credential examples below as historical; obtain the current
> credential from an approved secret source. No reset or access change was made
> during the [US reconciliation verification](PRIMEMOTIVE_US_RECONCILIATION_2026-11-05.md).

Read-only access to the live eBay listing mirror (`ebay_published_listings`, synced from
eBay by `PublishedListingsSyncService`). Nothing else.

| | |
|---|---|
| Base URL | `https://app.omnicoreholding.com/api` |
| Email | `api-published-listings@realtrack.local` |
| Password | `Ebay$321` |
| Role | `api_published_listings_reader` (custom, non-system) |
| Permissions | `published_listings.view` was confirmed before the Primemotive integration work. Migration `1791200000000-PrimemotiveExternalApiPermissions` grants `published_listings.external_feed` and `published_listings.sales.notify` to this custom role when deployed and when the role exists; verify the effective permissions through `GET /api/auth/me`. |
| Store scope | **Default API results: Blackline + Salvage only** (`listingStatus=active` and `quantityAvailable > 0` — hard rule). Pass `storeSlug=all` or an explicit `storeId` to override stores. Account still has `storeAccessAll = true`. |
| Workspace | Member of the primary RealTrack organization (`3ed54be6-7138-4264-bd8b-73dfa9336245`) |

Rotate this password with `PATCH /api/rbac/users/:id/reset-password` (requires
`users.reset_password`) if it's ever shared beyond its intended integration, and update this
doc.

## Getting an auth token

Same login flow as any user — POST credentials, get back a bearer JWT (24h expiry per
`JWT_EXPIRY_SECONDS`).

```bash
curl -s -X POST https://app.omnicoreholding.com/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"api-published-listings@realtrack.local","password":"Ebay$321"}'
```

Response:

```json
{
  "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "user": {
    "id": "2697aa94-2061-4cbd-a414-6b2bd4d63e6e",
    "email": "api-published-listings@realtrack.local",
    "name": "API - Published Listings Reader",
    "role": "viewer"
  }
}
```

> The `role` field on the login response is a legacy display value and reads `viewer` — the
> **actual enforced permission set** comes from the RBAC role assignment, not this field. Confirm
> the real scope with `GET /api/auth/me`:

```bash
curl -s https://app.omnicoreholding.com/api/auth/me \
  -H "Authorization: Bearer $TOKEN"
```

```json
{
  "user": {
    "id": "2697aa94-2061-4cbd-a414-6b2bd4d63e6e",
    "email": "api-published-listings@realtrack.local",
    "roleSlug": "api_published_listings_reader",
    "roleName": "API - Published Listings Reader",
    "permissions": ["published_listings.view"]
  },
  "organizations": [
    { "organizationId": "3ed54be6-7138-4264-bd8b-73dfa9336245", "name": "Super Admin", "role": "viewer" }
  ]
}
```

Every request below carries `-H "Authorization: Bearer $TOKEN"`.

## Connected stores (storeId values)

Prefer **`GET /api/published-listings/stores`** (reader-safe) for live discovery.
Static reference table (also includes stores that still need `stores.view` via
`GET /api/stores`):

| storeId | Store name | Notes |
|---|---|---|
| `d16199c4-55b5-429e-ad27-892bed94e00d` | BLACKLINEAUTOPARTS | Marketplace priority (`storeSlug=blackline`) |
| `3b84b063-3811-481f-a61d-f7846a03558f` | US SalvageA / K. Salvage Auto Parts (active) | Marketplace priority (`storeSlug=salvagea`) |
| `eed3dbd6-9967-43ac-ad4e-6d5081cfb9b0` | K. Salvage Auto Parts (legacy duplicate) | **Disabled** connection — do not use |
| `79f249a5-31e0-42a8-978c-a99b0665c61b` | All About Mercedes | |
| `fa528c8a-f249-4816-94f6-f2ce8b932449` | B.JLRWORLD | |
| `5fc75f19-31f3-44e4-b1ae-6545055f7945` | K. Brit Auto Depot - UK | |
| `65aff8ec-21ee-460f-af17-20daa0b843c1` | K. Euro Japan Auto Parts | |
| `cc658cc0-ab21-4519-9f06-4aea8ff6a809` | K. Salvage Dismantlers - DE | |
| `7658e52e-4dd6-48a7-ad78-6933630bdac7` | K. Southern Cross Auto Parts - AU | |
| `cfcc4a9c-c41b-4166-ab41-989c00a6fad1` | Primemotive | |
| `8d7d8b23-d769-4ed5-91e2-e26d14a45215` | VW & RR | |
| `70ad5c44-6424-4998-815c-99adf28c2487` | eBay store | |

`storeAccessAll = true` on the reader account — store scoping is by query filters,
not by assignment rows.

## Endpoints

### 0. Store discovery + sync health (reader-safe)

```
GET /api/published-listings/stores
GET /api/published-listings/sync-status
```

```bash
curl -s "https://app.omnicoreholding.com/api/published-listings/stores" \
  -H "Authorization: Bearer $TOKEN"
curl -s "https://app.omnicoreholding.com/api/published-listings/sync-status" \
  -H "Authorization: Bearer $TOKEN"
```

`stores` returns `{ items: [{ storeId, storeSlug, name, activeListingCount, endedListingCount, lastSyncedAt, syncStatus, … }] }`.
`sync-status` returns org-wide `globalActiveCount` plus per-store
`activeCount` / `endedCount` / `lastSuccessAt` / `lastError` / `healthFlags`
(`store_sync_failed`, `sync_stale`, `empty_active_mirror`).

List + detail endpoints support the same filters/pagination — `page` (default 1), `limit` (default 50, max
200), plus `storeId`, `offerId`, `ebayAccountId`, `marketplaceId`, `status`, `search`, etc.
(full filter list in `PublishedListingsQueryDto`).

> **Status enum (lowercase, case-sensitive):** `active` (default) | `ended` |
> `out_of_stock` | `unknown` | `all`. Pagination is stable (`sort` + `id` tie-break).
> Max `limit` is **200**. Sustained detail fetching for catalog seed is expected;
> respect HTTP **429** with backoff.

> Default behavior: if you omit filters, the API returns only:
> - **Stores:** [salvagea](https://www.ebay.com/str/salvagea) + [blacklineusedautoparts](https://www.ebay.com/str/blacklineusedautoparts)
>   (`storeSlug` defaults to `salvagea,blackline`; override with `?storeSlug=all` or `?storeId=…`)
> - **Status:** `listingStatus = active` from the latest successful live Trading sync
>   on an **active** eBay connection (hard gate)
> - **Quantity:** `quantityAvailable > 0` (buyable / in-stock only) — **hard rule** for
>   `status=active` (default). `quantityMin=0` / `lowStock=out` cannot override this.
>
> Pass `status=out_of_stock` for zero-quantity live offers, or `status=all` for ended /
> out-of-stock / stale mirror rows.
>
> Filter by eBay storefront slug (multi-store):
> `?storeSlug=salvagea,blackline` or `?storeSlug=salvagea,blacklineusedautoparts`
>
> | storeSlug | Omni Core store | eBay storefront |
> |---|---|---|
> | `salvagea` / `salvage` | `3b84b063-3811-481f-a61d-f7846a03558f` (active K. Salvage Auto Parts) | https://www.ebay.com/str/salvagea |
> | `blackline` / `blacklineusedautoparts` | `d16199c4-55b5-429e-ad27-892bed94e00d` (BLACKLINEAUTOPARTS) | https://www.ebay.com/str/blacklineusedautoparts |
>
> Do **not** use storeId `eed3dbd6-…` for Salvage — that row belongs to a **disabled**
> duplicate connection and is excluded by the active-connection hard gate.

### 1. List published listings, paginated

```
GET /api/published-listings?page={page}&limit={limit}
```

```bash
curl -s "https://app.omnicoreholding.com/api/published-listings?page=1&limit=3" \
  -H "Authorization: Bearer $TOKEN"
```

Verified response (production, 2026-07-20 — **active** total ≈ 421,561; `status=all` ≈ 442,125):

```json
{
  "items": [
    {
      "id": "4f7c7812-dfa4-46a2-8439-1019280a6b4d",
      "organizationId": "3ed54be6-7138-4264-bd8b-73dfa9336245",
      "storeId": "fd26d027-2de7-473f-b521-8e34eed346ef",
      "marketplaceId": "EBAY_MOTORS_US",
      "ebayItemId": "398098611417",
      "offerId": null,
      "sku": "BMW-35i-2687-AI-K",
      "title": "BMW 335i Heater Duct 51477133720 OEM Used",
      "price": "154.99",
      "currency": "USD",
      "quantityAvailable": 1,
      "listingStatus": "active",
      "listingUrl": "https://www.ebay.com/itm/.../398098611417",
      "imageUrls": [
        "https://i.ebayimg.com/images/g/.../s-l1600.jpg",
        "https://i.ebayimg.com/images/g/.../s-l1600.jpg"
      ],
      "compatibility": {
        "compatibleProducts": [
          {
            "compatibilityProperties": [
              { "name": "Year", "value": "2011" },
              { "name": "Make", "value": "BMW" },
              { "name": "Model", "value": "335i" }
            ]
          }
        ]
      }
    }
  ],
  "total": 421561,
  "page": 1,
  "limit": 3
}
```

> `compatibility` may be `null` until enrichment finishes for that row. `imageUrls` is the **full gallery** once GetItem/Browse backfill has run for that listing; until then it may briefly hold only the Trading `GalleryURL` thumbnail. Sync never shrinks a multi-image gallery back to one URL.
> Detail responses (`GET /api/published-listings/:id` and store-scoped detail) also include
> `descriptionHtml` / `descriptionText`, ordered `images[]`, `brand` / `mpn` / `oeNumbers`,
> and optional `salvageDetails` derived from item specifics.
>
> When `PUBLISHED_LISTINGS_ON_DEMAND_ENRICH=1` is enabled on the API, thin detail rows are
> backfilled from Browse (+ optional public `listingUrl` scrape if
> `PUBLISHED_LISTINGS_SCRAPE_ENRICH=1`) and persisted — without Trading GetItem. List endpoints
> stay slim and do not scrape. Rows whose `listingUrl` is on a non-English host
> (`ebay.de` / `ebay.fr` / …) are also treated as thin: enrichment rewrites title,
> description, and `listingUrl` to the English `ebay.com` view.
>
> **Bulk English backfill (list API):** `scripts/backfill-published-listings-english.cjs`
> (run inside the backend container) converts remaining EU-host rows for SalvageA then
> Blackline so PartsBazar360 list results are English without waiting on detail fetches.
> Check progress: `docker exec realtrackapp-backend-1 tail -f /tmp/english-backfill.log`.

`page=2&limit=3` returns the next 3 distinct rows (verified — no overlap with page 1).

### 2. Filter by storeId, paginated

```
GET /api/published-listings?storeId={storeId}&page={page}&limit={limit}
```

```bash
curl -s "https://app.omnicoreholding.com/api/published-listings?storeId=3b84b063-3811-481f-a61d-f7846a03558f&page=1&limit=3" \
  -H "Authorization: Bearer $TOKEN"
```

Verified: every returned item's `storeId` matches the filter (US SalvageA /
`3b84b063-…`). Prefer this storeId over the disabled legacy Salvage duplicate
(`eed3dbd6-…`).

```json
{
  "items": [
    { "id": "...", "storeId": "3b84b063-3811-481f-a61d-f7846a03558f", "listingStatus": "active", "title": "..." },
    { "...": "2 more, same storeId" }
  ],
  "total": 0,
  "page": 1,
  "limit": 3
}
```

> `total` is the live hard-gated active count for that store. Use
> `GET /api/published-listings/sync-status` when a marketplace store unexpectedly
> returns `0` — look for `empty_active_mirror` / `store_sync_failed`.

There's also a store-first route with the same filtering/pagination, scoped by path segment
instead of query param:

```
GET /api/stores/{storeId}/listings/published?page={page}&limit={limit}
```

Identical result shape and totals — scoped by path `storeId`.
It additionally 404s if you request `GET /api/stores/{storeId}/listings/published/{id}` for
an `id` that belongs to a *different* store, as a safety check.

### 3. Filter by offerId, paginated

```
GET /api/published-listings?offerId={offerId}&page={page}&limit={limit}
```

`offerId` is the eBay Inventory API offer identifier (present on listings synced via the
Inventory API path; legacy Trading-API-synced listings have `offerId: null` and can only be
found by `sku`, `ebayItemId`, or `search`).

```bash
curl -s "https://app.omnicoreholding.com/api/published-listings?offerId=113819855011&page=1&limit=5" \
  -H "Authorization: Bearer $TOKEN"
```

Verified — exact match, `total: 1`:

```json
{
  "items": [
    {
      "id": "a0b57da6-fee7-4ad4-bf0e-20ae5e74ccf4",
      "offerId": "113819855011",
      "storeId": "8d7d8b23-d769-4ed5-91e2-e26d14a45215",
      "title": "2015 Jeep Cherokee Junction Block Cover Gebraucht OEM 68202821AA"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 5
}
```

`offerId` support was added in this session (`backend/src/published-listings/dto/published-listings.dto.ts`,
`services/published-listings.service.ts`) — it didn't exist before; `storeId` filtering was
added in an earlier session. Both are deployed and live as of this writing.

### 4. Trading API enrichment (on-demand)

Fetches full eBay Trading API data for a listing — all gallery images, complete vehicle
compatibility, styled HTML description, and item specifics (MPN, OE/OEM). Returns cached
data (<7 days) or calls eBay Trading API on cache miss (~1.7s). Budget: 4,500 calls/day.

```
GET /api/published-listings/:id/trading-enrichment
```

Query params: `force=true` to bypass cache.

```bash
curl -s "https://app.omnicoreholding.com/api/published-listings/$LISTING_ID/trading-enrichment" \
  -H "Authorization: Bearer $TOKEN"
```

Response (verified 2026-07-29):

```json
{
  "data": {
    "enrichedAt": "2026-07-28T23:32:23.960Z",
    "source": "trading_api",
    "imageUrls": ["https://images.gridxconnect.io/.../10_81fc922b.jpg", "..."],
    "compatibility": {
      "compatibleProducts": [
        {
          "compatibilityProperties": [
            { "name": "Year", "value": "2007" },
            { "name": "Make", "value": "Mercedes-Benz" },
            { "name": "Model", "value": "C350" },
            { "name": "Trim", "value": "4Matic Sedan 4-Door" },
            { "name": "Engine", "value": "3.5L 3498CC V6 GAS DOHC Naturally Aspirated" }
          ]
        }
      ]
    },
    "description": "<style>:root{--primary-black:...</style><div class=\"wrapper\">...</div>",
    "itemSpecifics": {
      "Brand": ["Mercedes-Benz"],
      "Manufacturer Part Number": ["A2045461243"],
      "OE/OEM Part Number": ["A2045461243"],
      "Type": ["Abs Sensor Bracket"],
      "Placement on Vehicle": ["Rear Right"]
    }
  },
  "cached": true,
  "budget": { "used": 41, "remaining": 4459, "limit": 4500, "resetDate": "2026-07-28" }
}
```

### 5. Trading enrichment budget check

```bash
curl -s "https://app.omnicoreholding.com/api/published-listings/trading-enrichment/budget" \
  -H "Authorization: Bearer $TOKEN"
```

Returns `{ "used": 41, "remaining": 4459, "limit": 4500, "resetDate": "2026-07-28" }`.

### 6. Batch pre-enrichment (requires `published_listings.sync`)

```bash
curl -s -X POST "https://app.omnicoreholding.com/api/published-listings/trading-enrichment/batch" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"listingIds": ["uuid-1", "uuid-2"], "force": false}'
```

Returns `{ "enriched": 2, "skipped": 0, "failed": 0 }`.

> The service account (`api_published_listings_reader` role) has `published_listings.view`
> only — single-listing enrichment and budget check work. Batch pre-enrichment requires
> `published_listings.sync` (grant via `POST /api/rbac/roles/:id/permissions` if needed).
> Full integration guide: `docs/integrations/partsbazar360-trading-enrichment.md`

## What it cannot do (verified)

| Call | Result |
|---|---|
| `GET /api/listings` | `403 {"message":"Insufficient permissions"}` |
| `GET /api/dashboard/summary` | `403 {"message":"Insufficient permissions"}` |
| `PATCH /api/published-listings/:id` (revise price/etc.) | `403 {"message":"Insufficient permissions"}` |
| No `Authorization` header | `401 {"message":"Unauthorized"}` |

## How it was created

The admin API only lets you assign the 10 built-in system role slugs to a user
(`POST /api/rbac/users`, `PATCH /api/rbac/users/:id/role` both validate `roleSlug` against
`ROLE_SLUG_VALUES`). Custom roles can be created and given permissions through the API, but
attaching one to a user currently requires a direct `user_roles` update — there's no admin
endpoint for it. Steps used:

1. `POST /api/rbac/roles` — create the custom role `api_published_listings_reader`
   (`roles.create`).
2. `POST /api/rbac/roles/:id/permissions` — set its permission list to just
   `["published_listings.view"]` (`roles.assign_permissions`).
3. `POST /api/rbac/users` — create the user with a placeholder system `roleSlug` (e.g.
   `viewer`), since the DTO requires one.
4. Reassign it directly in the DB: `UPDATE user_roles SET "roleId" = '<custom role id>'
   WHERE "userId" = '<user id>'`. There must be exactly **one** row in `user_roles` for the
   user — `RbacService.getPermissionKeysForUser` unions permissions across *all* of a user's
   role assignments, not just the primary one, so a leftover placeholder-role row would leak
   extra permissions back in.
5. `POST /api/store-access/access-all/:userId {"enabled": true}` (`stores.access_all_manage`)
   — grants store-scoped read access across all connected stores.
6. New users get auto-provisioned into their own solo organization on first
   `resolveOrganizationId` call unless already a member of one — move the
   `organization_members` row to the real shared workspace (and drop the empty
   auto-created org) so the account resolves the right org by default instead of
   returning empty results or a "not a member" error.
7. Password/hash updates were applied directly via SQL (`UPDATE users SET "passwordHash" =
   '<bcrypt hash>'`) rather than the reset-password endpoint in one instance — see gotcha
   below.

### Gotchas hit while setting this up

- **Shell-quoting `$` in bcrypt hashes / passwords over nested SSH+bash.** A bcrypt hash looks
  like `$2b$12$...` — inside a double-quoted string in bash, `$2b`, `$12` etc. are parsed as
  (empty, unset) variable references and silently stripped, corrupting the hash. Same risk for
  a password containing `$` (like this account's `Ebay$321`) passed through more than one shell
  layer. Fix: never inline secrets containing `$` in a double-quoted shell string — write them
  to a file (SQL script, JSON body) and execute/pipe that instead of interpolating inline.
- **A stale local dev stack can silently intercept `localhost:<port>` tunnels.** While setting
  this up, a full local Docker Compose stack for this same app (from an earlier, unrelated
  local-testing attempt) was running in the background on this workstation, bound to the same
  ports (`4191`, `5432`, etc.) used for an SSH port-forward to the real production host. Every
  request "worked" and returned self-consistent-looking data — because it was hitting a
  completely separate local database with its own seeded users, not production — which looked
  exactly like data corruption/caching bugs until traced down. Lesson: when tunneling to a
  remote host for testing, either use a non-default local port, or verify you're talking to the
  right target by running the request through `ssh ... "curl http://<container-ip>:<port>/..."`
  (executed remotely) rather than trusting a local port-forward blindly, especially after any
  local Docker activity earlier in the session.

### Known gap

There's no first-class "attach a custom role to a user" or "create API-only account" admin
endpoint — step 4 above needs direct DB access. If more of these accounts get created, worth
adding `PATCH /api/rbac/users/:id/role` support for custom role slugs (drop the
`@IsIn(ROLE_SLUG_VALUES)` restriction and validate against the `roles` table instead).
