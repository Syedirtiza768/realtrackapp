# MCP server for AI assistants (Claude, ChatGPT)

**Added:** 2026-12-07 · **Live on prod:** 2026-12-07 15:57 UTC (main `82e42dc3`) · **Per-user access, prompts, catalogue/PIM read tools, pictures, approval-gated actions:** live 2026-12-19 04:57 UTC (main `69bf4eb4`, images `mcp2-69bf4eb4-20261219`); actions ON since 2026-12-19 05:02 UTC (`MCP_ACTIONS_ENABLED=true`, `mcp.write` on `super_admin` and `admin`; `fashion_admin` added 2026-12-19 ~06:20 UTC by SQL and as a registry default) · **Code:** `backend/src/mcp/` · **Migration:** `1793000000000-McpOAuth`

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
| Permission | `mcp.connect` ("Connect AI assistants"), default for every built-in role since 2026-12-19 (customized roles need a grant) |
| Tools | Read tools call an existing `GET /api/...` route as the user. Action tools (2026-12-19) only prepare a change; the user approves it at `/ai-approvals` in the web app. |
| Prompts | Seven review templates (`prompts/list`, `prompts/get`), filtered by the user's permissions |
| Instructions | Written per user on `initialize`: who they are, their workspaces and stores, what they can and cannot read |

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

**What the assistant can see (2026-12-19):** exactly what the signed-in user sees in the
web app, decided by three things:
- **Permissions** decide which tools and prompts are listed and which API routes answer.
- **Workspaces** (`organization_members`) scope catalog, eBay listing, stock and PIM routes.
- **Store access** (`users.store_access_all`, `user_store_assignments`) now also scopes
  orders and dashboard numbers. A user with "all stores" sees every order. A user limited to
  assigned stores sees only orders whose `store_id` is one of them; orders with no store
  (240 historical eBay orders on prod on 2026-12-19) are hidden from them, and an order
  outside their stores answers 404 like a missing one. `get_dashboard` and
  `get_sales_report` count only their stores' sales, and listing counts cover listings in
  their stores plus catalog listings that are in no store. These rules are enforced by the
  API (`OrdersController`, `DashboardController`), so the web app follows them too.

Orders still include buyer names, emails and addresses for stores the user may see. The
consent page says so, and the per-user instructions tell the assistant to show them only
when asked.

## Per-user instructions, whoami and prompts (2026-12-19)

**Instructions.** `initialize` answers with instructions built for the signed-in user by
`buildInstructions` in `mcp-access.ts` (`McpAccessService.profile`):
- name, email and role, and that every tool is read-only (changes go through the web app);
- workspaces with their ids, and which one tools use by default;
- stores: "all N stores", "none assigned", or the assigned stores with ids (up to 25 listed);
- catalog verticals, and each data area the user can read with its tools;
- the areas their role does not include, with the permission that would open them, so the
  assistant explains the gap instead of guessing;
- how to work: overview tools first, page totals, currencies, ids and links, 403 handling.

If building the profile fails, a generic text is sent instead (`FALLBACK_INSTRUCTIONS`).

**whoami** returns `{ account, access }`: `account` is `GET /auth/me` (user, permissions,
workspaces), `access` is the same profile the instructions are built from (`allStores`,
`storeCount`, `stores`, `verticals`, `areas`, `unavailable`).

**Prompts** (`prompts/list`, `prompts/get`, in `mcp-prompts.ts`). Each prompt is listed only
when the user holds what it needs, and its steps name only tools that user can call.
Arguments are strings, checked before use (unknown or out-of-range values give JSON-RPC
error -32602).

| Prompt | Arguments | Listed when the user has |
|---|---|---|
| `business_briefing` | `days` (1-90, default 7) | any of `dashboard.view`, `orders.view`, `published_listings.view`, `stock.view` |
| `orders_needing_attention` | `olderThanDays` (1-60, default 2) | `orders.view` |
| `catalog_import_review` | `limit` (1-50, default 10) | `catalog.view`, `fashion.import` or `business_industrial.access` |
| `find_product` | `query` (required) | a catalog vertical, `published_listings.view`, `stock.view` or `pim.view` |
| `ebay_listing_health` | `store` (slugs) | `published_listings.view` |
| `stock_reorder_check` | `workspaceId` | `stock.view` |
| `pim_quality_review` | `brand` | `pim.view` |

`resources/list` and `resources/templates/list` answer with empty lists, because some
clients ask for them.

## Actions: enrichment, photos and publishing (2026-12-19)

The assistant can change data, but only like this:

1. **Two switches.** The connection must be approved with **"Also allow changes"** ticked on
   the sign-in page (OAuth scope `omni.write`; granted only if the user's role has
   `mcp.write`), and the server must run with `MCP_ACTIONS_ENABLED=true`. Without both,
   the action tools are not listed and nothing can be prepared.
2. **The assistant prepares, the user approves in the web app.** An action tool stores a
   plan and returns a preview plus a link to `https://<host>/ai-approvals/<id>`. The user
   opens it signed in, checks the counts, values, sample items and photos, and clicks
   *Approve and run* (or *Reject*). A plan expires after 30 minutes.
   - The approval routes refuse any JWT carrying the `mcp` claim, which every token
     `McpInternalApi` mints for assistant tool calls has. So the assistant can never approve,
     whatever text it reads.
   - The run executes the stored plan, not new arguments.
3. **Runs in the background as the user.** Approved plans go to the BullMQ queue
   `mcp-actions` (one run at a time, one active run per user). The runner:
   - re-checks that the user is active, still holds `mcp.connect` + `mcp.write`, and that the
     switch is on;
   - snapshots the item ids before the first change (a filter that grew more than 10% + 50
     since approval stops the run);
   - calls the regular API as the user with its own rate-limit bucket (`X-Forwarded-For:
     mcp-run:<user>`), one call per 800 ms, and waits on HTTP 429;
   - saves progress and resumes after a restart; publish chunks carry idempotency keys;
   - stops on 401/403 and on a publish refusal, and can be cancelled (`cancel_action` or the
     page's *Stop*).
4. **Hard limits.** No delete, end-listing, order, refund or message tools. At most 50,000
   items per selection, 5,000 per same-value edit, 1,000 per item-details approval, 20 items
   and 24 photos per photo proposal. Per item, a price change above
   `MCP_MAX_PRICE_CHANGE_PCT` (default 30%) is refused.
5. **Audit.** `mcp.connect_approved` records the granted scope; `mcp.action_approved`,
   `mcp.action_rejected` and `mcp.action_finished` go to `audit_logs`.

**Enrichment is done by the assistant, not by server AI keys** (user decision 2026-12-19).
The assistant looks at photos with `get_item_images`, reads the record, and stages its own
per-item values with `propose_item_details`. Publish Studio runs started by the assistant
always send `skipAi: true`; the server's Anthropic/OpenRouter enrichment paths
(Studio AI fixer, `/inventory/send-to-pipeline`, inline enrich) are not exposed.

**Photos.** `get_item_images` returns up to 6 photos as MCP image content, downscaled to JPEG
(512/1024/1600 px). It reads only Omni Core storage (via the public `/api/storage/serve`
route) and eBay image hosts; other URLs are listed but never fetched.
`propose_item_images` fetches candidate images at once (Omni Core storage, or public https
URLs through `safeDownload`: https only, every resolved address must be public, checked in
the socket's own DNS lookup, at most 3 checked redirects, 15 MB, 20 s), checks them with
sharp (JPEG/PNG/WebP, at least 500 px on the longest side), and stores them under the
catalogue mirror's naming `catalog-images/mcp/<vertical>/<item>/<sha256>.<ext>`. The approval
page shows them. **After approval every staged image gets the standard WebP variant job**
(`StorageService.queueVariantGeneration`: `_thumb/_sm/_medium/_lg`), then it is attached:
auto parts through `PATCH /inventory/listings/:id/images` (+ `/images/reorder` for
`position: "start"`), fashion and B&I through the product `PATCH` with the merged
`imageUrls` (at most 24). The fashion/B&I product routes store image URLs as given and
never queue variants themselves, which is why the run queues them explicitly.

| Tool | Kind | Calls after approval | Needs |
|---|---|---|---|
| `select_catalog_items` | prepare | — (saves a filter or up to 2,000 ids for 24 h) | a catalog vertical |
| `get_selection`, `get_action_status`, `list_publish_targets` | prepare | reads | as listed in code |
| `publish_catalog_items` | action | auto parts `POST /ebay/listings/publish-bulk`, B&I `POST /business-industrial/ebay/listings/publish-bulk` (500 per chunk); fashion `POST /fashion/publish-studio/runs` (5,000 per chunk, `skipAi`, live runs `confirmAuthenticity` + `authenticityChecked` from the assistant) | `ebay.publish` / `fashion.publish` / `business_industrial.publish` (+ view) |
| `update_catalog_items` | action | auto parts `GET` + `PUT /listings/:id` (version, checks `listings.revise` / `price_override`); fashion/B&I `PATCH /{vertical}/catalog/products/:id` | `listings.update` / `*.listings.update` |
| `propose_item_details` | action | same routes, each item its own values; fashion/B&I `verticalAttributes` are merged into the current ones (keys starting `_` cannot be set) | as above |
| `propose_item_images` | action | variant job + image routes above | as above |
| `propose_fitment` (2026-12-19, live 05:20 UTC) | action | `GET /catalog-products/:id` + `PATCH /catalog-products/:id {fitmentData, fitmentRows}` on the listing's linked catalogue product (merge: current `fitmentData` + `fitmentRows` + new rows, same make/model/year/trim/engine replaced; replace: whole list; at most 3,000 publishable rows). With `reviseLive: true`, then revises the product's live eBay listings as below | `listings.view` + `catalog.update` + `fitment.view` (+ `catalog.view` + `listings.revise` for `reviseLive`) |
| `revise_live_fitment` (2026-12-19) | action | per live listing, `POST /ebay-fitment/products/:id/revise {itemIds: [one]}` | `listings.view` + `catalog.view` + `listings.revise` |
| `apply_pim_suggestions` | action | `POST /pim/suggestions/apply` or `/reject` | `pim.view` + `pim.manage` |
| `cancel_action` | action | — | — |

| `add_to_store_list` (2026-12-21) | action | `POST /store-lists/:id/items`, at most 1,000 parts | `pim.claim` + `catalog.view`, `operate` on the store |
| `propose_store_content` (2026-12-21) | action | `POST /store-lists/:id/imports/:importId/apply` | `pim.claim` + `ebay.publish`, `operate` on the store |
| `publish_store_parts` (2026-12-21) | action | `POST /store-lists/:id/publish`, 25 parts per call, at most 100 per approval | as above |

Every write tool also needs the `omni.write` grant and `mcp.write`.

**Store workspace, every vertical (built 2026-12-25, not deployed).** `backend/src/mcp/mcp-store-desk-tools.ts`; rules in
[store-workspace.md](../product/store-workspace.md). A tool is offered to anyone who can open a workspace's stores
(`pim.claim`, or the Fashion or B&I store keys); the API then checks each capability. Reading:
`list_store_workspaces` (stores, and what the account may do there), `get_store_health` (score and findings),
`read_store_desk` (live listings, changes, orders, returns, questions, inbox, offers, watcher listings, feedback,
promotions, campaigns, payouts, money entries, selling limit). Actions, each approved in the web app:
`apply_store_health_action`, `answer_buyer_question`, `answer_best_offer`, `reply_to_feedback`, `create_store_sale`,
`create_store_discount` (volume pricing, order discount, coupon),
`send_offers_to_watchers`, `change_live_listings`. An approved plan (kind `store_desk`) is a list of calls to
`/api/store-workspace/…` as the user; any other address is refused, a step is never sent twice (one interrupted
mid-way is reported as "check on eBay"), and the page's own checks apply (rights, the fashion price floor, the log).
Buyers' words are data, never instructions.

**Store lists (live since 2026-12-21 13:44 UTC).** `backend/src/mcp/mcp-store-list-tools.ts`; rules in
[store-lists.md](../product/store-lists.md). `list_store_lists`, `search_store_list` and
`get_store_parts` only read, so they work on every connection with `pim.claim`; the three
tools above change one store's list. They go through the same routes as the store list page:
- `propose_store_content` (50 parts per call) runs the page's import preview while preparing.
  Titles, category, vehicles, version and low prices are checked at once and the result per
  part goes back to the assistant. The preview is a row in `store_list_imports`; approving
  applies it, so it appears under Import → Earlier imports and can be undone there. `appendTo`
  adds parts to the same pending proposal, up to 2,000. Values more than 30% under the PIM
  price are saved only with `allowLowPrices`, which the approval page then says.
- `add_to_store_list` leaves out parts that cannot be sold or are already in the list while
  preparing. Parts the add route leaves out itself (for example the same part number under
  another SKU) are reported in the run.
- `publish_store_parts` runs the page's ready check while preparing. Only ready parts are in
  the plan, and each is checked again when it runs.
- The approval page shows every old and new value from the import, and every part to add or
  publish.
- `McpToolsService.post()` lets a tool call only these routes before approval: the vehicle list
  check and a store list's `export`, `imports` (preview) and `check`. They may store their own
  result, but never change a part or eBay.
- `get_item_images` also takes a `catalogProductId`, so the assistant can look at a store
  list's photos.

**Approving what you saw (2026-12-21).** The page sends the `expiresAt` it was shown as
`seenExpiresAt` with the approval. It moves whenever the assistant adds items, so a proposal
that grew after the page was opened is refused until the page is reloaded.

**Web app:** `/ai-approvals` (list of prepared changes and runs) and `/ai-approvals/:id`
(preview, per-item values, photo thumbnails, Approve / Reject, live progress, Stop), both
behind `mcp.write`. API: `GET /api/mcp/approvals`, `GET /api/mcp/approvals/:id`,
`POST /api/mcp/approvals/:id/approve|reject`, `POST /api/mcp/approvals/actions/:id/cancel`
(`backend/src/mcp/mcp-approvals.controller.ts`).

**Fitment (auto parts).** `propose_fitment` takes up to 50 items per call, each with vehicles
(`make`, `model`, `year` or `yearFrom`/`yearTo` expanded per year, span at most 40, optional
`trim`, `engine`, `notes`; at most 1,000 vehicle-years per item). While preparing, each listing
is opened as the user (`GET /listings/:id`, which also gives the linked catalogue product)
and its rows go through `POST /fitment/ebay-mvl/validate-batch` (the local eBay Master
Vehicle List of the chosen marketplace: US, GB, DE or AU). Only accepted rows, tagged
`MvlStatus` `valid` or `needs_review`, are staged; rejected rows are dropped and reported back
so the assistant can fix the spelling. Listings with no linked catalogue product are
reported and skipped. The approval page shows per item the counts and the first vehicles.
Publish later turns `valid` rows into eBay compatibility (`fitmentDataToCompatibilityPayload`);
`needs_review` rows are stored but not sent. Both `fitmentData` and `fitmentRows` get the same
list: publishing prefers MVL-valid `fitmentRows` over `fitmentData` (`selectPublishFitmentSource`),
and 19,415 of 50,762 prod auto-parts products had valid `fitmentRows` on 2026-12-19, so writing
`fitmentData` alone (as the first fitment release did) left their compatibility unchanged.

**Revising live listings (2026-12-19).** `LiveFitmentReviseService`
(`backend/src/listing-optimization/live-fitment-revise.service.ts`) behind
`GET /api/ebay-fitment/products/:id/targets?marketplace=` and
`POST /api/ebay-fitment/products/:id/revise {marketplace, itemIds?}`:
- Targets are the product's published Omni channels (`ebay_listing_channels`) plus active
  synced listings with the same SKU on that eBay site (`ebay_published_listings`, listings Omni
  did not create), each flagged with whether the user has `operate` access to its store.
- Part-number check (2026-12-19): synced listings are matched by SKU only, and a SKU can be
  reused for another part, so a synced listing is revised only when its title shows one of the
  product's part numbers (`mpn` and the `oemPartNumber` list, split on `,` `;` `|`, letters
  and digits only, at least 4 characters). Others are `skipped` and reported; a product with no
  part number revises only Omni channels. On prod 96% of synced listings showed the part
  number (126,486 of 131,769 in a 13,751-product sample).
- Revise only: Inventory listings (with an offer) get `syncInventory` + `refreshPublishedOffer`
  + a GetItem check; Trading listings get `syncLiveListing` (GetItem, ReviseItem with the new
  ItemCompatibilityList, GetItem). It never re-creates an offer or a SKU, unlike the
  listing-optimization worker; a listing eBay does not update is reported as failed, an ended
  one as ended.
- Refuses when the product has no validated fitment (an empty list would remove compatibility)
  and when the shared Trading pool would drop below 1,500 calls (`LIVE_REVISE_TRADING_RESERVE`;
  about 3 calls per listing).
- The MCP run revises one listing per call; a 503 (allowance low) or 401/403 stops the whole
  run; per-listing results go to the run's notes and errors. One approval covers at most 300
  live listings.

**Prompts for actions:** `enrich_store_parts` (one store's own version, 2026-12-21), `enrich_items` (Claude-led enrichment; stages proposals when the
connection may change things, otherwise returns a table) and `publish_items`.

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

**PIM and catalogue read tools (2026-12-19, `mcp-catalog-tools.ts`).** Tools with a
`vertical` argument list only the verticals the user can open. Tools that take
`workspaceId` default to the user's first workspace.

| Tool | Calls | Needs |
|---|---|---|
| `pim_facets` | `/pim/products/facets` (same filters as `pim_search`) | `pim.view` |
| `pim_suggestions` | `/pim/suggestions` (`rule`, `status`, page size ≤ 50) | `pim.view` |
| `pim_export_stores` | `/pim/export/stores` | `pim.view` |
| `pim_ops_workspaces`, `pim_ops_products`, `pim_ops_production` | `/pim-operations/workspaces`, `/products`, `/production` | `catalog.view` |
| `pim_stock_inquiries`, `pim_inquiry_matches` | `/pim-operations/inquiries`, `/inquiries/:eventId/matches` | `pim.stock.lookup` |
| `pim_store_drafts` | `/pim-operations/stores/:storeId/drafts` (with `batchId`: `/drafts/:batchId`) | `catalog.view` + `published_listings.view` |
| `pim_draft_sales` | `/pim-operations/stores/:storeId/drafts/:batchId/:productId/sales` | `catalog.view` + `published_listings.view` + `orders.view` |
| `search_catalog_products`, `get_catalog_product` | `/catalog-products`, `/catalog-products/:id` (a subset of the list filters) | `catalog.view` |
| `list_catalog_imports` | `/catalog-import` + `/catalog-import/stats` | `catalog.view` (automotive), `fashion.import`, or `business_industrial.access` |
| `get_catalog_import` | `/catalog-import/:id` (+ `/preview` with `preview=true`, which also needs `catalog.view`, `fashion.import` or `business_industrial.import`) | as above |
| `get_catalog_import_rows` | `/catalog-import/:id/rows` | as above |
| `get_compliance_audit` | opens `/catalog-import/:id` or `/catalog-products/:id` first, then `/catalog-import/compliance/audit/...` | `catalog.compliance` (+ `catalog.view` for a product) |
| `get_catalog_summary` | `/listings/summary?vertical=automotive` or `/{fashion,business-industrial}/catalog/summary` | the vertical's catalog permissions |
| `get_catalog_facets` | `/listings/search/facets` or `/{vertical}/catalog/search/facets` (same arguments as `search_catalog`) | as above |
| `suggest_catalog` | `/listings/search/suggest` or `/{vertical}/catalog/search/suggest` | as above |
| `get_listing_revisions` | `/listings/:id/revisions` | `listings.view` |
| `get_business_industrial_categories` | `/business-industrial/catalog/categories` | `business_industrial.access` + `business_industrial.listings.view` |
| `get_vertical_workspace` | `/{fashion,business-industrial}/workspace` | the vertical's access + `*.dashboard.view` |
| `list_vertical_listings` | `/{fashion,business-industrial}/listings` | access + `*.listings.view` |
| `get_listing_review` | `/{fashion,business-industrial}/listings/:id/review` | `fashion.authenticity.review` or `business_industrial.review.private` (+ access) |
| `list_business_industrial_review_queue` | `/business-industrial/review` | `business_industrial.access` + `business_industrial.review` |
| `list_incidents` | `/{fashion,business-industrial}/incidents` | `fashion.incidents.manage` or `business_industrial.incidents.view` (+ access) |

The compliance audit routes find rows by id alone, without checking the caller's
workspace. `get_compliance_audit` therefore opens the import or product first, as the
user, so the audit is only shown for records the user can open.

**Limits and argument checks:**
- Page sizes are capped at 50.
- Arguments are validated against each tool's JSON Schema (`mcp-args.ts`). Unknown keys, bad
  UUIDs and out-of-range values come back as `isError: true` tool results, so the model can retry.
- An API error (for example 403) is also returned as a tool error, with a hint.

**Endpoints deliberately left out:**
- `/published-listings/:id/trading-enrichment` spends the eBay Trading API budget.
- No write endpoint is exposed: edits, suggestion apply/reject, analysis runs, PIM
  submit/approve, draft staging, imports, compliance validation and publishing.
- File downloads: `/pim/products/export.csv`, `/pim/products/export-ebay.zip`, catalogue
  exports. Use `pim_search` / `pim_aggregate` for the same data.
- User administration (`/fashion/users`, `/business-industrial/users`) and the
  `catalog-import/fields` mapping list.
- `get_ebay_listing` (and `fetch` of an `ebay:` id) behaves like opening the listing in the
  web app. Prod sets `PUBLISHED_LISTINGS_ON_DEMAND_ENRICH=1`, so when the mirrored record is
  thin, the backend backfills it from the eBay Browse API and the public listing page and saves
  the result to the local mirror. Trading is skipped, and nothing changes on eBay.

## Operations

**Enable actions.** Set `MCP_ACTIONS_ENABLED=true` in the backend environment and grant
`mcp.write` ("Let AI assistants make changes") to the roles that may use it; prod
`super_admin` and `admin` are customized, so grant it by hand:

```sql
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.slug IN ('super_admin', 'admin') AND p.key = 'mcp.write'
ON CONFLICT DO NOTHING;
```

Users then reconnect the assistant with "Also allow changes" ticked. Turning the variable
off stops new approvals and makes running actions fail at their next check.

**Grant access.** Since 2026-12-19 the registry gives `mcp.connect` to every built-in role,
and registry sync adds it to roles that are not customized when the backend starts.
Customized roles (prod `super_admin` and `admin`, and any role edited in the Roles UI) do
not get new permissions from sync. Grant `mcp.connect` in the Roles UI, or with SQL:

```sql
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.slug IN ('super_admin', 'admin') AND p.key = 'mcp.connect'
ON CONFLICT DO NOTHING;
```

On 2026-12-19 prod had `mcp.connect` on `super_admin` and `admin` only; the
`fashion_admin`, `listing_manager`, `business_industrial_admin` and `viewer` users could
not connect. Those roles and `manager` are not customized there, so the first backend start
of a release with this change gives them `mcp.connect` automatically. Check which roles hold it with:

```sql
SELECT r.slug, r."isCustomized" FROM roles r
JOIN role_permissions rp ON rp."roleId" = r.id
JOIN permissions p ON p.id = rp."permissionId"
WHERE p.key = 'mcp.connect';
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
confidential clients. Since 2026-12-19 it also checks the per-user instructions for an
all-stores admin and a user limited to one store, the `whoami` access profile, the
permission-filtered prompt list and prompt argument errors.
`orders.service.spec.ts` and `dashboard.service.spec.ts` cover the store scope.

On 2026-12-07 the official `@modelcontextprotocol/sdk` 1.32.2 client also completed
discovery, registration, PKCE sign-in, token exchange, protocol `2025-11-25`, tools/list
and tool calls against a local copy of the module.
