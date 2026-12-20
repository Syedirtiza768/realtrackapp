import type { EbayCompatibilityPayload } from '../channels/ebay/ebay-api.types.js';

export interface ParsedFitmentRow {
  year: string;
  make: string;
  model: string;
  trim?: string;
  engine?: string;
  submodel?: string;
  notes?: string;
}

const MAX_YEAR_RANGE_SPAN = 100;
const MIN_VALID_YEAR = 1900;

/** Read a string value from the first present, non-empty key. */
function getString(raw: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const rawValue = raw[key];
    if (rawValue == null) continue;
    if (
      typeof rawValue !== 'string' &&
      typeof rawValue !== 'number' &&
      typeof rawValue !== 'boolean'
    ) {
      continue;
    }
    const value = String(rawValue).trim();
    if (value) return value;
  }
  return '';
}

/** Read MVL / discovery validation status from either column naming style. */
export function getFitmentValidationStatus(
  raw: Record<string, unknown>,
): string {
  return getString(raw, [
    'MvlStatus',
    'mvlStatus',
    'validationStatus',
    'ValidationStatus',
  ]).toLowerCase();
}

/**
 * Soft-invalid (`needs_review`) and hard-rejected rows must not be sent to eBay.
 * Untagged legacy rows can be retained for non-publish workflows, but publish
 * callers can require explicit MVL validation with selectPublishFitmentSource.
 */
export function isUnpublishableFitmentRow(
  raw: Record<string, unknown>,
): boolean {
  const status = getFitmentValidationStatus(raw);
  return status === 'rejected' || status === 'needs_review';
}

/**
 * Choose fitment source for publish payloads.
 * Prefer explicitly `valid` fitment_rows; if rows are status-tagged but none are valid,
 * omit compatibility rather than falling back to status-blind fitment_data.
 * With requireValidated=true, untagged legacy data is also omitted because
 * eBay rejects rows whose Make/Model/Year are not in the active MVL.
 */
export function selectPublishFitmentSource(
  fitmentData: Record<string, unknown>[] | null | undefined,
  fitmentRows: Record<string, unknown>[] | null | undefined,
  options?: { requireValidated?: boolean },
): Record<string, unknown>[] | undefined {
  const rows = Array.isArray(fitmentRows) ? fitmentRows : [];
  const data = Array.isArray(fitmentData) ? fitmentData : [];

  const validRows = rows.filter(
    (row) => getFitmentValidationStatus(row) === 'valid',
  );
  if (validRows.length > 0) return validRows;

  // Some enriched catalog rows store the validation status on fitmentData
  // rather than materializing fitmentRows. Treat that explicit status as
  // authoritative too; only status-blind legacy data is unsafe to publish.
  const validData = data.filter(
    (row) => getFitmentValidationStatus(row) === 'valid',
  );
  if (validData.length > 0) return validData;

  const hasStatusTaggedRows =
    rows.some((row) => Boolean(getFitmentValidationStatus(row))) ||
    data.some((row) => Boolean(getFitmentValidationStatus(row)));
  if (hasStatusTaggedRows) {
    // All tagged rows are needs_review/rejected — do not resurrect them via fitment_data.
    return undefined;
  }

  if (options?.requireValidated) return undefined;

  if (data.length > 0) return data;
  if (rows.length > 0) return rows;
  return undefined;
}

/** Marker stored on compatibility rows held back by the batch-template gate. */
export const TEMPLATED_COMPATIBILITY_HOLD = 'templated_batch_compatibility';

/** A batch must be at least this large before the template gate applies. */
const TEMPLATED_MIN_BATCH = 20;
/** Share of fitted products that must carry the same make/model set. */
const TEMPLATED_MIN_SHARE = 0.8;
/** Distinct vehicle-make brands that must appear for the batch to count as mixed. */
const TEMPLATED_MIN_VEHICLE_BRANDS = 4;

/** Vehicle makes used to tell a vehicle brand from an aftermarket part brand. */
const VEHICLE_MAKE_KEYS = new Set(
  [
    'Alfa Romeo', 'Audi', 'Bentley', 'BMW', 'Buick', 'Cadillac', 'Chevrolet',
    'Chrysler', 'Dodge', 'Ferrari', 'Fiat', 'Ford', 'GMC', 'Honda', 'Hyundai',
    'Infiniti', 'Jaguar', 'Jeep', 'Kia', 'Lamborghini', 'Land Rover',
    'Lexus', 'Lincoln', 'Maserati', 'Mazda', 'Mercedes-Benz', 'Mini',
    'Mitsubishi', 'Nissan', 'Opel', 'Peugeot', 'Porsche', 'Range Rover',
    'Renault', 'Saab', 'Seat', 'Skoda', 'Subaru', 'Suzuki', 'Tesla', 'Toyota',
    'Vauxhall', 'Volkswagen', 'Volvo',
  ].map((make) => normalizeMakeKey(make)),
);

function normalizeMakeKey(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Sorted "make|model" set for one product's compatibility rows, or null. */
function compatibilitySignature(fitment: unknown): string | null {
  if (!Array.isArray(fitment)) return null;
  const pairs = new Set<string>();
  for (const raw of fitment) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const make = normalizeMakeKey(row.Make ?? row.make);
    const model = normalizeMakeKey(row.Model ?? row.model);
    if (make && model) pairs.add(`${make}|${model}`);
  }
  return pairs.size > 0 ? [...pairs].sort().join(';') : null;
}

/**
 * Batch-template gate. Uploads sometimes paste one vehicle's compatibility
 * onto every row, for example one Volkswagen Transporter set on 143 parts
 * whose brands are Audi, Mercedes-Benz, BMW and others. MVL accepts the
 * vehicle because it exists, so the wrong fit would validate.
 *
 * Returns the indexes of the products to hold when all of these are true:
 * - at least TEMPLATED_MIN_BATCH products share one make/model set,
 * - that set covers at least TEMPLATED_MIN_SHARE of all fitted products,
 * - the batch names at least TEMPLATED_MIN_VEHICLE_BRANDS vehicle brands,
 * - most of those vehicle brands differ from the fitted make.
 * Aftermarket brands (Bosch, Mahle, ...) are not vehicle makes, so a single
 * model's aftermarket batch is not held.
 */
export function findTemplatedCompatibilityIndexes(
  entries: ReadonlyArray<{ brand?: string | null; fitment?: unknown }>,
): Set<number> {
  const held = new Set<number>();
  const bySignature = new Map<string, number[]>();
  let fitted = 0;
  entries.forEach((entry, index) => {
    const signature = compatibilitySignature(entry.fitment);
    if (!signature) return;
    fitted++;
    bySignature.set(signature, [...(bySignature.get(signature) ?? []), index]);
  });
  if (fitted === 0) return held;

  for (const [signature, indexes] of bySignature) {
    if (indexes.length < TEMPLATED_MIN_BATCH) continue;
    if (indexes.length / fitted < TEMPLATED_MIN_SHARE) continue;
    const fittedMakes = new Set(signature.split(';').map((p) => p.split('|')[0]));
    const vehicleBrands = indexes
      .map((i) => normalizeMakeKey(entries[i].brand))
      .filter((brand) => VEHICLE_MAKE_KEYS.has(brand));
    const distinctVehicleBrands = new Set(vehicleBrands);
    if (distinctVehicleBrands.size < TEMPLATED_MIN_VEHICLE_BRANDS) continue;
    const mismatched = vehicleBrands.filter((b) => !fittedMakes.has(b)).length;
    const matched = vehicleBrands.length - mismatched;
    if (mismatched / indexes.length < 0.5 || matched / indexes.length >= 0.5) {
      continue;
    }
    for (const i of indexes) held.add(i);
  }
  return held;
}

/** Tag every compatibility row of a held product so publish never sends it. */
export function holdTemplatedCompatibilityRows(
  fitment: unknown,
): Record<string, unknown>[] | undefined {
  if (!Array.isArray(fitment)) return undefined;
  return fitment
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    .map((row) => ({
      ...row,
      MvlStatus: 'needs_review',
      HeldReason: TEMPLATED_COMPATIBILITY_HOLD,
    }));
}

/** True when a product's stored compatibility was held by the template gate. */
export function isTemplatedCompatibilityHeld(fitment: unknown): boolean {
  return (
    Array.isArray(fitment) &&
    fitment.some(
      (row) =>
        !!row &&
        typeof row === 'object' &&
        (row as Record<string, unknown>).HeldReason ===
          TEMPLATED_COMPATIBILITY_HOLD,
    )
  );
}

/**
 * Fuzzy-match an MVL property value. Short queries are exact-only so tokens like
 * "s" / "1" / "17" cannot collapse onto S-Class or classic Mercedes "170".
 */
export function pickCanonicalPropertyValue(
  options: Array<{ value: string }>,
  query: string,
): string | undefined {
  const q = query.trim().toLowerCase();
  if (!q || options.length === 0) return undefined;

  const exact = options.find((o) => o.value.toLowerCase() === q);
  if (exact) return exact.value;

  // Length < 3: exact match only (X5 / RX / M3 already match exactly above).
  if (q.length < 3) return undefined;

  const prefix = options.find((o) => o.value.toLowerCase().startsWith(q));
  if (prefix) return prefix.value;

  // Contains matching only for longer queries (avoids "17" → "170").
  if (q.length >= 4) {
    const contains = options.find((o) => o.value.toLowerCase().includes(q));
    return contains?.value;
  }
  return undefined;
}

/**
 * Resolve one or more years from a fitment row.
 * Supports single `Year`/`year`, and `yearStart`/`yearEnd` ranges.
 */
function resolveYears(raw: Record<string, unknown>): string[] {
  const single = getString(raw, ['Year', 'year']);
  if (single) {
    const yearNum = Number(single);
    if (Number.isFinite(yearNum) && yearNum >= MIN_VALID_YEAR) {
      return [String(yearNum)];
    }
  }

  const startRaw = raw['yearStart'] ?? raw['YearStart'];
  const endRaw = raw['yearEnd'] ?? raw['YearEnd'];
  if (startRaw == null || endRaw == null) return [];

  const start = Number(startRaw);
  const end = Number(endRaw);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < MIN_VALID_YEAR ||
    end < start ||
    end - start > MAX_YEAR_RANGE_SPAN
  ) {
    return [];
  }

  const years: string[] = [];
  for (let y = start; y <= end; y++) {
    years.push(String(y));
  }
  return years;
}

function normalizeNoteValue(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    return value.trim() || undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim() || undefined;
  }
  return undefined;
}

/** Normalize a notes field that may be a string or an array of strings. */
function normalizeNotes(raw: Record<string, unknown>): string | undefined {
  const value = raw['Notes'] ?? raw['notes'];
  if (value == null) return undefined;
  if (Array.isArray(value)) {
    const joined = value
      .map((v) => normalizeNoteValue(v))
      .filter((v): v is string => Boolean(v))
      .join('; ');
    return joined || undefined;
  }
  return normalizeNoteValue(value);
}

/** Parse a fitment object from catalog JSON, pipeline export, or AI output. */
export function parseFitmentEntry(
  raw: Record<string, unknown>,
): ParsedFitmentRow | null {
  const make = getString(raw, ['Make', 'make']);
  const model = getString(raw, ['Model', 'model']);
  const year = getString(raw, ['Year', 'year']);
  if (!make || !model || !year) return null;

  const yearNum = Number(year);
  if (!Number.isFinite(yearNum) || yearNum < MIN_VALID_YEAR) return null;

  const trim = getString(raw, ['Trim', 'trim']) || undefined;
  const engine = getString(raw, ['Engine', 'engine']) || undefined;
  const submodel =
    getString(raw, ['Submodel', 'submodel', 'SubModel']) || undefined;
  const notes = normalizeNotes(raw);

  return { year, make, model, trim, engine, submodel, notes };
}

/** Lowercase and strip non-alphanumerics so "Mercedes-Benz" / "MERCEDES BENZ" /
 * "mercedes" compare equal, and "Land Rover" / "LandRover" compare equal. */
function normalizeMakeForComparison(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Minimal iterative Levenshtein distance (fine for short brand-name strings). */
function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = temp;
    }
  }
  return dp[n];
}

/**
 * True when `fitmentMake` looks like a typo, abbreviation, or formatting
 * variant of `rawBrand` (e.g. "Lincon"/"Lincoln", "MERCEDES"/"Mercedes-Benz",
 * "LandRover"/"Land Rover") rather than a genuinely different manufacturer.
 *
 * Fitment data commonly lists cross-brand platform-sharing applications (a
 * Nissan part's compatible-vehicle rows can legitimately include Infiniti; a
 * Lincoln part on a Ford platform can list Ford; Buick/Chevrolet, VW/Audi,
 * Mini/BMW, Toyota/Lexus behave the same way) — those are NOT the same
 * manufacturer as the part itself, so callers must not treat fitmentData's
 * make as authoritative in that case and should keep the original brand.
 * Only use fitmentMake as a *correction* when this returns true; otherwise
 * prefer it merely as a fallback when rawBrand is missing entirely.
 */
export function isSameMakeVariant(
  rawBrand: string,
  fitmentMake: string,
): boolean {
  const a = normalizeMakeForComparison(rawBrand);
  const b = normalizeMakeForComparison(fitmentMake);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const maxLen = Math.max(a.length, b.length);
  return levenshteinDistance(a, b) <= Math.min(3, Math.ceil(maxLen * 0.3));
}

/** Convert stored fitment rows to eBay Inventory API compatibility payload. */
export function fitmentDataToCompatibilityPayload(
  fitmentData: Record<string, unknown>[] | null | undefined,
  options?: { excludeRejected?: boolean; excludeNeedsReview?: boolean },
): EbayCompatibilityPayload | undefined {
  if (!Array.isArray(fitmentData) || fitmentData.length === 0) return undefined;

  const compatibleProducts: EbayCompatibilityPayload['compatibleProducts'] = [];
  const seenRows = new Set<string>();
  const excludeRejected = options?.excludeRejected !== false;
  const excludeNeedsReview = options?.excludeNeedsReview !== false;

  for (const raw of fitmentData) {
    const status = getFitmentValidationStatus(raw);
    if (excludeRejected && status === 'rejected') continue;
    if (excludeNeedsReview && status === 'needs_review') continue;

    const make = getString(raw, ['Make', 'make']);
    const model = getString(raw, ['Model', 'model']);
    const years = resolveYears(raw);
    if (!make || !model || years.length === 0) continue;

    const trim = getString(raw, ['Trim', 'trim']) || undefined;
    const engine = getString(raw, ['Engine', 'engine']) || undefined;
    const notes = normalizeNotes(raw);

    for (const year of years) {
      const properties: Array<{ name: string; value: string }> = [
        { name: 'Make', value: make },
        { name: 'Model', value: model },
        { name: 'Year', value: year },
      ];
      if (trim) properties.push({ name: 'Trim', value: trim });
      if (engine) properties.push({ name: 'Engine', value: engine });
      // US Motors Inventory API compatibility properties are Year/Make/Model/Trim/Engine.
      // Submodel is local catalog evidence only; sending it invalidates the whole row.

      const rowKey = properties
        .map((property) => `${property.name}:${property.value}`)
        .join('|');
      if (seenRows.has(rowKey)) continue;
      seenRows.add(rowKey);
      compatibleProducts.push({
        compatibilityProperties: properties,
        ...(notes ? { notes } : {}),
      });
    }
  }

  if (compatibleProducts.length === 0) return undefined;
  return { compatibleProducts };
}

const CORE_COMPATIBILITY_PROPERTY_NAMES = new Set(['make', 'model', 'year']);

function propertyByName(
  row: EbayCompatibilityPayload['compatibleProducts'][number],
  name: string,
): string {
  const wanted = name.toLowerCase();
  for (const property of row.compatibilityProperties ?? []) {
    if (property.name.trim().toLowerCase() !== wanted) continue;
    const value = property.value?.trim();
    if (value) return value;
  }
  return '';
}

/** True when a payload includes notes or optional Trim/Engine/Submodel fields. */
export function compatibilityHasOptionalFields(
  payload?: EbayCompatibilityPayload | null,
): boolean {
  for (const row of payload?.compatibleProducts ?? []) {
    if (row.notes?.trim()) return true;
    for (const property of row.compatibilityProperties ?? []) {
      const name = property.name.trim().toLowerCase();
      if (name && !CORE_COMPATIBILITY_PROPERTY_NAMES.has(name)) return true;
    }
  }
  return false;
}

/**
 * Reduce an Inventory API compatibility payload to unique Make/Model/Year rows.
 * Used when eBay accepts the PUT but rejects publish with error 25002 because
 * Trim/Engine/notes are not in the live US Motors vocabulary.
 */
export function toCoreCompatibilityPayload(
  payload?: EbayCompatibilityPayload | null,
): EbayCompatibilityPayload | undefined {
  if (!payload?.compatibleProducts?.length) return undefined;

  const seenRows = new Set<string>();
  const compatibleProducts: EbayCompatibilityPayload['compatibleProducts'] =
    [];

  for (const row of payload.compatibleProducts) {
    const make = propertyByName(row, 'Make');
    const model = propertyByName(row, 'Model');
    const year = propertyByName(row, 'Year');
    if (!make || !model || !year) continue;
    // eBay AU rows (au-fitment-translator.ts) need their Variant: AU rejects
    // Make/Model/Year alone. US Motors rows carry no Variant, so they are
    // unchanged.
    const variant = propertyByName(row, 'Variant');

    const rowKey = `make:${make.toLowerCase()}|model:${model.toLowerCase()}|year:${year.toLowerCase()}|variant:${variant.toLowerCase()}`;
    if (seenRows.has(rowKey)) continue;
    seenRows.add(rowKey);
    compatibleProducts.push({
      compatibilityProperties: [
        { name: 'Make', value: make },
        { name: 'Model', value: model },
        { name: 'Year', value: year },
        ...(variant ? [{ name: 'Variant', value: variant }] : []),
      ],
    });
  }

  if (compatibleProducts.length === 0) return undefined;
  return { compatibleProducts };
}

/** Serialize validated rows back to catalog fitment_data JSON. */
export function serializeValidatedFitmentRow(
  row: ParsedFitmentRow,
  mvlStatus: 'valid' | 'needs_review' | 'rejected',
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    Year: row.year,
    Make: row.make,
    Model: row.model,
    ...(row.trim ? { Trim: row.trim } : {}),
    ...(row.engine ? { Engine: row.engine } : {}),
    ...(row.submodel ? { Submodel: row.submodel } : {}),
    ...(row.notes ? { Notes: row.notes } : {}),
    MvlStatus: mvlStatus,
    ...extra,
  };
}
