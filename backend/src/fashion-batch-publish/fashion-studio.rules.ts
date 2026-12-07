import type { CatalogProduct } from '../catalog-import/entities/catalog-product.entity.js';
import { BadRequestException } from '@nestjs/common';
import type {
  FashionPublishBatch,
  PipelineImage,
  StudioPolicyOverrides,
} from './entities/fashion-publish.entities.js';
import type { ComplianceIssue } from './fashion-compliance.rules.js';
import type {
  AiFixNote,
  EnrichmentOutput,
  ImageKind,
  RecommendedFix,
  StudioIssue,
} from './fashion-enrichment.service.js';

/** Photo kinds that never belong on the eBay listing. */
const DROP_KINDS: Partial<Record<ImageKind, { code: string; label: string }>> =
  {
    branded_card: { code: 'BRANDED_CARD_PHOTO', label: 'store branded card' },
    banner: { code: 'BRANDED_CARD_PHOTO', label: 'store banner' },
    size_chart: { code: 'BRANDED_CARD_PHOTO', label: 'store size chart' },
    watermark: {
      code: 'IMAGE_WATERMARK',
      label: "watermark or another seller's branding",
    },
    placeholder: {
      code: 'PLACEHOLDER_ONLY',
      label: 'eBay "no image" placeholder',
    },
    different_item: {
      code: 'WRONG_ITEM_IN_PHOTOS',
      label: 'shows a different item',
    },
    collage: { code: 'IMAGE_COLLAGE', label: 'collage of several photos' },
    stock_or_model: {
      code: 'STOCK_OR_MODEL_LEAD_PHOTO',
      label: 'stock, retailer or model shot',
    },
  };

/**
 * Photos the AI marked keep=false are removed from the eBay set as long as a
 * real photo of the item remains. When nothing real would remain, nothing is
 * removed and the row goes to the report instead.
 */
export function studioImageDecisions(
  output: EnrichmentOutput,
  images: PipelineImage[],
): {
  issues: StudioIssue[];
  drops: Map<number, { code: string; reason: string }>;
} {
  const issues: StudioIssue[] = [];
  const drops = new Map<number, { code: string; reason: string }>();
  const usable = images.filter((i) => !i.excluded && !i.error);
  const byHash = new Map(usable.filter((i) => i.hash).map((i) => [i.hash!, i]));
  const findings = output.imageFindings.filter((f) => byHash.has(f.hash));

  for (const f of findings) {
    const rule = DROP_KINDS[f.kind];
    if (!rule && f.keep) continue;
    if (!rule && !f.keep && f.kind !== 'blurry') continue;
    const img = byHash.get(f.hash)!;
    drops.set(img.index, {
      code: rule?.code ?? 'IMAGE_BLURRY',
      reason: `Photo ${img.index + 1}: ${rule?.label ?? 'blurry'}${f.note ? ` (${f.note})` : ''}`,
    });
  }

  const remaining = usable.filter((i) => !drops.has(i.index));
  const realRemaining = remaining.filter((i) => {
    const kind = findings.find((f) => f.hash === i.hash)?.kind ?? 'ok';
    return kind === 'ok' || kind === 'label_or_tag' || kind === 'blurry';
  });

  if (!realRemaining.length) {
    const kinds = new Set(findings.map((f) => f.kind));
    const onlyPlaceholders =
      usable.length > 0 &&
      findings.length > 0 &&
      [...kinds].every((k) => k === 'placeholder');
    const code = onlyPlaceholders
      ? 'PLACEHOLDER_ONLY'
      : kinds.has('different_item')
        ? 'WRONG_ITEM_IN_PHOTOS'
        : 'STOCK_OR_MODEL_LEAD_PHOTO';
    issues.push({
      code,
      severity: code === 'STOCK_OR_MODEL_LEAD_PHOTO' ? 'review' : 'block',
      field: 'images',
      source: 'vision',
      message:
        code === 'PLACEHOLDER_ONLY'
          ? 'Every photo is an eBay "no image" placeholder; real photos are needed'
          : code === 'WRONG_ITEM_IN_PHOTOS'
            ? 'No photo shows this item'
            : 'No real photo of this item: only stock, model or store graphics. Add photos of the item',
    });
    drops.clear();
    return { issues, drops };
  }

  for (const [index, d] of drops)
    issues.push({
      code: d.code,
      severity: 'warn',
      field: 'images',
      source: 'vision',
      imageIndex: index,
      autoFixed: true,
      message: `${d.reason}; removed from the eBay photo set`,
    });
  if (realRemaining.length === 1)
    issues.push({
      code: 'TOO_FEW_PHOTOS',
      severity: 'info',
      field: 'images',
      source: 'vision',
      message: 'Only one real photo of the item remains',
    });
  return { issues, drops };
}

/** Claude's own issues as compliance issues with one-click fixes. */
export function studioModelIssues(
  output: EnrichmentOutput,
  product: CatalogProduct,
  images: PipelineImage[],
): StudioIssue[] {
  const indexOf = (hash: string | null) =>
    hash ? images.find((i) => i.hash === hash)?.index : undefined;
  return output.issues.map((i) => {
    const severity =
      i.severity === 'block'
        ? 'block'
        : i.severity === 'fix'
          ? 'review'
          : 'info';
    let fix: StudioIssue['fix'] = null;
    if (i.fixField && i.fixValue) {
      const from =
        i.fixField === 'title'
          ? product.title
          : i.fixField === 'brand'
            ? product.brand
            : i.fixField === 'categoryId'
              ? product.categoryId
              : null;
      fix = {
        field: i.fixField,
        from,
        to: i.fixValue,
        label: /Photo$/.test(i.fixField)
          ? `${i.fixField === 'leadPhoto' ? 'Make lead' : 'Remove'} photo ${(indexOf(i.fixValue) ?? 0) + 1}`
          : `Set ${i.fixField.replace(/^aspect:/, '')} to ${i.fixValue}`,
      };
    }
    return {
      code: i.code,
      severity,
      source: 'vision',
      imageIndex: indexOf(i.photoHash),
      message: i.message,
      fix,
    } as StudioIssue;
  });
}

/**
 * The auto-publish gate (docs/operations/FASHION_SKU_PUBLISH_STUDIO_AGENT_PROMPT_2026-11-29.md
 * section 3 item 5). Adds the issues that keep a row out of auto-publish; the
 * row publishes without a human only when `decide()` then says PASS/AUTO_FIXED.
 */
export function studioGateIssues(
  output: EnrichmentOutput,
  product: CatalogProduct,
  existing: ComplianceIssue[],
): StudioIssue[] {
  const issues: StudioIssue[] = [];
  const open = existing.filter((i) => !i.autoFixed);
  if (output.verdict === 'BLOCK' && !open.some((i) => i.severity === 'block'))
    issues.push({
      code: 'AI_BLOCKED',
      severity: 'block',
      source: 'vision',
      message: 'The AI check says this listing must not go live',
    });
  if (
    output.verdict === 'FIXABLE' &&
    !output.issues.length &&
    !open.some((i) => i.severity === 'review' || i.severity === 'block')
  )
    issues.push({
      code: 'AI_FIXABLE',
      severity: 'review',
      source: 'vision',
      message: 'The AI check reported issues that need a fix',
    });
  if (output.overallConfidence !== 'high')
    issues.push({
      code: 'LOW_CONFIDENCE',
      severity: 'review',
      source: 'vision',
      message: `AI confidence is ${output.overallConfidence}; a person should check brand, type, department and size`,
    });
  if (output.authenticity.risk === 'high')
    issues.push({
      code: 'COUNTERFEIT_SIGNAL',
      severity: 'block',
      source: 'vision',
      field: 'images',
      evidence: output.authenticity.signals.join('; ') || undefined,
      message: `Counterfeit signs: ${output.authenticity.note || output.authenticity.signals.join('; ') || 'see photos'}`,
    });
  else if (output.authenticity.risk === 'medium')
    issues.push({
      code: 'AUTHENTICITY_RISK',
      severity: 'review',
      source: 'vision',
      field: 'images',
      message: `Authenticity risk is medium: ${output.authenticity.note || output.authenticity.signals.join('; ') || 'high-risk group'}`,
    });
  if (
    output.logoMatchesDeclaredBrand === false &&
    !open.some((i) => i.code === 'LOGO_BRAND_MISMATCH')
  )
    issues.push({
      code: 'LOGO_BRAND_MISMATCH',
      severity: 'block',
      source: 'vision',
      field: 'images',
      message: `Visible logo/label (${output.visibleBrands.map((b) => b.brand).join(', ') || 'see photo'}) does not match the listing brand`,
    });
  if (product.price == null || Number(product.price) <= 0)
    issues.push({
      code: 'PRICE_MISSING',
      severity: 'review',
      field: 'price',
      message: 'No price is set',
    });
  if (product.quantity == null || product.quantity <= 0)
    issues.push({
      code: 'QUANTITY_ZERO',
      severity: 'review',
      message: 'Quantity is 0',
      fix: {
        field: 'quantity',
        from: String(product.quantity ?? 0),
        to: '1',
        label: 'Set quantity to 1',
      },
    });
  return issues;
}

export interface IssueGroupRow {
  productId: string;
  sku: string | null;
  title: string;
  thumbnail: string | null;
  state: string;
  message: string;
  severity: string;
  /** First suggested fix (kept for older clients); `fixes` has all of them. */
  fix: StudioIssue['fix'] | null;
  /** Every suggested fix of this code on the row, one per field. */
  fixes: NonNullable<StudioIssue['fix']>[];
  /** Field the issue is about (Edit opens on it), when known. */
  field: string | null;
  /** A person fixed or accepted this code on the row; waiting for the re-check. */
  done: boolean;
  /** The listing is on manual hold. */
  held: boolean;
  /** The row's other open issue codes (it is ready only when all are done). */
  otherCodes: string[];
  /** What the AI fixer said about this issue on the row, if it looked at it. */
  ai: AiFixNote | null;
}

export interface IssueGroup {
  code: string;
  severity: string;
  count: number;
  fixable: number;
  /** Rows already fixed or accepted (waiting for the re-check). */
  done: number;
  rows: IssueGroupRow[];
}

const SEVERITY_ORDER: Record<string, number> = {
  block: 0,
  review: 1,
  warn: 2,
  info: 3,
};

/**
 * Issues worked out from the listing data on every check (not from the stored
 * AI answer). eBay rejects the listing while they hold, so a person cannot mark
 * them as checked, and fixing one field does not hide the others: they go away
 * only when the data is right.
 */
export const DATA_CHECKED_CODES = new Set([
  'MEASUREMENT_UNITS',
  'MISSING_REQUIRED_ASPECT',
  'PRICE_MISSING',
  'QUANTITY_ZERO',
]);

/**
 * One line of the imported source measurements (`_sourceMeasurements`, a JSON
 * list of {Name, Value} without a unit), so a person can tell inches from cm.
 */
export function measurementSummary(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const list = JSON.parse(raw) as Array<{ Name?: string; Value?: unknown }>;
    if (!Array.isArray(list)) return raw.slice(0, 200);
    const parts = list
      .filter((m) => m?.Name && Number(m.Value) > 0)
      .map((m) => `${m.Name} ${Number(m.Value)}`);
    return parts.length ? parts.join(' · ') : null;
  } catch {
    return raw.slice(0, 200);
  }
}

/** `in` / `cm` from what a person typed, else null. */
export function measurementUnit(value: string): 'in' | 'cm' | null {
  const v = value.trim().toLowerCase();
  if (['in', 'inch', 'inches', '"'].includes(v)) return 'in';
  if (['cm', 'centimetre', 'centimetres', 'centimeter', 'centimeters'].includes(v)) return 'cm';
  return null;
}

/**
 * Leave out issues a person fixed or accepted in the report. Block issues and
 * data-checked issues always stay.
 */
export function withoutResolved(
  issues: StudioIssue[],
  resolved: string[] | undefined,
  options: { keepDataChecked?: boolean } = {},
): StudioIssue[] {
  if (!resolved?.length) return issues;
  // Data-checked codes stay only for issues computed from the listing data;
  // Claude's notes with the same code (keepDataChecked: false) can be cleared.
  const keepData = options.keepDataChecked ?? true;
  return issues.filter(
    (i) =>
      i.severity === 'block' ||
      (keepData && DATA_CHECKED_CODES.has(i.code)) ||
      !resolved.includes(i.code),
  );
}

/**
 * A run that skips the AI check still honours an earlier "do not list" verdict
 * (counterfeit signs, wrong item, content risk) on the same photos and data.
 * Only block issues count; doubts, low confidence and notes are skipped.
 */
export function storedAiBlocks(
  output: EnrichmentOutput,
  product: CatalogProduct,
  images: PipelineImage[],
): StudioIssue[] {
  const all = [
    ...studioImageDecisions(output, images).issues,
    ...studioModelIssues(output, product, images),
  ];
  const seen = new Set<string>();
  return [...all, ...studioGateIssues(output, product, all)]
    .filter((i) => i.severity === 'block' && !seen.has(i.code) && !!seen.add(i.code))
    .map((i) => ({ ...i, message: `Found by an earlier AI check of these photos: ${i.message}` }));
}

/** Every suggested fix of an issue (`fixes`, else the single `fix`). */
export function issueFixes(issue: StudioIssue): RecommendedFix[] {
  if (issue.fixes?.length) return issue.fixes;
  return issue.fix ? [issue.fix] : [];
}

/** An issue a person still has to act on (not auto-fixed, not a note). */
export const isOpenIssue = (i: StudioIssue) =>
  !i.autoFixed && i.severity !== 'info' && i.severity !== 'warn';

/**
 * Group open issues of the run's rows by code, most severe first. A code a
 * person already fixed or accepted on a row (`resolvedCodes`, never for block
 * issues) stays in its group marked `done` until the row is re-checked, so the
 * report shows the same state after a reload or to another person. Rows that
 * were checked again in a later run belong to that run's report.
 */
export function groupIssues(
  rows: Array<{
    productId: string;
    sku: string | null;
    title: string;
    thumbnail: string | null;
    state: string;
    issues: StudioIssue[];
    resolvedCodes?: string[] | null;
    held?: boolean;
    checkedLater?: boolean;
  }>,
): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  for (const row of rows) {
    if (row.state === 'PUBLISHED' || row.state === 'SKIPPED' || row.checkedLater)
      continue;
    const open = row.issues.filter(isOpenIssue);
    const codes = [...new Set(open.map((i) => i.code))];
    for (const issue of open) {
      const g = groups.get(issue.code) ?? {
        code: issue.code,
        severity: issue.severity,
        count: 0,
        fixable: 0,
        done: 0,
        rows: [],
      };
      groups.set(issue.code, g);
      if (
        (SEVERITY_ORDER[issue.severity] ?? 9) <
        (SEVERITY_ORDER[g.severity] ?? 9)
      )
        g.severity = issue.severity;
      // One entry per row: a second issue with the same code on the same
      // row (e.g. LOW_CONFIDENCE from a field and from the gate) is merged,
      // and all of its suggested fixes are kept (one per field).
      let entry = g.rows.find((r) => r.productId === row.productId);
      if (!entry) {
        entry = {
          productId: row.productId,
          sku: row.sku,
          title: row.title,
          thumbnail: row.thumbnail,
          state: row.state,
          message: issue.message,
          severity: issue.severity,
          fix: null,
          fixes: [],
          field: issue.field ?? null,
          done: false,
          held: !!row.held,
          otherCodes: codes.filter((c) => c !== issue.code),
          ai: null,
        };
        g.rows.push(entry);
        g.count += 1;
      } else {
        if (!entry.message.includes(issue.message))
          entry.message = `${entry.message}; ${issue.message}`;
        if (
          (SEVERITY_ORDER[issue.severity] ?? 9) <
          (SEVERITY_ORDER[entry.severity] ?? 9)
        )
          entry.severity = issue.severity;
        entry.field ??= issue.field ?? null;
      }
      for (const fix of issueFixes(issue)) {
        if (entry.fixes.some((f) => f.field === fix.field)) continue;
        if (!entry.fixes.length) g.fixable += 1;
        entry.fixes.push(fix);
        entry.fix ??= fix;
      }
      if (issue.aiFix && !entry.ai) entry.ai = issue.aiFix;
    }
  }
  for (const g of groups.values())
    for (const r of g.rows) {
      const resolved = rows.find((x) => x.productId === r.productId)?.resolvedCodes;
      r.done = r.severity !== 'block' && !!resolved?.includes(g.code);
      if (r.done) g.done += 1;
    }
  const settled = (g: IssueGroup) => (g.done === g.count ? 1 : 0);
  return [...groups.values()].sort(
    (a, b) =>
      settled(a) - settled(b) ||
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
      b.count - a.count,
  );
}

/**
 * Split pasted text into SKUs. Commas, semicolons and tabs always separate.
 * Several lines with no separator = one SKU per line (SKUs with spaces, such
 * as "AV18 -4809", survive). A single line with no separator splits on spaces.
 */
export function parseSkuInput(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const hasSeparators = lines.some((l) => /[,;\t]/.test(l));
  const parts = hasSeparators
    ? lines.flatMap((l) => l.split(/[,;\t]+/))
    : lines.length === 1
      ? lines[0].split(/\s+/)
      : lines;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of parts) {
    const sku = raw.trim().replace(/^["']|["']$/g, '');
    if (!sku) continue;
    const key = sku.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sku);
  }
  return out;
}

/** Alias inventory SKUs (`<sku>-RT…`) map to their base SKU. */
export function baseSku(sku: string): string {
  return sku.replace(/-RT[0-9A-Z]*$/i, '');
}

// ---------------------------------------------------------------------------
// Multi-store targets and policies (2026-11-30)
// ---------------------------------------------------------------------------

/** Store + marketplace targets in one run. */
export const MAX_STUDIO_TARGETS = 20;

/** One store + marketplace of a run, with its chosen policy IDs. */
export interface StudioTarget extends StudioPolicyOverrides {
  ebayAccountId: string;
  marketplaceId?: string;
}

/**
 * The run's targets: `targets`, or the single ebayAccountId/marketplaceId of
 * the first Studio version. Duplicates (same store and marketplace) are
 * dropped; the order is the order they run in.
 */
export function studioTargets(dto: {
  targets?: StudioTarget[];
  ebayAccountId?: string;
  marketplaceId?: string;
}): StudioTarget[] {
  const raw: StudioTarget[] = dto.targets?.length
    ? dto.targets
    : dto.ebayAccountId
      ? [{ ebayAccountId: dto.ebayAccountId, marketplaceId: dto.marketplaceId }]
      : [];
  const seen = new Set<string>();
  const out: StudioTarget[] = [];
  for (const t of raw) {
    const key = `${t.ebayAccountId}:${t.marketplaceId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  if (!out.length)
    throw new BadRequestException('Choose at least one store and marketplace');
  if (out.length > MAX_STUDIO_TARGETS)
    throw new BadRequestException(
      `At most ${MAX_STUDIO_TARGETS} store/marketplace targets per run`,
    );
  return out;
}

export const policiesOf = (t: StudioPolicyOverrides): StudioPolicyOverrides => ({
  fulfillmentPolicyId: t.fulfillmentPolicyId || undefined,
  paymentPolicyId: t.paymentPolicyId || undefined,
  returnPolicyId: t.returnPolicyId || undefined,
  merchantLocationKey: t.merchantLocationKey || undefined,
});

/** A Studio target's chosen policy IDs (none = store defaults apply). */
export function studioPolicies(batch: Pick<FashionPublishBatch, 'mode' | 'policyOverrides'>): StudioPolicyOverrides {
  if (batch.mode !== 'studio') return {};
  const o = batch.policyOverrides ?? {};
  const out: StudioPolicyOverrides = {};
  for (const key of ['fulfillmentPolicyId', 'paymentPolicyId', 'returnPolicyId', 'merchantLocationKey'] as const)
    if (typeof o[key] === 'string' && o[key]!.trim()) out[key] = o[key]!.trim();
  return out;
}

/** Where one listing stands on one store target, across every Studio run. */
export type TrackStatus =
  | 'published'
  | 'in_progress'
  | 'needs_fix'
  | 'blocked'
  | 'failed'
  | 'paused'
  | 'skipped'
  | 'checked'
  | 'not_started';

const IN_PROGRESS_STATES = new Set([
  'UNPUBLISHED',
  'IMAGES_PROCESSING',
  'IMAGES_READY',
  'ENRICHING',
  'COMPLIANCE_CHECK',
  'PUBLISHING',
]);

/**
 * Start of a run group for batch tracking: the earliest batch in it. A
 * multi-store run creates its batches one after another, so the batch a person
 * opens can start a moment after its siblings (2026-12-05: d324bfb5 and
 * 64a61ef3 began 2.3 s and 0.5 s before d60a836b, and 19 of their rows showed
 * "Not started").
 */
export function groupStart(
  rootCreatedAt: Date,
  group: ReadonlyArray<{ createdAt?: Date | null }>,
): Date {
  let start = rootCreatedAt;
  for (const g of group)
    if (g.createdAt && +g.createdAt < +start) start = g.createdAt;
  return start;
}

/**
 * Status of a listing on a target from its newest Studio item there and its
 * newest published eBay item there. A listing stays "published" while a later
 * update run is being checked or needs a fix (`updatePending`).
 */
export function trackStatus(
  latest: { state: string; dryRun: boolean; batchDone: boolean } | null,
  publishedItemId: string | null,
): { status: TrackStatus; updatePending: boolean } {
  if (latest && IN_PROGRESS_STATES.has(latest.state) && !latest.batchDone)
    return { status: 'in_progress', updatePending: !!publishedItemId };
  if (publishedItemId)
    return {
      status: 'published',
      updatePending: !!latest && latest.state !== 'PUBLISHED',
    };
  if (!latest) return { status: 'not_started', updatePending: false };
  switch (latest.state) {
    case 'NEEDS_REVIEW':
      return { status: 'needs_fix', updatePending: false };
    case 'BLOCKED':
      return { status: 'blocked', updatePending: false };
    case 'FAILED':
      return { status: 'failed', updatePending: false };
    case 'PAUSED':
      return { status: 'paused', updatePending: false };
    case 'SKIPPED':
      return { status: 'skipped', updatePending: false };
    case 'READY':
      return {
        status: latest.dryRun ? 'checked' : 'in_progress',
        updatePending: false,
      };
    case 'PUBLISHED':
      return { status: 'published', updatePending: false };
    default:
      // An unfinished state in a finished run: it stopped part way.
      return { status: 'failed', updatePending: false };
  }
}
