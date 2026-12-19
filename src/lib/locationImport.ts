/**
 * locationImport.ts — reads the SellerPundit / SalvageOS location export in the browser
 * and turns it into item-location import rows (see itemLocationsApi.importRows).
 *
 * Files (docs/operations/ITEM_LOCATIONS_IMPORT.md):
 * - locations CSV: one row per SKU → warehouse mapping (parent_sku, warehouse_sku,
 *   mapping_id, mapping_qty, warehouse_id/code/name, rack/shelf/bin id+code, batch_no …)
 * - structure JSON (optional): { warehouses, racks, shelves, bins } as SellerPundit returns them.
 * Parsing happens here so the 30+ MB file never has to be uploaded in one request.
 */
import type { LocationImportRow, LocationImportStructure } from './stockApi';

/** RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes, CRLF, leading BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur.endsWith('\r') ? cur.slice(0, -1) : cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (quoted) throw new Error('The CSV ends inside a quoted value. Is the file complete?');
  if (cur !== '' || row.length) { row.push(cur.endsWith('\r') ? cur.slice(0, -1) : cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

const norm = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Accepted header names (normalized) for each field; the first that exists wins. */
const COLUMNS: Record<keyof LocationImportRow, string[]> = {
  parentSku: ['parent_sku', 'sku'],
  warehouseSku: ['warehouse_sku', 'stock_sku', 'label'],
  title: ['title'],
  mappingId: ['mapping_id', 'id'],
  quantity: ['mapping_qty', 'quantity', 'qty'],
  warehouseId: ['warehouse_id'],
  warehouseCode: ['warehouse_code', 'warehouse'],
  warehouseName: ['warehouse_name'],
  rackId: ['rack_id'],
  rackCode: ['rack_code', 'rack'],
  shelfId: ['shelf_id'],
  shelfCode: ['shelf_code', 'shelf'],
  binId: ['bin_id'],
  binCode: ['bin_code', 'bin'],
  batchNo: ['batch_no', 'batch'],
};

export interface ParsedLocationFile {
  rows: LocationImportRow[];
  skippedBlank: number;
  columns: string[];
}

const str = (v: string | undefined, max: number) => {
  const t = (v ?? '').trim();
  return t ? t.slice(0, max) : null;
};

export function rowsFromLocationCsv(text: string): ParsedLocationFile {
  const table = parseCsv(text);
  if (table.length < 2) throw new Error('The CSV has no data rows.');
  const header = table[0].map(norm);
  const index = {} as Record<keyof LocationImportRow, number>;
  for (const [key, names] of Object.entries(COLUMNS) as Array<[keyof LocationImportRow, string[]]>) {
    index[key] = names.map((n) => header.indexOf(n)).find((i) => i >= 0) ?? -1;
  }
  if (index.parentSku < 0 && index.warehouseSku < 0) throw new Error('The CSV needs a parent_sku or warehouse_sku column.');
  if (index.warehouseId < 0 && index.warehouseCode < 0) throw new Error('The CSV needs a warehouse_id or warehouse_code column.');
  const at = (r: string[], key: keyof LocationImportRow) => (index[key] >= 0 ? r[index[key]] : undefined);
  const rows: LocationImportRow[] = [];
  let skippedBlank = 0;
  for (const r of table.slice(1)) {
    const parentSku = str(at(r, 'parentSku'), 160);
    const warehouseSku = str(at(r, 'warehouseSku'), 160);
    const warehouse = str(at(r, 'warehouseId'), 80) ?? str(at(r, 'warehouseCode'), 40);
    // SellerPundit lists SKUs that have no warehouse mapping with empty warehouse columns.
    if ((!parentSku && !warehouseSku) || !warehouse) { skippedBlank++; continue; }
    const qty = Number.parseInt(at(r, 'quantity') ?? '', 10);
    rows.push({
      parentSku: parentSku ?? warehouseSku!,
      warehouseSku,
      title: str(at(r, 'title'), 1000),
      mappingId: str(at(r, 'mappingId'), 80),
      quantity: Number.isFinite(qty) && qty >= 0 ? qty : null,
      warehouseId: str(at(r, 'warehouseId'), 80),
      warehouseCode: str(at(r, 'warehouseCode'), 40),
      warehouseName: str(at(r, 'warehouseName'), 120),
      rackId: str(at(r, 'rackId'), 80),
      rackCode: str(at(r, 'rackCode'), 20),
      shelfId: str(at(r, 'shelfId'), 80),
      shelfCode: str(at(r, 'shelfCode'), 20),
      binId: str(at(r, 'binId'), 80),
      binCode: str(at(r, 'binCode'), 20),
      batchNo: str(at(r, 'batchNo'), 80),
    });
  }
  return { rows, skippedBlank, columns: table[0] };
}

type Obj = Record<string, unknown>;
const s = (v: unknown, max: number) => (v === null || v === undefined ? '' : String(v)).trim().slice(0, max);
const opt = (v: unknown, max: number) => s(v, max) || null;
const bool = (v: unknown) => (typeof v === 'boolean' ? v : true);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Obj[]) : []);

/** Picks only the fields the import endpoint accepts from the exported structure JSON. */
export function structureFromJson(raw: unknown): LocationImportStructure {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Obj;
  const structure: LocationImportStructure = {
    warehouses: list(o.warehouses)
      .filter((w) => s(w.id, 80) && s(w.warehouseCode, 40))
      .map((w) => ({
        id: s(w.id, 80),
        warehouseCode: s(w.warehouseCode, 40),
        warehouseName: s(w.warehouseName, 120) || s(w.warehouseCode, 40),
        warehouseAddress: opt(w.warehouseAddress, 500),
        isActive: bool(w.isActive),
      })),
    racks: list(o.racks)
      .filter((r) => s(r.id, 80) && s(r.rackCode, 20) && s(r.warehouse_id, 80))
      .map((r) => ({ id: s(r.id, 80), rackCode: s(r.rackCode, 20), description: opt(r.description, 500), warehouse_id: s(r.warehouse_id, 80), isActive: bool(r.isActive) })),
    shelves: list(o.shelves)
      .filter((x) => s(x.id, 80) && s(x.shelfCode, 20) && s(x.rack_id, 80))
      .map((x) => ({ id: s(x.id, 80), shelfCode: s(x.shelfCode, 20), description: opt(x.description, 500), rack_id: s(x.rack_id, 80), isActive: bool(x.isActive) })),
    bins: list(o.bins)
      .filter((b) => s(b.id, 80) && s(b.binCode, 20) && s(b.shelf_id, 80))
      .map((b) => ({
        id: s(b.id, 80), binCode: s(b.binCode, 20), description: opt(b.description, 500), shelf_id: s(b.shelf_id, 80),
        ...(s(b.rack_id, 80) ? { rack_id: s(b.rack_id, 80) } : {}), isActive: bool(b.isActive),
      })),
  };
  if (!structure.warehouses.length) throw new Error('The structure file has no warehouses.');
  return structure;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
