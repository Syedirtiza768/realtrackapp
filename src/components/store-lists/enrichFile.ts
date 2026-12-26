import { parseCsv } from '../../lib/locationImport';
import { marketplace, type ExportRow, type ImportRow, type ImportVehicle, type StoreListStore } from './storeListApi';

/**
 * The enrichment file of a store list (docs/product/store-lists.md, release 3).
 * Built and read in the browser; the server only sees rows. Every field has a
 * "now" column to read and a "New" column to fill in, so an empty cell always
 * means "no change".
 */

type Column = {
  header: string;
  kind: 'key' | 'now' | 'new';
  width: number;
  /** What to write; "New" columns start empty. */
  cell?: (r: ExportRow) => string | number | null;
  /** Where a "New" column goes on import. */
  field?: 'title' | 'description' | 'specifics' | 'category' | 'conditionNote' | 'price';
};

const asksFor = (r: ExportRow) => [
  r.requiredSpecifics.length ? `Required: ${r.requiredSpecifics.join(', ')}` : '',
  r.recommendedSpecifics.length ? `Good to have: ${r.recommendedSpecifics.join(', ')}` : '',
].filter(Boolean).join('\n');

const columns = (currency: string): Column[] => [
  { header: 'SKU', kind: 'key', width: 20, cell: (r) => r.sku },
  { header: 'Version', kind: 'key', width: 14, cell: (r) => r.version },
  { header: 'Photos', kind: 'now', width: 30, cell: (r) => r.photos.join('\n') },
  { header: 'Brand', kind: 'now', width: 14, cell: (r) => r.brand },
  { header: 'Part number (MPN)', kind: 'now', width: 18, cell: (r) => r.mpn },
  { header: 'OEM part number', kind: 'now', width: 18, cell: (r) => r.oemPartNumber },
  { header: 'Part type', kind: 'now', width: 18, cell: (r) => r.partType },
  { header: 'Position', kind: 'now', width: 14, cell: (r) => r.placement },
  { header: 'Condition', kind: 'now', width: 12, cell: (r) => r.condition },
  { header: 'Stock', kind: 'now', width: 8, cell: (r) => r.quantity },
  { header: 'Title now', kind: 'now', width: 40, cell: (r) => r.title },
  { header: 'New title', kind: 'new', width: 40, field: 'title' },
  { header: 'Description now', kind: 'now', width: 50, cell: (r) => r.description },
  { header: 'New description', kind: 'new', width: 50, field: 'description' },
  { header: 'Item specifics now', kind: 'now', width: 34, cell: (r) => r.specifics },
  { header: 'Specifics eBay asks for', kind: 'now', width: 34, cell: asksFor },
  { header: 'New item specifics', kind: 'new', width: 34, field: 'specifics' },
  { header: 'Category now', kind: 'now', width: 24, cell: (r) => [r.category, r.categoryName].filter(Boolean).join(' ') },
  { header: 'New category ID', kind: 'new', width: 16, field: 'category' },
  { header: 'Condition note now', kind: 'now', width: 24, cell: (r) => r.conditionNote },
  { header: 'New condition note', kind: 'new', width: 30, field: 'conditionNote' },
  { header: `PIM price (${currency})`, kind: 'now', width: 14, cell: (r) => r.pimPrice },
  { header: `Price now (${currency})`, kind: 'now', width: 14, cell: (r) => r.price },
  { header: `New price (${currency})`, kind: 'new', width: 14, field: 'price' },
];

const VEHICLE_HEADERS = ['SKU', 'Year', 'Make', 'Model', 'Trim', 'Engine', 'Notes'];
const VEHICLE_WIDTHS = [20, 16, 18, 20, 28, 34, 30];

/**
 * The language of each eBay site. Matches backend
 * common/marketplaces/listing-locale.ts, which the assistant tools use.
 */
function languageRules(marketplaceId: string): string[] {
  const all = (language: string, words: string) => [
    `Write every new title, description, item specific value and condition note in ${language}. The "now" text may be in another language or for another site: rewrite it, do not copy it.`,
    words,
  ];
  switch (marketplaceId) {
    case 'EBAY_DE':
      return all('German', 'Write as a German parts dealer would, not word for word: Außentürgriff, Kotflügel, Stoßstange, Scheinwerfer, vorne/hinten/links/rechts. English only for brands, model names and part numbers.');
    case 'EBAY_GB':
      return all('British English', 'Use British words and spelling: bonnet, boot, wing, indicator, wing mirror, colour, tyre. Give sides as Left or Right (N/S, O/S), never "driver side".');
    case 'EBAY_AU':
      return all('Australian English', 'Use Australian words and spelling: bonnet, boot, guard, indicator, colour, tyre. Give sides as LH or RH, never "driver side".');
    default:
      return all('American English', 'Use American words and spelling: hood, trunk, fender, turn signal, color, tire.');
  }
}

/** The rules for whoever fills in the file: the first sheet, and the text to paste into an AI chat. */
export function instructions(store: StoreListStore): string[] {
  const { label, currency } = marketplace(store.marketplaceId);
  return [
    `This file lists used auto parts for the eBay store "${store.storeName}" (${label}). Improve the listings by filling in the "New" columns of the Parts sheet.`,
    'Look at the photos first. Read part numbers, sides and damage from them.',
    ...languageRules(store.marketplaceId),
    'Leave a "New" cell empty when nothing should change or when you are not sure. An empty cell never deletes anything.',
    'Never change the SKU or Version columns, and keep one row per SKU. The other columns may be left out of the file you give back.',
    'New title: at most 80 characters. Make, model, years, side or position, part name, part number. No words like "wow" or "L@@K".',
    'New description: at most 4,000 characters. Plain text or simple HTML (p, br, b, ul, li, table). No scripts, styles, forms or links.',
    'New item specifics: one "Name: value" per line, for example "Placement on Vehicle: Front". Only the ones to add or change. A value has at most 65 characters. Repeat the name for a second value. Give the ones eBay requires first.',
    'Brand, MPN and UPC belong to the part itself and cannot be changed here.',
    'New category ID: the number of the lowest-level eBay Motors category. Fill it in only when the present category is wrong and you know the right number.',
    'New condition note: what a buyer should know about this part, such as scratches or a broken clip you can see in the photos.',
    `New price: a number in ${currency}, such as 149.99.`,
    'New vehicles sheet: the full list of vehicles for a part, one per row, with a year or a range such as 2010-2015. It replaces the present list, so copy the ones that stay from "Vehicles now". Use eBay\'s spelling of makes and models.',
    'Never invent a part number, a vehicle, a measurement or a brand. If the photos and the file do not show it, leave it out.',
    'To go back to the shared PIM value, write CLEAR in the cell. For vehicles, add one row with the SKU and CLEAR as the make.',
  ];
}

export type Exported = { blob: Blob; name: string };

const fileName = (store: StoreListStore, ext: string) =>
  `${store.storeName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'store'}-parts-${new Date().toISOString().slice(0, 10)}.${ext}`;

export async function buildExcel(store: StoreListStore, rows: ExportRow[]): Promise<Exported> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const cols = columns(marketplace(store.marketplaceId).currency);

  const help = book.addWorksheet('How to fill this in');
  help.columns = [{ width: 4 }, { width: 120 }];
  help.addRow(['', 'How to fill this in']).font = { bold: true, size: 14 };
  instructions(store).forEach((line, i) => {
    help.addRow([i + 1, line]).alignment = { wrapText: true, vertical: 'top' };
  });

  const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
  const header = (row: { eachCell: (fn: (cell: { font: object; fill: object; alignment: object }, n: number) => void) => void }, isNew: (n: number) => boolean) =>
    row.eachCell((cell, n) => {
      cell.font = { bold: true, color: { argb: isNew(n) ? 'FFFFFFFF' : 'FF1E293B' } };
      cell.fill = fill(isNew(n) ? 'FF1D4ED8' : 'FFE2E8F0');
      cell.alignment = { vertical: 'middle', wrapText: true };
    });

  const parts = book.addWorksheet('Parts', { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] });
  // Text format keeps SKUs such as 00123 and stops Excel from turning cells into dates.
  parts.columns = cols.map((c) => ({ width: c.width, style: { numFmt: '@', alignment: { vertical: 'top' as const, wrapText: false } } }));
  header(parts.addRow(cols.map((c) => c.header)), (n) => cols[n - 1].kind === 'new');
  for (const r of rows) {
    const row = parts.addRow(cols.map((c) => c.cell?.(r) ?? ''));
    cols.forEach((c, i) => { if (c.kind === 'new') row.getCell(i + 1).fill = fill('FFEFF6FF'); });
  }

  const vehicleSheet = (name: string, isNew: boolean) => {
    const sheet = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = VEHICLE_WIDTHS.map((width) => ({ width, style: { numFmt: '@' } }));
    header(sheet.addRow(VEHICLE_HEADERS), () => isNew);
    return sheet;
  };
  const now = vehicleSheet('Vehicles now', false);
  for (const r of rows)
    for (const v of r.vehicles) now.addRow([r.sku, v.year, v.make, v.model, v.trim ?? '', v.engine ?? '', v.notes ?? '']);
  vehicleSheet('New vehicles', true);

  const data = await book.xlsx.writeBuffer();
  return {
    blob: new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    name: fileName(store, 'xlsx'),
  };
}

export function buildCsv(store: StoreListStore, rows: ExportRow[]): Exported {
  const cols = columns(marketplace(store.marketplaceId).currency);
  const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const cell = (c: Column, r: ExportRow) => {
    const v = String(c.cell?.(r) ?? '');
    // Spreadsheet programs run cells that start like a formula. "now" columns are never read back.
    return quote(c.kind === 'now' && /^[=+@-]/.test(v) ? `'${v}` : v);
  };
  const lines = [cols.map((c) => quote(c.header)).join(','), ...rows.map((r) => cols.map((c) => cell(c, r)).join(','))];
  return { blob: new Blob(['\ufeff', lines.join('\r\n')], { type: 'text/csv' }), name: fileName(store, 'csv') };
}

// ─── Reading a filled-in file ───

const plain = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
const NEW_COLUMNS = columns('').flatMap((c) => (c.field ? [{ field: c.field, name: plain(c.header) }] : []));

type Table = string[][];
type Sheets = Array<{ name: string; rows: Table }>;

/** Formatted, linked, calculated and numeric cells as text. */
function cellText(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const v = value as { richText?: Array<{ text: string }>; text?: unknown; result?: unknown };
    if (v.richText) return v.richText.map((t) => t.text).join('');
    return cellText(v.text ?? v.result);
  }
  return String(value);
}

/** Every tab of an Excel or CSV file as text. Also reads warehouse sheets. */
export async function tablesOf(file: File): Promise<Sheets> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv')) return [{ name: 'Parts', rows: parseCsv(await file.text()) }];
  if (!lower.endsWith('.xlsx')) throw new Error('Choose an Excel (.xlsx) or CSV file.');
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  try {
    // Only the cells matter, and tables written by some programs stop the reader.
    await book.xlsx.load(await file.arrayBuffer(), { ignoreNodes: ['tableParts'] });
  } catch {
    throw new Error('This Excel file could not be read. Save it again as .xlsx and retry.');
  }
  return book.worksheets.map((sheet) => {
    const rows: Table = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const cells: string[] = [];
      for (let i = 1; i <= row.cellCount; i++) cells.push(cellText(row.getCell(i).value));
      rows.push(cells);
    });
    return { name: sheet.name, rows };
  });
}

export type ReadFile = {
  rows: ImportRow[];
  /** Parts in the file with nothing filled in. */
  untouched: number;
};

export async function readFile(file: File): Promise<ReadFile> {
  const sheets = await tablesOf(file);
  const headers = (t: Table) => (t[0] ?? []).map(plain);
  const vehicles = sheets.find((s) => plain(s.name) === 'newvehicles');
  const parts = sheets.find((s) => {
    const h = headers(s.rows);
    return s !== vehicles && h.includes('sku') && NEW_COLUMNS.some((c) => h.includes(c.name));
  });
  if (!parts && !vehicles) throw new Error('No sheet has a SKU column and a "New …" column. Use the file exported from this page.');

  const byRow = new Map<string, ImportRow>();
  const rows: ImportRow[] = [];
  let untouched = 0;
  if (parts) {
    const h = headers(parts.rows);
    const at = (r: string[], name: string) => (h.includes(name) ? (r[h.indexOf(name)] ?? '').trim() : '');
    parts.rows.slice(1).forEach((r, i) => {
      const sku = at(r, 'sku');
      if (!sku) return;
      const out: ImportRow = { row: i + 2, sku, version: at(r, 'version') || undefined };
      for (const c of NEW_COLUMNS) {
        const value = at(r, c.name);
        if (value) out[c.field] = value;
      }
      if (!byRow.has(sku)) byRow.set(sku, out);
      if (NEW_COLUMNS.some((c) => out[c.field])) rows.push(out);
      else untouched++;
    });
  }
  if (vehicles) {
    const h = headers(vehicles.rows);
    const at = (r: string[], name: string) => (h.includes(name) ? (r[h.indexOf(name)] ?? '').trim() : '');
    const list = new Map<string, { row: number; vehicles: ImportVehicle[]; clear: boolean }>();
    vehicles.rows.slice(1).forEach((r, i) => {
      const sku = at(r, 'sku');
      const make = at(r, 'make');
      const model = at(r, 'model');
      const year = at(r, 'year') || at(r, 'years');
      if (!sku || !(make || model || year)) return;
      const entry = list.get(sku) ?? { row: i + 2, vehicles: [], clear: false };
      list.set(sku, entry);
      if (make === 'CLEAR') entry.clear = true;
      else entry.vehicles.push({
        year, make, model, trim: at(r, 'trim') || undefined, engine: at(r, 'engine') || undefined, notes: at(r, 'notes') || undefined,
      });
    });
    for (const [sku, entry] of list) {
      let target = byRow.get(sku);
      if (!target) rows.push(target = { row: entry.row, sku });
      else if (!rows.includes(target)) { rows.push(target); untouched--; }
      if (entry.vehicles.length) target.vehicles = entry.vehicles;
      else target.clearVehicles = true;
    }
  }
  return { rows, untouched };
}

/** Rows in calls of at most 200 parts and about 1.5 MB, which the API takes comfortably. */
export function batches(rows: ImportRow[]): ImportRow[][] {
  const out: ImportRow[][] = [];
  let size = 0;
  for (const r of rows) {
    const bytes = JSON.stringify(r).length;
    if (!out.length || out[out.length - 1].length >= 200 || size + bytes > 1_500_000) { out.push([]); size = 0; }
    out[out.length - 1].push(r);
    size += bytes;
  }
  return out;
}
