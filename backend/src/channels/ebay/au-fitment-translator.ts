import type { EbayCompatibilityPayload } from './ebay-api.types.js';

/**
 * eBay AU fitment (2026-12-20).
 *
 * Omni stores US-style fitment rows (Year, Make, Model, Trim, Engine as in
 * "3.0L 2979CC l6 GAS DOHC"). eBay AU lists vehicles by variant ("AWD Petrol
 * 3.0L 6cyl 168kW M54 B30 (306S3)") and rejects every row without one:
 * 21916723 "Specify, at least Make, Model, Variant for each compatibility",
 * then 21917122 "All compatibilities are invalid". VerifyAddItem on Southern
 * Cross AU accepted Make, Model, Year, Variant rows.
 *
 * This turns each US row into the AU variants of the same make, model and
 * year whose engine size and fuel match. A row without engine detail maps to
 * every variant of that year (the row said "fits this year"). Rows whose make,
 * model or year eBay AU does not know are dropped and counted.
 */

export const EBAY_AU_CATEGORY_TREE_ID = '15';
/** eBay accepts up to 3,000 compatibility rows per Trading item. */
export const MAX_AU_COMPATIBILITY_ROWS = 3000;

export type FuelKind = 'Petrol' | 'Diesel' | 'Hybrid' | 'Electric' | 'LPG';

export interface EngineSpec {
  liters: number | null;
  fuel: FuelKind | null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function litersFrom(text: string): number | null {
  const l = /(\d+(?:\.\d+)?)\s*l\b/i.exec(text);
  if (l) return Math.round(Number(l[1]) * 10) / 10;
  const cc = /(\d{3,4})\s*cc\b/i.exec(text);
  if (cc) return Math.round(Number(cc[1]) / 100) / 10;
  return null;
}

/** US engine text, e.g. "3.0L 2979CC l6 GAS DOHC Naturally Aspirated". */
export function parseUsEngine(engine: string | null | undefined): EngineSpec {
  const text = (engine ?? '').trim();
  if (!text) return { liters: null, fuel: null };
  let fuel: FuelKind | null = null;
  if (/hybrid/i.test(text)) fuel = 'Hybrid';
  else if (/diesel/i.test(text)) fuel = 'Diesel';
  else if (/electric/i.test(text)) fuel = 'Electric';
  else if (/\b(lpg|propane|cng)\b/i.test(text)) fuel = 'LPG';
  else if (/\b(gas|gasoline|petrol|flex)\b/i.test(text)) fuel = 'Petrol';
  return { liters: litersFrom(text), fuel };
}

/** AU variant text, e.g. "AWD Petrol 3.0L 6cyl 168kW M54 B30 (306S3)". */
export function parseAuVariant(variant: string): EngineSpec {
  let fuel: FuelKind | null = null;
  if (/hybrid/i.test(variant)) fuel = 'Hybrid';
  else if (/diesel/i.test(variant)) fuel = 'Diesel';
  else if (/electric/i.test(variant)) fuel = 'Electric';
  else if (/\blpg\b/i.test(variant)) fuel = 'LPG';
  else if (/petrol/i.test(variant)) fuel = 'Petrol';
  return { liters: litersFrom(variant), fuel };
}

/** The variants of one make/model/year that fit a US row's engine. */
export function matchAuVariants(
  usEngine: string | null | undefined,
  variants: string[],
): string[] {
  const us = parseUsEngine(usEngine);
  if (us.liters == null && us.fuel == null) return [...variants];
  return variants.filter((v) => {
    const au = parseAuVariant(v);
    if (
      us.liters != null &&
      (au.liters == null || Math.abs(au.liters - us.liters) > 0.051)
    )
      return false;
    if (us.fuel != null && au.fuel != null && au.fuel !== us.fuel) return false;
    return true;
  });
}

/** eBay AU's spelling of a make, or null. */
export function matchAuMake(usMake: string, auMakes: string[]): string | null {
  const n = norm(usMake);
  return auMakes.find((m) => norm(m) === n) ?? null;
}

/**
 * eBay AU's model name for a US model: exact, then BMW "328i" → "3 Series",
 * Mercedes "C300" → "C-Class", then the longest AU model the US model starts with
 * ("Range Rover Sport HSE" → "Range Rover Sport").
 */
export function matchAuModel(
  make: string,
  usModel: string,
  auModels: string[],
): string | null {
  const n = norm(usModel);
  const exact = auModels.find((m) => norm(m) === n);
  if (exact) return exact;
  const pick = (name: string) =>
    auModels.find((m) => norm(m) === norm(name)) ?? null;
  if (/^bmw$/i.test(make.trim())) {
    const series = /^(\d)\d{2}[a-z]*\b/i.exec(usModel.trim());
    if (series) return pick(`${series[1]} Series`);
  }
  if (/^mercedes/i.test(make.trim())) {
    const cls = /^([A-Z]{1,3})\s?\d{2,3}/i.exec(usModel.trim());
    if (cls)
      return (
        pick(`${cls[1].toUpperCase()}-Class`) ??
        pick(`${cls[1].toUpperCase()} Class`)
      );
  }
  const prefix = auModels
    .filter(
      (m) =>
        norm(m).length >= 2 &&
        n.startsWith(norm(m)) &&
        /^[\s\-/]|^$/.test(usModel.trim().slice(m.length, m.length + 1)),
    )
    .sort((a, b) => b.length - a.length);
  return prefix[0] ?? null;
}

const prop = (
  row: EbayCompatibilityPayload['compatibleProducts'][number],
  name: string,
): string => {
  const p = row.compatibilityProperties.find(
    (x) => x.name.trim().toLowerCase() === name.toLowerCase(),
  );
  return p?.value?.trim() ?? '';
};

/** Lookups against eBay AU's vehicle list (cached by the caller). */
export interface AuVehicleLookup {
  makes(categoryId: string): Promise<string[]>;
  models(categoryId: string, make: string): Promise<string[]>;
  variants(
    categoryId: string,
    make: string,
    model: string,
    year: string,
  ): Promise<string[]>;
}

export interface AuFitmentResult {
  payload: EbayCompatibilityPayload | undefined;
  inputRows: number;
  outputRows: number;
  unmatchedRows: number;
}

export async function translateToAuFitment(
  compatibility: EbayCompatibilityPayload | null | undefined,
  categoryId: string,
  lookup: AuVehicleLookup,
): Promise<AuFitmentResult> {
  const input = compatibility?.compatibleProducts ?? [];
  if (!input.length)
    return {
      payload: undefined,
      inputRows: 0,
      outputRows: 0,
      unmatchedRows: 0,
    };
  const makes = await lookup.makes(categoryId);
  const out: EbayCompatibilityPayload['compatibleProducts'] = [];
  const seen = new Set<string>();
  let unmatched = 0;
  for (const row of input) {
    const year = prop(row, 'Year');
    const make = matchAuMake(prop(row, 'Make'), makes);
    if (!year || !make) {
      unmatched++;
      continue;
    }
    const model = matchAuModel(
      make,
      prop(row, 'Model'),
      await lookup.models(categoryId, make),
    );
    if (!model) {
      unmatched++;
      continue;
    }
    const variants = matchAuVariants(
      prop(row, 'Engine'),
      await lookup.variants(categoryId, make, model, year),
    );
    if (!variants.length) {
      unmatched++;
      continue;
    }
    for (const variant of variants) {
      const key = `${make}|${model}|${year}|${variant}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        compatibilityProperties: [
          { name: 'Make', value: make },
          { name: 'Model', value: model },
          { name: 'Year', value: year },
          { name: 'Variant', value: variant },
        ],
      });
      if (out.length >= MAX_AU_COMPATIBILITY_ROWS) break;
    }
    if (out.length >= MAX_AU_COMPATIBILITY_ROWS) break;
  }
  return {
    payload: out.length ? { compatibleProducts: out } : undefined,
    inputRows: input.length,
    outputRows: out.length,
    unmatchedRows: unmatched,
  };
}
