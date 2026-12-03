import type Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { Repository } from 'typeorm';
import { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import {
  ANTHROPIC_MODEL,
  AnthropicService,
} from '../common/anthropic/anthropic.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  fashionAspectsFromAttributes,
  fashionAttributeKeyForAspect,
  fashionFieldsForFamily,
  normalizeFashionCategoryFamily,
} from '../verticals/fashion.config.js';
import {
  FashionEnrichment,
  type PipelineImage,
} from './entities/fashion-publish.entities.js';
import {
  EBAY_TITLE_MAX,
  type ComplianceIssue,
} from './fashion-compliance.rules.js';

export const ENRICHMENT_PROMPT_VERSION = 'fashion-studio-v1';
const MAX_PHOTOS = 12;
const MAX_VALUES_PER_ASPECT = 400;

export type Confidence = 'high' | 'medium' | 'low';
export type ImageKind =
  | 'ok'
  | 'label_or_tag'
  | 'stock_or_model'
  | 'branded_card'
  | 'banner'
  | 'size_chart'
  | 'watermark'
  | 'placeholder'
  | 'different_item'
  | 'collage'
  | 'blurry';

export const STUDIO_ISSUE_CODES = [
  'SIZE_NOT_ALLOWED',
  'SIZE_TYPE_MISMATCH',
  'MISSING_REQUIRED_ASPECT',
  'BRAND_LABEL_MISMATCH',
  'DEPARTMENT_MISMATCH',
  'CATEGORY_MISMATCH',
  'CONDITION_WORDING',
  'STOCK_OR_MODEL_LEAD_PHOTO',
  'BRANDED_CARD_PHOTO',
  'PLACEHOLDER_ONLY',
  'TOO_FEW_PHOTOS',
  'MEASUREMENT_UNIT_UNCLEAR',
  'COUNTERFEIT_SIGNAL',
  'WRONG_ITEM_IN_PHOTOS',
  'CONTENT_RISK',
  'OTHER',
] as const;
export type StudioIssueCode = (typeof STUDIO_ISSUE_CODES)[number];

/**
 * A fix the report can apply with one click. `field` is title | description |
 * brand | categoryId | aspect:<eBay aspect name> | leadPhoto | dropPhoto;
 * `to` is the new value (photo fields: the photo's content hash).
 */
export interface RecommendedFix {
  field: string;
  from: string | null;
  to: string;
  label: string;
}

/** What the AI fixer said about one issue (since 2026-12-01). */
export interface AiFixNote {
  action: 'set' | 'accept' | 'none';
  confidence: Confidence;
  reason: string;
  /** True when the fixer wrote it to the listing (live runs, high confidence). */
  applied: boolean;
}

/**
 * ComplianceIssue plus the one-click fix the report offers. `fixes` holds
 * every change of a multi-field fix (e.g. Size and Size Type); `fix` is the
 * first, for older clients.
 */
export type StudioIssue = ComplianceIssue & {
  fix?: RecommendedFix | null;
  fixes?: RecommendedFix[];
  aiFix?: AiFixNote | null;
};

export interface EnrichmentOutput {
  verdict: 'PASS' | 'FIXABLE' | 'BLOCK';
  overallConfidence: Confidence;
  /** Photos are referred to by content hash so reordering never shifts them. */
  imageFindings: Array<{
    hash: string;
    kind: ImageKind;
    keep: boolean;
    note: string;
  }>;
  leadPhotoHash: string | null;
  labelReadings: {
    brand: string | null;
    size: string | null;
    material: string | null;
    countryOfManufacture: string | null;
    other: string | null;
  };
  authenticity: {
    risk: 'low' | 'medium' | 'high';
    signals: string[];
    note: string;
  };
  visibleBrands: Array<{ hash: string; brand: string }>;
  logoMatchesDeclaredBrand: boolean | null;
  title: string;
  titleConfidence: Confidence;
  brand: string | null;
  itemSpecifics: Array<{
    name: string;
    values: string[];
    confidence: Confidence;
    source: 'label' | 'photo' | 'seller_data' | 'web' | 'inferred';
  }>;
  descriptionHtml: string;
  descriptionConfidence: Confidence;
  issues: Array<{
    code: StudioIssueCode;
    severity: 'block' | 'fix' | 'info';
    message: string;
    photoHash: string | null;
    fixField: string | null;
    fixValue: string | null;
  }>;
  /**
   * Issue codes a person fixed or accepted in the report since this result
   * was made; the next check reusing this result leaves them out (never
   * block issues).
   */
  resolvedCodes?: string[];
}

export interface EnrichmentInput {
  product: CatalogProduct;
  /** Usable processed photos, in listing order. */
  images: PipelineImage[];
  marketplaceId: string;
  batchId: string | null;
  userId: string | null;
  /** Force a new call even when a stored result matches. */
  force?: boolean;
}

export interface EnrichmentResult {
  enrichment: FashionEnrichment;
  output: EnrichmentOutput;
  aspects: EbayAspect[];
  reused: boolean;
}

/** What `applyEnrichment` changes on a product (also used for dry runs). */
export interface EnrichmentPatch {
  title?: string;
  brand?: string;
  description?: string;
  attributes: Record<string, string | string[]>;
  /** Source URL of the photo to move to the front. */
  leadPhotoUrl?: string;
  appliedFields: string[];
  before: Record<string, unknown>;
  issues: StudioIssue[];
}

const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const nullableInt = { anyOf: [{ type: 'integer' }, { type: 'null' }] };
const confidenceEnum = { type: 'string', enum: ['high', 'medium', 'low'] };

/** Strict JSON schema for the reply (structured outputs). */
export const ENRICHMENT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'verdict',
    'overallConfidence',
    'imageFindings',
    'leadPhoto',
    'labelReadings',
    'authenticity',
    'visibleBrands',
    'logoMatchesDeclaredBrand',
    'title',
    'titleConfidence',
    'brand',
    'itemSpecifics',
    'descriptionHtml',
    'descriptionConfidence',
    'issues',
  ],
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FIXABLE', 'BLOCK'] },
    overallConfidence: confidenceEnum,
    imageFindings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['photo', 'kind', 'keep', 'note'],
        properties: {
          photo: { type: 'integer' },
          kind: {
            type: 'string',
            enum: [
              'ok',
              'label_or_tag',
              'stock_or_model',
              'branded_card',
              'banner',
              'size_chart',
              'watermark',
              'placeholder',
              'different_item',
              'collage',
              'blurry',
            ],
          },
          keep: { type: 'boolean' },
          note: { type: 'string' },
        },
      },
    },
    leadPhoto: nullableInt,
    labelReadings: {
      type: 'object',
      additionalProperties: false,
      required: ['brand', 'size', 'material', 'countryOfManufacture', 'other'],
      properties: {
        brand: nullableString,
        size: nullableString,
        material: nullableString,
        countryOfManufacture: nullableString,
        other: nullableString,
      },
    },
    authenticity: {
      type: 'object',
      additionalProperties: false,
      required: ['risk', 'signals', 'note'],
      properties: {
        risk: { type: 'string', enum: ['low', 'medium', 'high'] },
        signals: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' },
      },
    },
    visibleBrands: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['photo', 'brand'],
        properties: { photo: { type: 'integer' }, brand: { type: 'string' } },
      },
    },
    logoMatchesDeclaredBrand: {
      anyOf: [{ type: 'boolean' }, { type: 'null' }],
    },
    title: { type: 'string' },
    titleConfidence: confidenceEnum,
    brand: nullableString,
    itemSpecifics: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'values', 'confidence', 'source'],
        properties: {
          name: { type: 'string' },
          values: { type: 'array', items: { type: 'string' } },
          confidence: confidenceEnum,
          source: {
            type: 'string',
            enum: ['label', 'photo', 'seller_data', 'web', 'inferred'],
          },
        },
      },
    },
    descriptionHtml: { type: 'string' },
    descriptionConfidence: confidenceEnum,
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'code',
          'severity',
          'message',
          'photo',
          'fixField',
          'fixValue',
        ],
        properties: {
          code: { type: 'string', enum: [...STUDIO_ISSUE_CODES] },
          severity: { type: 'string', enum: ['block', 'fix', 'info'] },
          message: { type: 'string' },
          photo: nullableInt,
          fixField: nullableString,
          fixValue: nullableString,
        },
      },
    },
  },
};

export const ENRICHMENT_SYSTEM_PROMPT = `You prepare second-hand fashion listings for eBay. For each item you get its photos (numbered from 0 in the order given, with pixel size and format) and the listing data. You check the photos and data, then write an accurate, complete listing.

The photos are the evidence. The label or tag in the photos is the truth: when it contradicts the seller's brand, size, material or department, the label wins. The SKU's size suffix is usually right but not always. Seller titles and item specifics were often written by another AI tool and can be wrong: garbled brand names, sizes that contradict the label, "NWT" or "New" on pre-owned items, leftover words such as "Condition" or "Size Regular".

The listing data is the listing as it is now: title, brand, category and currentItemSpecifics. A person may already have corrected some of it in the app; personCorrected names those fields (e.g. "brand", "aspect:Department", "categoryId"). originalImportItemSpecifics is the record as it was first imported, kept only as extra evidence. Never raise an issue only because the original import differs from the current listing, never quote the original import as "seller data" in a message, and never suggest going back to it. Judge the current values against the photos and labels. For a field in personCorrected, raise an issue only when a label or tag in the photos clearly contradicts the current value.

Never invent anything. Do not add a brand, model or style name, material, measurement, year or feature that the photos, the seller data or a web page you found do not show. A web search may confirm a product line, model name or material that the photos or data already point to (a style code, a printed name). A fact you found only on the web, with nothing in the photos or data to back it, gets confidence "low". Never state a measurement unit (cm or inches) unless a label or a tape in the photo shows it. Do not mention the item's condition anywhere: the app adds the condition line itself.

Photos:
- kind "ok" = a real photo of this item; "label_or_tag" = a label, care tag or size tag of this item (keep these).
- "stock_or_model" = a retailer, catalogue, studio or AI model shot, a person or a ghost mannequin, not the seller's own photo of this item. The seller's own photos are usually white cut-outs or on a floor; a clean white photo proves nothing.
- "branded_card", "banner", "size_chart", "watermark" = store graphics or another seller's branding (an 800x800 PNG is usually a branded cover card; 1086x1448, 1122x1402 and 1254x1254 PNGs are usually generated model shots; 80x80 is eBay's "no image" placeholder).
- "placeholder", "different_item", "collage", "blurry" as named.
Set keep=false for every photo that should not be on the eBay listing. leadPhoto = the best clean front photo of the item, or null when there is none.

Authenticity: photos can show a contradiction but never prove an item genuine. risk "high" for clear counterfeit signs (a label of one brand with another brand's logo, a misspelled or distorted logo, a tag code of another colourway, a generic tag on a branded item, a sponsor patch that does not fit the item's era). Team and player jerseys, artist and band tees and luxury brands are high-risk groups: give risk "medium" unless the photos give no reason for doubt. A cartoon or print with nudity or adult content is a CONTENT_RISK block.

Title: at most 80 characters, eBay keyword order: Brand, line or model (only if confirmed), department (Mens, Womens, Boys, Girls), item type, key feature, colour, size. No condition words, no "NWT", no comparisons with other brands, no replica-type wording, no emoji or ALL CAPS shouting.

Item specifics: fill every aspect in "aspects" that the evidence supports, required ones first. For an aspect with "allowed" values you must copy one of those values exactly; if none fits, leave it out and raise an issue (SIZE_NOT_ALLOWED for Size). Size Type must be one of the values eBay pairs with the chosen Size ("sizeTypeFor"). Department must agree with the category and the item. Give each value its confidence and its source.

Description: HTML using only <p>, <ul>, <li>, <strong>, <br>. Two to four short paragraphs or a paragraph and a list: what the item is, the details visible in the photos (fabric, fit, closures, pockets, prints, label details), and a size note that repeats the label size. No condition, no shipping, returns or store policy text, no claims you cannot see.

Issues: one entry per problem a person must fix before the listing can go live, with code, severity ("block" = must not be listed, "fix" = can be fixed, "info" = note), message, the photo it concerns, and when you know the fix: fixField (title | description | brand | categoryId | aspect:<eBay aspect name> | leadPhoto | dropPhoto) and fixValue (the new value; for photos the photo number).

verdict: PASS when the listing can go live as you wrote it with no open fix or block issue; FIXABLE when issues remain that a person can fix; BLOCK for counterfeit signs, wrong item in the photos, placeholder-only photos or content risk. overallConfidence "high" only when the brand, item type, department and size are all confirmed by the photos or data.

Reply with the JSON object only.`;

const KINDS: ImageKind[] = [
  'ok',
  'label_or_tag',
  'stock_or_model',
  'branded_card',
  'banner',
  'size_chart',
  'watermark',
  'placeholder',
  'different_item',
  'collage',
  'blurry',
];
const CONF: Confidence[] = ['high', 'medium', 'low'];
const asConf = (v: unknown): Confidence =>
  CONF.includes(v as Confidence) ? (v as Confidence) : 'low';
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;
const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');

export function parseJsonText(text: string): Record<string, unknown> {
  const cleaned = text
    .replace(/^```(?:json)?/m, '')
    .replace(/```\s*$/m, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('reply had no JSON object');
  const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('reply JSON is not an object');
  return parsed as Record<string, unknown>;
}

/**
 * Validate the model reply and map its photo numbers (0..n-1, in the order
 * sent) back to listing image indexes. Throws on a reply that is not usable.
 */
export function parseEnrichmentOutput(
  raw: Record<string, unknown>,
  sent: Pick<PipelineImage, 'hash'>[],
): EnrichmentOutput {
  const toIndex = (n: unknown): string | null => {
    if (n === null || n === undefined || n === '') return null;
    const i = Number(n);
    return Number.isInteger(i) && i >= 0 && i < sent.length
      ? (sent[i].hash ?? null)
      : null;
  };
  const verdict = ['PASS', 'FIXABLE', 'BLOCK'].includes(raw.verdict as string)
    ? (raw.verdict as EnrichmentOutput['verdict'])
    : null;
  if (!verdict) throw new Error('reply has no valid verdict');
  const title = str(raw.title);
  if (!title) throw new Error('reply has no title');
  const arr = (v: unknown) =>
    (Array.isArray(v) ? v : []) as Array<Record<string, unknown>>;
  const labels = (raw.labelReadings ?? {}) as Record<string, unknown>;
  const auth = (raw.authenticity ?? {}) as Record<string, unknown>;
  const risk = ['low', 'medium', 'high'].includes(auth.risk as string)
    ? (auth.risk as 'low' | 'medium' | 'high')
    : 'high';
  return {
    verdict,
    overallConfidence: asConf(raw.overallConfidence),
    imageFindings: arr(raw.imageFindings)
      .map((f) => ({
        hash: toIndex(f.photo),
        kind: (KINDS.includes(f.kind as ImageKind)
          ? f.kind
          : 'ok') as ImageKind,
        keep: f.keep !== false,
        note: str(f.note) ?? '',
      }))
      .filter((f): f is typeof f & { hash: string } => f.hash !== null),
    leadPhotoHash: toIndex(raw.leadPhoto),
    labelReadings: {
      brand: str(labels.brand),
      size: str(labels.size),
      material: str(labels.material),
      countryOfManufacture: str(labels.countryOfManufacture),
      other: str(labels.other),
    },
    authenticity: {
      risk,
      signals: arr(auth.signals)
        .map((s) => (typeof s === 'string' ? s : JSON.stringify(s)))
        .filter(Boolean),
      note: str(auth.note) ?? '',
    },
    visibleBrands: arr(raw.visibleBrands)
      .map((b) => ({ hash: toIndex(b.photo), brand: str(b.brand) }))
      .filter(
        (b): b is { hash: string; brand: string } =>
          b.hash !== null && !!b.brand,
      ),
    logoMatchesDeclaredBrand:
      raw.logoMatchesDeclaredBrand === true ||
      raw.logoMatchesDeclaredBrand === false
        ? raw.logoMatchesDeclaredBrand
        : null,
    title,
    titleConfidence: asConf(raw.titleConfidence),
    brand: str(raw.brand),
    itemSpecifics: arr(raw.itemSpecifics)
      .map((s) => ({
        name: str(s.name) ?? '',
        values: (Array.isArray(s.values) ? s.values : [])
          .map((v) => String(v).trim())
          .filter(Boolean),
        confidence: asConf(s.confidence),
        source: (['label', 'photo', 'seller_data', 'web', 'inferred'].includes(
          s.source as string,
        )
          ? s.source
          : 'inferred') as EnrichmentOutput['itemSpecifics'][number]['source'],
      }))
      .filter((s) => s.name && s.values.length),
    descriptionHtml: str(raw.descriptionHtml) ?? '',
    descriptionConfidence: asConf(raw.descriptionConfidence),
    issues: arr(raw.issues).map((i) => {
      const fixField = str(i.fixField);
      let fixValue = str(i.fixValue);
      // Photo fixes carry a photo number; store the photo's hash.
      if (fixField && /^(leadPhoto|dropPhoto)$/.test(fixField))
        fixValue = toIndex(fixValue);
      return {
        code: (STUDIO_ISSUE_CODES.includes(i.code as StudioIssueCode)
          ? i.code
          : 'OTHER') as StudioIssueCode,
        severity: (['block', 'fix', 'info'].includes(i.severity as string)
          ? i.severity
          : 'fix') as 'block' | 'fix' | 'info',
        message: str(i.message) ?? 'Issue reported by the AI check',
        photoHash: toIndex(i.photo),
        fixField,
        fixValue,
      };
    }),
  };
}

/** Allowed-value lookup for one aspect (case-insensitive). */
function allowedValue(aspect: EbayAspect, value: string): string | null {
  const hit = (aspect.aspectValues ?? []).find(
    (v) => norm(v.localizedValue) === norm(value),
  );
  return hit?.localizedValue ?? null;
}

/** Size Type values eBay allows with a given Size value (empty = no constraint). */
export function sizeTypesForSize(
  aspects: EbayAspect[],
  size: string,
): string[] {
  const sizeAspect = aspects.find(
    (a) => norm(a.localizedAspectName) === 'size',
  );
  const value = sizeAspect?.aspectValues?.find(
    (v) => norm(v.localizedValue) === norm(size),
  );
  return (value?.valueConstraints ?? [])
    .filter((c) => norm(c.applicableForLocalizedAspectName) === 'size type')
    .flatMap((c) => c.applicableForLocalizedAspectValues);
}

function sanitizeHtml(html: string): string {
  return html
    .replace(
      /<\s*(script|style|iframe|object|embed|form|link|meta)[\s\S]*?<\s*\/\s*\1\s*>/gi,
      '',
    )
    .replace(
      /<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*>/gi,
      '',
    )
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<(?!\/?(p|ul|ol|li|strong|b|em|br)\b)[^>]*>/gi, '')
    .trim();
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );
}

function truncateTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (t.length <= EBAY_TITLE_MAX) return t;
  const cut = t.slice(0, EBAY_TITLE_MAX + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 40 ? cut.slice(0, space) : t.slice(0, EBAY_TITLE_MAX)).trim();
}

/**
 * Catalog attribute key for an eBay aspect, when the product's category family
 * stores it as a curated field; null = store it as a custom aspect.
 */
export function attributeKeyForAspect(
  product: CatalogProduct,
  aspectName: string,
): string | null {
  const key = fashionAttributeKeyForAspect(aspectName);
  if (!key) return null;
  const attrs = (product.verticalAttributes ?? {}) as Record<string, unknown>;
  const family = normalizeFashionCategoryFamily(attrs.categoryFamily as never);
  return fashionFieldsForFamily(family).some((f) => f.key === key) ? key : null;
}

/** Existing eBay-named specifics of a product, keyed by lower-case aspect name. */
function currentAspects(product: CatalogProduct): Map<string, string[]> {
  const attrs = (product.verticalAttributes ?? {}) as Record<
    string,
    string | string[]
  >;
  const out = new Map<string, string[]>();
  for (const [name, values] of Object.entries(
    fashionAspectsFromAttributes(attrs as never, product.brand),
  ))
    out.set(norm(name), values);
  return out;
}

/**
 * Turn a validated enrichment into catalog changes plus the issues it leaves.
 * Pure: never writes. Rules (operator decisions 2026-11-29):
 * - SELECTION_ONLY aspects take only eBay-allowed values; Size Type must pair
 *   with Size.
 * - A stored value changes only when the label (high confidence) contradicts
 *   it; otherwise enrichment fills gaps. Medium/low values become one-click
 *   fixes, not writes. A web-only fact is never written.
 * - Title and description are rewritten when their confidence is high. The
 *   condition sentence is built here from the stored condition, never by the model.
 */
export function buildEnrichmentPatch(
  product: CatalogProduct,
  output: EnrichmentOutput,
  aspects: EbayAspect[],
  images: Pick<PipelineImage, 'hash' | 'sourceUrl'>[],
): EnrichmentPatch {
  const patch: EnrichmentPatch = {
    attributes: {},
    appliedFields: [],
    before: {},
    issues: [],
  };
  const existing = currentAspects(product);
  // Fields a person fixed in the report win over the stored AI result.
  const humanFixed = new Set(
    (((product.verticalAttributes ?? {}) as Record<string, unknown>)
      ._studioFixedFields as string[] | undefined) ?? [],
  );
  const byName = new Map(aspects.map((a) => [norm(a.localizedAspectName), a]));
  const chosen = new Map<string, string[]>(existing);

  const title = truncateTitle(output.title);
  if (humanFixed.has('title')) {
    // keep the person's title
  } else if (
    output.titleConfidence === 'high' &&
    title &&
    title !== product.title
  ) {
    patch.before.title = product.title;
    patch.title = title;
    patch.appliedFields.push('title');
  } else if (title && title !== product.title) {
    patch.issues.push({
      code: 'LOW_CONFIDENCE',
      severity: 'review',
      field: 'title',
      source: 'vision',
      message: `AI title has ${output.titleConfidence} confidence: "${title}"`,
      fix: {
        field: 'title',
        from: product.title,
        to: title,
        label: 'Use the AI title',
      },
    });
  }

  const brand = output.brand;
  if (
    brand &&
    !humanFixed.has('brand') &&
    norm(brand) !== norm(product.brand ?? '')
  ) {
    const labelBrand = output.labelReadings.brand;
    const labelConfirms = !!labelBrand && norm(labelBrand) === norm(brand);
    if (!product.brand || labelConfirms) {
      patch.before.brand = product.brand;
      patch.brand = brand;
      patch.appliedFields.push('brand');
      chosen.set('brand', [brand]);
    } else {
      patch.issues.push({
        code: 'BRAND_LABEL_MISMATCH',
        severity: 'review',
        field: 'brand',
        source: 'vision',
        message: `Listing brand "${product.brand}" differs from the AI reading "${brand}"`,
        fix: {
          field: 'brand',
          from: product.brand,
          to: brand,
          label: `Set brand to ${brand}`,
        },
      });
    }
  }

  for (const spec of output.itemSpecifics) {
    const key = norm(spec.name);
    if (key === 'brand') continue;
    const aspect = byName.get(key);
    const name = aspect?.localizedAspectName ?? spec.name;
    if (humanFixed.has(`aspect:${name}`)) continue;
    let values = spec.values;
    if (aspect?.aspectConstraint.aspectMode === 'SELECTION_ONLY') {
      const mapped = values.map((v) => allowedValue(aspect, v));
      if (mapped.some((v) => v === null)) {
        patch.issues.push({
          code:
            key === 'size' ? 'SIZE_NOT_ALLOWED' : 'ASPECT_VALUE_NOT_ALLOWED',
          severity: aspect.aspectConstraint.aspectRequired ? 'review' : 'info',
          field: 'category',
          source: 'vision',
          message: `${name} "${values.join(', ')}" is not on eBay's list for this category`,
        });
        continue;
      }
      values = mapped as string[];
    }
    const current = existing.get(key);
    const same =
      current && current.map(norm).join('|') === values.map(norm).join('|');
    if (same) continue;
    const writable =
      spec.confidence === 'high' &&
      spec.source !== 'web' &&
      (!current?.length || spec.source === 'label');
    if (writable) {
      chosen.set(key, values);
      const attrKey = attributeKeyForAspect(product, name);
      if (attrKey) {
        patch.attributes[attrKey] = values.length > 1 ? values : values[0];
      } else {
        const attrs = (product.verticalAttributes ?? {}) as Record<
          string,
          unknown
        >;
        const names = [
          ...((patch.attributes.customAspectNames ??
            attrs.customAspectNames ??
            []) as string[]),
        ];
        const vals = [
          ...((patch.attributes.customAspectValues ??
            attrs.customAspectValues ??
            []) as string[]),
        ];
        const at = names.findIndex((n) => norm(n) === key);
        if (at >= 0) vals[at] = values.join(', ');
        else {
          names.push(name);
          vals.push(values.join(', '));
        }
        patch.attributes.customAspectNames = names;
        patch.attributes.customAspectValues = vals;
      }
      patch.before[`aspect:${name}`] = current ?? null;
      patch.appliedFields.push(`aspect:${name}`);
    } else {
      patch.issues.push({
        code: current?.length ? 'ASPECT_DIFFERS' : 'LOW_CONFIDENCE',
        severity: current?.length ? 'info' : 'review',
        field: 'category',
        source: 'vision',
        message: current?.length
          ? `${name}: listing has "${current.join(', ')}", AI read "${values.join(', ')}" (${spec.confidence}, ${spec.source})`
          : `${name} "${values.join(', ')}" has ${spec.confidence} confidence (${spec.source})`,
        fix: {
          field: `aspect:${name}`,
          from: current?.join(', ') ?? null,
          to: values.join(', '),
          label: `Set ${name} to ${values.join(', ')}`,
        },
      });
    }
  }

  // Size Type must pair with Size.
  const size = chosen.get('size')?.[0];
  const sizeType = chosen.get('size type')?.[0];
  if (size) {
    const allowedTypes = sizeTypesForSize(aspects, size);
    if (
      allowedTypes.length &&
      (!sizeType || !allowedTypes.map(norm).includes(norm(sizeType)))
    ) {
      patch.issues.push({
        code: 'SIZE_TYPE_MISMATCH',
        severity: 'review',
        field: 'category',
        source: 'vision',
        message: `eBay accepts Size "${size}" only with Size Type ${allowedTypes.join(' / ')}${sizeType ? ` (listing has "${sizeType}")` : ''}`,
        fix:
          allowedTypes.length === 1
            ? {
                field: 'aspect:Size Type',
                from: sizeType ?? null,
                to: allowedTypes[0],
                label: `Set Size Type to ${allowedTypes[0]}`,
              }
            : null,
      });
    }
  }

  // Every required aspect needs a value.
  for (const aspect of aspects.filter(
    (a) => a.aspectConstraint.aspectRequired,
  )) {
    const key = norm(aspect.localizedAspectName);
    if (!chosen.get(key)?.length)
      patch.issues.push({
        code: 'MISSING_REQUIRED_ASPECT',
        severity: 'review',
        field: 'category',
        source: 'vision',
        message: `eBay requires ${aspect.localizedAspectName} for this category and it is not set`,
      });
  }

  const body = sanitizeHtml(output.descriptionHtml);
  if (humanFixed.has('description')) {
    // keep the person's description
  } else if (body && output.descriptionConfidence === 'high') {
    const condition = product.conditionLabel?.trim();
    const html = condition
      ? `${body}\n<p><strong>Condition:</strong> ${escapeHtml(condition)}</p>`
      : body;
    if (html !== product.description) {
      patch.before.description = product.description;
      patch.description = html;
      patch.appliedFields.push('description');
    }
  } else if (body) {
    patch.issues.push({
      code: 'LOW_CONFIDENCE',
      severity: 'info',
      field: 'description',
      source: 'vision',
      message: `AI description has ${output.descriptionConfidence} confidence; the stored description was kept`,
    });
  }

  const leadUrl = output.leadPhotoHash
    ? images.find((i) => i.hash === output.leadPhotoHash)?.sourceUrl
    : undefined;
  const urls = product.imageUrls ?? [];
  if (
    leadUrl &&
    !humanFixed.has('leadPhoto') &&
    urls.includes(leadUrl) &&
    urls[0] !== leadUrl
  ) {
    patch.leadPhotoUrl = leadUrl;
    patch.before.imageUrls = [...urls];
    patch.appliedFields.push('leadPhoto');
  }
  return patch;
}

/** Apply a patch to a product object (no save). */
export function applyPatchToProduct(
  product: CatalogProduct,
  patch: EnrichmentPatch,
): CatalogProduct {
  if (patch.title) product.title = patch.title;
  if (patch.brand) product.brand = patch.brand;
  if (patch.description) product.description = patch.description;
  const attrs = {
    ...((product.verticalAttributes ?? {}) as Record<string, unknown>),
  };
  for (const [k, v] of Object.entries(patch.attributes)) attrs[k] = v;
  if (patch.brand) attrs.brand = patch.brand;
  product.verticalAttributes = attrs as CatalogProduct['verticalAttributes'];
  if (patch.leadPhotoUrl) {
    const urls = (product.imageUrls ?? []).filter(
      (u) => u !== patch.leadPhotoUrl,
    );
    product.imageUrls = [patch.leadPhotoUrl, ...urls];
  }
  return product;
}

@Injectable()
export class FashionEnrichmentService {
  private readonly logger = new Logger(FashionEnrichmentService.name);

  constructor(
    @InjectRepository(FashionEnrichment)
    private readonly repo: Repository<FashionEnrichment>,
    private readonly anthropic: AnthropicService,
    private readonly taxonomy: EbayTaxonomyApiService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

  isConfigured() {
    return this.anthropic.isConfigured();
  }

  /** Same photos + same source data + same prompt → same fingerprint. */
  fingerprint(product: CatalogProduct, images: PipelineImage[]): string {
    const attrs = (product.verticalAttributes ?? {}) as Record<string, unknown>;
    // Old aspect shape on purpose: a change in how values are split must not
    // invalidate stored checks (each would cost a new Claude call).
    const aspects = fashionAspectsFromAttributes(attrs as never, product.brand, {
      legacyCommaSplit: true,
    });
    return createHash('sha256')
      .update(
        JSON.stringify({
          v: ENRICHMENT_PROMPT_VERSION,
          i: images.map((i) => i.hash),
          t: product.title,
          b: product.brand,
          d: (product.description ?? '').slice(0, 3000),
          c: product.categoryId,
          k: product.conditionId,
          a: Object.keys(aspects)
            .sort()
            .map((k) => [k, aspects[k]]),
        }),
      )
      .digest('hex');
  }

  /** Latest usable enrichment whose source or applied state matches. */
  async findReusable(
    productId: string,
    fingerprint: string,
  ): Promise<FashionEnrichment | null> {
    return this.repo
      .createQueryBuilder('e')
      .where('e.catalog_product_id = :productId', { productId })
      .andWhere("e.status = 'ok'")
      .andWhere('e.prompt_version = :v', { v: ENRICHMENT_PROMPT_VERSION })
      .andWhere('(e.fingerprint = :fp OR e.applied_fingerprint = :fp)', {
        fp: fingerprint,
      })
      .orderBy('e.created_at', 'DESC')
      .getOne();
  }

  /** What earlier AI checks left on a row, without a new AI call. */
  async storedFor(
    product: CatalogProduct,
    images: PipelineImage[],
    enrichmentId: string | null,
  ): Promise<{ current: EnrichmentOutput | null; resolvedCodes: string[] }> {
    const current = await this.findReusable(
      product.id,
      this.fingerprint(product, images),
    );
    const last =
      current ??
      (enrichmentId ? await this.repo.findOneBy({ id: enrichmentId }) : null);
    const output = (e: FashionEnrichment | null) =>
      (e?.output ?? null) as unknown as EnrichmentOutput | null;
    return {
      current: output(current),
      resolvedCodes: output(last)?.resolvedCodes ?? [],
    };
  }

  async latestForProducts(productIds: string[]) {
    if (!productIds.length) return new Map<string, FashionEnrichment>();
    const rows = await this.repo
      .createQueryBuilder('e')
      .distinctOn(['e.catalog_product_id'])
      .where('e.catalog_product_id IN (:...ids)', { ids: productIds })
      .andWhere("e.status = 'ok'")
      .orderBy('e.catalog_product_id')
      .addOrderBy('e.created_at', 'DESC')
      .getMany();
    return new Map(rows.map((r) => [r.catalogProductId, r]));
  }

  async aspectsFor(
    categoryId: string | null,
    marketplaceId: string,
  ): Promise<EbayAspect[]> {
    if (!categoryId) return [];
    try {
      const tree = await this.taxonomy.getDefaultCategoryTreeId(marketplaceId);
      return await this.taxonomy.getItemAspectsForCategory(categoryId, tree);
    } catch (error) {
      this.logger.warn(
        `Taxonomy aspects for ${categoryId} failed: ${error instanceof Error ? error.message : error}`,
      );
      return [];
    }
  }

  /** Record a fixed/accepted code and, when given, the new applied state. */
  async markResolved(
    enrichmentId: string,
    code: string,
    appliedFingerprint: string | null,
  ) {
    const row = await this.repo.findOneBy({ id: enrichmentId });
    if (!row?.output) return;
    const output = row.output as unknown as EnrichmentOutput;
    output.resolvedCodes = [
      ...new Set([...(output.resolvedCodes ?? []), code]),
    ];
    row.output = output as unknown as Record<string, unknown>;
    if (appliedFingerprint) row.appliedFingerprint = appliedFingerprint;
    await this.repo.save(row);
  }

  async markApplied(
    enrichment: FashionEnrichment,
    patch: EnrichmentPatch,
    appliedFingerprint: string,
  ) {
    enrichment.appliedFields = patch.appliedFields;
    enrichment.beforeValues = patch.before;
    enrichment.appliedAt = new Date();
    enrichment.appliedFingerprint = appliedFingerprint;
    await this.repo.save(enrichment);
  }

  /** Get a stored enrichment for this state, or run Claude once. */
  async enrich(input: EnrichmentInput): Promise<EnrichmentResult> {
    const { product } = input;
    const photos = input.images.slice(0, MAX_PHOTOS);
    const aspects = await this.aspectsFor(
      product.categoryId,
      input.marketplaceId,
    );
    const fingerprint = this.fingerprint(product, input.images);
    if (!input.force) {
      const stored = await this.findReusable(product.id, fingerprint);
      if (stored?.output)
        return {
          enrichment: stored,
          output: stored.output as unknown as EnrichmentOutput,
          aspects,
          reused: true,
        };
    }

    const row = this.repo.create({
      organizationId: product.organizationId!,
      catalogProductId: product.id,
      fingerprint,
      promptVersion: ENRICHMENT_PROMPT_VERSION,
      model: ANTHROPIC_MODEL,
      batchId: input.batchId,
      createdByUserId: input.userId,
    });
    try {
      if (!photos.length) throw new Error('No usable photos to check');
      const content = await this.buildContent(product, photos, aspects);
      const tools: Anthropic.ToolUnion[] = this.webSearchEnabled()
        ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }]
        : [];
      const response = await this.anthropic.create({
        max_tokens: 8000,
        system: ENRICHMENT_SYSTEM_PROMPT,
        messages: [{ role: 'user', content }],
        ...(tools.length ? { tools } : {}),
        jsonSchema: ENRICHMENT_JSON_SCHEMA,
      });
      if (response.stop_reason === 'refusal')
        throw new Error('The model declined to check this listing');
      if (response.stop_reason === 'max_tokens')
        throw new Error('The reply was cut off (max_tokens)');
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const output = parseEnrichmentOutput(parseJsonText(text), photos);
      row.status = 'ok';
      row.verdict = output.verdict;
      row.confidence = output.overallConfidence;
      row.output = output as unknown as Record<string, unknown>;
      row.citations = citationsOf(response);
      row.usage = response.usage as unknown as Record<string, unknown>;
      const saved = await this.repo.save(row);
      return { enrichment: saved, output, aspects, reused: false };
    } catch (error) {
      row.status = 'failed';
      row.error = (
        error instanceof Error ? error.message : String(error)
      ).slice(0, 2000);
      await this.repo.save(row).catch(() => undefined);
      throw error;
    }
  }

  webSearchEnabled() {
    return (
      (
        this.config.get<string>('FASHION_STUDIO_WEB_SEARCH') ?? 'on'
      ).toLowerCase() !== 'off'
    );
  }

  /**
   * Photos + listing data + eBay aspects as one user message. `extra` is
   * merged into the listing data and `instruction` replaces the closing line
   * (the AI fixer uses both).
   */
  async buildContent(
    product: CatalogProduct,
    photos: PipelineImage[],
    aspects: EbayAspect[],
    options: { extra?: Record<string, unknown>; instruction?: string } = {},
  ): Promise<Anthropic.ContentBlockParam[]> {
    const blocks: Anthropic.ContentBlockParam[] = [];
    for (const [n, img] of photos.entries()) {
      const key = img.keys.large ?? img.keys.small;
      if (!key) continue;
      const buf = await this.storage.getObjectBuffer(key);
      blocks.push({
        type: 'text',
        text: `Photo ${n}: original ${img.width ?? '?'}x${img.height ?? '?'} ${img.format ?? ''}`.trim(),
      });
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/webp',
          data: buf.toString('base64'),
        },
      });
    }
    const aspectList = aspects
      .filter(
        (a) =>
          a.aspectConstraint.aspectRequired ||
          a.aspectConstraint.aspectUsage === 'RECOMMENDED',
      )
      .map((a) => {
        const entry: Record<string, unknown> = {
          name: a.localizedAspectName,
          required: a.aspectConstraint.aspectRequired,
          mode: a.aspectConstraint.aspectMode,
        };
        if (
          a.aspectConstraint.aspectMode === 'SELECTION_ONLY' ||
          norm(a.localizedAspectName) === 'size'
        )
          entry.allowed = (a.aspectValues ?? [])
            .slice(0, MAX_VALUES_PER_ASPECT)
            .map((v) => v.localizedValue);
        return entry;
      });
    const sizeTypeFor: Record<string, string[]> = {};
    const sizeAspect = aspects.find(
      (a) => norm(a.localizedAspectName) === 'size',
    );
    for (const v of (sizeAspect?.aspectValues ?? []).slice(
      0,
      MAX_VALUES_PER_ASPECT,
    )) {
      const types = (v.valueConstraints ?? [])
        .filter((c) => norm(c.applicableForLocalizedAspectName) === 'size type')
        .flatMap((c) => c.applicableForLocalizedAspectValues);
      if (types.length) sizeTypeFor[v.localizedValue] = types;
    }
    const data = {
      ...listingDataForPrompt(product),
      aspects: aspectList,
      sizeTypeFor,
      ...(options.extra ?? {}),
    };
    blocks.push({
      type: 'text',
      text: `Listing data:\n${JSON.stringify(data)}\n\n${options.instruction ?? 'Use web search at least once, on the brand plus any style code, model name or label text you can read, to confirm the product line, model name, material or original category. Then reply with the JSON object.'}`,
    });
    return blocks;
  }
}

/**
 * The listing as it is now, for the AI check. The first import's item
 * specifics travel separately as history: comparing against them made a fresh
 * check repeat issues a person had already corrected (2026-11-30, AVP-10212-XS
 * flagged "Seller data lists the brand as Piku" after the brand was fixed).
 */
export function listingDataForPrompt(product: CatalogProduct) {
  const attrs = (product.verticalAttributes ?? {}) as Record<string, unknown>;
  const corrected = [
    ...new Set([
      ...((attrs._studioFixedFields as string[] | undefined) ?? []),
      ...((attrs._confirmedKeys as string[] | undefined) ?? []),
    ]),
  ];
  return {
    sku: product.sku,
    title: product.title,
    brand: product.brand,
    category: { id: product.categoryId, name: product.categoryName },
    condition: { id: product.conditionId, label: product.conditionLabel },
    price: product.price,
    currentItemSpecifics: fashionAspectsFromAttributes(
      attrs as never,
      product.brand,
    ),
    personCorrected: corrected,
    originalImportItemSpecifics: attrs._sourceItemSpecifics ?? null,
    measurements: attrs.measurements ?? attrs._sourceMeasurements ?? null,
    description: (product.description ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 3000),
  };
}

export function citationsOf(
  response: Anthropic.Message,
): Array<{ url: string; title: string | null }> {
  const out = new Map<string, { url: string; title: string | null }>();
  for (const block of response.content) {
    if (block.type !== 'web_search_tool_result') continue;
    const content = block.content;
    if (!Array.isArray(content)) continue;
    for (const r of content)
      if (r.url) out.set(r.url, { url: r.url, title: r.title ?? null });
  }
  return [...out.values()].slice(0, 20);
}
