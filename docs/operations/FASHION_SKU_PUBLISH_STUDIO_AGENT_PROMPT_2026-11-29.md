# Fashion SKU Publish Studio — agent prompt (2026-11-29)

> **Built 2026-11-29** on branch `feat/fashion-publish-studio`. As-built spec:
> [FASHION_PUBLISH_STUDIO.md](../architecture/FASHION_PUBLISH_STUDIO.md). Differences from this
> prompt are listed in section 7.

> Improved version of the operator's request of 2026-11-29. Hand this whole file to the
> agent that builds the feature. Facts were checked against `main` 286f89a9 (live backend
> image `realtrackapp-backend:main-286f89a9-20261128`) and prod on 2026-11-29.

## 1. The operator's request, restated

Build a user-friendly screen in the Fashion vertical where an operator:

1. **Selects SKUs** in any mix of three ways: types or pastes them, uploads a CSV, or
   searches the catalogue (SKU, title, brand) and multi-selects results into a tray.
2. **Picks one eBay store** (one store per run; Primewardrobeusa, The Fashion Story,
   Artistic Haul, …).
3. **Runs an AI check and enrichment** using the Anthropic key on every selected
   canonical (the `catalog_products` row for the SKU). Claude looks at the photos and the
   listing, then:
   - checks the images (wrong item, stock or model photo, branded cards, banners,
     watermarks, placeholders, blur, counterfeit signs);
   - checks the listing (brand against the label, size and department against the label,
     condition wording, eBay compliance);
   - enriches the **title** (80 chars, eBay keyword order), **item specifics** (only
     eBay-allowed values for the category) and **description** (real product copy).
   A canonical is enriched **once, fully**. The result is stored on the canonical and
   reused for every later store, and it is not paid for again unless the photos or the
   source data change, or the operator asks for a re-run.
4. **Publishes** to the chosen store:
   - if the AI check passes and enrichment succeeds → publish straight away, **no human
     approval**;
   - if there are issues → show a **report** with Claude's recommended fix for each
     issue, **grouped** by issue type, so the operator can apply a fix to a whole group
     (or one row, or edit it) on the spot. Fixed rows are re-checked and then published.

## 2. What already exists (reuse it, don't rebuild it)

| Piece | Where | What it does today | Gap for this request |
|---|---|---|---|
| "Publish next N" batch | `backend/src/fashion-batch-publish/*`, UI `src/components/fashion/batch/*` | Picks the **oldest** N rows with `ebay_item_id IS NULL`; image pipeline → text compliance → OpenRouter vision check → build preflight → publish; states in `fashion_listing_pipeline` | No SKU selection. Rows that carry an item ID from another store are skipped. Live runs need a reviewer to confirm authenticity. |
| Text compliance | `fashion-compliance.rules.ts` (`checkListingText`) | Block terms, brand/title mismatch, brand price floors, title filler | Keep as a hard rule layer in front of the AI. |
| Vision check | `fashion-vision-check.service.ts` | Gemini 3.1 Flash Lite via OpenRouter (`OpenAiService`); flags branding, stock photos, logo mismatch; suggests title/brand/description fix only when text issues exist; verdict cached by `visionFingerprint` | Not Claude. Does not enrich specifics. A suggestion covers 3 fields only. |
| Build preflight | `fashion-build-preflight.util.ts`, `VerticalsService.buildPublishProjection` | Required aspects (Taxonomy), measurement-unit hold, mirror status, condition, approval status | Approval check must accept the new AI approval. |
| Review queue + apply suggestion | `FashionComplianceReviewPage.tsx`, `POST /fashion/batch-publish/listings/:id/apply-suggestion` | One listing at a time | No grouping, no bulk apply. |
| Listings page selection | `FashionListingsPage.tsx` + `FashionListingPublishPanel.tsx` | Checkboxes on the current page only; requires `approved` | No paste/CSV, no cross-page tray. |
| Catalogue multi-store publish | `FashionPublishModal.tsx` → `POST /fashion/ebay/listings/publish-bulk` | Explicit IDs, many stores, `assertApproved` on each | Publishes without the AI pass. |
| Haiku enrichment (one-off) | `docs/operations/SKU_ENRICHMENT_2026-11-27.md`, scripts on the server under `/home/ubuntu/sku-enrich-2026-11-27/` | `claude-haiku-5-5`, effort `medium`, one web search per item, strict JSON, confidence; filled only empty fields | A script, not app code. Its prompt lessons apply (section 6). |

Prod on 2026-11-29: 22,139 Fashion rows (12,859 draft, 8,959 approved, 291 quarantined);
pipeline 6,506 PUBLISHED, 4,067 NEEDS_REVIEW, 257 READY, 191 BLOCKED, 178 FAILED.
`ANTHROPIC_API_KEY` is in `/home/ubuntu/realtrackapp/.env` but is **not** passed into the
backend container (no compose mapping), and no app code calls Anthropic yet.

## 3. Prompt for the building agent

```text
You are working in the Omni Core repo (F:\apps\realtrackapp; NestJS backend in backend/,
React + Vite frontend in src/). Read AGENTS.md, CLAUDE.md, docs/Home.md and
docs/decisions.md first. Land code through a worktree from origin/main, not the primary
checkout. Do not deploy to prod or run anything against live eBay without the operator's
go-ahead for that step.

GOAL
Add a "Publish Studio" to the Fashion vertical: the operator chooses SKUs, chooses ONE
eBay store, and the app runs a Claude check + enrichment on each SKU's canonical catalogue
row, then publishes the ones that pass to that store through the eBay Inventory API with
no human approval. Rows with issues land in a grouped report with Claude's fixes, which
the operator can apply in bulk, after which those rows are re-checked and published.

1. SKU SELECTION (frontend: new route /fashion/publish-studio; extend FashionShell nav)
   - Paste box: SKUs separated by newlines, commas, tabs or spaces; trim; case-insensitive
     match; keep SKUs that contain spaces when pasted one per line.
   - CSV/XLSX upload: auto-detect the SKU column (header "SKU", "Custom label",
     "Custom Label (SKU)", "Item SKU"), let the operator pick it if unsure. Parse in the
     browser; send only the SKU list.
   - Search: SKU / title / brand search with multi-select into a persistent tray that
     survives paging and filter changes.
   - Resolve endpoint (POST /fashion/publish-studio/resolve, max 2,000 SKUs) returns per
     SKU: found / not found / duplicate input / several catalogue rows / quarantined or
     deleted / manual hold / no photos / already live on the chosen store / previously
     enriched (with date and model). Show these as counts with filters; the operator
     removes or keeps rows before running. Alias SKUs "<sku>-RT…" map to their base SKU.

2. STORE
   - One active Fashion eBay account + marketplace per run (same account list the batch
     modal uses). Show its location, fulfilment, return and payment policy that will be
     applied, from listing_store_overrides first, then the account marketplace defaults.
   - "Already live on this store" is checked live (Inventory API GET /offer?sku=, alias
     SKUs too), because the ebay_published_listings mirror is weekly and stale. Already-live
     rows are never republished as a second listing.
   - Already-live rows get an optional, per-row "Update live listing" checkbox (plus
     "select all live rows"), OFF by default. When ticked, the row is checked and
     enriched like any other, and if it passes the gate the live listing is REVISED on
     its existing offer: PUT inventory_item (aspects, photos, title) and full-body PUT
     offer (listingDescription), GET first and write back the whole body. Keep the
     pre-change inventory item and offer as JSON for rollback. Never change price,
     quantity or policies in an update unless the operator ticks those separately. When
     unticked, the row is enriched on the canonical only (if needed) and the live listing
     is left as it is.

3. RUN = a fashion_publish_batches row with an explicit item list
   - Extend CreateFashionBatchDto with catalogProductIds (max 500 per batch; the UI
     splits bigger selections into chained batches). With explicit IDs, do NOT apply the
     "ebay_item_id IS NULL / oldest first" picker; keep the active-batch lock, skip locked
     rows and report them.
   - Add pipeline state ENRICHING between IMAGES_READY and COMPLIANCE_CHECK.
   - Dry run stays available ("check and enrich only, don't publish").

4. CLAUDE CHECK + ENRICHMENT (backend: new AnthropicService in backend/src/common/ai/,
   used by a new FashionEnrichmentService)
   - Model pinned in code: claude-haiku-5-5, output_config.effort "medium" (operator rule;
     the key must not be used for any other model). Read ANTHROPIC_API_KEY from config;
     fail the run with a clear message when it is missing. Load the claude-api skill
     before writing the client, and check current SDK usage there.
   - One call per canonical with: the photos (S3 'small' or 'ebay_master' variants from
     the image pipeline, at most 12, in listing order), title, brand, category ID and name,
     condition ID + label, current item specifics, description text, price, SKU, and the
     Taxonomy aspect list for the category (required + recommended aspects with allowed
     values and Size→Size Type value constraints). Ask for strict JSON validated against a
     schema (use structured output / a tool schema); reject and retry once on bad JSON.
   - Web search is ON (operator decision 2026-11-29): give Claude the server-side web
     search tool (the version listed for claude-haiku-5-5; on 2026-11-27 that was
     web_search_20250305, not _20260209), max_uses 2, and require at least one search
     per item on brand + style/model code or label text. Use search only to confirm
     facts the photos or seller data already point to (model name, material, product
     line, original category); a fact found only on the web, with nothing in the photos
     or data to back it, is reported as low confidence and not written. Store the cited
     URLs in the enrichment record. Count search cost in the run estimate.
   - Output schema (store it as-is):
       verdict: PASS | FIXABLE | BLOCK
       imageFindings[]: {index, kind: stock_or_model | branded_card | banner | watermark |
         placeholder | different_item | blurry | collage | ok, keep: bool, note}
       photoOrder: [indexes]  (best clean front photo first)
       authenticity: {risk: low|medium|high, signals[], note}  (photos can show a
         contradiction, never prove an item genuine)
       labelReadings: {brand, size, material, countryOfManufacture, other} with imageIndex
       title: string <= 80 chars
       itemSpecifics: {aspectName: value | [values]} using ONLY allowed values when the
         aspect is SELECTION_ONLY
       description: {html, plainText}
       issues[]: {code, severity: block|fix|info, field, message, evidenceImageIndex,
         recommendedFix: {field, from, to} | null}
       confidence: high | medium | low (per field and overall)
   - Rules to put in the system prompt (lessons from 2026-11-13 … 11-27, see section 6):
     the label in the photos is the truth over seller data and SKU suffix; never invent
     a brand, model name, material or measurement; never state a measurement unit unless
     the label or tape shows it; build the condition sentence in code from the stored
     condition, never from the model; no "NWT"/"New" on pre-owned; no competitor brand
     comparisons or replica wording; team/player jerseys, artist tees and luxury brands
     are high-risk; 800×800 PNG = branded card, 1086×1448 / 1122×1402 / 1254×1254 PNG =
     generated or retailer model shot, 80×80 = placeholder (pass dimensions to the model
     as hints and check them in code too).
   - "Enriched once fully": save the result on the canonical (new table
     fashion_enrichments: catalog_product_id, fingerprint, prompt_version, model, input
     summary, output JSON, applied fields, before-values, created_at). The fingerprint is
     sha256 of prompt version + photo hashes + source title/brand/specifics/description.
     Same fingerprint → reuse, no API call, also for the next store. Changed photos or
     source data, or "Re-run AI" → new call. Applying writes title, aspects
     (vertical_attributes), description and photo order to catalog_products, keeps the
     before-values for rollback, and never blanks a field the model left empty.
   - Cost guard: show the estimated token cost before a run, stop the run on HTTP 402/429
     with the rows left in a resumable state (never mark them FAILED for a billing error).

5. GATE + AUTO-PUBLISH (no human approval)
   - Publish without approval only when ALL hold: text compliance has no block/review
     issue; Claude verdict PASS with overall confidence high; authenticity risk low;
     at least one kept, clean lead photo; every required aspect for the category filled
     with an allowed value (Taxonomy check in code, Size/Size Type pairing included);
     build preflight passes; price > 0 and quantity > 0; not already live on the store.
   - Record the approval as an AI approval, distinct from a human one: fashion_reviews
     status approved, authenticity_confirmed true, a new field/notes marker
     "ai_auto_approved" with model, prompt_version, enrichment id and batch id; approved_by
     = the operator who started the run. Add RBAC permission fashion.publish.ai_auto
     (register in backend/src/rbac/permission-registry.ts) and grant it to the
     fashion_admin role (FASHION_ADMIN_ONLY), so Fashion admins such as
     fashionadmin@realtrack.local can start auto-publish runs (operator decision
     2026-11-29). Users without it can still run dry runs and see the report; their
     passing rows wait for an admin to publish them. Record this as a new entry in docs/decisions.md: it replaces
     the 2026-11-09 rule that a live batch needs a human authenticity confirmation.
   - Publish through the existing publish job (ListingsService.createPublishJob with the
     idempotency key pattern fbp:<product>:<account>:<marketplace>:<attempt>). Fashion
     must use the Inventory API route (shouldUseTradingApi in
     backend/src/channels/ebay/ebay-publish.service.ts). Store terms come from
     listing_store_overrides, then the account marketplace defaults.

6. ISSUES REPORT + ON-THE-SPOT FIXES
   - Report page per run: totals (published, needs fix, blocked, skipped, failed), then
     issues GROUPED by code, e.g. SIZE_NOT_ALLOWED, SIZE_TYPE_MISMATCH,
     MISSING_REQUIRED_ASPECT, BRAND_LABEL_MISMATCH, DEPARTMENT_MISMATCH, CONDITION_WORDING,
     STOCK_OR_MODEL_LEAD_PHOTO, BRANDED_CARD_PHOTO, PLACEHOLDER_ONLY, TOO_FEW_PHOTOS,
     MEASUREMENT_UNIT_UNCLEAR, COUNTERFEIT_SIGNAL, PRICE_BELOW_BRAND_FLOOR,
     LOW_CONFIDENCE, EBAY_REJECTED (eBay error text).
   - Each group shows the affected rows with thumbnails and Claude's recommended fix
     (before → after). Actions: apply fix to the whole group, to selected rows, edit one
     row inline, drop a photo / set lead photo, hold, remove from run. Group-level apply
     uses the stored recommendation; no new AI call.
   - After a fix: re-run the deterministic checks; re-run Claude only if photos or
     title/brand changed; rows that now meet the gate publish automatically.
   - BLOCK rows (counterfeit signal, wrong item in photos, placeholder only) are never
     auto-publishable; the operator can only hold, fix photos, or mark them for a human
     authenticity review in the existing review queue.
   - Export the report as CSV/XLSX.

7. EBAY RULES THAT MUST HOLD (from prod incidents; see section 6)
   - Inventory API only for Fashion. Live description is offer.listingDescription: write
     the inventory item AND the offer. Send Accept-Language: en-US.
   - On error 25019 (item in a sale) stop for that row and report it; never retry
     without pricingSummary.
   - Size and Size Type must be on eBay's allowed list for the OFFER's category
     (valueConstraints); pre-check before publishing.
   - A publish under an alias SKU (<sku>-RT…) happens when a stale offer exists; verify
     and record by listing ID.
   - A GB publish writes the marketplace into the account's primary stores row
     (ebay-listing-publish.processor); restore it or fix the processor before running GB.
   - pickReturnPolicyIdForListing applies the P&A New-item rule by category range even
     for Fashion; skip that for vertical 'fashion' and honour explicit overrides.
   - Do not add the F1-F3 New-condition promo cards to Fashion listings.
   - Verify each published listing with Browse get_item_by_legacy_id (retry 5xx) before
     marking it PUBLISHED-verified.

8. DELIVERY
   - Migrations for new table/columns/state (production runs migrations on boot; never
     DB_SYNCHRONIZE). Unit tests for SKU parsing, CSV column detection, gate logic, issue
     grouping, fingerprint reuse, and the Anthropic response validator (mocked client).
   - Compose mapping ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY} for the backend service, in
     the repo; the prod deploy is a separate, approved step (docs: prod-deploy notes).
   - Update docs per CLAUDE.md: api-map, database, auth-rbac + RBAC_AND_SECURITY, features,
     FRONTEND_MAP, BACKEND_MAP, decisions.md, CHANGELOG.
   - Rollout: local test → prod dry run on 10 SKUs to one store → canary 1 live → 10 →
     chunks of 200, each checked on eBay before the next.

DONE WHEN: an operator can paste/upload/search 500 SKUs, pick a store, press Run, and get
(a) passing rows live on that store with enriched title, specifics and description,
(b) a grouped report for the rest where one click applies a fix to a group and the fixed
rows publish, (c) a second run of the same SKUs to another store reuses the stored
enrichment with no new Claude call, and (d) rows already live on the store are left
alone unless "Update live listing" is ticked, in which case the live listing is revised
in place with a stored rollback copy.
```

## 4. Defaults chosen where the request was silent

- **One canonical, one enrichment.** The enrichment is per catalogue row, not per store.
  A store-specific difference (GBP price, policies) stays in `listing_store_overrides`.
- **Confidence gate.** Only `high` overall confidence auto-publishes; `medium`/`low` go to
  the report under `LOW_CONFIDENCE` (the 2026-11-27 run held 363 of 2,008 this way).
- **High-risk groups always report**: authenticity risk medium/high, counterfeit signals,
  team/player jerseys, artist tees. Strike this line if the operator wants pure AI
  publishing for those too.
- **Only empty or wrong fields change.** Claude's value replaces a stored value only when
  the label photo contradicts it; otherwise enrichment fills gaps and rewrites title and
  description.
- **Model.** `claude-haiku-5-5`, effort `medium`, per the operator's 2026-11-27 rule for
  this key. The OpenRouter Gemini vision check stays in place for the old "Publish next
  N" batch; the Studio uses Claude only.

## 5. Operator decisions (2026-11-29)

1. **Already-live listings:** updating them is selectable and optional, per row, off by
   default (section 3, item 2).
2. **Web search:** yes, Claude uses web search during enrichment (section 3, item 4).
3. **Who starts auto-publish runs:** Fashion admins, such as `fashionadmin@realtrack.local`,
   through `fashion.publish.ai_auto` on the `fashion_admin` role (section 3, item 5).

## 6. Lessons this prompt is built on

- `docs/operations/SKU_ENRICHMENT_2026-11-27.md` — Haiku invented model names and wrote
  "Condition: New" on used items; offer PUT 25019 on sale listings blanked prices;
  template descriptions lost policy lines.
- `docs/operations/FASHION_CATALOG_EXPORT_MERGE_2026-11-13.md` — seller data often wrong
  (brands, sizes, departments); label is truth; counterfeit/content screen needed.
- `docs/operations/FASHION_CARD_CLEANUP_AND_PHOTO_FILL_2026-11-24.md` — branded cards and
  F1-F3 car-parts cards on fashion listings.
- `docs/decisions.md` 2026-11-09 (batch publish needs human authenticity confirmation) —
  superseded by this request once built.
- Size rejections, alias SKUs, return-policy pick and GB store flip: memory notes of
  2026-11-21 … 11-25 and the 2026-11-25 SKU publish report.

## 7. As built: differences from this prompt (2026-11-29)

- **Update live listing** uses the app's existing revise path (`reviseExistingInventoryListing`), which
  re-sends the whole offer. Price and policies therefore follow the normal resolution (store
  override, then catalogue and account defaults) instead of "never change". Safeguards: the live
  inventory item and offer are saved first (`live_snapshot`); a price that would change holds the row
  (`LIVE_PRICE_DIFFERS`) until a person accepts it; a 25019 sale error fails the row and is reported.
  A policy difference is not detected.
- **AI approval** is recorded in a new column `fashion_reviews.approval_source = 'ai_auto'` plus the
  `[ai_auto_approved]` note.
- **Web search** uses `web_search_20250305` (the variant listed for Haiku 5.5), at most 2 uses; the
  prompt asks for at least one search and cited URLs are stored in `fashion_enrichments.citations`.
- **Re-check after a fix** reuses the stored AI result for data-only fixes (item specifics, quantity,
  description). Fixes to the title, brand, category or photos get a fresh AI check. A person's fixes
  are never overwritten by the stored result (`_studioFixedFields`).
- **"Mark as checked"** (accept) was added for review-level issues a person has verified, such as
  low confidence; block issues cannot be accepted.
- Not yet run against the live Anthropic API, S3 or eBay; see the as-built spec's "Known limits".
