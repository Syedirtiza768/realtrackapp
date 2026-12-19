# Archived one-off SQL and scripts (backend root)

Moved here from `backend/` on 2026-12-19 (see `docs/audits/2026-12-19-app-coherence-audit.md`).
These are ad-hoc checks (`check_*.sql`, `verify*.sql`), one-time data fixes
(`fix_*.sql`, `fix-*.cjs`) and search/index experiments. Nothing in the app,
Docker or CI runs them. Read before running; several change production data.

`extract_make_model.sql` and `multi_store_migration.sql` stay in `backend/`
because code comments refer to them.
