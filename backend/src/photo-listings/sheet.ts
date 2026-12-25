/**
 * A sheet uploaded in the pipeline, read for photo enrichment. A filled cell
 * wins over what the photos suggest; a blank one changes nothing.
 */
import { parsePipelineUploadRows } from '../ingestion/pipeline-gridx-format.js';
import { cleanSku, type PhotoItem, type PhotoVehicle } from './photo-listings.rules.js';

export const SHEET_UPLOADED = 'pipeline.sheet-uploaded';

export interface SheetUploaded {
  jobId: string;
  filename: string;
  buffer: Buffer;
  vertical: string;
}

export interface SheetRow {
  rowNo: number;
  sku: string | null;
  partNumber: string | null;
  title: string | null;
  brand: string | null;
  partName: string | null;
  position: string | null;
  price: number | null;
  quantity: number | null;
  condition: PhotoItem['condition'] | null;
  description: string | null;
  vehicles: PhotoVehicle[];
  /** Every filled cell by its own heading, for Claude. */
  cells: Record<string, string>;
}

/** A shorter description is a part name or a note, not listing text. */
const LISTING_TEXT_LENGTH = 120;

const ALIASES: Record<string, string[]> = {
  sku: ['sku', 'customlabel', 'customlabelsku'],
  partNumber: ['partnumber', 'mpn', 'manufacturerpartnumber', 'oempartnumber', 'part'],
  title: ['title'],
  brand: ['brand'],
  partName: ['partname', 'parttype', 'type'],
  position: ['position', 'placement'],
  price: ['price', 'startprice'],
  quantity: ['quantity', 'qty'],
  condition: ['condition', 'conditionlabel'],
  description: ['description'],
  make: ['vehiclemake', 'make'],
  model: ['vehiclemodel', 'model'],
  year: ['year', 'years', 'vehicleyear'],
};

const norm = (value: unknown) =>
  String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Letters and digits only, as folder names are compared. */
export const numberKey = (value: string | null | undefined) => norm(value);

function vehicles(make: string | null, model: string | null, year: string | null): PhotoVehicle[] {
  const years = (year ?? '').match(/(19|20)\d\d/g)?.map(Number) ?? [];
  if (!make || !model || !years.length) return [];
  return [{ make, model, yearFrom: Math.min(...years), yearTo: Math.max(...years) }];
}

function condition(text: string | null): PhotoItem['condition'] | null {
  if (!text) return null;
  if (/parts|not working|broken/i.test(text)) return 'for_parts';
  if (/used|pre.?owned/i.test(text)) return 'used';
  return /new/i.test(text) ? 'new' : null;
}

const positive = (text: string | null) => {
  const n = Number((text ?? '').replace(/[^0-9.]/g, ''));
  return n > 0 ? n : null;
};

/** Rows with a SKU or a part number; the header is the row that names one. */
export function parseSheet(buffer: Buffer): SheetRow[] {
  const rows = parsePipelineUploadRows(buffer);
  const known = new Set([...ALIASES.sku, ...ALIASES.partNumber]);
  const header = rows.slice(0, 8).findIndex((row) => row.some((c) => known.has(norm(c))));
  if (header < 0) return [];
  const headings = rows[header].map((c) => String(c ?? '').trim());
  const column = Object.fromEntries(
    Object.entries(ALIASES).map(([field, names]) => [
      field,
      names.map((n) => headings.findIndex((h) => norm(h) === n)).find((i) => i >= 0) ?? -1,
    ]),
  );
  return rows.slice(header + 1).flatMap((row, index) => {
    const get = (field: string) => String(row[column[field]] ?? '').trim() || null;
    const sku = cleanSku(get('sku'));
    const partNumber = get('partNumber');
    if (!sku && numberKey(partNumber).length < 4) return [];
    const description = get('description');
    const cells = Object.fromEntries(
      headings.flatMap((h, i) => {
        const value = String(row[i] ?? '').trim();
        return h && value ? [[h, value.slice(0, 2000)]] : [];
      }),
    );
    return [{
      rowNo: header + index + 2,
      sku,
      partNumber,
      title: get('title')?.slice(0, 80) ?? null,
      brand: get('brand'),
      partName: get('partName'),
      position: get('position'),
      price: positive(get('price')),
      quantity: positive(get('quantity')) && Math.floor(positive(get('quantity'))!),
      condition: condition(get('condition')),
      description: description && description.length >= LISTING_TEXT_LENGTH ? description : null,
      vehicles: vehicles(get('make'), get('model'), get('year')),
      cells,
    }];
  });
}

/** The item with the sheet's filled cells on top. */
export function withSheet(item: PhotoItem, row: SheetRow): PhotoItem {
  return {
    ...item,
    sku: item.sku ?? row.sku,
    partNumber: row.partNumber ?? item.partNumber,
    brand: row.brand ?? item.brand,
    partName: row.partName ?? item.partName,
    position: row.position ?? item.position,
    condition: row.condition ?? item.condition,
    description: row.description ?? item.description,
    vehicles: row.vehicles.length ? row.vehicles : item.vehicles,
  };
}
