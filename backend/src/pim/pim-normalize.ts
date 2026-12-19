import { createHash } from 'crypto';

/**
 * Pure normalization for PIM export records (`pim_products.json`).
 *
 * The export mixes three item-specifics shapes, four languages, raw eBay
 * listing HTML (up to 100 KB per product, almost all of it store template) and
 * part numbers typed in many notations. Everything here turns one raw record
 * into the narrow, comparable row that `pim_products` stores. No database or
 * file access: the importer and the tests both call it.
 */

export interface RawPimProduct {
  sku?: unknown;
  title?: unknown;
  description?: unknown;
  brand?: unknown;
  category_id?: unknown;
  category_name?: unknown;
  mpn?: unknown;
  car_make?: unknown;
  price?: unknown;
  currency?: unknown;
  quantity?: unknown;
  images?: unknown;
  item_specifics?: unknown;
  source?: unknown;
  enrichment_source?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
}

export type PartNumberKind =
  | 'mpn'
  | 'mpn_spec'
  | 'oem'
  | 'interchange'
  | 'superseded'
  | 'upc';

export interface PartNumber {
  number: string;
  kind: PartNumberKind;
  raw: string;
}

export interface NormalizedPimProduct {
  sku: string;
  title: string;
  brand: string | null;
  mpn: string | null;
  carMake: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryLeaf: string | null;
  categoryRoot: string | null;
  categoryDepth: number;
  price: number | null;
  currency: string | null;
  quantity: number;
  images: string[];
  imageHosts: string[];
  specifics: Record<string, string[]>;
  /** Canonical name → the name as it was written in the export. */
  rawSpecificNames: Record<string, string>;
  source: string | null;
  enrichmentSource: string | null;
  sourceCreatedAt: string | null;
  sourceUpdatedAt: string | null;
  descriptionText: string;
  descriptionKind: 'html' | 'text' | 'empty';
  descriptionTemplate: string | null;
  descriptionLen: number;
  descriptionUniqueLen: number;
  descriptionFlags: string[];
  partType: string | null;
  partTypeBasis: 'specific' | 'title' | null;
  placement: string | null;
  placementBasis: 'specific' | 'title' | null;
  countryOfOrigin: string | null;
  itemCondition: 'new' | 'used' | 'remanufactured' | null;
  conditionBasis: 'title' | 'source' | 'catalog' | null;
  make: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  vin: string | null;
  donorId: string | null;
  locale: string;
  partNumbers: PartNumber[];
  primaryPartNumber: string | null;
}

/** Shared across one import: built by the first pass over the file. */
export interface NormalizeContext {
  /** Description segments that repeat across products (template text). */
  boilerplate: Set<string>;
  /** Lower-cased part-type phrase → the spelling to store. */
  partTypes: Map<string, string>;
}

const text = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')
    return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
};

// ── Item specifics ────────────────────────────────────────────────────────

/**
 * Spec names in the export, in any language or spelling → one English name.
 * Keys are lower-case. Names not listed keep their own spelling.
 */
export const SPECIFIC_ALIASES: Record<string, string> = {
  mpn: 'Manufacturer Part Number',
  'manufacturer part number': 'Manufacturer Part Number',
  herstellernummer: 'Manufacturer Part Number',
  'numero parte produttore': 'Manufacturer Part Number',
  'numéro de pièce fabricant': 'Manufacturer Part Number',
  'número de pieza del fabricante': 'Manufacturer Part Number',
  'oe/oem part number': 'OE/OEM Part Number',
  'reference oe/oem number': 'OE/OEM Part Number',
  'oe/oem referenznummer(n)': 'OE/OEM Part Number',
  'numero parte oe/oem': 'OE/OEM Part Number',
  'numero di riferimento oe/oem': 'OE/OEM Part Number',
  'codice ricambio originale oe/oem': 'OE/OEM Part Number',
  'numero di pezzi di ricambio': 'OE/OEM Part Number',
  'oem numbers': 'OE/OEM Part Number',
  'numéro de référence oe/oem': 'OE/OEM Part Number',
  'interchange part number': 'Interchange Part Number',
  vergleichsnummer: 'Interchange Part Number',
  'other part number': 'Interchange Part Number',
  'superseded part number': 'Superseded Part Number',
  brand: 'Brand',
  hersteller: 'Brand',
  marke: 'Brand',
  marca: 'Brand',
  marque: 'Brand',
  produttore: 'Brand',
  manufacturer: 'Brand',
  type: 'Type',
  produktart: 'Type',
  tipo: 'Type',
  'part type': 'Type',
  'country of origin': 'Country of Origin',
  ursprungsland: 'Country of Origin',
  'paese di origine': 'Country of Origin',
  'country/region of manufacture': 'Country of Origin',
  'placement on vehicle': 'Placement on Vehicle',
  einbauposition: 'Placement on Vehicle',
  'posizione di montaggio': 'Placement on Vehicle',
  'lato di montaggio': 'Placement on Vehicle',
  features: 'Features',
  besonderheiten: 'Features',
  colour: 'Color',
  color: 'Color',
  farbe: 'Color',
  colore: 'Color',
  material: 'Material',
  modello: 'Model',
  model: 'Model',
  vin: 'VIN',
  'vin number': 'VIN',
  'vin#': 'VIN',
  'partout id': 'PartOut ID',
  upc: 'UPC',
  ean: 'EAN',
};

const LOCALE_HINTS: Array<[RegExp, string]> = [
  [
    /^(hersteller|herstellernummer|produktart|ursprungsland|einbauposition|besonderheiten|vergleichsnummer|marke|farbe|oe\/oem referenznummer\(n\))$/i,
    'de',
  ],
  [
    /^(marca|tipo|paese di origine|produttore|numero .*|codice .*|modello|lato di montaggio|posizione di montaggio|colore)$/i,
    'it',
  ],
  [/^(marque|numéro .*|pays de fabrication)$/i, 'fr'],
  [/^(número .*|país de fabricación)$/i, 'es'],
];

const PLACEHOLDER_VALUE =
  /^(does not apply|do not apply|n\/?a|na|none|null|undefined|unknown|not applicable|nicht zutreffend|non applicabile|-+|\.+)$/i;

function specValues(value: unknown, out: string[]) {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const v of value) specValues(v, out);
    return;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>))
      specValues(v, out);
    return;
  }
  const s = text(value);
  if (s) out.push(s.slice(0, 500));
}

export function canonicalSpecificName(name: string): string {
  const trimmed = name.replace(/\s+/g, ' ').trim();
  return SPECIFIC_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

/**
 * Accepts `[{Name, Value, Source}]`, `[{name, value}]`, `[{Aspect: [values]}]`
 * and the empty forms `[]` / `[{}]`. Returns name → distinct values.
 */
export function normalizeSpecifics(raw: unknown): {
  specifics: Record<string, string[]>;
  rawNames: Record<string, string>;
  locale: string | null;
} {
  const pairs: Array<[string, unknown]> = [];
  const items = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? [raw]
      : [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const name = o.Name ?? o.name;
    if (typeof name === 'string' && ('Value' in o || 'value' in o)) {
      pairs.push([name, o.Value ?? o.value]);
    } else {
      for (const [k, v] of Object.entries(o)) pairs.push([k, v]);
    }
  }

  const specifics: Record<string, string[]> = {};
  const rawNames: Record<string, string> = {};
  let locale: string | null = null;
  for (const [rawName, value] of pairs) {
    const nameText = text(rawName);
    if (!nameText) continue;
    const name = canonicalSpecificName(nameText).slice(0, 120);
    if (!locale) {
      for (const [re, code] of LOCALE_HINTS) {
        if (re.test(nameText)) {
          locale = code;
          break;
        }
      }
    }
    const values: string[] = [];
    specValues(value, values);
    for (const v of values) {
      if (PLACEHOLDER_VALUE.test(v)) continue;
      const list = (specifics[name] ??= []);
      if (!list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v);
    }
    if (specifics[name] && !rawNames[name]) rawNames[name] = nameText;
  }
  return { specifics, rawNames, locale };
}

// ── Part numbers ──────────────────────────────────────────────────────────

/** `32-10-6-784-716` and `32 10 6 784 716` are the same number. */
export function normalizePartNumber(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function splitPartNumbers(value: string): string[] {
  return (
    value
      .split(/[,;|\n]|\s\/\s/)
      // "FEBI: 24368", "WILMINK GROUP: WG1795262" and "GENERAL MOTORS 95961360"
      // carry the maker's name in front of the number.
      .map((part) =>
        part
          .replace(/^[^:]{2,30}:\s*/, '')
          .trim()
          .replace(/^(?:(?:[A-Za-z]{3,}|VW|GM)\s+)+(?=\S*\d)/, ''),
      )
      .filter(Boolean)
  );
}

const PART_NUMBER_SPECIFICS: Array<[string, PartNumberKind]> = [
  ['Manufacturer Part Number', 'mpn_spec'],
  ['OE/OEM Part Number', 'oem'],
  ['Interchange Part Number', 'interchange'],
  ['Superseded Part Number', 'superseded'],
  ['UPC', 'upc'],
  ['EAN', 'upc'],
];

export function extractPartNumbers(
  mpn: string | null,
  specifics: Record<string, string[]>,
): PartNumber[] {
  const seen = new Set<string>();
  const out: PartNumber[] = [];
  const add = (value: string, kind: PartNumberKind) => {
    for (const raw of splitPartNumbers(value)) {
      const number = normalizePartNumber(raw);
      // A part number has a digit and is neither a fragment nor a sentence.
      if (number.length < 4 || number.length > 30 || !/\d/.test(number))
        continue;
      const key = `${kind}:${number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ number, kind, raw: raw.slice(0, 80) });
    }
  };
  if (mpn) add(mpn, 'mpn');
  for (const [name, kind] of PART_NUMBER_SPECIFICS) {
    for (const value of specifics[name] ?? []) add(value, kind);
  }
  return out;
}

// ── Description ───────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  reg: '®',
  trade: '™',
  copy: '©',
  deg: '°',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    }
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

export const looksLikeHtml = (s: string) => /<[a-z!/][^>]*>/i.test(s);

/** Visible text of an HTML description, one array entry per block of text. */
export function htmlToSegments(html: string): string[] {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(head|style|script|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(
      /<\/?(p|div|li|ul|ol|tr|td|th|table|thead|tbody|h[1-6]|section|article|header|footer|nav|summary|details|label|dt|dd|span|a|button)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<[^>]+>/g, ' ')
    // Leftovers of comments that were nested or cut in the source.
    .replace(/-->|<!--/g, ' ');
  const out: string[] = [];
  for (const line of decodeEntities(body).split('\n')) {
    const segment = line.replace(/\s+/g, ' ').trim();
    if (segment.length > 1) out.push(segment);
  }
  return out;
}

export const segmentKey = (segment: string) =>
  segment.toLowerCase().slice(0, 200);

/** md5 of the first `<style>` block: products of one store template share it. */
export function templateFingerprint(html: string): string | null {
  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(html);
  if (!style) return null;
  return createHash('md5').update(style[1]).digest('hex').slice(0, 8);
}

const EBAY_HOST =
  /(^|\.)(ebay\.[a-z.]+|ebayimg\.com|ebaystatic\.com|ebaydesc\.com)$/i;

/**
 * Things eBay removes or penalizes in a description: active content, links
 * that leave eBay, and contact details. Checked on the raw HTML.
 */
export function descriptionFlags(html: string, visibleText: string): string[] {
  const flags: string[] = [];
  if (/<script\b/i.test(html)) flags.push('script');
  if (/<iframe\b|<object\b|<embed\b/i.test(html)) flags.push('iframe');
  // A form that submits somewhere. Bare radio inputs are CSS-only photo
  // galleries and tabs, which eBay allows.
  if (/<form\b[^>]*\saction\s*=/i.test(html)) flags.push('form');
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) flags.push('event_handler');
  let external = false;
  for (const m of html.matchAll(
    /<a\b[^>]*\shref\s*=\s*["']?\s*(https?:)?\/\/([^/"'\s>?#]+)/gi,
  )) {
    if (!EBAY_HOST.test(m[2])) {
      external = true;
      break;
    }
  }
  if (external) flags.push('external_link');
  if (/(?:src|href)\s*=\s*["']?\s*http:\/\//i.test(html))
    flags.push('insecure_content');
  if (
    /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(visibleText) ||
    /\b(whatsapp|call us|phone|tel)\b[^a-z0-9]{0,6}\+?\d[\d\s().-]{7,}\d/i.test(
      visibleText,
    )
  ) {
    flags.push('contact_info');
  }
  return flags;
}

// ── Title ─────────────────────────────────────────────────────────────────

/** Vehicle makes with the spellings seen in titles. Ambiguous words are left out. */
const MAKES: Array<[string, RegExp]> = (
  [
    ['Mercedes-Benz', 'mercedes[- ]benz|mercedes|benz'],
    ['Land Rover', 'land ?rover|range rover'],
    ['Rolls-Royce', 'rolls[- ]royce'],
    ['Alfa Romeo', 'alfa romeo'],
    ['Aston Martin', 'aston martin'],
    ['Volkswagen', 'volkswagen|vw'],
    ['Chevrolet', 'chevrolet|chevy'],
    ['MINI', 'mini cooper|mini'],
    ['Acura', 'acura'],
    ['Audi', 'audi'],
    ['Bentley', 'bentley'],
    ['BMW', 'bmw'],
    ['Buick', 'buick'],
    ['Cadillac', 'cadillac'],
    ['Chrysler', 'chrysler'],
    ['Citroen', 'citro[eë]n'],
    ['Dodge', 'dodge'],
    ['Ferrari', 'ferrari'],
    ['Fiat', 'fiat'],
    ['Ford', 'ford'],
    ['Genesis', 'genesis'],
    ['GMC', 'gmc'],
    ['Honda', 'honda'],
    ['Hummer', 'hummer'],
    ['Hyundai', 'hyundai'],
    ['Infiniti', 'infiniti'],
    ['Isuzu', 'isuzu'],
    ['Jaguar', 'jaguar'],
    ['Jeep', 'jeep'],
    ['Kia', 'kia'],
    ['Lamborghini', 'lamborghini'],
    ['Lexus', 'lexus'],
    ['Lincoln', 'lincoln'],
    ['Maserati', 'maserati'],
    ['Maybach', 'maybach'],
    ['Mazda', 'mazda'],
    ['McLaren', 'mclaren'],
    ['Mitsubishi', 'mitsubishi'],
    ['Nissan', 'nissan'],
    ['Opel', 'opel'],
    ['Peugeot', 'peugeot'],
    ['Pontiac', 'pontiac'],
    ['Porsche', 'porsche'],
    ['Renault', 'renault'],
    ['Saab', 'saab'],
    ['Skoda', 'skoda'],
    ['Subaru', 'subaru'],
    ['Suzuki', 'suzuki'],
    ['Tesla', 'tesla'],
    ['Toyota', 'toyota'],
    ['Vauxhall', 'vauxhall'],
    ['Volvo', 'volvo'],
    ['Daewoo', 'daewoo'],
    ['Oldsmobile', 'oldsmobile'],
    ['Plymouth', 'plymouth'],
    ['Daihatsu', 'daihatsu'],
    ['SsangYong', 'ssangyong'],
  ] as Array<[string, string]>
).map(([name, pattern]) => [name, new RegExp(`\\b(?:${pattern})\\b`, 'i')]);

const MAKE_NAMES = new Set(MAKES.map(([name]) => name.toLowerCase()));

export const isVehicleMake = (value: string) =>
  MAKE_NAMES.has(value.toLowerCase());

export function detectMake(title: string): string | null {
  let best: { name: string; index: number } | null = null;
  for (const [name, re] of MAKES) {
    const m = re.exec(title);
    if (m && (!best || m.index < best.index)) best = { name, index: m.index };
  }
  return best?.name ?? null;
}

const MAX_YEAR = new Date().getFullYear() + 1;

export function detectYears(
  title: string,
): { from: number; to: number } | null {
  const years: number[] = [];
  const re =
    /(?<![A-Za-z0-9-])((?:19[4-9]|20[0-3])\d)(?:\s?[-–—]\s?((?:19[4-9]|20[0-3])\d|\d{2}))?(?![A-Za-z0-9])/g;
  for (const m of title.matchAll(re)) {
    const first = Number(m[1]);
    if (first > MAX_YEAR) continue;
    years.push(first);
    if (m[2]) {
      let second = Number(m[2]);
      if (m[2].length === 2) second += Math.floor(first / 100) * 100;
      if (second >= first && second <= MAX_YEAR && second - first <= 40)
        years.push(second);
    }
  }
  if (years.length === 0) return null;
  return { from: Math.min(...years), to: Math.max(...years) };
}

export function detectCondition(
  title: string,
): 'new' | 'used' | 'remanufactured' | null {
  if (
    /\b(remanufactured|reman|refurbished|rebuilt|reconditioned)\b/i.test(title)
  )
    return 'remanufactured';
  if (
    /\b(used|pre[- ]?owned|second[- ]?hand|salvage|gebraucht|usato)\b/i.test(
      title,
    )
  )
    return 'used';
  if (/\b(brand new|new|neu|nuovo|nos)\b/i.test(title)) return 'new';
  return null;
}

const PLACEMENT_WORDS: Array<[RegExp, string]> = [
  [/\bfront\b/i, 'Front'],
  [/\brear\b/i, 'Rear'],
  [/\b(left|driver(?:'s)?(?: side)?|lh)\b/i, 'Left'],
  [/\b(right|passenger(?:'s)?(?: side)?|rh)\b/i, 'Right'],
  [/\bupper\b/i, 'Upper'],
  [/\blower\b/i, 'Lower'],
];

export function detectPlacement(title: string): string | null {
  const found = PLACEMENT_WORDS.filter(([re]) => re.test(title)).map(
    ([, word]) => word,
  );
  // "Left" and "Right" in one title describes a pair or a set, not a position.
  if (found.includes('Left') && found.includes('Right')) {
    return (
      found.filter((w) => w !== 'Left' && w !== 'Right').join(', ') || null
    );
  }
  return found.length ? found.join(', ') : null;
}

/**
 * Longest known part-type phrase (two to five words) found in the title.
 * One-word matches are not used: "Liftgate Window Strut" is not a "Liftgate".
 */
export function detectPartType(
  title: string,
  partTypes: Map<string, string>,
): string | null {
  if (partTypes.size === 0) return null;
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9/&' -]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  for (let size = Math.min(5, words.length); size >= 2; size--) {
    for (let start = 0; start + size <= words.length; start++) {
      const hit = partTypes.get(words.slice(start, start + size).join(' '));
      if (hit) return hit;
    }
  }
  return null;
}

// ── Whole record ──────────────────────────────────────────────────────────

const iso = (v: unknown): string | null => {
  const s = text(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function imageList(raw: unknown): {
  images: string[];
  hosts: string[];
  joined: number;
} {
  const images: string[] = [];
  const hosts = new Set<string>();
  let joined = 0;
  for (const item of Array.isArray(raw) ? raw : []) {
    const text = typeof item === 'string' ? item.trim() : '';
    // Some exports glue two links together ("…/020.jpghttps://…/001.jpg").
    const parts = text
      .split(/(?=https?:\/\/)/i)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 1) joined++;
    for (const url of parts) {
      if (images.includes(url)) continue;
      images.push(url);
      try {
        hosts.add(new URL(url).host.toLowerCase());
      } catch {
        hosts.add('invalid');
      }
    }
  }
  return { images, hosts: [...hosts], joined };
}

export function normalizeProduct(
  raw: RawPimProduct,
  ctx: NormalizeContext,
): NormalizedPimProduct | null {
  const sku = text(raw.sku);
  if (!sku) return null;
  const title = text(raw.title) ?? '';
  const brand = text(raw.brand);
  const mpn = text(raw.mpn);
  const source = text(raw.source);

  const categoryName = text(raw.category_name);
  const path = categoryName
    ? categoryName
        .split(':')
        .map((p) => p.trim())
        .filter(Boolean)
    : [];

  const {
    specifics,
    rawNames,
    locale: specLocale,
  } = normalizeSpecifics(raw.item_specifics);
  const partNumbers = extractPartNumbers(mpn, specifics);
  // The MPN item specific is the maker's own number. The mpn field often is
  // too, but vendor feeds fill it with OE cross-references instead.
  const primary =
    partNumbers.find((p) => p.kind === 'mpn_spec') ??
    partNumbers.find((p) => p.kind === 'mpn') ??
    partNumbers.find((p) => p.kind === 'oem') ??
    null;

  // Description: keep what is specific to this product.
  const rawDescription =
    typeof raw.description === 'string' ? raw.description : '';
  const trimmed = rawDescription.trim();
  let descriptionKind: NormalizedPimProduct['descriptionKind'] = 'empty';
  let descriptionText = '';
  let uniqueLen = 0;
  let template: string | null = null;
  let flags: string[] = [];
  if (trimmed.length > 0) {
    const titleKey = segmentKey(title);
    if (looksLikeHtml(trimmed)) {
      descriptionKind = 'html';
      const segments = htmlToSegments(trimmed);
      const unique = segments.filter((s) => {
        const key = segmentKey(s);
        return (
          !ctx.boilerplate.has(key) &&
          key !== titleKey &&
          !key.endsWith(` - ${titleKey}`)
        );
      });
      descriptionText = [...new Set(unique)].join('\n').slice(0, 6000);
      uniqueLen = descriptionText.length;
      template = templateFingerprint(trimmed);
      flags = descriptionFlags(trimmed, segments.join(' '));
    } else {
      descriptionKind = 'text';
      descriptionText = trimmed.replace(/[ \t]+/g, ' ').slice(0, 6000);
      const key = segmentKey(descriptionText.replace(/\s+/g, ' '));
      uniqueLen =
        ctx.boilerplate.has(key) || key === titleKey
          ? 0
          : descriptionText.length;
      flags = descriptionFlags(trimmed, trimmed);
    }
  }

  const years = detectYears(title);
  const titleCondition = detectCondition(title);
  const specType = specifics['Type']?.[0] ?? null;
  const titleType = specType ? null : detectPartType(title, ctx.partTypes);
  const specPlacement = specifics['Placement on Vehicle']?.join(', ') ?? null;
  const titlePlacement = specPlacement ? null : detectPlacement(title);

  const root = path[0] ?? null;
  const locale =
    specLocale ??
    (root && /motorrad/i.test(root)
      ? 'de'
      : root && /auto e moto/i.test(root)
        ? 'it'
        : 'en');

  const price = typeof raw.price === 'number' ? raw.price : Number(raw.price);
  const quantity =
    typeof raw.quantity === 'number' ? raw.quantity : Number(raw.quantity);
  const { images, hosts } = imageList(raw.images);
  const vin = specifics['VIN']?.[0]?.toUpperCase().replace(/\s+/g, '') ?? null;

  return {
    sku,
    title,
    brand,
    mpn,
    carMake: text(raw.car_make),
    categoryId: text(raw.category_id),
    categoryName,
    categoryLeaf: path.length ? path[path.length - 1] : null,
    categoryRoot: path.length > 1 ? root : null,
    categoryDepth: path.length,
    price: Number.isFinite(price) ? Math.round(price * 100) / 100 : null,
    currency: text(raw.currency)?.toUpperCase().slice(0, 3) ?? null,
    quantity: Number.isFinite(quantity) ? Math.max(0, Math.trunc(quantity)) : 0,
    images,
    imageHosts: hosts,
    specifics,
    rawSpecificNames: rawNames,
    source,
    enrichmentSource: text(raw.enrichment_source),
    sourceCreatedAt: iso(raw.created_at),
    sourceUpdatedAt: iso(raw.updated_at),
    descriptionText,
    descriptionKind,
    descriptionTemplate: template,
    descriptionLen: trimmed.length,
    descriptionUniqueLen: uniqueLen,
    descriptionFlags: flags,
    partType: specType ?? titleType,
    partTypeBasis: specType ? 'specific' : titleType ? 'title' : null,
    placement: specPlacement ?? titlePlacement,
    placementBasis: specPlacement
      ? 'specific'
      : titlePlacement
        ? 'title'
        : null,
    countryOfOrigin: specifics['Country of Origin']?.[0] ?? null,
    // Vendor feeds (FEBEST, STELLOX, …) are new aftermarket stock.
    itemCondition: titleCondition ?? (source === 'vendor' ? 'new' : null),
    conditionBasis: titleCondition
      ? 'title'
      : source === 'vendor'
        ? 'source'
        : null,
    make:
      detectMake(title) ??
      (brand && isVehicleMake(brand) ? detectMake(brand) : null),
    yearFrom: years?.from ?? null,
    yearTo: years?.to ?? null,
    vin: vin && vin.length <= 20 ? vin : null,
    donorId: specifics['PartOut ID']?.[0]?.slice(0, 60) ?? null,
    locale,
    partNumbers,
    primaryPartNumber: primary?.number ?? null,
  };
}

/** One line of the export: `[{…}`, `{…},`, `{…}` or `]`. */
export function parseExportLine(line: string): RawPimProduct | null {
  let s = line.trim();
  if (s === '' || s === '[' || s === ']' || s === '],') return null;
  if (s[0] === '[') s = s.slice(1);
  if (s.endsWith(',')) s = s.slice(0, -1);
  if (s.endsWith('}]')) s = s.slice(0, -1);
  if (s[0] !== '{') return null;
  return JSON.parse(s) as RawPimProduct;
}
