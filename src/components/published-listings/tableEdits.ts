import type { PublishedListing, TableEditRequest } from '../../lib/publishedListingsApi';

/** The rules of editing the Published Listings table. No React here. */

export const FIELDS = ['title', 'price', 'quantity'] as const;
export type Field = (typeof FIELDS)[number];
export const FIELD_LABEL: Record<Field, string> = { title: 'Title', price: 'Price', quantity: 'Quantity' };
/** Most listings one save may change; the server has the same limit. */
export const MAX_ROWS = 200;
const TITLE_MAX = 80;
/** A new price under this part of the current one is asked about. */
const LOW_PRICE_RATIO = 0.7;

/** What the table showed when the row was first edited. */
export type Shown = {
  id: string;
  title: string;
  price: number | null;
  quantity: number;
  currency: string;
  sku: string | null;
  store: string | null;
};
/** Typed text per field; a field that equals the shown value is not kept. */
export type Draft = { shown: Shown; values: Partial<Record<Field, string>> };
export type Drafts = Record<string, Draft>;

export const editable = (l: Pick<PublishedListing, 'ebayItemId' | 'listingStatus'>) =>
  !!l.ebayItemId && ['active', 'out_of_stock'].includes(l.listingStatus);

export function formatPrice(price: string | number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(price));
  } catch {
    return `${Number(price).toFixed(2)} ${currency}`;
  }
}

export const toShown = (l: PublishedListing): Shown => ({
  id: l.id,
  title: l.title,
  price: l.price == null ? null : Number(l.price),
  quantity: l.quantityAvailable,
  currency: l.currency,
  sku: l.sku,
  store: l.accountDisplayName,
});

export const shownText = (s: Shown, field: Field): string =>
  field === 'title' ? s.title : field === 'price' ? (s.price == null ? '' : s.price.toFixed(2)) : String(s.quantity);

/**
 * "$1,234.50" → 1234.5. A lone comma is read as a decimal comma when one or
 * two digits follow ("12,50"); anything unclear is null, never a guess.
 */
export function parsePrice(text: string): number | null {
  let t = text.replace(/[^\d.,-]/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.');
  return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : null;
}

export const parseQuantity = (text: string): number | null =>
  /^\d{1,6}$/.test(text.trim()) ? Number(text.trim()) : null;

export function fieldError(field: Field, text: string): string | null {
  if (field === 'title') {
    const n = text.trim().length;
    return n === 0 ? 'A title is needed' : n > TITLE_MAX ? `${n} characters; eBay allows ${TITLE_MAX}` : null;
  }
  if (field === 'price') {
    const p = parsePrice(text);
    return p == null ? 'Enter a price such as 49.99' : p < 0.01 || p > 999999 ? 'Enter a price above zero' : null;
  }
  const q = parseQuantity(text);
  return q == null || q > 100000 ? 'Enter a whole number' : null;
}

const same = (s: Shown, field: Field, text: string) =>
  field === 'title'
    ? text.trim() === s.title.trim()
    : field === 'price'
      ? s.price != null && parsePrice(text) === s.price
      : parseQuantity(text) === s.quantity;

/** Puts a typed value in; typing the shown value back removes the change. */
export function setValue(drafts: Drafts, row: Shown, field: Field, text: string): Drafts {
  const current = drafts[row.id] ?? { shown: row, values: {} };
  const values = { ...current.values };
  if (same(current.shown, field, text)) delete values[field];
  else values[field] = text;
  const next = { ...drafts };
  if (Object.keys(values).length) next[row.id] = { shown: current.shown, values };
  else delete next[row.id];
  return next;
}

/** eBay's values changed under a draft: compare with the new ones from now on. */
export function rebase(drafts: Drafts, id: string, now: Partial<Shown>): Drafts {
  const draft = drafts[id];
  if (!draft) return drafts;
  const shown = { ...draft.shown, ...now };
  let next: Drafts = { ...drafts };
  delete next[id];
  for (const field of FIELDS) {
    const text = draft.values[field];
    if (text != null) next = setValue(next, shown, field, text);
  }
  return next;
}

export const errorsOf = (d: Draft) =>
  FIELDS.filter((f) => d.values[f] != null && fieldError(f, d.values[f]!) != null);

export function isLowPrice(d: Draft): boolean {
  const price = d.values.price == null ? null : parsePrice(d.values.price);
  return price != null && d.shown.price != null && price < d.shown.price * LOW_PRICE_RATIO;
}

/** The request for one row. Only call it for a draft without errors. */
export function toRequest(d: Draft, confirmLow: boolean): TableEditRequest {
  const { shown, values } = d;
  return {
    listingId: shown.id,
    ...(values.title != null ? { title: values.title.trim() } : {}),
    ...(values.price != null ? { price: parsePrice(values.price)! } : {}),
    ...(values.quantity != null ? { quantity: parseQuantity(values.quantity)! } : {}),
    shown: {
      title: shown.title,
      ...(shown.price != null ? { price: shown.price } : {}),
      quantity: shown.quantity,
    },
    ...(confirmLow && isLowPrice(d) ? { confirmLow: true } : {}),
  };
}

/** Text copied from Excel or Google Sheets → rows of cells. */
export function parseGrid(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const t = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c === '\n' ? ' ' : c;
    } else if (c === '"' && cell === '' && /"(\t|\n|$)/.test(t.slice(i + 1))) quoted = true;
    else if (c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/**
 * Fills copied cells in from one cell down and to the right. Rows that can't
 * be edited still use up a line, so the rest stay next to their own values.
 */
export function pasteGrid(drafts: Drafts, rows: Array<Shown | null>, startRow: number, startField: Field, grid: string[][]) {
  let next = drafts;
  const left = FIELDS.slice(FIELDS.indexOf(startField));
  let cells = 0;
  grid.forEach((line, r) => {
    const row = rows[startRow + r];
    if (!row) return;
    left.forEach((field, c) => {
      const text = line[c]?.trim();
      if (!text) return;
      next = setValue(next, row, field, text);
      cells++;
    });
  });
  return { drafts: next, cells, leftOver: Math.max(0, grid.length - (rows.length - startRow)) };
}

export type Adjust =
  | { field: 'price'; how: 'set' | 'percent' | 'amount'; value: string }
  | { field: 'quantity'; how: 'set'; value: string }
  | { field: 'title'; how: 'replace'; value: string; with: string };

export function adjustError(a: Adjust): string | null {
  if (a.field === 'title') return a.value ? null : 'Enter the text to replace';
  if (a.how === 'set') return fieldError(a.field, a.value);
  return /^-?\d+(\.\d+)?$/.test(a.value.trim()) && Number(a.value) !== 0 ? null : 'Enter a number, such as 10 or -5';
}

/** One change for many rows, worked out from what each cell holds now. */
export function adjustRows(drafts: Drafts, rows: Shown[], a: Adjust): Drafts {
  let next = drafts;
  for (const row of rows) {
    const now = next[row.id]?.values[a.field] ?? shownText(next[row.id]?.shown ?? row, a.field);
    if (a.field === 'title') {
      if (now.includes(a.value)) next = setValue(next, row, 'title', now.split(a.value).join(a.with).replace(/\s+/g, ' ').trim());
    } else if (a.how === 'set') next = setValue(next, row, a.field, a.value.trim());
    else {
      const price = parsePrice(now);
      if (price == null) continue;
      const n = Number(a.value);
      const changed = a.how === 'percent' ? price * (1 + n / 100) : price + n;
      next = setValue(next, row, 'price', (Math.round((changed + Number.EPSILON) * 100) / 100).toFixed(2));
    }
  }
  return next;
}
