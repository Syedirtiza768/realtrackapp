# Archived one-off scripts

Moved here on 2026-12-19 (see `docs/audits/2026-12-19-app-coherence-audit.md`).
Each of these was written for a single investigation, data fix or demo. Nothing
references them: not `package.json`, Docker, CI, the docs, or another live script.

They are kept for history. They were written to run from `scripts/`, so relative
paths inside them (`../backend/...`, `./lib/...`) point one level off. Copy a
script back to `scripts/` and read it before you run it. Many write straight to
production tables and skip the app's services.
