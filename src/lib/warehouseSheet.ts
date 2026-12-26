/**
 * Reads a warehouse's own stock sheet in the browser (Excel or CSV) and turns it into
 * "SKU, box, pieces" rows for itemLocationsApi.importSheet.
 *
 * Two layouts are in use (docs/operations/WAREHOUSE_SHEETS_IMPORT.md):
 * - boxes: one column per box, "BOX 4" on top and the SKUs under it (KBS, UK, UAE);
 * - list: a SKU column and perhaps a box and a quantity column (PrebBiz, Karachi).
 *   The heading row can be anywhere: sorting a sheet moves it, and PrebBiz's is last.
 *
 * The same files hold orders and returns with buyers' names and addresses. Those tabs
 * are recognised by name or heading and left alone: nothing of them leaves this file.
 */
type Table = string[][];

export type SheetRow = { sku: string; box: string | null; quantity: number | null };
export type SheetTab = {
  name: string;
  /** Why a tab gives no rows: "orders" = holds buyers' details, "unknown" = no SKUs found. */
  kind: 'boxes' | 'list' | 'orders' | 'unknown';
  rows: SheetRow[];
  boxes: number;
};

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** "Box 1", "BOX2 ", "BOX# 29", "Box # K", "B0X 23"; not "Boxers". */
const BOX = /^\s*b[o0]x(?![a-z])[^a-z0-9]*([a-z0-9][a-z0-9 -]{0,9})\s*$/i;
const SKU_HEADINGS = ['sku', 'skus', 'sku number', 'sku no', 'custom label', 'custom label sku'];
const BOX_HEADINGS = ['box', 'box no', 'box number', 'location', 'bin'];
const QTY_HEADINGS = ['qty', 'quantity', 'pieces', 'pcs'];
const BUYER_HEADINGS = /\b(order (id|number|no)|customer|buyer|address|phone|tracking|label (url|cost))\b/;

/** SKUs have a letter, a digit and a dash: "FA12-1706", "AVP-WSC-2511-XL", "AV10--1424". */
const isSku = (s: string) => s.length <= 60 && /[a-z]/i.test(s) && /\d/.test(s) && /[-_]/.test(s) && !BOX.test(s);

export function readTab(name: string, table: Table): SheetTab {
  const tab = (kind: SheetTab['kind'], rows: SheetRow[] = []): SheetTab =>
    ({ name, kind, rows, boxes: new Set(rows.map((r) => r.box).filter(Boolean)).size });
  const text = (r: number, c: number) => (table[r]?.[c] ?? '').trim();

  if (/\b(order|return)/i.test(name)) return tab('orders');
  const heading = table.findIndex((r) => r.some((v) => SKU_HEADINGS.includes(words(v))));
  const headings = [...table.slice(0, 5), ...(heading >= 0 ? [table[heading]] : [])].flat().map(words);
  if (headings.some((h) => h.length < 40 && BUYER_HEADINGS.test(h))) return tab('orders');

  if (heading >= 0) {
    const h = table[heading].map(words);
    const [sku, box, qty] = [SKU_HEADINGS, BOX_HEADINGS, QTY_HEADINGS].map((names) => h.findIndex((v) => names.includes(v)));
    const rows = table.flatMap((_, r) => {
      if (r === heading || !isSku(text(r, sku))) return [];
      const pieces = qty >= 0 && /^\d+$/.test(text(r, qty)) ? Number(text(r, qty)) : null;
      return [{ sku: text(r, sku), box: (box >= 0 && text(r, box)) || null, quantity: pieces }];
    });
    return tab(rows.length ? 'list' : 'unknown', rows);
  }

  const top = table.findIndex((r) => r.some((v) => BOX.test(v)));
  if (top < 0) return tab('unknown');
  const rows = table[top].flatMap((v, c) => {
    const box = BOX.exec(v)?.[1]?.trim();
    if (!box) return [];
    return table.slice(top + 1).flatMap((_, i) => {
      const sku = text(top + 1 + i, c);
      return isSku(sku) ? [{ sku, box, quantity: null }] : [];
    });
  });
  return tab(rows.length ? 'boxes' : 'unknown', rows);
}

const sameSku = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * The tabs to start with: all stock tabs, except an older copy of another one. When two
 * tabs list mostly the same items, the later tab is the newer list ("Craig | UK Stock",
 * then "Updated | UK Stock").
 */
export function suggestedTabs(tabs: SheetTab[]): string[] {
  const stock = tabs.filter((t) => t.rows.length);
  return stock.filter((t, i) => !stock.slice(i + 1).some((later) => {
    const has = new Set(later.rows.map((r) => sameSku(r.sku)));
    return t.rows.filter((r) => has.has(sameSku(r.sku))).length > t.rows.length / 2;
  })).map((t) => t.name);
}
