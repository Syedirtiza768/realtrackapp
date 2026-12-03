import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import type { PipelineImage } from './entities/fashion-publish.entities.js';
import { EBAY_TITLE_MAX } from './fashion-compliance.rules.js';
import {
  sizeTypesForSize,
  type Confidence,
  type RecommendedFix,
  type StudioIssue,
} from './fashion-enrichment.service.js';
import {
  DATA_CHECKED_CODES,
  isOpenIssue,
  measurementUnit,
} from './fashion-studio.rules.js';

/**
 * Publish Studio AI fixer (2026-12-01). The first Claude check raises issues
 * and often names the answer in the message ("the neck label reads PUMA") but
 * leaves no value a click can apply; on run 2bb56185 73 of 97 rows needing a
 * person had no suggested fix at all. The fixer is a second, focused Claude
 * call per listing that answers each open issue with a concrete change, or
 * confirms that nothing needs to change. The code below checks every answer
 * before anything is written.
 */
export const AI_FIX_PROMPT_VERSION = 'fashion-studio-fix-v1';

/** Automatic AI-fix follow-up re-checks per run (so a run cannot loop). */
export const MAX_AI_FIX_ROUNDS = 2;

/**
 * Codes only a person may settle: the AI may comment on them but its answer
 * is never written or accepted. Authenticity cannot be proven from photos
 * (operator rule 2026-11-09, kept for Studio runs), and the rest need
 * something outside the listing (eBay, the account, the photos themselves).
 */
export const PERSON_ONLY_CODES = new Set([
  'AUTHENTICITY_RISK',
  'COUNTERFEIT_SIGNAL',
  'LOGO_BRAND_MISMATCH',
  'CONTENT_RISK',
  'WRONG_ITEM_IN_PHOTOS',
  'PLACEHOLDER_ONLY',
  'NO_USABLE_IMAGES',
  'AI_BLOCKED',
  'AI_BILLING',
  'AI_CHECK_FAILED',
  'LIVE_NOT_LINKED',
  'LIVE_CHECK_FAILED',
  'LIVE_SNAPSHOT_FAILED',
  'LIVE_PRICE_DIFFERS',
  'LIVE_VARIATION',
  'LIVE_CURRENCY',
  'BUILD_NOT_CHECKED',
  'BUILD_CHECK_FAILED',
  // Store set-up (policies, location), not the listing.
  'POLICY_MISSING',
  'RETURN_POLICY',
  'MERCHANT_LOCATION',
]);

/** Issues the listing builder raises: only a change of the data clears them. */
const BUILD_CODES = new Set(['LISTING_BUILD', 'CONDITION_MISSING', 'IMAGE_REQUIRED', 'MEASUREMENT_UNITS']);

/** Open issues the fixer is asked about (person-only ones too, as advice). */
export function issuesForFixer(issues: StudioIssue[]): StudioIssue[] {
  return issues.filter((i) => isOpenIssue(i) && i.severity !== 'block');
}

/** May the fixer's "nothing to change" answer settle this issue? */
export function canAcceptByAi(issue: StudioIssue): boolean {
  return (
    issue.severity !== 'block' &&
    !PERSON_ONLY_CODES.has(issue.code) &&
    !DATA_CHECKED_CODES.has(issue.code) &&
    !BUILD_CODES.has(issue.code)
  );
}

const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };

export const AI_FIX_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['fixes'],
  properties: {
    fixes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['issue', 'action', 'changes', 'confidence', 'reason'],
        properties: {
          issue: { type: 'integer' },
          action: { type: 'string', enum: ['set', 'accept', 'none'] },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['field', 'value'],
              properties: {
                field: { type: 'string' },
                value: nullableString,
              },
            },
          },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          reason: { type: 'string' },
        },
      },
    },
  },
};

export const AI_FIX_SYSTEM_PROMPT = `You fix second-hand fashion listings for eBay so they can go live without a person. An earlier check of this listing raised the issues listed under "issues". For every issue, give one answer: the change that fixes it, or a confirmation that the listing is already right.

You get the item's photos (numbered from 0), the listing as it is now, what the earlier check read on the labels, eBay's item specifics for the category (with the allowed values where eBay only accepts its own list, and the Size Type values each Size allows), and the source measurements.

Answers:
- action "set": changes = one or more {field, value}. Fields: title | description | brand | price | quantity | measurementsUnit | categoryKeywords | aspect:<eBay aspect name> | leadPhoto | dropPhoto. For leadPhoto and dropPhoto the value is the photo number. categoryKeywords is a short eBay search phrase for the right category (department + item type, e.g. "boys jogger pants"); the app looks the category up. For an aspect with allowed values, copy one allowed value exactly; Size Type must be one that eBay pairs with the Size. price is a number in the marketplace currency with up to 2 decimals. measurementsUnit is "in" or "cm". title is at most 80 characters.
- action "accept": the issue is a note and the listing is already right as it is (the brand, type, department and size agree with the photos and labels, or the note asks for a check you have now done). Say what you checked in reason.
- action "none": you cannot settle it from the photos, the data and the web (for example authenticity, which only a physical inspection settles).

How to decide:
- The label or tag in the photos is the truth. Use what the earlier check read on the labels.
- Brand: the brand on the label or logo. "Unbranded" only when no brand shows anywhere and there is no label at all.
- Department: from the label, the size system (a kids age size means Boys/Girls/Unisex Kids), the cut and the category. Use an allowed value.
- Size: the label size mapped to the closest allowed value of the same size system (e.g. label "14" on a girls item → the kids value "14"; "EU 40" on a women's top → the matching allowed value). Then pick a Size Type eBay pairs with it.
- Measurement unit: decide from the numbers. Flat garment measurements in inches are small (pit to pit 14-30, length 18-36, waist flat 12-24, inseam 20-36); in centimetres they are about 2.5 times larger (pit to pit 38-75, length 50-90). Give "high" only when every number fits one unit and not the other.
- Price: when there is no price, search the web for this brand and item type (eBay sold and active listings, resale sites, the brand's retail price) and give a fair second-hand asking price in the marketplace currency, below the new retail price and never below 9.99. Give "high" when you found at least two prices for this brand and item type (new or used, any of those sites) and your price sits between the lowest used and the new price.
- Measurement item specifics (Inseam, Waist Size, Rise, Chest Size, Length and the like): the number and its unit, e.g. "32 in"; take them from the source measurements once the unit is settled. An item specific eBay wants as a plain number (e.g. Fabric Weight) gets a number only, never a word.
- Category: give categoryKeywords only when the current category is clearly wrong for the item in the photos. When the item's real department (from the label, the size system or the cut) is not in the category's allowed Department values, or its label size belongs to another department's size system (e.g. a women's "16 Reg" in a men's waist-size category), the category is wrong: give categoryKeywords for the right department and item type (e.g. "womens sweatpants") together with the Department, Size and Size Type that fit that department. Never pick a Department the item is not just because it is allowed.
- LOW_CONFIDENCE: check brand, item type, department and size against the photos and labels. When all four agree, answer "accept"; otherwise "set" the wrong ones.
- Missing required item specifics: fill each from the photos, labels or data. A value you cannot support gets confidence "low".
- Never invent: no value that the photos, labels, data or a web page you found do not support.
- Never claim an item is genuine. For AUTHENTICITY_RISK, COUNTERFEIT_SIGNAL and LOGO_BRAND_MISMATCH answer "none" and say in reason what a person should look at.

confidence: "high" = the photos, labels or numbers settle it and you would bet on it; "medium" = likely but a person should glance at it; "low" = a guess. Only "high" answers are applied without a person.

reason: one short sentence a person can check against the photos.

Reply with the JSON object only, one entry per issue number.`;

export interface AiFixChange {
  field: string;
  value: string;
}

/** One validated answer of the fixer. */
export interface AiFixDecision {
  /** Index into the issues sent. */
  issue: number;
  code: string;
  action: 'set' | 'accept' | 'none';
  changes: AiFixChange[];
  confidence: Confidence;
  reason: string;
  /** Raw changes the code refused, with why (kept for the audit). */
  refused: Array<{ field: string; value: string | null; why: string }>;
  /** Category keywords still to be looked up (resolved by the service). */
  categoryKeywords: string | null;
}

const CONF: Confidence[] = ['high', 'medium', 'low'];
const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null;

/**
 * Check the fixer's reply against the issues sent, eBay's aspects and the
 * photos sent. Changes that do not pass are dropped (listed in `refused`); a
 * "set" answer with no change left becomes "none".
 */
export function parseAiFixOutput(
  raw: Record<string, unknown>,
  issues: StudioIssue[],
  aspects: EbayAspect[],
  photos: Pick<PipelineImage, 'hash'>[],
): AiFixDecision[] {
  const list = Array.isArray(raw.fixes) ? (raw.fixes as Array<Record<string, unknown>>) : [];
  const seen = new Set<number>();
  const out: AiFixDecision[] = [];
  for (const f of list) {
    const n = Number(f.issue);
    if (!Number.isInteger(n) || n < 0 || n >= issues.length || seen.has(n)) continue;
    seen.add(n);
    const issue = issues[n];
    let action = (['set', 'accept', 'none'].includes(f.action as string) ? f.action : 'none') as AiFixDecision['action'];
    const confidence = CONF.includes(f.confidence as Confidence) ? (f.confidence as Confidence) : 'low';
    const reason = (str(f.reason) ?? '').slice(0, 500);
    const refused: AiFixDecision['refused'] = [];
    let categoryKeywords: string | null = null;
    const changes: AiFixChange[] = [];
    if (action === 'set') {
      const rawChanges = Array.isArray(f.changes) ? (f.changes as Array<Record<string, unknown>>) : [];
      // Aspect values that come with a new category are checked against that
      // category's aspects once it is looked up (revalidateAspects).
      const movesCategory = rawChanges.some((c) => str(c.field) === 'categoryKeywords' && str(c.value));
      for (const c of rawChanges) {
        const field = str(c.field);
        const value = str(c.value);
        if (!field) continue;
        if (value === null) {
          refused.push({ field, value, why: 'no value' });
          continue;
        }
        if (field === 'categoryKeywords') {
          categoryKeywords = value.slice(0, 80);
          continue;
        }
        const checked =
          movesCategory && field.startsWith('aspect:')
            ? { field, value: value.trim() }
            : checkChange(field, value, aspects, photos);
        if ('why' in checked) refused.push({ field, value, why: checked.why });
        else if (!changes.some((x) => x.field === checked.field)) changes.push(checked);
      }
      if (!movesCategory) pairSizeType(changes, aspects, refused);
      if (!changes.length && !categoryKeywords) action = 'none';
    }
    if (action === 'accept' && !canAcceptByAi(issue)) action = 'none';
    out.push({ issue: n, code: issue.code, action, changes, confidence, reason, refused, categoryKeywords });
  }
  return out;
}

/** Validate one change; returns the normalised change or why it was refused. */
export function checkChange(
  field: string,
  value: string,
  aspects: EbayAspect[],
  photos: Pick<PipelineImage, 'hash'>[],
): AiFixChange | { why: string } {
  const v = value.trim();
  switch (true) {
    case field === 'title':
      return v.length >= 10 && v.length <= EBAY_TITLE_MAX
        ? { field, value: v.replace(/\s+/g, ' ') }
        : { why: `title must be 10-${EBAY_TITLE_MAX} characters` };
    case field === 'description':
      return v.length >= 20 ? { field, value: v } : { why: 'description too short' };
    case field === 'brand':
      return v.length <= 65 ? { field, value: v } : { why: 'brand longer than 65 characters' };
    case field === 'price': {
      const n = Number(v.replace(/[^0-9.]/g, ''));
      return Number.isFinite(n) && n >= 9.99 && n <= 5000
        ? { field, value: n.toFixed(2) }
        : { why: 'price must be 9.99-5000' };
    }
    case field === 'quantity': {
      const n = Number(v);
      return Number.isInteger(n) && n >= 1 && n <= 50
        ? { field, value: String(n) }
        : { why: 'quantity must be a whole number 1-50' };
    }
    case field === 'measurementsUnit': {
      const unit = measurementUnit(v);
      return unit ? { field, value: unit } : { why: 'unit must be in or cm' };
    }
    case field === 'leadPhoto' || field === 'dropPhoto': {
      const i = Number(v);
      const hash = Number.isInteger(i) && i >= 0 && i < photos.length ? photos[i].hash : null;
      return hash ? { field, value: hash } : { why: 'no such photo' };
    }
    case field.startsWith('aspect:'): {
      const name = field.slice('aspect:'.length).trim();
      if (!name) return { why: 'aspect name missing' };
      const aspect = aspects.find((a) => norm(a.localizedAspectName) === norm(name));
      if (v.length > 65) return { why: 'aspect value longer than 65 characters' };
      if (!aspect) return { field: `aspect:${name}`, value: v };
      const eBayName = `aspect:${aspect.localizedAspectName}`;
      const selectionOnly =
        aspect.aspectConstraint.aspectMode === 'SELECTION_ONLY' || norm(aspect.localizedAspectName) === 'size';
      if (!selectionOnly || !(aspect.aspectValues ?? []).length) return { field: eBayName, value: v };
      const hit = (aspect.aspectValues ?? []).find((x) => norm(x.localizedValue) === norm(v));
      return hit
        ? { field: eBayName, value: hit.localizedValue }
        : { why: `"${v}" is not an allowed ${aspect.localizedAspectName}` };
    }
    default:
      return { why: `field ${field} cannot be set` };
  }
}

/**
 * Check an answer's aspect values against the aspects of the category the
 * listing ends up in (after a category move, or the current one).
 */
export function revalidateAspects(
  d: AiFixDecision,
  aspects: EbayAspect[],
  photos: Pick<PipelineImage, 'hash'>[],
  note = '',
) {
  d.changes = d.changes.flatMap((c) => {
    if (!c.field.startsWith('aspect:')) return [c];
    const checked = checkChange(c.field, c.value, aspects, photos);
    if ('why' in checked) {
      d.refused.push({ ...c, why: `${checked.why}${note}` });
      return [];
    }
    return [checked];
  });
  pairSizeType(d.changes, aspects, d.refused);
}

/** Size Type must pair with a Size set in the same answer. */
function pairSizeType(changes: AiFixChange[], aspects: EbayAspect[], refused: AiFixDecision['refused']) {
  const size = changes.find((c) => norm(c.field) === 'aspect:size');
  if (!size) return;
  const allowed = sizeTypesForSize(aspects, size.value);
  if (!allowed.length) return;
  const at = changes.findIndex((c) => norm(c.field) === 'aspect:size type');
  if (at >= 0) {
    const ok = allowed.find((t) => norm(t) === norm(changes[at].value));
    if (ok) changes[at] = { ...changes[at], value: ok };
    else {
      refused.push({ ...changes[at], why: `Size Type must be one of ${allowed.join(', ')} for size ${size.value}` });
      changes.splice(at, 1);
      if (allowed.length === 1) changes.push({ field: 'aspect:Size Type', value: allowed[0] });
    }
  } else if (allowed.length === 1) changes.push({ field: 'aspect:Size Type', value: allowed[0] });
}

/** A fix as the report's one-click "Apply suggested fix" shows it. */
export function toRecommendedFix(
  change: AiFixChange,
  product: CatalogProduct,
  photos: Pick<PipelineImage, 'hash' | 'index'>[],
): RecommendedFix {
  const from =
    change.field === 'title'
      ? product.title
      : change.field === 'brand'
        ? product.brand
        : change.field === 'categoryId'
          ? product.categoryId
          : change.field === 'price'
            ? product.price == null
              ? null
              : String(product.price)
            : null;
  const photoNo = (hash: string) => (photos.find((p) => p.hash === hash)?.index ?? 0) + 1;
  const label =
    change.field === 'leadPhoto'
      ? `Make photo ${photoNo(change.value)} the lead photo`
      : change.field === 'dropPhoto'
        ? `Remove photo ${photoNo(change.value)}`
        : change.field === 'measurementsUnit'
          ? `Measurements are in ${change.value === 'in' ? 'inches' : 'centimetres'}`
          : `Set ${change.field.replace(/^aspect:/, '').replace(/^categoryId$/, 'category')} to ${change.value.length > 60 ? `${change.value.slice(0, 57)}…` : change.value}`;
  return { field: change.field, from, to: change.value, label };
}

/** Rules that need no AI: operator rule 2026-11-30, quantity 0 → 1. */
export function ruleFixes(issues: StudioIssue[]): Map<number, AiFixDecision> {
  const out = new Map<number, AiFixDecision>();
  issues.forEach((issue, n) => {
    if (issue.code === 'QUANTITY_ZERO')
      out.set(n, {
        issue: n,
        code: issue.code,
        action: 'set',
        changes: [{ field: 'quantity', value: '1' }],
        confidence: 'high',
        reason: 'Quantity 0 is set to 1 (store rule: each SKU is one item)',
        refused: [],
        categoryKeywords: null,
      });
  });
  return out;
}
