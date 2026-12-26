# Omni Core — Map of Content

**Last reviewed:** 2026-11-05

Entry point for the vault. Omni Core (DB name `listingpro` — see
[[areas/database-and-jobs|database-and-jobs]] for the branding note) is a full-stack
eBay automotive-parts listing management and inventory pipeline platform: React
frontend, NestJS backend, PostgreSQL + Redis/BullMQ, and a large surface of
one-off catalog import/enrichment scripts accumulated over time. It is **not** a
monorepo — frontend lives in `src/` at the repo root, backend lives in `backend/`
with its own `package.json`.

Open this vault in Obsidian at the repo root (`F:\apps\realtrackapp`) — the graph
view gives you a live picture of how the areas below connect. Claude Code (and any
other agent) also reads these files directly as plain markdown; see
[[../CLAUDE.md|CLAUDE.md]] and [[../AGENTS.md|AGENTS.md]] for how agents are
expected to use them.

**This repo already had an extensive `docs/` tree before this vault setup** —
dozens of architecture/handoff/audit documents built up over months, several
covering the same ground more than once at different points in time (see the
"Open questions" in each area note below). This Home page and the `areas/*` notes
are a **new, thin orientation layer** on top of that pre-existing material — they
don't replace it, and none of the old content was rewritten or deleted to build
this.

## Areas (new, freshness-tracked orientation notes)
- [[areas/frontend]] — React/Vite/TypeScript SPA (`src/`)
- [[areas/backend]] — NestJS/TypeORM API (`backend/`)
- [[areas/database-and-jobs]] — PostgreSQL, migrations, BullMQ queues
- [[areas/ebay-and-partsbazar360-integration]] — eBay Trading/Browse API
  integration, and the confirmed data contract with the sibling PartsBazar360 repo
- [[areas/deployment]] — Docker, nginx, environment variables

## Cross-cutting references
- [[decisions]] — running log of non-obvious decisions and why they were made
  (day-to-day companion to the ADR-style [[decisions/adr-index|decisions/adr-index.md]]
  and the narrative [[context/DECISION_LOG|context/DECISION_LOG.md]])
- [[context/CURRENT_STATE|context/CURRENT_STATE.md]] — most current single source
  for "what works / what's broken / what's planned" (last updated 2026-08-01;
  treat as more current than [[handover/current-state|handover/current-state.md]],
  which is older)
- [[context/FEATURE_REGISTRY|context/FEATURE_REGISTRY.md]] — feature-by-feature
  maturity tracking
- Fashion vertical: [[architecture/FASHION_WORKSPACE_COMPLETION|architecture/FASHION_WORKSPACE_COMPLETION.md]]
  (workspace, review, publish) and [[architecture/FASHION_QUICK_CAPTURE|architecture/FASHION_QUICK_CAPTURE.md]]
  (quick capture, measurement charts, photo slots, batch SKUs — 2026-09-28)

- Warehouse stock (implemented 2026-10-05): [[architecture/WAREHOUSE_INVENTORY|architecture/WAREHOUSE_INVENTORY.md]]
  — ledger, warehouses/bins, orders, procurement (stock not on hand), channel quantity sync; plan and history in
  [[planning/INVENTORY_AND_WAREHOUSE_PLAN|planning/INVENTORY_AND_WAREHOUSE_PLAN.md]]

- [Fashion batch publish](architecture/FASHION_BATCH_PUBLISH.md): "Publish next N" with S3 image variants, counterfeit/VeRO check, review queue and batch publishing (2026-11-09)
- [Product Information Management](product/pim.md): product master at `/auto-parts/pim`, eBay readiness, gap and anomaly findings, enrichment, `npm run pim:import` (2026-12-13)
- [MCP server for AI assistants](architecture/MCP_SERVER.md): Claude / ChatGPT connector at `/api/mcp` with Omni Core sign-in (OAuth), read-only tools, `mcp.connect` permission (2026-12-07)
- [WhatsApp sales assistant](architecture/WATI_ASSISTANT.md): WATI webhook → Claude Haiku 5.5 with buyer-facing Parts Search; hands near-close buyers to a human; `off`/`test`/`all` rollout (2026-12-18)
- [Google Drive → Image Drive sync](architecture/IMAGE_DRIVE_GOOGLE_SYNC.md): studio photos in part-number folders are copied into Image Drive every 10 minutes (2026-12-21)
- [Photo listings](architecture/PHOTO_LISTINGS.md): Image Drive part folders become catalogue and PIM listings; Claude Code on the owner's PC enriches, the server checks and writes (2026-12-21)

## Pre-existing deep-dive docs (not rewritten here — dates matter)
The `docs/` tree has multiple generations of architecture documentation. When two
files cover the same topic, prefer whichever has the newer modification date and
treat the older one as a historical snapshot rather than current truth:

- Architecture: [[architecture/ARCHITECTURE|architecture/ARCHITECTURE.md]] (Jul 12,
  newer) vs [[architecture/overview|architecture/overview.md]] (Jun 6, older)
- API contracts: [[architecture/API_CONTRACTS|architecture/API_CONTRACTS.md]] (Aug 6,
  newest) vs [[architecture/api-map|architecture/api-map.md]] (Jun 7) vs the
  root-level [[API_MAP|API_MAP.md]] (Jun 6, oldest)
- Database: [[architecture/DATABASE_SCHEMA|architecture/DATABASE_SCHEMA.md]] (Aug 6,
  newest) vs [[architecture/database|architecture/database.md]] (Jul 18) vs the
  root-level [[DATABASE_MAP|DATABASE_MAP.md]] (Jul 18)
- Auth/RBAC: [[architecture/AUTH_RBAC|architecture/AUTH_RBAC.md]] (Jul 13, newer)
  vs [[architecture/auth-rbac|architecture/auth-rbac.md]] (Jun 6) vs the root-level
  [[RBAC|RBAC.md]] / [[RBAC_AND_SECURITY|RBAC_AND_SECURITY.md]]
- Frontend: [[frontend/ROUTES_AND_SCREENS|frontend/ROUTES_AND_SCREENS.md]] (Aug 6,
  newest) and [[frontend/COMPONENT_MAP|frontend/COMPONENT_MAP.md]] (Jul 13) vs the
  root-level [[FRONTEND_MAP|FRONTEND_MAP.md]] (Jul 13)
- Backend module structure: [[backend/MODULE_MAP|backend/MODULE_MAP.md]] vs the
  root-level [[BACKEND_MAP|BACKEND_MAP.md]] and [[CODEMAP|CODEMAP.md]]
- Product/feature scope: [[product/features|product/features.md]] vs
  [[PRODUCT_FEATURE_CATALOG|PRODUCT_FEATURE_CATALOG.md]] (root, older)
- Handoff/audit narratives (largely historical — read for context, not as current
  state): [[AGENT_HANDOFF|AGENT_HANDOFF.md]], [[AGENT_SYSTEM_MEMORY|AGENT_SYSTEM_MEMORY.md]],
  [[FULL_SYSTEM_AUDIT_AND_ROADMAP|FULL_SYSTEM_AUDIT_AND_ROADMAP.md]],
  [[backend-audit-report|backend-audit-report.md]], [[frontend-audit-report|frontend-audit-report.md]],
  [[UPGRADE_BLUEPRINT_GridxConnect_MergeKart|UPGRADE_BLUEPRINT_GridxConnect_MergeKart.md]],
  [[enterprise-implementation-blueprint|enterprise-implementation-blueprint.md]]
- Integration (push, RealTrack → partsbazar360.com): [[integrations/partsbazar360-publish|integrations/partsbazar360-publish.md]]
- Integration (orders, partsbazar360.com → Omni Core, ends eBay listings): [[integrations/partsbazar360-orders|integrations/partsbazar360-orders.md]]
- Integration: [[integrations/partsbazar360-trading-enrichment|integrations/partsbazar360-trading-enrichment.md]] —
  see [[areas/ebay-and-partsbazar360-integration]] for the orientation summary
- Integration: [[integrations/external-published-listings-api|external published listings API and sale events]]
- MotoArk-specific production runbook: [[integrations/motoark-primemotive-api|MotoArk Primemotive listing, change, sale, and test integration]]
- MotoArk lifecycle assessment (2026-11-02): [[integrations/motoark-order-lifecycle-gap-analysis|sales, cancellation, return, refund, and quantity gaps with implementation plan]]
- MotoArk lifecycle (deployed 2026-11-03): [[architecture/MOTOARK_ORDER_LIFECYCLE|order-event API, stock/return semantics, committed quantity cursors, and production status]]
- MotoArk production release: [[operations/MOTOARK_RELEASE_2026-11-02|backup, migrations, API verification, and rollback record]]
- PrimeMotive US reconciliation (2026-11-05): [[operations/PRIMEMOTIVE_US_RECONCILIATION_2026-11-05|committed source reconciliation, current eBay evidence, verified backup, and remaining stock/sync gates]]
- [[product/store-lists|Store lists]] (2026-12-21): the parts each eBay store's team picked from PIM; [[product/store-lists-design|design and remaining releases]]
- [[product/store-workspace|Store workspace]] (live since 2026-12-21 11:39 UTC): manage a store's eBay listings and photo templates; what Seller Hub is still needed for
- [[product/auto-messages|Automatic messages]] (live 2026-12-26 17:09 UTC, every store off): timed messages to buyers of Fashion stores, with measurements
- [[product/store-inbox|Inbox for every Fashion store]] (live 2026-12-26 18:15 UTC, drafts on for The Fashion Story only): buyer questions of all stores in one list, with reply drafts by Claude
- [[product/warehouse-orders|Orders on the warehouse sheets]] (live 2026-12-26 19:47 UTC, every warehouse off): new Fashion orders go to the warehouse's Google Sheet, tracking comes back and is confirmed for eBay
- [[product/published-listings-table|Published Listings: edit in the table]] (built 2026-12-25, not deployed)
- [[audits/2026-12-25-vertical-parity-seller-hub-audit|Vertical parity and Seller Hub coverage audit]] (2026-12-25, built, not deployed): what each vertical could do, what the stores' eBay logins allow, what was built, what still needs eBay or the owner
- [[product/store-designs|Listing design per store]] (live since 2026-12-21): the page buyers see under "Item description", and how older layouts are taken out
- Ops: [[operations/SETUP|operations/SETUP.md]], [[operations/TESTING|operations/TESTING.md]],
  [[operations/FASHION_CATALOG_IMAGE_CLEANUP_2026-11-09|Fashion catalog image-missing cleanup (2026-11-09)]],
  [[operations/TROUBLESHOOTING|operations/TROUBLESHOOTING.md]], [[operations/api-users|operations/api-users.md]],
  [[operations/DYNATRADE_CSV_ENRICHMENT|DynaTrade CSV enrichment and on-demand import]],
  [[operations/DYNATRADE_COMPLETION_STRATEGY|DynaTrade completion strategy]]
- Model comparison work: [[model-comparison/REPORT|model-comparison/REPORT.md]]

## Keeping this vault alive
This map is only useful if it's updated alongside the code. When you (or an AI
session) make an architecturally significant change — new module, new data flow, a
non-obvious workaround — update the relevant `areas/*` note (bump its
`Last reviewed:` date even if content didn't change) and add an entry to
[[decisions]] rather than letting it live only in a commit message or your head.
A pre-commit hook (`scripts/check-docs-freshness.mjs`) enforces this for changes
under `src/`, `backend/src/`, `backend/scripts/`, `scripts/`, and `shared/` — see
[[../AGENTS.md|AGENTS.md]] for how it works and how to override it when it's wrong.
