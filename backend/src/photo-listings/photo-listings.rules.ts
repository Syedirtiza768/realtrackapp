import type { EbayItemSummary, EbayRefinement } from '../channels/ebay/ebay-api.types.js';
import { buildStructuredEbayTitle } from '../channels/ebay/ebay-listing-text.util.js';

/**
 * Pure rules for photo listings (docs/architecture/PHOTO_LISTINGS.md). The
 * worker on the owner's PC reports what it saw; these decide what is written.
 */

/** Price used for auto-parts listings without a better one (owner's sheets). */
export const HOUSE_PRICE = 93.99;
/** Comparable listings needed before the market can move the price. */
export const MIN_COMPARABLE_SELLERS = 3;
/** eBay's generic "Other Car & Truck Parts" leaf. */
export const GENERIC_CATEGORY = '9886';
const MAX_FITMENT_ROWS = 400;

export type Confidence = 'high' | 'medium' | 'low';

export interface PhotoVehicle {
  make: string;
  model: string;
  yearFrom: number;
  yearTo: number;
}

/** One physical item, as the worker reports it. */
export interface PhotoItem {
  sku: string | null;
  /** code = QR on the sticker, sticker = read from the photo. */
  skuSource: 'code' | 'sticker' | 'none';
  partNumber: string | null;
  otherPartNumbers: string[];
  brand: string | null;
  partName: string | null;
  position: string | null;
  vehicles: PhotoVehicle[];
  condition: 'used' | 'new' | 'for_parts';
  description: string | null;
  color: string | null;
  material: string | null;
  countryOfOrigin: string | null;
  features: string[];
  packedWeightKg: number | null;
  categoryId: string | null;
  comparableIds: string[];
  /** Image Drive photo ids in listing order. */
  photoIds: string[];
  confidence: Confidence;
  problems: string[];
}

export interface MarketListing {
  id: string;
  title: string;
  price: number;
  condition: string;
  seller: string;
  categoryId: string | null;
  categoryName: string | null;
  /** What the buyer pays on top; null when the listing does not say. */
  shipping?: number | null;
  /** The first lines of the seller's description. */
  description?: string;
}

/** Letters and digits only; O reads as 0 and I as 1, the usual typing slips. */
export function partKey(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/o/g, '0')
    .replace(/i/g, '1');
}

/**
 * The same part, allowing for spacing, O/0 slips and a missing revision
 * suffix or short prefix (31357757 / 31357757AA, GM22786827 / 22786827).
 */
export function samePart(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const [x, y] = [partKey(a), partKey(b)].sort((m, n) => m.length - n.length);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 6 && y.length - x.length <= 3 && y.includes(x);
}

export function anySamePart(
  a: Array<string | null | undefined>,
  b: Array<string | null | undefined>,
): boolean {
  return a.some((x) => b.some((y) => samePart(x, y)));
}

/**
 * One of the numbers stands in the title. Spreadsheets turned some stored
 * numbers into 3332680000000 while the title kept 33326766053.
 */
export function titleNames(
  title: string | null | undefined,
  numbers: Array<string | null | undefined>,
): boolean {
  const text = partKey(title);
  return numbers.some((number) => {
    const key = partKey(number);
    return key.length >= 7 && text.includes(key);
  });
}

export function cleanSku(raw: string | null | undefined): string | null {
  const sku = (raw ?? '').toUpperCase().replace(/\s+/g, '');
  return /^[A-Z]{2,5}\d{0,2}-\d{2,6}$/.test(sku) ? sku : null;
}

const median = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

/**
 * The house price, or the market median when at least three other sellers ask
 * more for the same part. Never lower: prices include worldwide shipping, so
 * following a cheap domestic listing would sell at a loss.
 */
export function choosePrice(
  market: MarketListing[],
  comparableIds: string[],
  partNumber: string | null = null,
): { price: number; basis: string } {
  const prices = sellerPrices(market, comparableIds, partNumber);
  const enough = prices.length >= MIN_COMPARABLE_SELLERS;
  // Not giving a $270 amplifier away at the house price.
  const price = prices.length ? askingPrice(prices) : 0;
  if (price <= HOUSE_PRICE) return { price: HOUSE_PRICE, basis: 'house price' };
  return {
    price,
    basis: enough
      ? `median of ${prices.length} sellers of the same used part on eBay`
      : `lowest of ${prices.length} seller(s) of the same used part on eBay`,
  };
}

/** The cheapest way to ship it; null when the listing does not say. */
export function shippingCost(options: EbayItemSummary['shippingOptions']): number | null {
  const costs = (options ?? [])
    .filter((o) => o.shippingCost?.currency === 'USD')
    .map((o) => Number(o.shippingCost!.value))
    .filter((cost) => Number.isFinite(cost));
  return costs.length ? Math.min(...costs) : null;
}

/** { "Country of Origin": "Germany (676), United Kingdom (42)" } */
export function sellerSpecifics(refinement: EbayRefinement | undefined): Record<string, string> {
  const found: Record<string, string> = {};
  for (const { localizedAspectName, aspectValueDistributions } of refinement?.aspectDistributions ?? []) {
    const values = (aspectValueDistributions ?? [])
      .filter((v) => v.matchCount > 0 && !/^(not specified|does not apply|n\/a)$/i.test(v.localizedAspectValue))
      .sort((a, b) => b.matchCount - a.matchCount)
      .slice(0, 3)
      .map((v) => `${v.localizedAspectValue} (${v.matchCount})`);
    if (values.length) found[localizedAspectName] = values.join(', ');
  }
  return Object.fromEntries(Object.entries(found).slice(0, 25));
}

/** What each seller asks for the same part: the picked listings, or all that show the number. */
function sellerPrices(
  market: MarketListing[],
  comparableIds: string[],
  partNumber: string | null,
  { isNew = false, delivered = false } = {},
): number[] {
  const sellers = (wanted: (listing: MarketListing) => boolean) => {
    const lowest = new Map<string, number>();
    for (const listing of market) {
      if (!(listing.price > 0) || /new/i.test(listing.condition) !== isNew) continue;
      if (!wanted(listing)) continue;
      const { seller } = listing;
      const price = listing.price + (delivered ? (listing.shipping ?? 0) : 0);
      lowest.set(seller, Math.min(lowest.get(seller) ?? Infinity, price));
    }
    return [...lowest.values()];
  };
  const chosen = new Set(comparableIds);
  const picked = sellers((l) => chosen.has(l.id));
  if (picked.length >= MIN_COMPARABLE_SELLERS) return picked;
  // Too few picked: other listings that show this number count as well.
  return sellers(
    (l) =>
      chosen.has(l.id) ||
      (titleNames(l.title, [partNumber]) &&
        !/\b(sets?|pairs?|lot|kit|broken|damaged|parts only|core)\b/i.test(l.title)),
  );
}

/** The middle price; one or two sellers are thin evidence, so the lower of them. */
const askingPrice = (prices: number[]) =>
  Math.floor(prices.length >= MIN_COMPARABLE_SELLERS ? median(prices) : Math.min(...prices)) + 0.99;

/**
 * The price for a sheet a person checks: what eBay shows for the same part with
 * its shipping, as it is, even below the house price. Null when eBay has none.
 */
export function ebayPrice(
  market: MarketListing[],
  item: Pick<PhotoItem, 'comparableIds' | 'partNumber' | 'condition'>,
): { price: number; basis: string } | null {
  const isNew = item.condition === 'new';
  const prices = sellerPrices(market, item.comparableIds, item.partNumber, { isNew, delivered: true });
  if (!prices.length) return null;
  const sellers = `${prices.length} eBay seller${prices.length > 1 ? 's' : ''}`;
  return {
    price: askingPrice(prices),
    basis: `${prices.length >= MIN_COMPARABLE_SELLERS ? 'middle' : 'lowest'} price of ${sellers} of this ${isNew ? 'new' : 'used'} part, shipping included`,
  };
}

/** The category most of the comparable listings are in; the generic one says nothing. */
export function marketCategory(
  item: Pick<PhotoItem, 'comparableIds' | 'categoryId'>,
  market: MarketListing[],
): { categoryId: string; categoryName: string } | null {
  const chosen = new Set(item.comparableIds);
  const counts = new Map<string, { name: string; n: number }>();
  for (const m of market) {
    if (!m.categoryId || !m.categoryName || m.categoryId === GENERIC_CATEGORY) {
      continue;
    }
    // The worker's own pick counts as one vote.
    const votes =
      (chosen.has(m.id) ? 2 : 0) + (m.categoryId === item.categoryId ? 1 : 0);
    if (!votes) continue;
    const entry = counts.get(m.categoryId) ?? { name: m.categoryName, n: 0 };
    entry.n += votes;
    counts.set(m.categoryId, entry);
  }
  const [top] = [...counts].sort((a, b) => b[1].n - a[1].n);
  return top ? { categoryId: top[0], categoryName: top[1].name } : null;
}

/**
 * The category most sellers use for parts of this name. Null when they do not
 * agree: under a third of the listings, or fewer than four.
 */
export function votedCategory(
  listings: Array<Pick<MarketListing, 'categoryId' | 'categoryName'>>,
): { categoryId: string; categoryName: string } | null {
  const counts = new Map<string, { name: string; n: number }>();
  for (const { categoryId, categoryName } of listings) {
    if (!categoryId || !categoryName) continue;
    if (categoryId === GENERIC_CATEGORY || /^other$/i.test(categoryName)) {
      continue;
    }
    const entry = counts.get(categoryId) ?? { name: categoryName, n: 0 };
    entry.n++;
    counts.set(categoryId, entry);
  }
  const [top] = [...counts].sort((a, b) => b[1].n - a[1].n);
  if (!top || top[1].n < 4 || top[1].n * 3 < listings.length) return null;
  return { categoryId: top[0], categoryName: top[1].name };
}

/**
 * Shipping profiles are named by weight band; publishing rounds up to one the store has.
 * An estimated weight counts as 3 kg at least; one a sheet states counts as it is.
 */
export function shippingProfileFor(weightKg: number | null, leastKg = 3): string {
  const band = Math.max(leastKg, Math.ceil((weightKg ?? 0) - 1e-6));
  return `BLAP shipping policy ${band} KG`;
}

export function yearRange(vehicle: PhotoVehicle | undefined): string {
  if (!vehicle) return '';
  return vehicle.yearFrom === vehicle.yearTo
    ? String(vehicle.yearFrom)
    : `${vehicle.yearFrom}-${vehicle.yearTo}`;
}

/**
 * The app's own title structure: years, make, model, side, part, number, "OEM
 * Used". The first vehicle is the one named; more models of the same make and
 * years follow it while the 80 characters allow.
 */
export function composeTitle(item: PhotoItem): string {
  const [vehicle, ...others] = item.vehicles;
  const parts = {
    yearRange: yearRange(vehicle),
    // Buyers type "Range Rover Sport"; with "Land Rover" before it the model did not fit.
    make: /^range rover/i.test(vehicle?.model ?? '') ? '' : (vehicle?.make ?? item.brand ?? ''),
    model: vehicle?.model ?? '',
    // "Center" and "Center Dash Air Vent" say it once.
    position: (item.position ?? '')
      .split(/\s+/)
      .filter((word) => !new RegExp(`\\b${word.replace(/\W/g, '')}\\b`, 'i').test(item.partName ?? ''))
      .join(' '),
    partName: item.partName ?? '',
    oemPartNumber: item.partNumber ?? '',
  };
  const named = [parts.model];
  for (const other of others) {
    if (other.make !== vehicle.make) continue;
    if (other.yearFrom < vehicle.yearFrom || other.yearTo > vehicle.yearTo) continue;
    // After "528i" a "528i xDrive" says nothing new.
    if (named.some((model) => `${other.model} `.startsWith(`${model} `))) continue;
    const model = `${parts.model} ${other.model}`;
    const length = [...Object.values({ ...parts, model }), 'OEM Used'].filter(Boolean).join(' ').length;
    if (length > 80) continue;
    parts.model = model;
    named.push(other.model);
  }
  const title = buildStructuredEbayTitle(parts);
  return item.condition === 'new' ? title.replace(/ OEM Used$/, ' OEM New') : title;
}

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** The listing page the import pipeline writes (scripts/ebay-enrichment-pipeline.mjs). */
export function buildDescriptionHtml(item: PhotoItem): string {
  const facts: Array<[string, string]> = [
    ['Part number', item.partNumber ?? ''],
    ['Also marked', item.otherPartNumbers.join(', ')],
    ['Brand', item.brand ?? ''],
    ['Placement', item.position ?? ''],
    ['Colour', item.color ?? ''],
    ['Material', item.material ?? ''],
    ['Made in', item.countryOfOrigin ?? ''],
  ];
  const list = facts
    .filter(([, value]) => value)
    .map(([name, value]) => `<li><b>${name}:</b> ${escapeHtml(value)}</li>`)
    .join('');
  return (
    `<div style="font-family:Arial,sans-serif;max-width:800px;margin:auto"><h2 style="background:#222;color:#fff;padding:10px;text-align:center">Product Information</h2>` +
    `<div style="padding:10px;border:1px solid #ddd;background:#f9f9f9"><p>${escapeHtml(item.description ?? '')}</p><ul>${list}</ul>` +
    `<p>Please match the part number and photos with your own part before buying.</p></div>` +
    `<div style="margin-top:10px"><b>Payment:</b> Online payment via eBay checkout.<br><b>Shipping:</b> Worldwide via DHL, FedEx or Aramex.<br><b>Returns:</b> 14-day returns accepted. Buyer pays return shipping.<br><b>Handling:</b> Ships within 3 business days.<br><b>International:</b> Import duties/taxes are buyer's responsibility.</div></div>`
  );
}

/** One row per model year, the shape the pipeline stores. */
export function fitmentRows(
  vehicles: PhotoVehicle[],
): Array<Record<string, string>> {
  const rows = new Map<string, Record<string, string>>();
  for (const v of vehicles) {
    for (let year = v.yearFrom; year <= v.yearTo; year++) {
      if (rows.size >= MAX_FITMENT_ROWS) break;
      rows.set(`${year}|${v.make}|${v.model}`.toLowerCase(), {
        Year: String(year),
        Make: v.make,
        Model: v.model,
        Source: 'photo_listing',
      });
    }
  }
  return [...rows.values()];
}

/**
 * The model without words eBay's vehicle list leaves out: "New Beetle" is
 * "Beetle", "A4 B8 Avant" is "A4", "CLA-Class" stays unknown. Null when
 * nothing can be dropped. Only qualifiers go; it never becomes another model.
 */
export function plainModel(model: string): string | null {
  const plain = model
    .replace(/\([^)]*\)/g, ' ')
    .replace(
      /\b(new|all[- ]new|sedan|saloon|coupe|convertible|cabriolet|cabrio|wagon|estate|avant|touring|variant|sportback|hatchback|hatch|suv|facelift|lci|lwb|swb|mk ?\d+|mk ?[ivx]+|gen ?\d+|[a-z]\d{2,3}|b[5-9]|c[4-8]|d[2-5]|8[a-z])\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  // A chassis code pattern must not eat a real model ("Q50", "A4", "C300").
  const changed = plain.toLowerCase() !== model.trim().toLowerCase();
  return changed && plain.length >= 2 ? plain : null;
}

/**
 * Model names to try in eBay's vehicle list, best first. Audi's all-wheel-drive
 * cars are separate models there ("A8" ends where only "A8 Quattro" was sold),
 * and a part fits both.
 */
export function listedModels(
  vehicle: Pick<PhotoVehicle, 'make' | 'model'>,
): string[][] {
  const plain = plainModel(vehicle.model);
  return [vehicle.model, plain]
    .filter((model): model is string => Boolean(model))
    .map((model) =>
      /^audi$/i.test(vehicle.make) && !/quattro/i.test(model)
        ? [model, `${model} Quattro`]
        : [model],
    );
}

/**
 * Words a title adds behind a model that eBay's vehicle list keeps as a trim,
 * not as part of the model: the list has Bentley "Continental" with the trim
 * "GT Coupe 2-Door", never a model "Continental GT".
 */
const TRIM_WORDS = new Set(
  'gt gts gtc gti gtd gte speed s v8 w12 azure mulliner'.split(' '),
);

/**
 * The model as eBay's vehicle list spells it: "Sierra 2500HD" is "Sierra 2500 HD",
 * and "Continental GT" is "Continental" because the list has no such model.
 * Trim words go only from the end, one at a time, and only when what is left is
 * a model the list has: it never becomes a model that merely looks similar.
 */
export function listedSpelling(
  { make, model }: Pick<PhotoVehicle, 'make' | 'model'>,
  models: Map<string, string[]>,
): string {
  const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  const names =
    [...models].find(([name]) => key(name) === key(make))?.[1] ?? [];
  const exact = names.find((name) => key(name) === key(model));
  if (exact) return exact;
  const parts = model.trim().split(/\s+/);
  while (parts.length > 1 && TRIM_WORDS.has(parts[parts.length - 1].toLowerCase())) {
    parts.pop();
    const shorter = names.find((name) => key(name) === key(parts.join(' ')));
    if (shorter) return shorter;
  }
  return model;
}

const MAKE_WORDS: Record<string, string> = {
  vw: 'Volkswagen',
  mercedes: 'Mercedes-Benz',
  chevy: 'Chevrolet',
  'range rover': 'Land Rover',
};
/**
 * Models that are ordinary words in a parts title. "Chevy" is a small car sold
 * in Mexico, and in every other title just Chevrolet.
 */
const WORD_MODELS = new Set(
  'gt van up ka gol lcf hdx sport coupe sedan quattro pickup custom base chevy volt bolt spark classic premier limited city one'.split(
    ' ',
  ),
);
const words = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;

/** Years a title names: a range, or one year (a dismantler's donor car). */
export function titleYears(title: string): { from: number; to: number } | null {
  const last = new Date().getFullYear() + 2;
  const years = [...title.matchAll(/\b(?:19|20)\d{2}\b/g)].map((m) => +m[0]);
  for (const m of title.matchAll(
    /(?<![\d/.-])(\d{2}|\d{4}) ?[-–] ?(\d{2})(?![\d/.-])/g,
  )) {
    const full = (n: string) =>
      n.length === 4 ? +n : +n + (+n > 50 ? 1900 : 2000);
    if (full(m[1]) < full(m[2])) years.push(full(m[1]), full(m[2]));
  }
  const known = years.filter((y) => y >= 1950 && y <= last);
  if (!known.length) return null;
  const [from, to] = [Math.min(...known), Math.max(...known)];
  // "2004-2024 fits everything" says nothing about this part.
  return to - from <= 15 ? { from, to } : null;
}

/**
 * The vehicles a part number fits, from listings that show the number. A model
 * counts when two independent sellers name it; copied titles are one voice.
 * The names come from eBay's vehicle list, which has no part numbers itself.
 */
export function vehiclesFromTitles(
  listings: Array<{ title: string; seller: string }>,
  numbers: Array<string | null | undefined>,
  models: Map<string, string[]>,
): PhotoVehicle[] {
  type Vote = { seller: string; years: { from: number; to: number } | null };
  const votes = new Map<
    string,
    { make: string; model: string; votes: Vote[] }
  >();
  const seenTitles = new Set<string>();
  const vote = (make: string, model: string, one: Vote) => {
    const base = /^audi$/i.test(make) ? model.replace(/ quattro$/i, '') : model;
    const entry = votes.get(`${make}|${base}`) ?? {
      make,
      model: base,
      votes: [],
    };
    votes.set(`${make}|${base}`, entry);
    const before = entry.votes.find((v) => v.seller === one.seller);
    if (!before) entry.votes.push({ ...one });
    else if (!before.years) before.years = one.years;
    else if (one.years) {
      const from = Math.min(before.years.from, one.years.from);
      const to = Math.max(before.years.to, one.years.to);
      if (to - from <= 15) before.years = { from, to };
    }
  };

  for (const { title, seller } of listings) {
    if (!titleNames(title, numbers)) continue;
    // The number itself must not be read as years or a model.
    const keys = numbers.map(partKey).filter((key) => key.length >= 7);
    const text = title
      .split(/\s+/)
      .filter((token) => !keys.some((key) => partKey(token).includes(key)))
      .join(' ');
    const same = words(text);
    if (seenTitles.has(same)) continue;
    seenTitles.add(same);
    const years = titleYears(text);
    const makes = new Set(
      Object.entries(MAKE_WORDS)
        .filter(([word]) => same.includes(` ${word} `))
        .map(([, make]) => make),
    );
    for (const make of models.keys()) {
      if (same.includes(words(make))) makes.add(make);
    }
    for (const make of makes) {
      let rest = same;
      const names = [...(models.get(make) ?? [])].sort(
        (a, b) => b.length - a.length,
      );
      for (const model of names) {
        const word = words(model);
        if (WORD_MODELS.has(word.trim())) continue;
        // "500" is a model only right behind its make.
        const wanted = /^ \d+ $/.test(word)
          ? words(make).trimEnd() + word
          : word;
        if (!rest.includes(wanted)) continue;
        rest = rest.replaceAll(word, ' | ');
        vote(make, model, { seller, years });
      }
    }
  }

  const found: Array<PhotoVehicle & { n: number }> = [];
  for (const entry of votes.values()) {
    if (entry.votes.length < 2) continue;
    const dated = entry.votes.flatMap((v) => (v.years ? [v.years] : []));
    const ranges = dated.filter((y) => y.to > y.from);
    let years: { from: number; to: number } | null = null;
    if (ranges.length === 1) years = ranges[0];
    else if (ranges.length > 1) {
      const covered: number[] = [];
      const first = Math.min(...ranges.map((y) => y.from));
      const last = Math.max(...ranges.map((y) => y.to));
      for (let y = first; y <= last; y++) {
        if (ranges.filter((r) => r.from <= y && y <= r.to).length > 1) {
          covered.push(y);
        }
      }
      if (covered.length) {
        years = { from: covered[0], to: covered[covered.length - 1] };
      }
    } else if (dated.length > 1) {
      years = {
        from: Math.min(...dated.map((y) => y.from)),
        to: Math.max(...dated.map((y) => y.to)),
      };
      // Donor cars of two generations: which years lie between is a guess.
      if (years.to - years.from > 7) years = null;
    }
    if (!years) continue;
    found.push({
      make: entry.make,
      model: entry.model,
      yearFrom: years.from,
      yearTo: years.to,
      n: entry.votes.length,
    });
  }
  return found
    .sort((a, b) => b.n - a.n)
    .slice(0, 12)
    .map(({ make, model, yearFrom, yearTo }) => ({
      make,
      model,
      yearFrom,
      yearTo,
    }));
}

const vehicle = (
  make: string,
  model: string,
  yearFrom: number,
  yearTo: number,
): PhotoVehicle => ({ make, model, yearFrom, yearTo });

/**
 * Part numbers that name the car they were made for, by their first
 * characters. Only codes that agreed with what other sellers list for our own
 * parts (2026-12-21: 4L0 is the Q7 in 95 of 95). Codes used across many cars
 * (1K0, 8P0, 8E0, 5C0) are left out on purpose. eBay's vehicle list still has
 * the last word on names and years.
 */
const CAR_CODES: Array<[RegExp, PhotoVehicle[]]> = [
  [/^4L[01]\d{6}/, [vehicle('Audi', 'Q7', 2007, 2015)]],
  [/^4M[018]\d{6}/, [vehicle('Audi', 'Q7', 2017, 2025)]],
  [/^8R[01]\d{6}/, [vehicle('Audi', 'Q5', 2009, 2017)]],
  [/^8K[015]\d{6}/, [vehicle('Audi', 'A4', 2009, 2016)]],
  [/^8T[01]\d{6}/, [vehicle('Audi', 'A5', 2008, 2017)]],
  [
    /^4G[015]\d{6}/,
    [vehicle('Audi', 'A6', 2012, 2018), vehicle('Audi', 'A7', 2012, 2018)],
  ],
  [/^4G8\d{6}/, [vehicle('Audi', 'A7', 2012, 2018)]],
  [/^4H[01]\d{6}/, [vehicle('Audi', 'A8', 2011, 2018)]],
  [/^4E[01]\d{6}/, [vehicle('Audi', 'A8', 2004, 2010)]],
  [/^7L[06]\d{6}/, [vehicle('Volkswagen', 'Touareg', 2004, 2010)]],
  [/^7P[016]\d{6}/, [vehicle('Volkswagen', 'Touareg', 2011, 2017)]],
  [/^970\d{6}/, [vehicle('Porsche', 'Panamera', 2010, 2016)]],
  [/^3W[0-58]\d{6}/, [vehicle('Bentley', 'Continental', 2004, 2018)]],
  [/^C1BB[A-Z0-9]{5}/, [vehicle('Ford', 'Fiesta', 2011, 2019)]],
  [/^BM51[A-Z0-9]{5}/, [vehicle('Ford', 'Focus', 2012, 2018)]],
  [/^GX63[A-Z0-9]{5}/, [vehicle('Jaguar', 'XF', 2016, 2024)]],
  [/^GX73[A-Z0-9]{5}/, [vehicle('Jaguar', 'XE', 2017, 2020)]],
  [/^AW93[A-Z0-9]{5}/, [vehicle('Jaguar', 'XJ', 2010, 2019)]],
  [/^8X23[A-Z0-9]{5}/, [vehicle('Jaguar', 'XF', 2009, 2015)]],
  [
    /^AH32[A-Z0-9]{5}/,
    [vehicle('Land Rover', 'Range Rover Sport', 2010, 2013)],
  ],
  [/^AH42[A-Z0-9]{5}/, [vehicle('Land Rover', 'Range Rover', 2010, 2012)]],
];

/**
 * The car a part number names. `body`: for Volkswagen group numbers of main
 * group 8 (body and interior) the car is the whole answer. Electronics and
 * engine parts are shared between cars, so there more may have to be found.
 */
export function carCodeVehicles(partNumber: string | null | undefined): {
  vehicles: PhotoVehicle[];
  body: boolean;
} {
  const number = (partNumber ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // "4LO820681": a letter O typed for the zero.
  const digits = number.replace(/O/g, '0');
  const found = CAR_CODES.find(
    ([code]) => code.test(number) || code.test(digits),
  );
  return {
    vehicles: found ? found[1].map((v) => ({ ...v })) : [],
    body: /^[0-9][A-Z0-9][0-9]8\d{5}/.test(digits),
  };
}

/** Makes that share parts: the vehicle research may choose from all of them. */
const SISTER_MAKES = [
  ['Audi', 'Volkswagen', 'Porsche', 'Bentley', 'Lamborghini'],
  ['BMW', 'Mini', 'Rolls-Royce'],
  ['Jaguar', 'Land Rover'],
  ['Ford', 'Lincoln', 'Mercury'],
  ['Toyota', 'Lexus', 'Scion'],
  ['Chevrolet', 'GMC', 'Cadillac', 'Buick'],
  ['Nissan', 'Infiniti'],
  ['Honda', 'Acura'],
  ['Hyundai', 'Kia', 'Genesis'],
  ['Chrysler', 'Dodge', 'Jeep', 'Ram'],
];

export function sisterMakes(brand: string | null | undefined): string[] {
  const name = (brand ?? '').trim();
  if (!name) return [];
  if (/^(general motors|gm)$/i.test(name)) return SISTER_MAKES[5];
  // Spreadsheets have the model in the brand as well: "Cadillac Cts".
  const same = (make: string) =>
    `${name} `.toLowerCase().startsWith(`${make} `.toLowerCase());
  return SISTER_MAKES.find((group) => group.some(same)) ?? [name];
}

/** Notes about vehicles that no longer hold once they are settled. */
export function withoutVehicleGaps(reasons: string[]): string[] {
  return reasons.filter(
    (reason) => reason !== NO_LISTED_VEHICLE && reason !== VEHICLES_NOT_CHECKED,
  );
}
export const NO_LISTED_VEHICLE =
  'None of the vehicles is in eBay’s vehicle list';
export const VEHICLES_NOT_CHECKED =
  'The vehicles could not be checked against eBay’s vehicle list';

/** Why an item cannot become a listing by itself; empty when it can. */
export function blockingReasons(item: PhotoItem): string[] {
  const reasons: string[] = [];
  if (!cleanSku(item.sku))
    reasons.push('No readable SKU sticker in the photos');
  if (partKey(item.partNumber).length < 4) reasons.push('No part number');
  if (!item.brand?.trim()) reasons.push('Brand not known');
  if (!item.partName?.trim()) reasons.push('Part not identified');
  if (!item.photoIds.length) reasons.push('No photos for this item');
  if (item.confidence === 'low') {
    reasons.push('Not sure enough what the part is');
  }
  return reasons;
}

/** What still keeps a created listing from being ready to publish. */
export function readinessGaps(input: {
  title: string;
  photoCount: number;
  categoryId: string | null;
  descriptionText: string;
  problems: string[];
}): string[] {
  const gaps = [...input.problems];
  if (input.photoCount < 2) gaps.push('Only one photo');
  if (!input.categoryId) gaps.push('No eBay category');
  if (input.title.length < 25) gaps.push('Title is very short');
  if (input.descriptionText.trim().length < 80) {
    gaps.push('Description says little about the part');
  }
  return gaps;
}
