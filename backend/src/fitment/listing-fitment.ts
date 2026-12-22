/**
 * The one rule for which vehicle compatibility rows may leave Omni Core, used
 * by every publish and export path (2026-12-22):
 *
 * - rows marked rejected or needs_review never go out;
 * - rows that were never validated are checked against eBay's vehicle list
 *   first;
 * - batch-template held products send nothing;
 * - nothing is invented: when no row qualifies, the caller gets the reason.
 */
import type { EbayCompatibilityPayload } from '../channels/ebay/ebay-api.types.js';
import {
  fitmentDataToCompatibilityPayload,
  getFitmentValidationStatus,
  isTemplatedCompatibilityHeld,
  selectPublishFitmentSource,
} from './fitment-mvl.util.js';

/** eBay allows 3,000 compatibility rows on one listing. */
export const MAX_COMPATIBILITY_ROWS = 3000;

export const FITMENT_GAP_TEXT = {
  no_fitment: 'no vehicle fitment is stored for this product',
  not_approved: 'its fitment rows are all rejected or waiting for review',
  held_templated: 'its fitment is held because it looks copied across a batch',
  not_in_vehicle_list: "none of its vehicles match eBay's vehicle list",
  vehicle_list_unavailable: "eBay's vehicle list could not be read to check it",
  au_unmatched: 'no vehicle matches the eBay Australia vehicle list',
  au_lookup_failed: 'the eBay Australia vehicle list could not be read',
  marketplace_unsupported:
    'Omni Core does not build vehicle fitment for this eBay site yet',
} as const;

export type FitmentGap = keyof typeof FITMENT_GAP_TEXT;

export interface ListingFitment {
  payload?: EbayCompatibilityPayload;
  gap?: FitmentGap;
}

/** `EbayMvlService.validateFitmentData`, passed in so this stays testable. */
export type FitmentValidator = (
  rows: Record<string, unknown>[],
  categoryId: string,
  options: { keepNeedsReview: boolean },
) => Promise<{ accepted: Record<string, unknown>[]; apiUnavailable: boolean }>;

export interface FitmentProduct {
  fitmentData?: unknown;
  fitmentRows?: unknown;
  categoryId?: string | null;
}

const rowsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object',
      )
    : [];

const capped = (payload: EbayCompatibilityPayload): ListingFitment => ({
  payload: {
    compatibleProducts: payload.compatibleProducts.slice(
      0,
      MAX_COMPATIBILITY_ROWS,
    ),
  },
});

const vehicleKey = (row: Record<string, unknown>): string =>
  ['Make', 'Model', 'Year']
    .map((name) =>
      String(row[name] ?? row[name.toLowerCase()] ?? '')
        .trim()
        .toLowerCase(),
    )
    .join('|');

/**
 * Rows eBay's vehicle list accepts. A vehicle that only fails on its Trim or
 * Engine wording is kept as Make, Model and Year.
 */
export async function checkAgainstVehicleList(
  rows: Record<string, unknown>[],
  categoryId: string,
  validate: FitmentValidator,
): Promise<{ accepted: Record<string, unknown>[]; apiUnavailable: boolean }> {
  const full = await validate(rows, categoryId, { keepNeedsReview: false });
  const passed = new Set(full.accepted.map(vehicleKey));
  const cores = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const key = vehicleKey(row);
    if (passed.has(key) || !(row.Trim || row.Engine)) continue;
    cores.set(key, { Year: row.Year, Make: row.Make, Model: row.Model });
  }
  if (!cores.size) return full;
  const retried = await validate([...cores.values()], categoryId, {
    keepNeedsReview: false,
  });
  return {
    accepted: [...full.accepted, ...retried.accepted],
    apiUnavailable: full.apiUnavailable || retried.apiUnavailable,
  };
}

export async function resolveListingFitment(
  product: FitmentProduct,
  validate: FitmentValidator,
): Promise<ListingFitment> {
  const data = rowsOf(product.fitmentData);
  const rows = rowsOf(product.fitmentRows);
  if (isTemplatedCompatibilityHeld(data)) return { gap: 'held_templated' };

  const source = selectPublishFitmentSource(data, rows);
  const payload = fitmentDataToCompatibilityPayload(source);
  if (!source || !payload) {
    const tagged = [...data, ...rows].some((row) =>
      getFitmentValidationStatus(row),
    );
    return { gap: tagged ? 'not_approved' : 'no_fitment' };
  }
  if (source.every((row) => getFitmentValidationStatus(row) === 'valid')) {
    return capped(payload);
  }

  // Never validated: check each vehicle and year against eBay's list.
  const flat = payload.compatibleProducts.map((row) => ({
    ...Object.fromEntries(
      row.compatibilityProperties.map((p) => [p.name, p.value]),
    ),
    ...(row.notes ? { Notes: row.notes } : {}),
  }));
  const checked = await checkAgainstVehicleList(
    flat,
    product.categoryId ?? '',
    validate,
  );
  const accepted = fitmentDataToCompatibilityPayload(checked.accepted);
  if (accepted) return capped(accepted);
  return {
    gap: checked.apiUnavailable
      ? 'vehicle_list_unavailable'
      : 'not_in_vehicle_list',
  };
}
