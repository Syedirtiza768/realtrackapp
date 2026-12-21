import { createHash } from 'node:crypto';
import { normalizeListingText } from '../channels/ebay/ebay-listing-text.util.js';
import { EBAY_ASPECT_VALUE_MAX_LENGTH } from '../channels/ebay/ebay-listing-aspects.util.js';

/**
 * The enrichment file of a store list (docs/product/store-lists.md): a part's
 * values as this store would publish them, and what a filled-in file may
 * change. No database or eBay access here.
 */

/** Order matters: it is the order of the hashes in the version code. */
export const ENRICH_FIELDS = [
  'title',
  'description',
  'specifics',
  'category',
  'conditionNote',
  'price',
  'vehicles',
] as const;
export type EnrichField = (typeof ENRICH_FIELDS)[number];

/** Written in a "New …" cell to go back to the shared PIM value. */
export const CLEAR = 'CLEAR';
export const MAX_CONDITION_NOTE = 1000;
/** eBay's limit of vehicles on one listing. */
export const MAX_VEHICLES = 3000;

export type Specifics = Record<string, string[]>;
export type Vehicle = {
  year: string;
  make: string;
  model: string;
  trim?: string;
  engine?: string;
  notes?: string;
};
/** A Vehicles row: `year` may be a range such as 2010-2015. */
export type VehicleRange = Vehicle;

export type EnrichValues = {
  title: string;
  description: string;
  specifics: Specifics;
  category: string;
  conditionNote: string;
  price: number | null;
  vehicles: Vehicle[];
};

/** Belongs to the part itself, so it is corrected in the PIM, never per store. */
const PIM_ONLY_SPECIFICS = new Set([
  'brand',
  'mpn',
  'manufacturer part number',
  'upc',
  'ean',
  'hersteller',
  'herstellernummer',
]);

// ─── Version code ───

const tag = (id: string) => id.replace(/-/g, '').slice(0, 8);

const vehicleKey = (v: Vehicle) =>
  [v.year, v.make, v.model, v.trim ?? '', v.engine ?? '']
    .join('|')
    .toLowerCase();

export function fieldHash(field: EnrichField, values: EnrichValues): string {
  const value =
    field === 'vehicles'
      ? values.vehicles.map(vehicleKey).sort()
      : field === 'specifics'
        ? Object.entries(values.specifics).sort(([a], [b]) => (a < b ? -1 : 1))
        : values[field];
  return createHash('sha1')
    .update(JSON.stringify(value ?? null))
    .digest('hex')
    .slice(0, 4);
}

/** Which part and store a row is for, and what each field was when exported. */
export function versionCode(
  productId: string,
  storeId: string,
  values: EnrichValues,
): string {
  return `${tag(productId)}.${tag(storeId)}.${ENRICH_FIELDS.map((f) => fieldHash(f, values)).join('')}`;
}

export function readVersion(
  raw: string,
): { product: string; store: string; hash: (f: EnrichField) => string } | null {
  const m = /^([0-9a-f]{8})\.([0-9a-f]{8})\.([0-9a-f]{28})$/i.exec(raw.trim());
  if (!m) return null;
  const hashes = m[3].toLowerCase();
  return {
    product: m[1].toLowerCase(),
    store: m[2].toLowerCase(),
    hash: (f) => {
      const at = ENRICH_FIELDS.indexOf(f) * 4;
      return hashes.slice(at, at + 4);
    },
  };
}

export const isTagOf = (short: string, id: string) => tag(id) === short;

// ─── Reading cells ───

type Read<T> = { value: T } | { error: string };

const MARKUP_NOT_ALLOWED =
  /<\s*(script|style|iframe|form|object|embed|link|meta|input)\b|\son[a-z]+\s*=|javascript:/i;

export function readTitle(raw: string): Read<string> {
  const value = normalizeListingText(raw);
  if (/<\/?[a-z][^>]*>/i.test(value))
    return { error: 'The title contains HTML' };
  if (value.length > 80)
    return {
      error: `The title is ${value.length} characters long; eBay allows 80`,
    };
  return { value };
}

export function readDescription(raw: string, max: number): Read<string> {
  const value = raw.trim();
  if (MARKUP_NOT_ALLOWED.test(value))
    return {
      error: 'The description has code eBay refuses (scripts, styles or forms)',
    };
  if (value.length > max)
    return {
      error: `The description is ${value.length} characters long; the limit is ${max}`,
    };
  return { value };
}

export function readConditionNote(raw: string): Read<string> {
  const value = normalizeListingText(raw);
  return value.length > MAX_CONDITION_NOTE
    ? {
        error: `The condition note is ${value.length} characters long; eBay allows ${MAX_CONDITION_NOTE}`,
      }
    : { value };
}

/** Whole or two-decimal amounts, with or without a currency sign or thousands commas. */
export function readPrice(raw: string): Read<number> {
  const text = raw.trim().replace(/^(?:[A-Z]{3}|[A-Z]{0,2}[$€£])\s*/i, '');
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2}0*)?$/.test(text))
    return { error: `"${raw.trim()}" is not a price. Write it like 149.99` };
  const value = Number(text.replace(/,/g, ''));
  return value > 0 && value < 1_000_000
    ? { value }
    : { error: 'The price must be above zero' };
}

export const formatSpecifics = (s: Specifics): string =>
  Object.entries(s)
    .flatMap(([name, values]) => values.map((v) => `${name}: ${v}`))
    .join('\n');

/**
 * One "Name: value" per line. A name on several lines has several values.
 * `current` tells an unchanged Brand or MPN line from an attempt to change it.
 */
export function readSpecifics(
  raw: string,
  current: Specifics = {},
): Read<Specifics> {
  const value: Specifics = {};
  for (const line of raw.split(/\r?\n|\s\|\s/)) {
    if (!line.trim()) continue;
    const at = line.indexOf(':');
    const name = normalizeListingText(line.slice(0, Math.max(at, 0)));
    const text = normalizeListingText(line.slice(at + 1));
    if (at < 1 || !name || !text)
      return {
        error: `Item specifics need one "Name: value" per line; "${line.trim().slice(0, 60)}" is not`,
      };
    if (PIM_ONLY_SPECIFICS.has(name.toLowerCase())) {
      const same = Object.entries(current).some(
        ([k, v]) =>
          k.toLowerCase() === name.toLowerCase() &&
          v.some((x) => x.toLowerCase() === text.toLowerCase()),
      );
      if (same) continue;
      return {
        error: `${name} belongs to the part itself. Correct it in the PIM, not for one store`,
      };
    }
    if (name.length > 40)
      return { error: `The specific name "${name}" is over 40 characters` };
    if (text.length > EBAY_ASPECT_VALUE_MAX_LENGTH)
      return {
        error: `${name} is ${text.length} characters long; eBay allows ${EBAY_ASPECT_VALUE_MAX_LENGTH}`,
      };
    const key =
      Object.keys(value).find((k) => k.toLowerCase() === name.toLowerCase()) ??
      name;
    value[key] = [...new Set([...(value[key] ?? []), text])];
  }
  return { value };
}

/** Adds or replaces by name, whatever the case; other specifics stay. */
export function mergeSpecifics(base: Specifics, changes: Specifics): Specifics {
  const out = { ...base };
  for (const [name, values] of Object.entries(changes)) {
    const known = Object.keys(out).find(
      (k) => k.toLowerCase() === name.toLowerCase(),
    );
    out[known ?? name] = values;
  }
  return out;
}

// ─── Vehicles ───

/** "2010", "2010-2015" or "2010, 2012-2013" as single years. */
export function readYears(raw: string, now = new Date()): string[] | null {
  const last = now.getFullYear() + 2;
  const years = new Set<number>();
  for (const part of raw.split(/[,;]/)) {
    const m = /^\s*(\d{4})\s*(?:(?:-|–|to)\s*(\d{4})\s*)?$/i.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    if (from < 1900 || to < from || to > last) return null;
    for (let y = from; y <= to; y++) years.add(y);
  }
  return [...years].sort((a, b) => a - b).map(String);
}

/** Vehicles that differ only by year on one row, with the years as ranges. */
export function groupVehicles(vehicles: Vehicle[]): VehicleRange[] {
  const groups = new Map<string, { v: Vehicle; years: Set<number> }>();
  for (const v of vehicles) {
    const key = vehicleKey({ ...v, year: '' });
    const group = groups.get(key) ?? { v, years: new Set<number>() };
    group.years.add(Number(v.year));
    groups.set(key, group);
  }
  return [...groups.values()].map(({ v, years }) => {
    const sorted = [...years].sort((a, b) => a - b);
    const ranges: string[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const from = sorted[i];
      while (sorted[i + 1] === sorted[i] + 1) i++;
      ranges.push(from === sorted[i] ? `${from}` : `${from}-${sorted[i]}`);
    }
    return { ...v, year: ranges.join(', ') };
  });
}

export const describeVehicles = (vehicles: Vehicle[]): string =>
  groupVehicles(vehicles)
    .map((v) =>
      [v.year, v.make, v.model, v.trim, v.engine].filter(Boolean).join(' '),
    )
    .join('\n');

// ─── Invented part numbers ───

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Codes in new text that look like part numbers and appear nowhere in what is
 * known about the part. An AI tool can make these up, so a person should look.
 */
export function unknownPartNumbers(text: string, known: string[]): string[] {
  const seen = squash(known.join(' '));
  const found = text
    .replace(/<[^>]+>/g, ' ')
    .match(/\b[A-Z0-9][A-Z0-9-]{6,17}\b/gi);
  return [
    ...new Set(
      (found ?? []).filter((code) => {
        const plain = squash(code);
        return (
          plain.length >= 7 &&
          plain.replace(/\D/g, '').length >= 4 &&
          // Year ranges and measurements are not part numbers.
          !/^(19|20)\d{2}-(19|20)\d{2}$/.test(code) &&
          !/^\d+(x\d+)+[a-z]*$|^\d+(mm|cm|kg|lbs?|cc|kw|hp|km)$/i.test(code) &&
          !seen.includes(plain)
        );
      }),
    ),
  ];
}
