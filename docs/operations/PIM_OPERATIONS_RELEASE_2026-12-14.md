# PIM Operations production release — 2026-12-14

The backend and frontend built from main commit `11defc1d082ffee3ad2b31c49d9ab933a60e40b6` went live at 02:38 PKT. The release runs as `realtrackapp-backend:pim-operations-11defc1d-20261214` and `realtrackapp-frontend:pim-operations-11defc1d-20261214`. The frontend served `/assets/index-B_wq3IyT.js`, which references the existing Product Info workspace and the new PIM Operations and Stock Lookup screens.

## Scope and verification

- The new UI is at `/auto-parts/catalog/pim` and `/auto-parts/pim-stock` and the operations API is under `/api/pim-operations`. The existing PIM product master still uses `/auto-parts/pim` and `/api/pim`. Production held 111,060 master products before and after this release.
- The backend entrypoint applied `1793400000000-AddAutomotivePim`. The rollback and retry preserved the additive schema. The release verified the migration record, operational tables, new permission registry entries, HTTP 401 for both product APIs without authentication, HTTP 200 for public health and the stock portal, and both deployed image tags. Postgres, Redis and PgBouncer stayed running.
- Both merged builds completed. The combined PIM, PostgreSQL, published listings and eBay validation run passed 52 tests. The merged browser smoke passed with authenticated fixtures, including the sales evidence panel. A signed-in production browser walkthrough remains pending.
- The first frontend health check encountered a connection reset while nginx connected to port 8050. The release script restored both previous images. The retry waited for in-container frontend readiness and retried the public proxy check. Both services passed. There were zero processing eBay publish records and no waiting publish jobs at the switch. Periodic listing-mirror jobs were in flight and remain subject to BullMQ recovery.
- WATI live connection, stock-source classification of historical catalog rows and store publishing are separate operational work.

## Rollback

Release files are in `/home/ubuntu/realtrackapp-pim-operations-11defc1d-20261214/`. They contain the previous Compose file lists and working directories, image-only overrides, switch logs and a protected pre-release PostgreSQL schema archive with a verified archive listing. Prior images are also tagged as `rollback-pim-operations-11defc1d-20261214`. Roll back each affected application service with its saved Compose list, without the release override. Keep the additive schema so operational data can survive an image rollback.
