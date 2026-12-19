/**
 * Intake ("Add part") derived fields shared by the Catalog search
 * (`GET /api/listings/search?include=intake`) and the Inventory workbench.
 *
 * Phase 3 slice 3f: the Catalog list gains the workbench columns, so the
 * rules that used to live only in the workbench service live here, with
 * one definition for both lists.
 */

export type EnrichmentStatus =
  | 'idle'
  | 'ready'
  | 'enriching'
  | 'completed'
  | 'needs_review'
  | 'failed';

export const ENRICHMENT_STATUSES: readonly EnrichmentStatus[] = [
  'idle',
  'ready',
  'enriching',
  'completed',
  'needs_review',
  'failed',
];

/** Inline enrichment stages that mean a run is in progress. */
export const INLINE_RUNNING_STAGE_VALUES = [
  'vision_lookup',
  'enrichment',
  'generating_us',
  'generating_au',
  'generating_de',
] as const;

const INLINE_RUNNING_STAGES = new Set<string>(INLINE_RUNNING_STAGE_VALUES);

export const RUNNING_PIPELINE_STATUS_VALUES = [
  'pending',
  'uploading',
  'vin_decode',
  'category_mapping',
  'enrichment',
  'validation',
  'output_generation',
] as const;

const RUNNING_OPTIMIZATION_STATUSES = new Set(['pending', 'running']);

/** Failure reasons that mean "photos did not confirm the part" (needs a person). */
export const PHOTO_IDENTITY_REVIEW_MARKERS = [
  'photos did not confirm this part number',
  'part number could not be verified from photos',
];

/**
 * A failed run whose reason is a photo-identity review, on a listing with two
 * or more photos, needs a person rather than a retry. This is the
 * `needs_review` bucket of classifyFailureForUi() (enrichment-retry.service).
 */
export function isPhotoIdentityReview(
  reason: string | null | undefined,
  imageCount: number,
): boolean {
  if (!reason) return false;
  const r = reason.toLowerCase();
  if (
    r.startsWith('permanent_cannot_read_propert') ||
    r.startsWith('permanent_is_not_a_function') ||
    r.startsWith('permanent_is_not_defined')
  ) {
    return false;
  }
  return (
    imageCount >= 2 && PHOTO_IDENTITY_REVIEW_MARKERS.some((m) => r.includes(m))
  );
}

/** `itemPhotoUrl` is a `|`-separated list. */
export function parsePhotoUrls(raw: string | null | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split('|')
    .map((u) => u.trim())
    .filter(Boolean);
}

export interface MissingFieldsInput {
  title?: string | null;
  cBrand?: string | null;
  cOeOemPartNumber?: string | null;
  cManufacturerPartNumber?: string | null;
  itemPhotoUrl?: string | null;
  startPrice?: string | null;
  startPriceNum?: number | string | null;
  quantity?: string | null;
  quantityNum?: number | string | null;
  categoryId?: string | null;
  categoryName?: string | null;
  description?: string | null;
}

/** What a listing still lacks before it can be identified and listed. */
export function computeMissingFields(listing: MissingFieldsInput): string[] {
  const missing: string[] = [];
  if (!listing.title?.trim()) missing.push('Title');
  if (!listing.cBrand?.trim()) missing.push('Brand');
  if (
    !listing.cOeOemPartNumber?.trim() &&
    !listing.cManufacturerPartNumber?.trim()
  ) {
    missing.push('OEM/MPN');
  }
  if (parsePhotoUrls(listing.itemPhotoUrl).length < 2) {
    missing.push('Images (min 2)');
  }
  if (!listing.startPrice?.trim() && listing.startPriceNum == null) {
    missing.push('Price');
  }
  if (!listing.quantity?.trim() && listing.quantityNum == null) {
    missing.push('Quantity');
  }
  if (!listing.categoryId?.trim() && !listing.categoryName?.trim()) {
    missing.push('Category');
  }
  if (!listing.description?.trim()) {
    missing.push('Description');
  }
  return missing;
}

export interface EnrichmentStateInput {
  itemPhotoUrl?: string | null;
  enrichmentStage?: string | null;
  enrichmentLastFailureReason?: string | null;
}

export interface PipelineJobStateInput {
  status?: string | null;
  optimizationStatus?: string | null;
}

/**
 * Enrichment status from the listing's inline stage, else its pipeline job,
 * else whether it has the two photos identification needs.
 */
export function enrichmentStatusFromState(
  listing: EnrichmentStateInput,
  pipelineJob?: PipelineJobStateInput | null,
): EnrichmentStatus {
  const stage = listing.enrichmentStage;
  if (stage) {
    if (INLINE_RUNNING_STAGES.has(stage)) return 'enriching';
    if (stage === 'completed') return 'completed';
    if (stage === 'needs_review') return 'needs_review';
    if (stage === 'failed') {
      return isPhotoIdentityReview(
        listing.enrichmentLastFailureReason,
        parsePhotoUrls(listing.itemPhotoUrl).length,
      )
        ? 'needs_review'
        : 'failed';
    }
  }

  if (pipelineJob) {
    const optStatus = pipelineJob.optimizationStatus;
    if (optStatus) {
      if (RUNNING_OPTIMIZATION_STATUSES.has(optStatus)) return 'enriching';
      if (optStatus === 'completed') return 'completed';
      if (optStatus === 'needs_review') return 'needs_review';
      if (optStatus === 'failed') return 'failed';
    }
    if (pipelineJob.status === 'completed') return 'completed';
    if (pipelineJob.status === 'failed') return 'failed';
    return 'enriching';
  }

  return parsePhotoUrls(listing.itemPhotoUrl).length >= 2 ? 'ready' : 'idle';
}

/* ── SQL mirrors (alias `r` = listing_records, `pj` = its pipeline job) ── */

/** Number of photos in `itemPhotoUrl`. */
export const PHOTO_COUNT_SQL = (a = 'r') =>
  `(SELECT COUNT(*) FROM unnest(string_to_array(COALESCE(${a}."itemPhotoUrl", ''), '|')) u WHERE btrim(u) <> '')`;

/** Number of entries computeMissingFields() would return. */
export const MISSING_FIELD_COUNT_SQL = (a = 'r') => {
  const blank = (col: string) => `COALESCE(btrim(${a}."${col}"), '') = ''`;
  const flag = (cond: string) => `(CASE WHEN ${cond} THEN 1 ELSE 0 END)`;
  return `(${[
    flag(blank('title')),
    flag(blank('cBrand')),
    flag(
      `${blank('cOeOemPartNumber')} AND ${blank('cManufacturerPartNumber')}`,
    ),
    flag(`${PHOTO_COUNT_SQL(a)} < 2`),
    flag(`${blank('startPrice')} AND ${a}."startPriceNum" IS NULL`),
    flag(`${blank('quantity')} AND ${a}."quantityNum" IS NULL`),
    flag(`${blank('categoryId')} AND ${blank('categoryName')}`),
    flag(blank('description')),
  ].join(' + ')})`;
};

const sqlList = (values: readonly string[]) =>
  values.map((v) => `'${v.replace(/'/g, "''")}'`).join(',');

/**
 * Enrichment status as SQL, mirroring enrichmentStatusFromState(). Needs the
 * listing's pipeline job joined as `pj` (LEFT JOIN pipeline_jobs pj ON
 * pj.id = r.pipeline_job_id). A failed stage counts as needs_review when the
 * reason is a photo-identity review and the listing has two or more photos,
 * the same split classifyFailureForUi() makes.
 */
export const ENRICHMENT_STATUS_SQL = (a = 'r', pj = 'pj') => {
  const reviewReason = PHOTO_IDENTITY_REVIEW_MARKERS.map(
    (m) =>
      `LOWER(COALESCE(${a}."enrichmentLastFailureReason", '')) LIKE '%${m}%'`,
  ).join(' OR ');
  return `(CASE
    WHEN ${a}."enrichmentStage" IN (${sqlList(INLINE_RUNNING_STAGE_VALUES)}) THEN 'enriching'
    WHEN ${a}."enrichmentStage" = 'completed' THEN 'completed'
    WHEN ${a}."enrichmentStage" = 'needs_review' THEN 'needs_review'
    WHEN ${a}."enrichmentStage" = 'failed' THEN
      CASE WHEN (${reviewReason}) AND ${PHOTO_COUNT_SQL(a)} >= 2 THEN 'needs_review' ELSE 'failed' END
    WHEN ${pj}.id IS NOT NULL THEN CASE
      WHEN ${pj}.optimization_status IN ('pending','running') THEN 'enriching'
      WHEN ${pj}.optimization_status = 'completed' THEN 'completed'
      WHEN ${pj}.optimization_status = 'needs_review' THEN 'needs_review'
      WHEN ${pj}.optimization_status = 'failed' THEN 'failed'
      WHEN ${pj}.status = 'completed' THEN 'completed'
      WHEN ${pj}.status = 'failed' THEN 'failed'
      ELSE 'enriching' END
    WHEN ${PHOTO_COUNT_SQL(a)} >= 2 THEN 'ready'
    ELSE 'idle' END)`;
};
