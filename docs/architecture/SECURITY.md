# Security

Local PIM draft batches require both catalog access and published-listing access. Staging and disposition changes require catalog update permission. Historical sales aggregates additionally require `orders.view` and contain only prices, currency, counts and latest order date. All reads and writes verify store access and organization membership.

**PIM access.** PIM routes use JWT and permission guards with explicit organization membership. Stock results observe warehouse assignments. Store reconciliation observes both organization membership and store access. The connector endpoint uses its own permission and stores an opaque event ID, an inquiry part number and optionally decoded make, model and year.


**Operational credential rotation (2026-11-05):** The API Published Listings
Reader password was reset with explicit user approval. A server-generated
credential is held only in protected server environment storage; bcrypt cost
12, a compare-and-swap password update, and a transactional system audit entry
were used. Roles/permissions and activation flags were preserved. Authenticated
listing and dedicated feed checks passed. The earlier documentation password
is historical and invalid. See the [operational record](../operations/PRIMEMOTIVE_US_RECONCILIATION_2026-11-05.md).

**MotoArk lifecycle (deployed 2026-11-03):** The new lifecycle adapter
uses separate signing credentials, atomic organization/event uniqueness and
payload-conflict detection, per-order locking/version checks, and scoped
inventory mappings. Physical returns require additional permissions and
non-sellable quarantine before inspection. Generic order/stock mutations
cannot bypass MotoArk balances. Listing callbacks require an explicit
organization/store scope and preserve per-listing delivery order; receivers
must reject stale revisions. The distinct lifecycle key is configured, the
legacy sales key was preserved, and no secret value was displayed. See
[implementation and remaining rollout dependencies](MOTOARK_ORDER_LIFECYCLE.md).

> Fashion completion candidate (2026-09-09): see docs/architecture/FASHION_WORKSPACE_COMPLETION.md for route/API changes, scoped services, password_change_required migration and seed variable names, test evidence, deployment procedure, and explicitly unimplemented requirements. This candidate is not yet deployed.

> **Source**: Consolidated from `docs/operations/security-checklist.md` (60 lines) and security sections of `docs/RBAC_AND_SECURITY.md` — 2026-05-29.
> For the auth/RBAC architecture, see [AUTH_RBAC.md](AUTH_RBAC.md).
> For known risks, see [/docs/context/KNOWN_ISSUES.md](../context/KNOWN_ISSUES.md).

---

## Security Model

### Authentication

- JWT Bearer tokens via Passport JWT
- Passwords hashed with bcrypt (12 salt rounds)
- Global `JwtAuthGuard` protects all routes; `@Public()` opts out
- Frontend stores JWT in `localStorage` (`mk_auth_token`)

The public `/api/storage/napa-image/:imageId` route is intentionally limited to
numeric Genuine Parts image IDs. It always fetches from the fixed NAPA Online
host, restricts the requested preset to three known values, limits image size,
and rejects redirects and non-image content. It is not a general URL proxy.

### Authorization

- RBAC with 10 system roles and ~90 permissions (`module.action` format)
- Global `PermissionsGuard` enforces `@RequirePermissions()` decorators
- Source of truth: `backend/src/rbac/permission-registry.ts`
- Super-admin-only features: client settings, role management, feature-flag management
- **Publish policy (2026-08-08):** all publish permissions are granted to every human role, and `store_access_all` is enabled for all active users on US production — any authenticated user can publish any listing to any store. `listings.delete` / `listings.price_override` remain restricted. See [AUTH_RBAC.md → Publish policy](AUTH_RBAC.md#publish-policy). This is a deliberate business decision, not least-privilege; reassess if tenant isolation is introduced.

### Rate Limiting

`UserThrottlerGuard` (`common/guards/user-throttler.guard.ts`): 10/s, 100/min, 1000/hr per client — applied globally.
It runs before `JwtAuthGuard`, so for ordinary requests the bucket is the client IP (the `user:<id>`
branch only applies when something set `request.user` earlier).

**Client IP (since 2026-12-19).** Every IP the backend uses for limits and audit rows comes from
`clientIp(req)` (`common/http/client-ip.ts`) = Express `req.ip` with `trust proxy` set in `main.ts`
(`TRUST_PROXY`, default `loopback, linklocal, uniquelocal`). Production path: host nginx appends
`$remote_addr` to `X-Forwarded-For` and reaches the backend through Docker's port proxy, so the socket
address is the compose gateway (172.19.0.1, private, trusted) and `req.ip` is the address nginx
appended. Values a client puts in `X-Forwarded-For` itself sit left of that and are ignored. Before
this, the guard and `AuthAuditService` took the *first* `X-Forwarded-For` value, so a client could
pick its own rate-limit bucket and audit IP. `TRUST_PROXY=true` is refused (warning, default used).
In-process MCP calls come from 127.0.0.1 (trusted) with the caller's resolved IP, or
`mcp-run:<userId>` for action runs, in `X-Forwarded-For`; that value becomes `req.ip`, so MCP keeps
its own buckets.

Residual: the backend port 4191 is published on `0.0.0.0` on the prod host. Docker's port proxy hides
the real source, so if that port were ever reachable from outside (today the security group blocks
it), a direct caller could set `X-Forwarded-For`. Binding it to `127.0.0.1` would close that.

**Failed-login lockout (since 2026-12-19).** `LoginAttemptLimiterService` (`auth/login-attempt-limiter.service.ts`),
state in Redis (`auth:login-fail:<hash>`, `auth:login-lock:<hash>`, hash = sha256 of IP + lowercased email):
after `LOGIN_MAX_FAILURES` (5) failed logins from one client IP for one email within
`LOGIN_FAILURE_WINDOW_SECONDS` (900), that IP + email pair is locked for one full window.
`POST /api/auth/login` then answers **429** with `Retry-After` (seconds left) and
`{ message, retryAfterSeconds }`, without checking the password. A successful login clears the
counter. Audit: each checked failure still writes `auth.login_failed`; the failure that starts the
lock carries `lockout: true, failures, lockedForSeconds`; refused requests write nothing (at most 5
rows per pair per window). Redis errors fail open (logged). Added after the PartsBazar360 worker
looped on a stale password for 3 days (~944 failed logins/hour, under the global throttler limits).
Not covered: one email attacked from many IPs (each IP gets its own 5 tries).

### Input Validation

Global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`). DTOs use `class-validator`. Raw body preserved for webhook HMAC verification.

### CORS

Configured from `CORS_ORIGIN` (comma-separated) or built-in defaults:
- `http://localhost:3911` (Vite dev)
- `http://localhost:8050` (Docker frontend)
- `https://app.omnicoreholding.com`
- `http://app.omnicoreholding.com`

### Password Security

- bcrypt with 12 salt rounds
- `passwordHash` column with `select: false` (never returned in queries)
- `bcrypt.compare()` for verification

---

## Pre-Deploy Security Checklist

Run before every production deployment.

### Secrets & Config

- [ ] `JWT_SECRET` is a strong random value, unique per environment, not the placeholder. Rotating it invalidates all existing tokens.
- [ ] DB credentials changed from defaults (`postgres/postgres`).
- [ ] `REDIS_PASSWORD` set if Redis is network-reachable.
- [ ] `OPENAI_API_KEY`, eBay creds, AWS keys provided via env/secret store — never committed. `.env` is gitignored.
- [ ] No secret values pasted into docs, logs, or commit messages.

### Database

- [ ] `DB_SYNCHRONIZE=false` (schema only via reviewed migrations).
- [ ] Postgres not exposed publicly (bind to internal network / firewall the external port).
- [ ] Backups taken before risky migrations.

### AuthN / AuthZ

- [ ] Global guard stack intact: `UserThrottlerGuard` → `JwtAuthGuard` → `PermissionsGuard` (`app.module.ts`).
- [ ] Client IPs come from `clientIp(req)` / `req.ip` (Express `trust proxy`), never the raw `X-Forwarded-For` header.
- [ ] New endpoints carry `@RequirePermissions(...)`; `@Public()` used only where intended (login, register, health, branding, OAuth callback, webhooks).
- [ ] New permissions registered in `rbac/permission-registry.ts`.
- [ ] Super-admin-only areas (client settings, role mgmt) verified gated.
- [ ] Frontend `ProtectedRoute` permission props match backend permissions.

### Transport / Network

- [ ] HTTPS terminated at the proxy for the public host.
- [ ] `CORS_ORIGIN` restricted to known origins (no `*`).
- [ ] Rate limiting (Throttler) tuned for traffic.

### Input / Data Handling

- [ ] Global `ValidationPipe` strict mode on (`forbidNonWhitelisted`).
- [ ] DTOs validate all external input (`class-validator`).
- [ ] File uploads constrained (type/size) and stored in S3, not served from app.
- [ ] Webhook endpoints verify HMAC (raw body preserved in `main.ts`).
- [ ] User-supplied HTML sanitized on the frontend (`dompurify`, `lib/sanitize.ts`).

### Integrations

- [ ] eBay tokens stored encrypted; refresh path tested (`integrations/ebay/`).
- [ ] `EBAY_ENVIRONMENT` correct (`SANDBOX` vs `PRODUCTION`).
- [ ] S3 bucket policy least-privilege; presigned URLs short-lived.

The Primemotive feed is JWT-protected by `published_listings.external_feed` and
constrained server-side to the authenticated organization's Primemotive store,
non-empty eBay item IDs, and database-active rows. It does not filter make by
item specifics; MotoArk applies its own target-product rules. It reads the
RealTrackApp database mirror and does not
query eBay per request. CSV export is a separate endpoint guarded by
`published_listings.export`; external integrations that need only this scoped
feed should use `/api/published-listings/primemotive`. Primemotive sale reports
require `published_listings.sales.notify` and a timestamped HMAC verified
against the raw body; `PRIMEMOTIVE_SALES_WEBHOOK_SECRET` is environment-only.
Outbound listing-change webhooks are signed with
`PRIMEMOTIVE_LISTING_WEBHOOK_SECRET`; the callback URL is environment
configuration, and delivery failures remain in the transactional outbox for
retry. Both secrets must remain outside source control.

---

## Outstanding Security Gaps

- Legacy automotive rows still use nullable tenancy columns. Access is now
  restricted to members of one configured legacy organization, but a future
  reviewed data migration should backfill ownership and make the columns
  non-null where operationally possible.
- No refresh-token rotation; access tokens remain valid until expiry unless
  their `jti` is revoked on logout.
- eBay OAuth token refresh remains dependent on live provider behavior.

Tracked in: [/docs/context/KNOWN_ISSUES.md](../context/KNOWN_ISSUES.md).

---

## Image decompression limits

ImageProcessorService.convertBufferToWebp keeps its standard 4096 × 4096 pixel ceiling. The Fashion catalogue import uses an explicit 25,000,000-pixel ceiling with the existing 25 MB source-image byte cap before resizing to at most 2048 pixels and WebP quality 85. This scoped override only accepts the observed 5712 × 4284 export photos; all other image workflows retain the default ceiling.

## Sensitive Environment Variables

| Variable | Security Level | Notes |
|----------|---------------|-------|
| `JWT_SECRET` | Critical | Strong random string, never commit |
| `DB_PASSWORD` | Critical | Change from default `postgres` |
| `REDIS_PASSWORD` | High | If set, used for auth |
| `EBAY_CLIENT_SECRET` | Critical | eBay API secret |
| `EBAY_DEV_ID` | Critical | eBay developer ID |
| `OPENAI_API_KEY` | High | OpenAI API access |
| `AWS_SECRET_ACCESS_KEY` | Critical | S3 access |
| `SELLERPUNDIT_EMAIL`, `SELLERPUNDIT_PASSWORD` | High | SellerPundit credentials |

---

*Consolidated & reorganized: 2026-06-06.*

## Fashion isolation and authenticity controls (2026-09-09)

Fashion access is denied at login and at every controller through fashion.access and more specific Fashion permissions. Organization and store checks are performed server-side; vertical values from the browser are not trusted to grant access. eBay OAuth state carries the vertical, new Fashion stores are tagged Fashion, and the callback rejects a seller account already connected in the workspace so one seller cannot be reused across verticals.

Fashion review evidence is stored as private object keys in fashion_reviews and omitted from listing/catalog responses. Approval requires an explicit authenticityConfirmed=true. Publish projection blocks any Fashion product that is not approved, including quarantined products. Quarantine is local and fail-closed: the current integration reports that a remote eBay takedown action is unavailable rather than claiming universal webhook or takedown support.

## Business & Industrial controls (2026-09-09)

B&I DTOs allowlist the explicit category family, measurable values with units,
inventory/lot relationships, testing evidence, restricted-category clearance,
compatibility claims, and shipping coverage. Private serialized numbers are
stored in `business_industrial_units` and public responses expose only optional
public serials. Review approval requires provenance, specifications, testing,
and (where applicable) restricted-category confirmation; publish validation
also requires a mapped eBay leaf category, shipping evidence, and a dedicated
B&I seller store.

Verified incidents are idempotent by organization and external event ID. They
quarantine local catalog/review state immediately. Tracked eBay Inventory API
offers are withdrawn and re-read until `UNPUBLISHED` is verified; missing,
unauthorized, or failed targets remain escalated with sanitized attempt history
and can be retried by an authorized B&I administrator. Release is blocked until
all remote targets are verified, and quarantined listings cannot be edited or
approved while locked.

B&I login accepts an explicit `vertical=business_industrial` assertion and the
server checks the matching permission before issuing a token. B&I account
creation is organization-scoped, assigns only B&I roles, requires a temporary
password change, and permits only dedicated B&I store assignments. Private
serial numbers are never returned from public listing responses.

### B&I image intake controls (2026-09-10)

Image intake jobs, groups, and assets are filtered by the resolved organization
on every request. Upload paths are normalized and reject traversal, absolute
paths, unsupported files, files over 25 MB, and runs over 5,000 images. Source
images are stored below a job-specific B&I S3 prefix rather than in the legacy
global Image Drive tables. The vision prompt forbids invented identifiers,
specifications, compatibility, certifications, conditions, and prices. eBay
categories are accepted only after Taxonomy confirms a leaf; otherwise the
group remains a manual-review item. Applying a group creates a draft only;
existing provenance/specification/testing approval and dedicated-store publish
gates still apply. A group linked to a draft rejects additional intake uploads
so its evidence cannot silently diverge from the catalog record.

Retries use a unique BullMQ attempt ID and process only `pending` or `failed`
groups. Completed, reviewable, and draft-created results are preserved,
preventing repeated AI cost and accidental replacement of reviewed evidence.
Manual listing DTOs cap image arrays at 24 validated HTTP(S) URLs.

Drive completion can refresh prices only from the shared eBay Browse and
pricing-analysis services; it never writes a zero price when evidence is
unavailable. The completion runner uses an existing authorized B&I admin user
identity and does not extract or create credentials. It creates drafts and
inventory projections but does not publish to eBay; provenance,
specification, testing, restricted-category, and dedicated-store gates remain
authoritative.

### Shared catalog controls (2026-09-12)

The Fashion and Business & Industrial catalog workspaces use a shared backend
service but retain vertical-specific edit/review/publish authorities. Search,
facets, suggestions, detail, bulk actions, and CSV export resolve the caller’s
organization before querying `catalog_products`, require the expected vertical,
limit team visibility to unassigned or caller-accessible teams, and filter
publication summaries/facets to accessible stores. Requested team filters and
store targets are rejected when unauthorized rather than silently broadened.

Inline updates delegate to the vertical service. Bulk delete is a soft-delete
lifecycle transition and fails closed for published, quarantined, or manual-review
records. The quick view never renders private review evidence or serialized
unit secrets. Fashion bulk publish requires approved products and dedicated
Fashion stores; B&I publish retains its existing compliance and incident gates.

## MCP connector controls (2026-12-07)

- `/api/mcp` takes only its own opaque OAuth tokens:
  - Stored hashed; access tokens last 1 hour and refresh tokens 30 days, rotated on use.
  - Re-checked on every request: the user is active, has no pending forced password change,
    and still holds `mcp.connect`.
- Authorization codes:
  - PKCE S256 is mandatory.
  - Codes are single use (Redis GET+DEL) and bound to the client and the redirect URI.
- Redirect URIs at dynamic registration are limited to `claude.ai`, `claude.com`, `chatgpt.com`,
  `chat.openai.com` and loopback, so an attacker cannot register a client that ships codes to
  their own host. Override with `MCP_OAUTH_REDIRECT_HOSTS`.
- The consent page:
  - Has no scripts, a `default-src 'none'` CSP and `X-Frame-Options: DENY`.
  - Shows the return host.
  - Audits `mcp.connect_login_failed`, `mcp.connect_denied` and `mcp.connect_approved`.
- Tools are read-only. They call the regular API in-process with a two-minute JWT for the
  user, so RBAC, workspace and store scoping, throttling and validation are unchanged.
- Credential-like fields are stripped from tool output at any depth. Orders embed the channel
  connection's encrypted tokens.
- Known exposure: orders and dashboard endpoints are not workspace-scoped. A connected user
  with `orders.view` lets the assistant read all orders, including buyer contact details.
  The consent page says so.

See [MCP_SERVER.md](MCP_SERVER.md).
