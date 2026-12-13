# MCP server for AI assistants (Claude, ChatGPT)

**Added:** 2026-12-07 · **Live on prod:** 2026-12-07 15:57 UTC (main `82e42dc3`) · **Code:** `backend/src/mcp/` · **Migration:** `1793000000000-McpOAuth`

Omni Core exposes a [Model Context Protocol](https://modelcontextprotocol.io) server so
an AI assistant can read the user's Omni Core data. A user adds the connector in the
assistant and then signs in with their Omni Core email and password on an Omni Core page.
The assistant never sees the password. It gets an OAuth token that acts as that user.

| | |
|---|---|
| MCP endpoint | `https://app.omnicoreholding.com/api/mcp` |
| Transport | Streamable HTTP. Responses are stateless JSON, so there is no SSE stream and no session id. `GET` and `DELETE` return 405. |
| Protocol versions | `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05` are accepted. The server answers with the version the client asked for, or with the newest. |
| Auth | OAuth 2.1 authorization code with PKCE `S256`, dynamic client registration (RFC 7591), rotating refresh tokens |
| Permission | `mcp.connect` ("Connect AI assistants"), default for `super_admin` and `admin` |
| Tools | Read-only. Each tool calls an existing `GET /api/...` route as the user. |

## Connecting

**Claude (claude.ai, Claude Desktop, Claude mobile):**
1. Go to Settings → Connectors → Add custom connector.
2. Enter the URL `https://app.omnicoreholding.com/api/mcp` and leave the OAuth client fields empty.
3. Click Connect. An Omni Core sign-in page opens. Sign in and allow.

**Claude Code:**

```
claude mcp add --transport http omni-core https://app.omnicoreholding.com/api/mcp
```

Then run `/mcp` and sign in. The loopback redirect is always allowed.

**ChatGPT:**
1. Go to Settings → Apps & Connectors → Advanced, and turn on developer mode.
2. Create a connector with the same URL and Authentication set to OAuth, then sign in.

The `search` and `fetch` tools have the shapes that ChatGPT's deep research and company
knowledge expect.

Other MCP clients that support remote servers with OAuth (Cursor, VS Code, MCP Inspector)
connect the same way.

## OAuth endpoints

| Path | Purpose |
|---|---|
| `GET /.well-known/oauth-protected-resource/api/mcp` (also without the suffix) | RFC 9728 metadata. Its `resource` is `<base>/api/mcp` and its `authorization_servers` is `[<base>]`. |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata. The issuer is `<base>`. |
| `POST /api/mcp/oauth/register` | RFC 7591 registration. Takes JSON and returns 201 with a `client_id`, plus a `client_secret` unless `token_endpoint_auth_method` is `none`. |
| `GET /api/mcp/oauth/authorize` | Server-rendered sign-in and consent page. No SPA is involved. |
| `POST /api/mcp/oauth/authorize` | Form submit. On success it returns 302 to the client's `redirect_uri` with `code`, `state` and `iss`. |
| `POST /api/mcp/oauth/token` | Handles the `authorization_code` and `refresh_token` grants. Accepts a form or JSON body. Client auth can be `none`, `client_secret_post` or `client_secret_basic`. |
| `POST /api/mcp/oauth/revoke` | RFC 7009. Revokes the whole grant, meaning every token of that connection. |

An unauthenticated `POST /api/mcp` returns 401 with
`WWW-Authenticate: Bearer resource_metadata="<base>/.well-known/oauth-protected-resource/api/mcp", scope="omni.read"`.
Clients start discovery from there.

`<base>` is set by `MCP_PUBLIC_BASE_URL`, falling back to `FRONTEND_BASE_URL`, then to
`https://app.omnicoreholding.com` in production. It cannot come from request headers,
because TLS ends at the host nginx and the backend only ever sees `http`.

The `/.well-known/oauth-*` paths are served at the site root. Two pieces make that work:
- In the backend, `main.ts` excludes these paths from the `api` prefix (`MCP_WELL_KNOWN_PATHS`).
- In the frontend image, `docker/nginx.conf` forwards them to the backend. Without that
  block, the SPA fallback would answer them with `index.html`.

## Security model

- **Tokens.** Tokens are opaque random strings: access tokens start with `omat_` and
  refresh tokens with `omrt_`. Only their sha256 is stored, in `mcp_oauth_tokens`. An access
  token lasts 1 hour and a refresh token 30 days. Each refresh rotates the refresh token, and
  a spent refresh token is refused.
  - These tokens are accepted only by `/api/mcp`.
  - The web app's JWTs are not accepted at `/api/mcp`, and MCP tokens are not accepted anywhere else.
- **Authorization codes.** Codes are stored in Redis (`mcp:oauth:code:<sha256>`, 10 minutes).
  Each code is redeemed once, with an atomic GET+DEL, and is bound to the client, the
  `redirect_uri` and the PKCE challenge.
- **Redirect URI allowlist.** Registration accepts https redirect URIs on `claude.ai`,
  `claude.com`, `chatgpt.com` and `chat.openai.com`, including their subdomains, as well as
  any loopback URI (`localhost`, `127.0.0.1`, `[::1]`).
  - This stops an attacker from registering a client that sends a user's code to their own site.
  - Override the list with `MCP_OAUTH_REDIRECT_HOSTS`, a comma-separated list where `*` means any https host.
  - The consent page always shows the host the user will be returned to.
- **Re-checked on every MCP request.** The token must be unexpired and unrevoked. The user
  must be active, must not have a pending forced password change, and must still hold
  `mcp.connect`. Removing the permission or deactivating the user cuts off existing
  connections on their next request.
- **Same permissions as the web app.** A tool call mints a two-minute JWT for the user and
  calls the regular API in-process at `http://127.0.0.1:$PORT/api` (override with
  `MCP_INTERNAL_API_BASE`). The global throttler, JWT guard, `PermissionsGuard`,
  workspace and store scoping, and the strict `ValidationPipe` all apply unchanged. That JWT
  never leaves the process.
- **Tool list.** `tools/list` only lists tools whose permissions the user holds.
- **Output filtering.** Before any result reaches the assistant:
  - Fields whose names look like credentials (`token`, `secret`, `password`, `encrypted`,
    `credential`, `apiKey`, …) are removed at any depth. Order responses, for example, embed
    the channel connection's encrypted tokens.
  - Long strings are shortened.
  - Each result is capped at 60,000 characters.
- **Consent page.** Served with `X-Frame-Options: DENY`, a `default-src 'none'` CSP and no
  scripts. Failed sign-ins (`mcp.connect_login_failed`), refusals (`mcp.connect_denied`) and
  approvals (`mcp.connect_approved`) are written to `audit_logs`. Tool calls are logged by
  `McpServerService` (tool name, user id, ok/error, duration).
- **Rate limits.** The OAuth endpoints use the global per-IP throttler. `POST /api/mcp` skips
  it, because each tool call is itself a throttled API request; the original
  `X-Forwarded-For` is passed on so the per-IP limit stays per client.

**What the assistant can see:**
- Order and dashboard data come from the existing endpoints, which are not workspace-scoped
  (see `docs/architecture/API_CONTRACTS.md`).
- A user with `orders.view` therefore exposes all orders, including buyer names, emails and
  addresses, to the assistant they connect.
- This is the same data the user sees in the web app. The consent page says that buyer
  details are included.

## Tools

All tools are annotated `readOnlyHint: true`. Where a tool needs more than one permission, it needs all of them.

| Tool | Calls | Needs |
|---|---|---|
| `whoami` | `GET /auth/me` | — |
| `get_dashboard` | `/dashboard/summary` + `/dashboard/kpis` | `dashboard.view` |
| `get_sales_report` | `/dashboard/sales` | `dashboard.view` |
| `search_catalog` | automotive: `/listings/search?vertical=automotive`; fashion / business_industrial: `/{fashion,business-industrial}/catalog/search` | `listings.view`, or `fashion.access` + `fashion.listings.view`, or `business_industrial.access` + `business_industrial.listings.view` (the vertical enum is filtered per user) |
| `get_catalog_item` | `/listings/:id` or `/{vertical}/catalog/products/:id` | as above |
| `list_orders`, `get_order`, `get_order_stats` | `/orders`, `/orders/:id`, `/orders/stats` (the `connection` object is dropped) | `orders.view` |
| `search_ebay_listings` | `/published-listings` (defaults: `status=active`, `storeSlug=all`) | `published_listings.view` |
| `get_ebay_listing` | `/published-listings/:id?includeCatalogData=true` | `published_listings.view` |
| `get_ebay_stores` | `/published-listings/stores` + `/summary` | `published_listings.view` |
| `get_stock_summary`, `search_stock`, `get_stock_item` | `/stock/summary`, `/stock/items`, `/stock/items/:id` | `stock.view` |
| `pim_overview`, `pim_aggregate`, `pim_search`, `pim_get_product` (2026-12-13) | `/pim/overview`, `/pim/aggregate`, `/pim/products?compact=true`, `/pim/products/:id` | `pim.view` |
| `search`, `fetch` | Searches catalog, eBay listings and orders together, then fetches by id (`catalog:<vertical>:<uuid>`, `ebay:<uuid>`, `order:<uuid>`) | any one of the above |

**Limits and argument checks:**
- Page sizes are capped at 50.
- Arguments are validated against each tool's JSON Schema (`mcp-args.ts`). Unknown keys, bad
  UUIDs and out-of-range values come back as `isError: true` tool results, so the model can retry.
- An API error (for example 403) is also returned as a tool error, with a hint.

**Endpoints deliberately left out:**
- `/published-listings/:id/trading-enrichment` spends the eBay Trading API budget.
- No write endpoint is exposed.
- `get_ebay_listing` (and `fetch` of an `ebay:` id) behaves like opening the listing in the
  web app. Prod sets `PUBLISHED_LISTINGS_ON_DEMAND_ENRICH=1`, so when the mirrored record is
  thin, the backend backfills it from the eBay Browse API and the public listing page and saves
  the result to the local mirror. Trading is skipped, and nothing changes on eBay.

## Operations

**Grant access.** Prod `super_admin` and `admin` are customized roles, so registry sync
does not add new permissions to them. Grant `mcp.connect` in the Roles UI, or with SQL:

```sql
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.slug IN ('super_admin', 'admin') AND p.key = 'mcp.connect'
ON CONFLICT DO NOTHING;
```

**See who is connected:**

```sql
SELECT u.email, c.client_name, t.created_at, t.last_used_at, t.expires_at
FROM mcp_oauth_tokens t
JOIN users u ON u.id = t.user_id
JOIN mcp_oauth_clients c ON c.client_id = t.client_id
WHERE t.kind = 'refresh' AND t.revoked_at IS NULL AND t.expires_at > now()
ORDER BY t.created_at DESC;
```

**Disconnect a user:**

```sql
UPDATE mcp_oauth_tokens SET revoked_at = now()
WHERE user_id = '<user uuid>' AND revoked_at IS NULL;
```

Removing `mcp.connect` from the user's role also blocks them immediately.

**Smoke test after a release:**

```
curl -s https://app.omnicoreholding.com/.well-known/oauth-authorization-server
curl -si -X POST https://app.omnicoreholding.com/api/mcp | grep -i www-authenticate
```

The first must return JSON, not `index.html`. The second must show `resource_metadata=`.

## Tests

`backend/src/mcp/mcp.spec.ts` runs the full flow against in-memory fakes for Postgres,
Redis and RBAC: discovery, the redirect allowlist, consent page, wrong password, missing
permission, PKCE, single-use codes, token exchange, initialize, the filtered tools/list,
tool calls with credential stripping, argument errors, refresh rotation, revocation and
confidential clients.

On 2026-12-07 the official `@modelcontextprotocol/sdk` 1.32.2 client also completed
discovery, registration, PKCE sign-in, token exchange, protocol `2025-11-25`, tools/list
and tool calls against a local copy of the module.
