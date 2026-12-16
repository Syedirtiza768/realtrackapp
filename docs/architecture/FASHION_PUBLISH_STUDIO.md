# Fashion Publish Studio (2026-11-29)

The operator picks SKUs and one or more eBay store + marketplace targets (each with its own
shipping, payment and return policy; since 2026-11-30). Claude (`claude-haiku-5-5`, effort `medium`)
checks each canonical's photos and listing and enriches the title, item specifics and
description once. Rows that pass the gate publish with **no human approval**. The other rows
come back in a report, grouped by issue, with one-click fixes.

Request and design brief: [FASHION_SKU_PUBLISH_STUDIO_AGENT_PROMPT_2026-11-29.md](../operations/FASHION_SKU_PUBLISH_STUDIO_AGENT_PROMPT_2026-11-29.md).
Decision record: [decisions.md](../decisions.md), 2026-11-29.

## Flow

1. **Select** (`/fashion/publish-studio`):
   - Paste SKUs, separated by newlines, commas, semicolons or tabs. Several lines with no separator are read as one SKU per line, so SKUs with spaces such as `AV18 -4809` survive.
   - Upload a CSV or XLSX file. It is parsed in the browser, the SKU column is detected automatically, and you can change the column.
   - Search the catalogue and add results to a tray.
   - `POST resolve` reports, for each SKU: not in catalogue, several rows, quarantined/deleted/rejected, manual hold, no photos, in another run, live on this store, and when it was last enriched.
   - Alias SKUs `<sku>-RT…` map to their base SKU.
2. **Stores, marketplaces and policies** (multi-store since 2026-11-30):
   - One dropdown lists **active** Fashion stores only (stores needing a reconnect are left out), each once per enabled marketplace (`ebay_account_marketplaces.enabled`) except `EBAY_MOTORS_US`, a parts-only marketplace. "Select all" and "Home marketplaces only" pick in one click (since 2026-11-30 compact version).
   - Each chosen target is one compact row with **Shipping**, **Payment**, **Return** and **Location** selects. Policies come from the store's synced `ebay_business_policies` for that marketplace; users with `fashion.stores.manage` can re-sync from eBay with the row's refresh icon.
   - **Location** is where the items physically are, which does not depend on where a store is registered. The select lists every *enabled* eBay merchant location of every active Fashion store the user can see, one entry per key. The locations are read live from the Inventory API (`GET /sell/inventory/v1/location`, cached 5 minutes per store) through `GET /api/fashion/publish-studio/locations`.
     - **Copying to a store.** eBay needs the key on the publishing seller's own account. When the chosen store lacks it, a **live** run copies it there at run start (`ensureStudioLocation`): the address, name and type come from a store that has it, under the same key, created `ENABLED`. A check-only run only checks that some Fashion store has it and never writes to eBay. The row says "Copied to this store on eBay when a live run starts", and the option is marked "added to this store".
     - **Refusals.** A key disabled on the chosen store, or not enabled on any Fashion store, refuses the run.
     - **Sent with the run.** The key goes out as `merchantLocationKey` with the preflight and the publish job.
     - **Why Karachi never appeared before.** Omni stores only the default key per marketplace (`ebay_account_marketplaces.default_inventory_location_key`), which was `AE_Dubai` on every production Fashion store on 2026-11-30.
     - **Production locations, read over SSH on 2026-11-30.** Artistic Haul has `AE_Dubai` and `KARACHI_PK` ("Karachi Pakistan"). The Fashion Story has 8 Dubai/Dallas keys and Primewardrobeusa has 4, so Karachi is copied to them on their first live run that uses it. Many locations have no name, so the key is shown.
   - "Store default" sends nothing, so the store's default applies and a per-listing `listing_store_overrides` row still wins. A policy chosen here is sent as an explicit eBay policy ID and wins over the per-listing override for every listing of the run on that store (same precedence as the catalogue publish modal).
   - The server checks each chosen ID is a synced policy of that store, marketplace and type, and that a chosen location exists and is enabled on eBay; otherwise the run is refused before anything is created.
   - At most 20 targets per run.
3. **Run**: `POST runs` takes `targets: [{ ebayAccountId, marketplaceId, fulfillmentPolicyId?, paymentPolicyId?, returnPolicyId?, merchantLocationKey? }]` (the single `ebayAccountId`/`marketplaceId` form still works).
   - Each target gets its own `fashion_publish_batches` row (`mode = 'studio'`, `policy_overrides`, shared `run_group_id`).
   - Targets run **one after another** in the chosen order, because a listing can be in only one active batch (`fashion_listing_pipeline.active_batch_id`) and the pipeline row holds one store at a time. The first target starts at once; the others are saved with status `waiting` and `requested_product_ids`, and `next_batch_id` links each to the next. When a target completes (`refreshBatchStatus`), `activateWaitingBatch` picks the same listings (minus any another run holds by then) and queues them. A target that picks nothing completes at once and starts the next.
   - The Claude result is stored per canonical and reused by fingerprint, so the second and later stores cost no new AI call unless the listing changed in between (for example a fix written by the first store's live run changes the fingerprint to its `applied_fingerprint`, which is also reused).
   - If any target fails validation, the waiting rows already made are deleted and the run is refused.
   - Selections over 500 rows are split into chunks; each chunk has its own chain of targets.
   - Check-only (`dryRun`) never writes to the catalogue or eBay.
4. **Worker**: `FashionBatchPublishService.processStudio` handles each row in order:
   1. **Live check.**
      - Since 2026-12-03 eBay decides whether a SKU is live, not Omni's records (they can be days old). See [Create or update](#create-or-update-2026-12-03).
      - Not live → a new listing. Live and "Update the listing" → an update. Live and "Leave it alone" → `SKIPPED`.
      - Live more than once, or on an offer that belongs to another catalogue item → `LIVE_NOT_LINKED`.
      - Check error → `LIVE_CHECK_FAILED`.
   2. **Photos.** `FashionImagePipelineService`: S3 variants, reused by content hash.
   3. **`ENRICHING`.** `FashionEnrichmentService.enrich`:
      - Reuses the stored result when the canonical's fingerprint matches.
      - Otherwise one Messages call: up to 12 photos as `large` WebP, the listing data, and the Taxonomy aspects for the category, with allowed values and the Size → Size Type pairing.
      - Web search (`web_search_20250305`, at most 2 uses) is on by default; `FASHION_STUDIO_WEB_SEARCH=off` turns it off.
      - The reply is constrained by a strict JSON schema. If the API refuses the schema together with the tools, the call is repeated without it and validated in code.
   4. **Patch.** `buildEnrichmentPatch` works out what changes on the canonical (rules below).
   5. **Checks.** Photo decisions (`studioImageDecisions`), Claude's own issues (`studioModelIssues`), text compliance (`checkListingText`) and the gate (`studioGateIssues`). Then `decide()`.
   6. **Write (live runs, unless `BLOCKED`).** The patch is written to the canonical, the before-values are kept on the enrichment row, and `applied_fingerprint` is stored, so the next store reuses the result.
   7. **Store readiness.** `buildPreflight` runs the same listing builder the live publish uses, with the target's chosen policies.
   8. **Publish.**
      - If the row passes: an AI approval is recorded (below), then `createPublishJob` runs (Inventory API for Fashion). The target's chosen policy IDs travel on the job target (`resultPayload.policyOverrides`) to the publish processor and listing builder.
      - A live listing is updated by `FashionLiveUpdateService.update` (see [Create or update](#create-or-update-2026-12-03)); it no longer goes through `reviseExistingInventoryListing`, and `LIVE_PRICE_DIFFERS` is no longer raised (price is sent only when ticked).
      - When the store has its own title or description override, `STORE_OVERRIDE_TEXT` notes that the enriched text stays on the catalogue only.
5. **Report** (`/fashion/publish-studio/runs/:id`):
   - Totals by state, then open issues grouped by code, most severe first. A row appears once per group, even when it carries the same code more than once: the messages are merged and **every** suggested fix is kept (one per field, `rows[].fixes`; `fix` is the first, for older clients).
   - The same four actions exist on a group (acting on the selected rows, or all rows still to fix) and on each row: **Apply suggested fix** (writes every suggested fix of that code on the row, e.g. Material *and* title; uses Claude's stored recommendation, no new AI call), **Mark as checked**, **Hold** / **Release hold** (`manual_review`), and inline **Edit** of title, brand, price, description, category ID, quantity, a common item specific or any other item specific by name. Edit opens on the field the issue is about (e.g. "eBay requires Inseam" opens on Inseam).
   - **Measurement unit** (since 2026-11-30): rows of the `MEASUREMENT_UNITS` group (imported source measurements with no unit, `_measurementUnitReviewRequired`) show their measurements in one line and offer **Inches** / **Centimetres** per row and for the selected or all rows. The fix (`field: 'measurementsUnit'`, `in` or `cm`) sets `measurementsUnit`, clears `_measurementUnitReviewRequired` and adds `measurementsUnit` to `_confirmedKeys`, the same as the listing editor's "Confirm inches / centimetres", without resetting the listing's approval. The source labels are unreliable, so the person goes by the numbers.
   - **What the AI check compares against** (since 2026-11-30): the current listing. Fields a person fixed or confirmed are sent as `personCorrected`, and the first import (`_sourceItemSpecifics`) only as `originalImportItemSpecifics` history, so a fresh check does not repeat issues already corrected.
   - **Where fixes go:** every fix writes the catalogue listing. Since 2026-11-30 a Studio publish builds the eBay title, description, category and readiness check from the catalogue even when an older `listing_records` row with the same SKU exists (before, that row won, so title and category fixes did not reach eBay).
   - **Mark as checked is refused** for block issues, for issues raised before the AI step or by the build (`LISTING_BUILD`), and for data-checked codes (`MEASUREMENT_UNITS`, `MISSING_REQUIRED_ASPECT`, `PRICE_MISSING`, `QUANTITY_ZERO`): eBay rejects the listing while those hold, so they must be fixed.
   - **Fix state lives on the server** (since 2026-11-30): a fixed or accepted code is in `fashion_enrichments.output.resolvedCodes`, and the report returns per row `resolvedCodes`, `held` and `laterRun`. Each group row is marked `done` (waiting for the re-check) or `held`, and lists the row's other open issues (`otherCodes`), so the page shows the same state after a reload or to another person. Before, "fixed" was kept only in the browser and was lost on reload, and fixing one issue showed the row as done in every group.
   - Rows that a later Studio run checked again (`laterRun`, not another store of the same run) leave the groups and link to that run, whose report owns their issues.
   - **Next step** box: "Re-check N" (rows with a fixed or accepted issue, not on hold; a live run publishes what passes) and, on a check-only run for users with `fashion.publish.ai_auto`, "Re-check and publish N…" (fixed rows plus rows that passed, after a confirmation naming the store). It also offers "Retry failed / paused". A re-check starts a follow-up run (`parent_batch_id`) on the same store, marketplace and policies; `POST runs/:id/recheck` takes `dryRun: false` for the publish choice.
   - **Batch tracking** (`GET runs/:id/tracking`, page `/fashion/publish-studio/runs/:id/track`, since 2026-11-30): walks `parent_batch_id` up to the original run; its run group gives the store targets; its items and `requested_product_ids` give the listings. For each listing and target: the newest item in any Fashion batch since the run group started, i.e. its earliest batch (`groupStart()`; until 2026-12-07 it was the opened batch's own start, so rows checked only in a sibling batch created a moment earlier showed "not started") (`DISTINCT ON` product, account, marketplace) and the newest PUBLISHED item with an eBay item ID in any live batch, any time. `trackStatus()` turns those into published / in progress / needs fix / blocked / failed / paused / skipped / checked / not started, with `updatePending` when a published listing's later update is not through. Other targets with a published item are "Also live on". The run history lists every batch since the run group's start that holds any of the listings (Studio or `next_n`). Measured on prod: under 80 ms for a 100-SKU batch with 18 runs. Rows not yet published everywhere also carry `groups` (`groupIssues` over that one listing), so the page fixes issues inline through `POST runs/<latest unfinished run>/fixes` and re-checks through `POST runs/<that run>/recheck` (grouped by run; `dryRun: false` for "Re-check and publish").
   - A multi-store run shows "Stores in this run, in order" at the top of each report, with each target's status, counts and whether it uses chosen or default policies. A waiting target's report says it starts after the previous store.

## AI fixer (2026-12-01)

The user asked that the issues of a run be fixed by the AI instead of a person. On live run `2bb56185` (99 SKUs, Artistic Haul US) 94 rows stopped at NEEDS_REVIEW and 73 of the 97 rows needing a person had **no** suggested fix for any open issue: the first Claude check often names the answer in its message ("the neck label reads PUMA") but leaves `fixField` empty, and the app's own data checks (`PRICE_MISSING`, `MEASUREMENT_UNITS`, `MISSING_REQUIRED_ASPECT`) never carry one.

- **What it is.** A second, focused Claude call per listing (`FashionAiFixService.propose`, prompt `AI_FIX_SYSTEM_PROMPT` in `fashion-ai-fix.rules.ts`, same pinned model and effort, web search up to 3 uses). It gets the photos (up to 8), the listing, the first check's label readings and authenticity note, eBay's aspects with allowed values and Size → Size Type pairs, the source measurements, and the open issues numbered. It answers each issue with `set` (one or more `{field, value}`), `accept` (nothing to change, says what it checked) or `none`, with a confidence and a one-line reason.
- **Fields it may set:** title, description, brand, price, quantity, measurementsUnit, `aspect:<name>`, leadPhoto, dropPhoto, and `categoryKeywords`, which the app turns into a category through eBay's category suggestions (first Fashion leaf under 11450; a cached suggestion without ancestors must have Department/Size aspects).
- **Checked in code before anything is written** (`parseAiFixOutput`, `checkChange`, `revalidateAspects`): allowed values copied in eBay's spelling or refused, Size Type paired with Size (filled when only one fits), price 9.99–5000, quantity 1–50, unit in/cm, title ≤ 80, photo numbers mapped to hashes. Aspect values that come with a category move are checked against the new category. Refused changes are kept in the audit.
- **Rule fix without AI:** `QUANTITY_ZERO` → quantity 1 (operator rule 2026-11-30).
- **Never settled by the AI** (`PERSON_ONLY_CODES`): `AUTHENTICITY_RISK`, `COUNTERFEIT_SIGNAL`, `LOGO_BRAND_MISMATCH`, `CONTENT_RISK`, `WRONG_ITEM_IN_PHOTOS`, `PLACEHOLDER_ONLY`, the live-listing and AI-failure codes, and store set-up (`POLICY_MISSING`, `RETURN_POLICY`, `MERCHANT_LOCATION`). The AI still writes a note on them (what a person should look at). It may not `accept` data-checked or builder codes either; those clear only when the data is right. Block issues are not sent.
- **Where it runs.** Step 7b of `processStudio`, for a row whose decision is NEEDS_REVIEW in a batch with `ai_fix = true`. With the fixer on, the store-readiness preflight also runs on NEEDS_REVIEW rows, so units and required aspects are known in the same pass.
- **Live run:** answers with confidence `high` are written with the report's own writer (`writeStudioField`, now shared in `fashion-studio-fix.util.ts`), fields go to `_studioFixedFields`, the settled codes to `resolvedCodes` (a code only when every issue of it was settled), the issue is marked `autoFixed` with `aiFix` = `{action, confidence, reason, applied}`, an `AI_FIXED` note is added and the item gets `ai_fixed = true`. Each answer is tried on a copy first: all of its fields or none. The row **never publishes in the same pass**.
- **Automatic follow-up.** When the batch completes, `createAiFixFollowUp` starts a re-check of the `ai_fixed` rows (same store, marketplace, policies; `parent_batch_id` = the batch, no run group, `ai_fix_round + 1`), slotted in before the next store of a multi-store run (`next_batch_id` is handed on). It reuses the stored Claude check unless a title, brand, category or photo changed, publishes what passes, and runs the fixer again on what is left. At most `MAX_AI_FIX_ROUNDS` = 2 follow-ups per run.
- **Check-only run, or confidence below high:** nothing is written; the answer becomes the issue's one-click fix (`fixes[]`, several fields per issue allowed) and the report shows the AI's reason ("AI suggests a fix (medium confidence): …").
- **UI.** New runs: "Let the AI fix the issues it finds" (on by default). Run report and tracking page: **Fix N with AI** re-checks the rows that need a fix with `aiFix: true` (a live run asks for confirmation and needs `fashion.publish.ai_auto`). Each re-check keeps the mode of the run it re-checks, not of the original run: a batch started as a check and re-checked live is fixed and published live, and the tracking page's confirmation counts those listings (fixed 2026-12-01; it first named the original run's mode). Each issue row shows the AI's note.
- **API.** `POST runs` and `POST runs/:id/recheck` take `aiFix` (a re-check inherits the run's setting when omitted). `GET runs/:id` returns `batch.aiFix` and `batch.aiFixRound`; group rows carry `ai`.
- **Data.** Migration `1792400000000-FashionStudioAiFix`: `fashion_publish_batches.ai_fix boolean`, `ai_fix_round int`, `fashion_publish_batch_items.ai_fixed boolean`. Audit action `fashion.studio.ai_fix` holds the before values, every answer, refusals, citations and token usage.
- **Measured 2026-12-01** (read-only probe on 22 rows of run `2bb56185`, propose only, nothing written): units decided from the numbers, wrong categories moved (jeans → chinos, men's → women's), Inseam filled from measurements, prices from web comparables (Lacoste polo 34.99, Hummel sweatshirt 27.00) and low-confidence checks confirmed; unreadable labels, an inferred size and authenticity were left for a person with a reason. About $0.04–0.06 per row (≈35k input tokens of photos, one search when pricing).

**NUMBER aspects** (2026-12-01): eBay types some item specifics as numbers (Fabric Weight). The publish projection sends the number from the stored value, or leaves an optional aspect off when the value is a word such as "Heavy"; before, eBay rejected the listing.

## Enrichment rules (`buildEnrichmentPatch`)

- **Selection-only aspects** take only eBay's allowed values, matched case-insensitively and written in eBay's spelling. Anything else becomes `SIZE_NOT_ALLOWED` / `ASPECT_VALUE_NOT_ALLOWED`. Size Type must pair with Size (`SIZE_TYPE_MISMATCH`, with a fix when only one Size Type fits). Every required aspect needs a value (`MISSING_REQUIRED_ASPECT`).
- **Which values are written:**
  - A value is written only when Claude has high confidence and the source is not web-only.
  - A stored value changes only when the label (high confidence) contradicts it.
  - Otherwise the value becomes a one-click fix (`ASPECT_DIFFERS`, `LOW_CONFIDENCE`).
- **Brand** replaces the stored brand only when the stored brand is empty or the label reading confirms the new one.
- **Title and description** are rewritten at high confidence:
  - The title is cut at a word boundary to 80 characters.
  - The description HTML is sanitised to `<p> <ul> <ol> <li> <strong> <b> <em> <br>`.
  - The condition line is built in code from `catalog_products.condition_label`, never by the model (lesson of 2026-11-27).
- **Lead photo**: Claude's best clean front photo moves to the front of `image_urls`. Photos are referred to by content hash, so reordering never shifts a reference.
- **Fields a person fixed win.** A fix in the report records the field in `vertical_attributes._studioFixedFields`, and the stored AI result never overwrites those fields.
- **Aspect storage**: in the family's curated attribute key when the category family has one, otherwise as a custom aspect (`customAspectNames` / `customAspectValues`).

## The auto-publish gate

A row publishes without a person only when `decide()` returns PASS/AUTO_FIXED after all of these:

- **Text compliance**: no review or block issue.
- **Claude**:
  - verdict `PASS`;
  - overall confidence `high`;
  - authenticity risk `low` (medium → `AUTHENTICITY_RISK` review; high → `COUNTERFEIT_SIGNAL` block);
  - no logo/brand mismatch.
- **Photos**: at least one real photo of the item remains after store graphics, placeholders and stock/model shots are removed. When none is left, nothing is removed and the row asks for photos (`STOCK_OR_MODEL_LEAD_PHOTO`, or `PLACEHOLDER_ONLY` / `WRONG_ITEM_IN_PHOTOS` as blocks).
- **Price and quantity**: price > 0 and quantity > 0.
- **Store readiness**: the build preflight passes (policies, location, condition, measurement units, required aspects).

"Apply" and "Mark as checked" record the code in `fashion_enrichments.output.resolvedCodes`. The next check that reuses that result leaves those codes out, for Claude's issues and (since 2026-11-30) for the app's rule-check issues alike. Block issues and the data-checked codes (`DATA_CHECKED_CODES`: `MEASUREMENT_UNITS`, `MISSING_REQUIRED_ASPECT`, `PRICE_MISSING`, `QUANTITY_ZERO`) never drop out when they come from the listing data (the enrichment patch and the gate checks): they are worked out on every check and go away only when the data is right, so fixing one missing item specific does not hide another. Claude's own notes with the same codes (photo and model issues) do clear once the code is fixed (since 2026-11-30, `keepDataChecked: false`), otherwise a stale note could never be answered.

## AI approval

`FashionListingsService.review` is called as the user who started the live run:

- `authenticity_confirmed = true`.
- The notes start with `[ai_auto_approved]` and name the run, the enrichment and the model, and say "no physical inspection".
- `fashion_reviews.approval_source` is set to `ai_auto`, so AI approvals can be told apart from human ones (`human`, the default).
- A listing a person already approved keeps its human approval.

Only `fashion.publish.ai_auto` may start a live run. That permission is granted to `fashion_admin` only.

## Data

Migration `1792200000000-FashionPublishStudio`:

- **`fashion_enrichments`** (new table), one row per Claude call:
  - `fingerprint`, `applied_fingerprint`, `prompt_version`, `model`;
  - `status` (`ok`/`failed`), `verdict`, `confidence`;
  - `output` (validated JSON), `citations` (web pages), `usage`, `error`;
  - `applied_fields`, `before_values` (for rollback), `applied_at`, `batch_id`, `created_by_user_id`.
- **`fashion_publish_batches`**: `mode` (`next_n` | `studio`), `update_live_product_ids uuid[]`, `parent_batch_id`.
- Migration `1792300000000-FashionStudioMultiStore` (2026-11-30) adds to `fashion_publish_batches`: `run_group_id` (indexed), `next_batch_id`, `policy_overrides jsonb` (`fulfillmentPolicyId` / `paymentPolicyId` / `returnPolicyId`, eBay IDs; `{}` = store defaults), `requested_product_ids uuid[]`, and batch status `waiting`.
- Migration `1792600000000-FashionStudioSkipAi` (2026-12-03) adds `fashion_publish_batches.skip_ai boolean default false`.
- Migration `1792500000000-FashionStudioUpsert` (2026-12-03) adds `fashion_publish_batches.on_existing` (`update` | `skip`, default `skip`) and `update_fields text[]`, and `fashion_publish_batch_items.action` and `changes jsonb`.
- **`fashion_listing_pipeline`**: `enrichment_id`, `live_snapshot jsonb`.
- **`fashion_reviews`**: `approval_source` (`human` | `ai_auto`).
- **New pipeline states**: `ENRICHING`, `SKIPPED`, `PAUSED` (the AI provider refused for billing or credit; the row is unchanged and can be re-checked).

Rollback of a written enrichment: `fashion_enrichments.before_values` holds the previous title, brand, description, item specifics and `image_urls`.

## Create or update (2026-12-03)

The user's rule: **if the listing does not exist, create it; otherwise update it. Use the Inventory API; use the Trading API only when the update cannot be done without it.** Code: `fashion-live-update.service.ts` (eBay calls) and `fashion-live-update.rules.ts` (pure rules, tested).

**Fashion only.** A run picks only `catalog_products.vertical = 'fashion'` rows, only stores whose sole enabled vertical is Fashion can be a target (`fashionAccounts`), and `catalog_products.sku` is unique, so a SKU cannot also be a car part.

### Is it live?

Asked of eBay for each SKU and store, in this order. The first hit wins.

1. Inventory offers for the SKU (the linked channel's SKU, the catalogue SKU, the conflict-safe SKU), then the linked offer ID.
2. Trading `GetSellerList` by SKU, 50 SKUs per call, kept 30 minutes per run. Only reached when there is no live offer.
3. Trading `GetItem` confirms that the listing found in step 2 (or, if none, the listing ID Omni has) is still active.

- A listing with the same SKU on another eBay site does not count.
- A listing found on eBay but unknown to Omni is updated and then linked (`ebay_listing_channels`).
- A listing Omni calls published but eBay has ended counts as not live, so a new one is created. An ended Trading listing is unlinked first, so the new one goes through the Inventory API.
- If the Trading lookup fails and Omni knows of no listing, the row goes on as new with a `LIVE_CHECK_PARTIAL` note. If Omni does know one and it cannot be verified, the row stops with `LIVE_CHECK_FAILED`.

### What is sent

`update_fields` on the run: `title`, `description`, `specifics` (with category), `photos`, `price`, `quantity`. Default: the first four. **Parts not ticked keep their live value**, and issues about them (for example `PRICE_MISSING`) do not stop the row.

**Policies and location** (changed later on 2026-12-03, `updateFieldsFor`): a shipping, payment or return policy or a location **picked for the store** is always sent, to new and live listings. "Default" keeps what a live listing has on eBay; it never replaces it with the store default. `policies` in `update_fields` decides nothing any more; the page sends only `policies` when nothing is ticked and something is picked, so a run can change just these. The report shows policy names.

- Item specifics are merged: a live specific the catalogue does not have is kept.
- A missing price and a quantity of 0 are never sent.
- Nothing different → nothing sent; the row says "Already up to date".
- Before sending, the live item and offer are read again and saved to `fashion_listing_pipeline.live_snapshot`. If that save fails, nothing is sent.
- **Inventory:** the changes are laid over the full live item and offer, because eBay replaces whole bodies. The description goes on `offer.listingDescription`. When eBay refuses the price because the listing is in a sale (25019), the offer is sent once more without the price.
- **Trading:** `ReviseFixedPriceItem` with only the changed parts, for a listing with no Inventory offer. A picked policy is sent as `SellerProfiles` together with the listing's other two; if those are unknown (the listing does not use business policies) nothing is sent and the row says so. A location key has no Trading equivalent, so the location stays.

### Held for a person

`LIVE_VARIATION` (several sizes or colours in one listing), `LIVE_CURRENCY` (price ticked and the live price is in another currency), `LIVE_NOT_LINKED`, `LIVE_CHECK_FAILED`. The AI fixer never settles these.

### What the run records

`fashion_publish_batch_items.action` (`create` | `update`) and `changes` (`[{field, label, from, to}]`). A check-only run fills both and sends nothing. The report shows Created / Updated / Already up to date / Ready to create / Ready to update and the before and after of each part; the CSV has both columns. Re-checks and AI follow-up runs keep the run's choice.

An API client that does not send `onExisting` gets `skip`: live listings are left alone, as before. The pages send `update`.

## Skip the AI check (2026-12-03)

`skipAi` on a run (`fashion_publish_batches.skip_ai`): no Claude call, no AI changes to the listing, no AI fixer. Worker step: `checkWithoutAi`.

- **Still runs:** the eBay live check, photo processing, the text rules (`checkListingText`), store readiness (`buildPreflight`), manual holds, create or update.
- **Earlier AI verdicts:** a stored result for the same photos and data that has a *block* issue (counterfeit signs, wrong item, content risk) still blocks the row (`storedAiBlocks`). Doubts, low confidence and notes do not.
- **Who confirms:** nothing looks at the photos, so a live run needs `confirmAuthenticity: true` and the caller needs `fashion.publish.ai_auto`, `fashion.review` and `fashion.authenticity.review` (the rule of a live "Publish next N" batch). The approval is recorded as `human`, with a note that the AI check was skipped. A check-only run needs none of this.
- Works without `ANTHROPIC_API_KEY`. Each row carries the note `AI_SKIPPED`.
- A re-check keeps the choice; "Fix with AI" turns the AI back on. The run report's **Run N without the AI check** takes the paused, failed and needs-fix rows of a normal run.
- **Pages:** the checkbox "Skip the AI check" is off by default on the Studio page and in "Publish to other stores". A live start asks for confirmation.
- A **stopped** run (`status = 'cancelled'`) now shows as stopped, with its paused rows ready to retry. There is no Stop button yet; stopping is done on the server (pause the `fashion-batch-publish` queue, let active rows finish, set the batches `cancelled` and the open rows `PAUSED`, remove their jobs, resume).

## Shipping and returns text (2026-12-16)

Descriptions on the fashion stores are MergeKart store templates (see the decision log, 2026-12-16). When a live update sends the description (`description` is in the update fields, the default), `FashionLiveUpdateService.locatedDescription`:

- keeps the live MergeKart template when the catalogue description has nothing of its own (empty, a "Description for <SKU>" placeholder, the bare "Please review photos…" notice, or Omni's generated text with at most two facts before its "Details not listed were not confirmed…" line), instead of replacing the template with it;
- rewrites the template's shipping / returns lines with `localizeShippingText` from the offer's merchant location (eBay location address, cached 10 minutes per store) and the fulfillment / return policy rows in `ebay_business_policies` (handling time, returns accepted, return period);
- falls back to the neutral template text when the location or a policy is unknown, and never blocks the update on a lookup error.
- reads the return policy's `internationalOverride` when the item ships from outside the marketplace's country (eBay applies that half to such listings: e.g. "New UAE Stock Return Policy" is no returns domestically but 30 days, buyer pays, for a Dubai item on eBay US), and says who pays return shipping.

A description counts as a MergeKart template (`isTemplateDescription`) by the MergeKart footer, the artistic / PrimeWardrobe tab panes, or the Fashion Story title or its "Shipping Details" heading; the Fashion Story template has no `TITLE & SUBTITLE` marker.

Only Inventory API listings; Trading-only listings keep their description. A change of location or policy without a description update does not rewrite the text.

## API (`/api/fashion/publish-studio`)

| Method | Path | Permission | Purpose |
|---|---|---|---|
| GET | `capabilities` | `fashion.listings.view` | AI key configured, can auto-publish, limits (`maxTargets` 20), model |
| GET | `locations` | `fashion.listings.view` | Where items can be: every enabled eBay merchant location of the user's active Fashion stores (live, cached 5 min per store), with `accountIds` that already have each; `errors[]` per unreadable store; 502 only when none can be read |
| GET | `search?q=` | `fashion.listings.view` | Catalogue search for the tray (50 rows) |
| POST | `resolve` | `fashion.listings.view` | SKUs → rows, flags, cost estimate (max 5,000 since 2026-12-07; was 2,000); `targets[]`; `liveOn[]` per row lists the chosen targets it is live on |
| POST | `runs` | `fashion.publish` (+ `fashion.publish.ai_auto` when not `dryRun`) | Start run(s): one batch per target, later targets `waiting`; returns `runGroupId` and `runs[]`. `onExisting` (`update` \| `skip`, default `skip`) and `updateFields[]`, `skipAi` and `confirmAuthenticity` (2026-12-03). Up to 5,000 `catalogProductIds` (~195 KB; the API's JSON body limit is 5 MB since 2026-12-07, was Express's 100 KB default) |
| GET | `runs` | `fashion.listings.view` | Last 50 studio batches with state counts and store name |
| GET | `runs/:id` | `fashion.listings.view` | Report: totals, rows, grouped issues, `group[]` (every target of the run in order) |
| POST | `runs/:id/fixes` | `fashion.listings.update` | `apply` / `accept` / `hold` / `release` / `remove` for a code over rows; `apply` with `field`+`value` is the inline edit (`price` and `measurementsUnit` = `in`/`cm` allowed since 2026-11-30) |
| POST | `runs/:id/recheck` | `fashion.publish` | Follow-up run for chosen rows |

Every route also needs `fashion.access`. `GET /api/fashion/batch-publish/batches` now lists only `next_n` batches.

## Configuration

- `ANTHROPIC_API_KEY`: the backend reads it from the environment. `docker-compose.yml` maps `${ANTHROPIC_API_KEY:-}`. Prod has it in `/home/ubuntu/realtrackapp/.env` since 2026-11-27, so the next backend recreate with this compose picks it up. Without it the Studio shows a banner and refuses to start runs.
- The model and effort are constants in `backend/src/common/anthropic/anthropic.service.ts` (operator rule: this key is used only with `claude-haiku-5-5` at medium effort).
- `FASHION_STUDIO_WEB_SEARCH`: `on` (default) or `off`.
- Rough cost per new check: about $0.004 in tokens plus about $0.02 for two web searches. The UI estimate uses $0.024. A reused result costs nothing.

## Deploy notes

- New backend runtime dependency `@anthropic-ai/sdk@1.6.0`. A release image built by layering `dist/` over the live image keeps the old `node_modules` and would fail to boot. Install production dependencies from the new lockfile, or copy `node_modules`. See [SETUP_AND_DEPLOYMENT.md](../SETUP_AND_DEPLOYMENT.md).
- Migration `1792200000000-FashionPublishStudio` runs on boot in production (`DB_MIGRATIONS_RUN=true` since 2026-11-24). It is additive only.
- Production checks on 2026-11-29 (read-only):
  - `fashion_admin` is not customised, so the RBAC sync grants `fashion.publish.ai_auto`.
  - `ANTHROPIC_API_KEY` is in the live `.env`.
  - Live backend `main-286f89a9-20261128` (no drift from this branch's base).
  - Fashion stores: Artistic Haul, Primewardrobeusa and The Fashion Story are active; Prime Wardrobe De needs reconnect.
- The frontend changes too, so build a frontend image as well.

## Known limits (2026-12-03, create or update)

- Changing the location of an already live offer (`merchantLocationKey`) has not been tried on real eBay.
- Not yet run against real eBay. Checked with unit tests (mocked eBay) and in the browser on a local test database, where every eBay call fails. Start with a check-only run on about 10 SKUs.
- A listing that shares its SKU with a live listing on the store but was made by another tool is updated. A wrong SKU match would change the wrong listing; `live_snapshot` holds its earlier state.
- Trading calls share the account's daily limit (error 518). One lookup covers 50 SKUs.
- After a Trading lookup failure on a SKU Omni has never listed, a listing made outside Omni could get a second listing. The row carries `LIVE_CHECK_PARTIAL`.

## Known limits (2026-11-30, multi-store)

- Targets run strictly one after another; a 3-store run takes about three times as long as one store. A target starts only when every listing of the previous target has finished (a live publish waits for eBay's result).
- If the backend restarts while a target is the last one running, its completion still fires from the next finished item; a target whose items all finished before a crash stays `running`/`waiting` and needs a manual `activateWaitingBatch` (not seen in tests).
- Publishing to a marketplace other than the store's home one goes through the normal publish processor, which sets the store's `ebay_marketplace_id` to that marketplace (existing behaviour of the multi-store publisher). Pick the home marketplace last, or check the store's marketplace after a non-home run.
- Chosen policies are checked against the synced copy in `ebay_business_policies`; a policy deleted on eBay since the last sync fails at publish time with eBay's error.

## Known limits (2026-11-29)

- Not yet run against the live Anthropic API or eBay. Verified locally on an empty database with a fake store: migrations, boot, the UI flow, resolve, runs, grouped report, fix/accept/hold, re-check and the RBAC sync. The AI step and the S3 photo step need production credentials. The first production use should be a check-only run on about 10 SKUs.
- `LIVE_CHECK_FAILED` stops a row whenever eBay's offer lookup errors. That is safe, but an expired store token stops every row.
- Outdated 2026-12-03: an update used to re-send policies resolved the normal way. It now keeps the live policies and location unless one was picked for the store.
- When the `fashion_admin` role has been customised in production (`roles.is_customized`), the RBAC sync skips it. Grant `fashion.publish.ai_auto` by hand there.
