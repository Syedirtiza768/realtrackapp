/**
 * eBay Seller Hub (Reports → Upload) listing files from PIM products.
 *
 * One parent row per product ("Add") with its category, price, photos,
 * description and item specifics (`C:` columns), followed by one child row
 * per compatible vehicle and year (Relationship = Compatibility). A product
 * and its compatibility rows always stay in the same file, and each file
 * stays under eBay's upload limits. Same layout as the eBay Motors category
 * template (fx_category_template_EBAY_MOTOR) used for the 2026-12-07/08
 * uploads. Pure functions only; PimService streams the rows.
 */
/**
 * One CSV cell, quoted when needed. Unlike the catalogue export, nothing is
 * prefixed to stop spreadsheet formulas: Seller Hub must get values unchanged.
 */
export function hubCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** eBay rejects files over ~15 MB or ~150,000 lines; stay below both. */
export const SELLER_HUB_MAX_BYTES = 14_000_000;
export const SELLER_HUB_MAX_LINES = 140_000;
/** eBay limits. */
export const EBAY_MAX_PHOTOS = 24;
/**
 * Compatibility rows per listing. eBay's limit is 3,000, but Seller Hub counts
 * the listing row together with its compatibility rows: a listing with exactly
 * 3,000 rows fails with BAF.Error.3 ("exceeds the maximum limit of 3000") and
 * aborts the rest of the upload file (2026-12-17). Keep one row of headroom.
 */
export const EBAY_MAX_COMPATIBILITY = 2_999;
export const EBAY_TITLE_MAX = 80;
export const EBAY_SPECIFIC_MAX = 65;
/** Item-specific columns: the most common names among the exported products. */
export const MAX_SPECIFIC_COLUMNS = 120;
/** A single download stops after this many files (narrow the filters for more). */
export const MAX_EXPORT_FILES = 100;

export type SellerHubOptions = {
  /** ISO country of the item location (Action header), e.g. AE. */
  country: string;
  /** Item location text, e.g. "Dubai". */
  location: string;
  /** Business policy names as they appear in Seller Hub; empty = not set. */
  shippingProfile?: string;
  returnProfile?: string;
  paymentProfile?: string;
  /** Leave out products Seller Hub would reject (they are listed in the report). */
  skipProblems: boolean;
  /** Write compatibility rows. */
  fitment: boolean;
  /** List products with no stock as quantity 1 instead of leaving them out. */
  zeroQtyAsOne: boolean;
};

/** Columns before the item specifics, in the template's order. */
export const BASE_COLUMNS = [
  'ACTION',
  'Custom label (SKU)',
  'Category ID',
  'Category name',
  'Title',
  'Relationship',
  'Relationship details',
  'Schedule Time',
  'P:UPC',
  'P:EPID',
  'Start price',
  'Quantity',
  'Item photo URL',
  'Condition ID',
  'Description',
  'Format',
  'Duration',
  'Buy It Now price',
  'Best Offer Enabled',
  'Location',
  'Shipping profile name',
  'Return profile name',
  'Payment profile name',
] as const;
type BaseColumn = (typeof BASE_COLUMNS)[number];

/** Item specifics written from product fields when the specifics lack them. */
export const FIELD_SPECIFICS = [
  'Brand',
  'Manufacturer Part Number',
  'OE/OEM Part Number',
  'Type',
  'Placement on Vehicle',
  'Country of Origin',
] as const;

export function actionHeader(country: string): string {
  const c = /^[A-Z]{2}$/.test(country) ? country : 'US';
  return `*Action(SiteID=eBayMotors|Country=${c}|Currency=USD|Version=1193)`;
}

/** The three #INFO lines Seller Hub's own template starts with. */
export function infoLines(width: number): string[] {
  const pad = (cells: string[]) =>
    [...cells, ...Array(Math.max(0, width - cells.length)).fill('')]
      .map(hubCell)
      .join(',');
  return [
    pad(['#INFO', `Created=${Date.now()}`, '', '', '', '', ' Indicates missing required fields']),
    pad(['#INFO', 'Version=1.0', '', 'Template=fx_category_template_EBAY_MOTOR', '', '', ' Indicates missing recommended field']),
    pad(['#INFO']),
  ];
}

/** eBay condition ids used for parts & accessories. */
export function conditionId(condition: unknown): string {
  switch (String(condition ?? '').toLowerCase()) {
    case 'new':
      return '1000';
    case 'remanufactured':
      return '2500';
    case 'used':
      return '3000';
    default:
      return '';
  }
}

/**
 * Photo URLs eBay can fetch, at full size. eBay-hosted pictures are stored
 * as the 400 px rendition (`$_1.JPG`, `s-l400`); `$_57` / `s-l1600` is the
 * largest. Duplicates and non-http(s) values are dropped.
 */
export function photoUrls(images: unknown): string[] {
  const list = Array.isArray(images) ? images : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    let url = raw.trim();
    if (!/^https?:\/\//i.test(url) || /[|\s]/.test(url)) continue;
    if (/\/\/i\.ebayimg\.com\//i.test(url)) {
      url = url
        .replace(/\$_\d+\.(jpe?g|png|webp)(\?.*)?$/i, '$_57.JPG')
        .replace(/\/s-l\d+\.(jpe?g|png|webp)(\?.*)?$/i, '/s-l1600.$1');
    }
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
    if (out.length === EBAY_MAX_PHOTOS) break;
  }
  return out;
}

export type FitmentRange = {
  year_from: number;
  year_to: number;
  make: string;
  model: string;
  trim?: string | null;
  engine?: string | null;
};

/** Relationship details cells, one per year: Year=…|Make=…|Model=…[|Trim=…][|Engine=…]. */
export function compatibilityRows(ranges: FitmentRange[]): {
  rows: string[];
  total: number;
  truncated: boolean;
} {
  const clean = (v: unknown) =>
    String(v ?? '')
      .replace(/[|=\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const seen = new Set<string>();
  const rows: Array<{ key: string; year: number; text: string }> = [];
  for (const r of ranges) {
    const make = clean(r.make);
    const model = clean(r.model);
    const from = Number(r.year_from);
    const to = Number(r.year_to);
    if (!make || !model || !Number.isInteger(from) || !Number.isInteger(to)) continue;
    const lo = Math.max(1900, Math.min(from, to));
    const hi = Math.min(2100, Math.max(from, to));
    const trim = clean(r.trim);
    const engine = clean(r.engine);
    for (let y = lo; y <= hi; y++) {
      const parts = [`Year=${y}`, `Make=${make}`, `Model=${model}`];
      if (trim) parts.push(`Trim=${trim}`);
      if (engine) parts.push(`Engine=${engine}`);
      const text = parts.join('|');
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ key: `${make}|${model}|${trim}|${engine}`.toLowerCase(), year: y, text });
    }
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.year - b.year));
  return {
    rows: rows.slice(0, EBAY_MAX_COMPATIBILITY).map((r) => r.text),
    total: rows.length,
    truncated: rows.length > EBAY_MAX_COMPATIBILITY,
  };
}

/** Item-specific values as one cell; several values are joined with "|". */
export function specificValue(value: unknown): { text: string; cut: boolean } {
  const values = (Array.isArray(value) ? value : [value])
    .map((v) => String(v ?? '').replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  let cut = false;
  const kept = values.map((v) => {
    if (v.length <= EBAY_SPECIFIC_MAX) return v;
    cut = true;
    return v.slice(0, EBAY_SPECIFIC_MAX).trim();
  });
  return { text: kept.join('|'), cut };
}

export type PimExportProduct = {
  sku: string;
  title: string;
  brand: string | null;
  mpn: string | null;
  category_id: string | null;
  category_name: string | null;
  price: string | number | null;
  currency: string | null;
  /** What we ask for it; empty means `price` is also the selling price. */
  selling_price?: string | number | null;
  selling_currency?: string | null;
  quantity: number | null;
  images: unknown;
  specifics: Record<string, unknown> | null;
  description_text: string | null;
  part_type: string | null;
  placement: string | null;
  country_of_origin: string | null;
  item_condition: string | null;
  primary_part_number: string | null;
  locale: string | null;
};

export type ListingBlock = {
  /** CSV lines: the product row, then its compatibility rows. */
  lines: string[];
  /** Seller Hub would reject the row. */
  problems: string[];
  /** Accepted, but worth a look. */
  warnings: string[];
  photos: number;
  fitmentWritten: number;
  fitmentTotal: number;
};

/** Description cell: stored HTML as is, plain text wrapped in paragraphs. */
export function descriptionHtml(text: string | null, title: string): string {
  const body = (text ?? '').trim();
  if (!body) return `<p>${escapeHtml(title)}</p>`;
  // No raw line breaks: each CSV row must stay on one line (HTML ignores them).
  if (/<[a-z][\s\S]*>/i.test(body)) return body.replace(/\s*[\r\n]+\s*/g, ' ');
  return body
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/**
 * Supplier facts kept on the product for our own use (list price, warehouse
 * stock, the supplier's own text). They must never reach a buyer.
 */
export function isPrivateSpecific(name: string): boolean {
  return /\b(supplier|vendor|cost price|purchase price)\b/i.test(name);
}

/** The price and currency we sell at: the selling price, else the source price. */
export function askingPrice(p: PimExportProduct): {
  price: number;
  currency: string | null;
} {
  const selling = Number(p.selling_price);
  return selling > 0
    ? { price: selling, currency: p.selling_currency ?? null }
    : { price: Number(p.price), currency: p.currency };
}

/** The product row and its compatibility rows for one product. */
export function listingBlock(
  p: PimExportProduct,
  fitment: FitmentRange[],
  specificColumns: string[],
  opts: SellerHubOptions,
): ListingBlock {
  const problems: string[] = [];
  const warnings: string[] = [];
  const cells = new Map<BaseColumn | string, string>();

  let title = (p.title ?? '').replace(/\s+/g, ' ').trim();
  if (title.length > EBAY_TITLE_MAX) {
    title = title.slice(0, EBAY_TITLE_MAX).trim();
    warnings.push(`title cut to ${EBAY_TITLE_MAX} characters`);
  }
  if (!title) problems.push('no title');
  if (!p.category_id) problems.push('no eBay category');
  const { price, currency } = askingPrice(p);
  if (!(price > 0)) problems.push('no price');
  if (currency && currency.toUpperCase() !== 'USD')
    problems.push(`price is in ${currency}, the file is USD`);
  else if (!currency) warnings.push('currency not recorded; exported as USD');
  let qty = Math.max(0, Math.floor(Number(p.quantity ?? 0)));
  if (qty === 0) {
    if (opts.zeroQtyAsOne) {
      qty = 1;
      warnings.push('no stock; listed with quantity 1');
    } else problems.push('no stock (quantity 0)');
  }
  const cond = conditionId(p.item_condition);
  if (!cond) problems.push('no condition');
  const photos = photoUrls(p.images);
  if (!photos.length) problems.push('no usable photo URL');
  if (p.locale && p.locale !== 'en') warnings.push(`text language is ${p.locale}`);

  cells.set('ACTION', 'Add');
  cells.set('Custom label (SKU)', p.sku);
  cells.set('Category ID', p.category_id ?? '');
  cells.set('Category name', p.category_name ?? '');
  cells.set('Title', title);
  cells.set('Start price', price > 0 ? price.toFixed(2) : '');
  cells.set('Quantity', String(qty));
  cells.set('Item photo URL', photos.join('|'));
  cells.set('Condition ID', cond);
  cells.set('Description', descriptionHtml(p.description_text, title));
  cells.set('Format', 'FixedPrice');
  cells.set('Duration', 'GTC');
  cells.set('Location', opts.location);
  cells.set('Shipping profile name', opts.shippingProfile ?? '');
  cells.set('Return profile name', opts.returnProfile ?? '');
  cells.set('Payment profile name', opts.paymentProfile ?? '');

  // Item specifics: the stored specifics, then product fields for the gaps.
  const specs: Record<string, unknown> = { ...(p.specifics ?? {}) };
  const fallback: Record<(typeof FIELD_SPECIFICS)[number], string | null> = {
    Brand: p.brand,
    'Manufacturer Part Number': p.mpn,
    'OE/OEM Part Number': p.primary_part_number,
    Type: p.part_type,
    'Placement on Vehicle': p.placement,
    'Country of Origin': p.country_of_origin,
  };
  for (const [name, value] of Object.entries(fallback))
    if (value && !hasValue(specs[name])) specs[name] = value;
  const wanted = new Set(specificColumns);
  let cut = false;
  let dropped = 0;
  for (const [name, value] of Object.entries(specs)) {
    if (isPrivateSpecific(name)) continue;
    const v = specificValue(value);
    if (!v.text) continue;
    if (!wanted.has(name)) {
      dropped++;
      continue;
    }
    cut ||= v.cut;
    cells.set(`C:${name}`, v.text);
  }
  if (!hasValue(specs.Brand)) problems.push('no Brand');
  if (cut) warnings.push(`item specific values cut to ${EBAY_SPECIFIC_MAX} characters`);
  if (dropped) warnings.push(`${dropped} rare item specific(s) not in the file's columns`);

  const fit = opts.fitment ? compatibilityRows(fitment) : { rows: [], total: 0, truncated: false };
  if (opts.fitment && !fit.total) warnings.push('no vehicle compatibility');
  if (fit.truncated)
    warnings.push(`compatibility cut to eBay's ${EBAY_MAX_COMPATIBILITY} rows (of ${fit.total})`);

  const columns = headerColumns(specificColumns);
  const lines = [columns.map((c, i) => hubCell(i === 0 ? cells.get('ACTION') : cells.get(c) ?? '')).join(',')];
  const rel = columns.indexOf('Relationship');
  const det = columns.indexOf('Relationship details');
  for (const detail of fit.rows) {
    const row = Array<string>(columns.length).fill('');
    row[rel] = 'Compatibility';
    row[det] = hubCell(detail);
    lines.push(row.join(','));
  }
  return {
    lines,
    problems,
    warnings,
    photos: photos.length,
    fitmentWritten: fit.rows.length,
    fitmentTotal: fit.total,
  };
}

function hasValue(v: unknown): boolean {
  return Array.isArray(v) ? v.some((x) => String(x ?? '').trim()) : !!String(v ?? '').trim();
}

/** Every column of the file; `ACTION` is replaced by the Action header. */
export function headerColumns(specificColumns: string[]): string[] {
  return [...BASE_COLUMNS, ...specificColumns.map((n) => `C:${n}`)];
}

/** Item-specific columns for the file: field specifics first, then by how often they occur. */
export function chooseSpecificColumns(
  counts: Array<{ name: string; count: number }>,
): { columns: string[]; dropped: number } {
  const valid = counts.filter(
    (c) => c.name && !isPrivateSpecific(c.name) && c.name.length <= EBAY_SPECIFIC_MAX && !/[\r\n|]/.test(c.name),
  );
  const byCount = [...valid].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const columns: string[] = [...FIELD_SPECIFICS];
  for (const c of byCount) {
    if (columns.length >= MAX_SPECIFIC_COLUMNS) break;
    if (!columns.includes(c.name)) columns.push(c.name);
  }
  const kept = new Set(columns);
  return { columns, dropped: valid.filter((c) => !kept.has(c.name)).length };
}

/**
 * Groups listing blocks into upload files under eBay's limits. A block is
 * never split; a block bigger than a whole file gets a file of its own.
 */
export class SellerHubFileSplitter {
  private lines: string[] = [];
  private bytes = 0;
  private readonly head: string[];
  private readonly headBytes: number;

  constructor(header: string[]) {
    this.head = header;
    this.headBytes = header.reduce((n, l) => n + Buffer.byteLength(l) + 2, 0);
  }

  get empty(): boolean {
    return this.lines.length === 0;
  }

  /** Adds a block; returns a finished file when the block did not fit. */
  add(block: string[]): string | null {
    const size = block.reduce((n, l) => n + Buffer.byteLength(l) + 2, 0);
    let done: string | null = null;
    if (
      this.lines.length &&
      (this.headBytes + this.bytes + size > SELLER_HUB_MAX_BYTES ||
        this.head.length + this.lines.length + block.length > SELLER_HUB_MAX_LINES)
    )
      done = this.flush();
    this.lines.push(...block);
    this.bytes += size;
    return done;
  }

  /** The current file (with its header), or null when empty. */
  flush(): string | null {
    if (!this.lines.length) return null;
    const text = `﻿${[...this.head, ...this.lines].join('\r\n')}\r\n`;
    this.lines = [];
    this.bytes = 0;
    return text;
  }
}
