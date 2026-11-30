# Publish Studio session: 100 SKUs to 3 stores from Pakistan stock (2026-11-30)

A recorded, end-to-end use of Fashion Publish Studio on production
(`app.omnicoreholding.com`), signed in as Fashion Admin. Claude was allowed to
perform every data fix; authenticity sign-offs stayed with a person.

- **Goal:** publish 100 AVP SKUs (AVP-12013-L … AVP-20012-10) to Artistic Haul,
  The Fashion Story and Primewardrobeusa (EBAY_US), all with Pakistan settings.
- **Recording:** a narrated screen video was made from the session (local file,
  not in git).

## Settings used on every run

| Store | Shipping | Payment | Return | Location |
|---|---|---|---|---|
| Artistic Haul | PK Stock 29.99$ Domestic & Worldwide `265327739010` | UAE & PK Stock Payment Policy `265280714010` | PK 30 Days Return Policy `262162204010` | `KARACHI_PK` |
| Primewardrobeusa | PK Stock 29.99$ Domestic & Worldwide `267877268013` | UAE & PK Stock Payment Policy `267877894013` | PK 30 Days Return Policy `268176538013` | `KARACHI_PK` (copied to the account by the first live run) |
| The Fashion Story | PK Stock 29.99$ Domestic & Worldwide `305602684014` | UAE & PK Stock Payment Policy `305602695014` | PK 30 Days Return Policy `283310680014` | `KARACHI_PK` |

Mode: **Check, enrich and publish** (no approval step). "Update live listing" was never ticked.

## Rounds

| Round | Run group | First batch | Artistic Haul | Primewardrobeusa | The Fashion Story |
|---|---|---|---|---|---|
| 1 | `8730ec22` | `62e25c70` (AH), `94f1e6d1` (PW), `deed097c` (TFS) | 2 | 62 (+2 already live, skipped) | 66 |
| 2 | `bd00ffb2` | `7c661967` | +78 | +17 | +14 |
| 3 | `fe40a4e0` | `2e324f03` | +5 | +5 | +5 |
| 4 | `824e6fdf` | `ba3c0af5` | +8 | +8 | +8 |
| 5 | `5cc615db` | `78db39ef` (AVP-15048-L only) | +1 | +1 | +1 |
| **Total live** | | | **94 / 100** | **95 / 100** | **94 / 100** |

281 new eBay listings. Rounds 2–5 were started from the main Studio page with the
same 100 SKUs; already-live listings were skipped on each store. The tracking
page's "Publish to other stores" / "Re-check and publish" buttons ask for a
browser `confirm()`, which the embedded browser pane used for the recording
cannot show, so they were not used.

**eBay check (read-only, `GET /sell/inventory/v1/offer/{id}` per listing, end of
session):** 281 / 281 offers `ACTIVE`, `merchantLocationKey = KARACHI_PK`, and
fulfilment, payment and return policy IDs equal to the table above. Prices match
the catalogue (183 at $65). Result file on the server:
`/home/ubuntu/studio_verify_20261130.json`.

## Fixes applied, and how

Through the Studio UI (report and tracking page):

- **Apply suggested fix**, group by group, every round: Size Type pairing, size
  spelling (Large → L), department, brand read from labels, titles, colour,
  country of origin, condition wording ("New", "Gently Worn") removed.
- **Mark as checked** for Claude's medium-confidence notes (Low AI confidence,
  Other, Department / Category mismatch) once the data behind them was fixed.
- **Edit**: prices for the 6 unpriced items ($65 each, see below); Size M on
  AVP-12954; Inseam 28 in + Women + category 260954 on AVP-13012-M; Size S + new
  title on AVP-13004; Unbranded on AVP-12054-M and AVP-12283-M; boys' category
  on AVP-12046-13Y.
- **Inches** for the measurement-unit group (values: tee chest 17–26, pants
  outseam 37–49 flat, so inches).

Directly in the database (same fields the Studio fix writes, each with a backup
table), for bulk or repeated cases:

| Change | Rows | Backup table |
|---|---|---|
| Quantity 0 → 1 (operator rule: "always set qty 1 if it is 0") | 85 | `studio_qty_backup_20261130_62e25c70` |
| Measurements unit → inches, review flag off, `measurementsUnit` confirmed | 81 | `studio_unit_backup_20261130_62e25c70` |
| Category / department / brand (kids → 260966, women's tops → 53159, no category → 15687, Firefly, Bonobo Jeans) | 14 | `studio_catfix_backup_20261130_62e25c70` |
| Pants category / department (women's → 63863, boys' shorts → 15615, sleepwear) | 7 | `studio_catfix2_backup_20261130_62e25c70` |
| Remove non-numeric `Fabric Weight` custom aspect | 5 | `studio_fabricweight_backup_20261130` |
| "in the style of" removed (AVP-16431-M); Unbranded (AVP-12292-M, AVP-12908-L) | 3 | `studio_text_backup_20261130_62e25c70` |
| Sizes from eBay taxonomy + measurements (kids "12-13 Years", "XL", "6-7 Years"; "16 Tall"; waist 32 In; pajama pants out of Belts 2993 → 63855) | 13 | `studio_sizefix_backup_20261130` |

Every DB edit also added the field to `vertical_attributes._studioFixedFields`,
so the stored AI result does not overwrite it.

**Prices for the 6 unpriced items** (operator asked for a web-search recommendation):
comparable used graphic tees sell for about $7–35 on eBay; the store lists every
comparable tee in this batch at $65 (and the operator used $65 for the previous
batch), so all six got $65: AVP-12026-L Daisy Street, AVP-12027-M UNIQLO UT,
AVP-12028-XL B&C, AVP-15455-L Mosca Nova, AVP-15456-XXL H&M, AVP-15499-L
Reclaimed Vintage.

## Left for a person (not published)

The auto-mode safety check refused marking authenticity as checked, so these
stay with the operator:

| SKU | Why |
|---|---|
| AVP-12954 | Moncler sweatshirt, authenticity medium (luxury brand) |
| AVP-12763-M | Kaygo polo, print close to a luxury house's design |
| AVP-12283-M | Unbranded band/artist-style graphic tee |
| AVP-16439-M | Bershka tee with "Floralis" collaboration print |
| AVP-12469-S | Label brand differs ("Saint Malo" listing vs other tag) — authenticity + logo block |

Primewardrobeusa shows 5 because one of these is already live there.

## Product gaps found

1. **Fabric Weight written as a word.** Claude wrote `Heavyweight` / `Light` /
   `Medium`; eBay requires a number (> 0, one decimal). 5 publish failures across
   two stores. `buildEnrichmentPatch` should drop non-numeric values for
   numeric aspects.
2. **Stale suggestions undo category fixes.** After a category change, the
   stored AI suggestions still refer to the old category (e.g. "Set Department
   to Teens", "Size Type Kids not allowed"); applying a group's suggestions
   reverted AVP-12046-13Y and AVP-12199-13XL/TG to 15687. A category change
   should invalidate the old suggestions.
3. **Measurement-unit check surfaces late.** It appears only once a row's other
   issues are clear, so it costs one extra round per row. Checking it with the
   other data checks (or confirming the unit for the whole selection) would
   save rounds.
4. **No bulk edit for one field.** Quantity, unit and category fixes for many
   rows had to be done row by row or in SQL.
5. **Size Type on categories without it.** Boys' tops (260966) have no Size
   Type aspect, yet rows carried `Kids` / `Regular`.
6. **Re-check buttons need `confirm()`.** Fine in a normal browser; not usable
   from embedded/automated browsers.
