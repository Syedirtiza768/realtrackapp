/**
 * A sheet uploaded in the pipeline, read for photo enrichment. A filled cell
 * wins over what the photos suggest; a blank one changes nothing.
 */
import { amount, parsePipelineUploadRows } from '../ingestion/pipeline-gridx-format.js';
import { cleanSku, type PhotoItem, type PhotoVehicle } from './photo-listings.rules.js';
import { parseVehicleText } from './sheet-draft.js';

export const SHEET_UPLOADED = 'pipeline.sheet-uploaded';
/** The pipeline has saved the rows of a sheet and waits for them to be finished. */
export const SHEET_FINISH = 'pipeline.sheet-finish';

export interface SheetFinish {
  jobId: string;
  marketplace: string | null;
  progress: (done: number, total: number) => Promise<void>;
}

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
  /** "Weight Major", in kg. Missing on rows stored before 2026-12-30. */
  weightKg?: number | null;
  condition: PhotoItem['condition'] | null;
  description: string | null;
  vehicles: PhotoVehicle[];
  /** Every filled cell by its own heading, for Claude. */
  cells: Record<string, string>;
  // The rest is missing on rows stored before 2026-12-31.
  /** Headings whose cell is empty. */
  empty?: string[];
  otherPartNumbers?: string[] | null;
  color?: string | null;
  material?: string | null;
  countryOfOrigin?: string | null;
  features?: string[] | null;
  categoryId?: string | null;
  /** The Image Drive folder the row was made from. */
  folder?: string | null;
}

/** A shorter description is a part name or a note, not listing text. */
const LISTING_TEXT_LENGTH = 120;

const ALIASES = {
  sku: ['sku', 'customlabel', 'customlabelsku'],
  partNumber: ['partnumber', 'mpn', 'manufacturerpartnumber', 'oempartnumber', 'part'],
  title: ['title'],
  brand: ['brand'],
  partName: ['partname', 'parttype', 'type'],
  position: ['position', 'placement'],
  price: ['price', 'startprice'],
  quantity: ['quantity', 'qty'],
  weight: ['weightmajor', 'weightmajorkg', 'weight', 'weightkg'],
  condition: ['condition', 'conditionlabel'],
  description: ['listingdescription', 'description'],
  otherPartNumbers: ['otherpartnumbers'],
  color: ['color', 'colour'],
  material: ['material'],
  countryOfOrigin: ['countryoforigin'],
  features: ['features'],
  categoryId: ['ebaycategoryid', 'categoryid'],
  fits: ['fitsvehicles'],
  folder: ['drivefolder'],
  images: ['imageurls'],
  make: ['vehiclemake', 'make'],
  model: ['vehiclemodel', 'model'],
  year: ['year', 'years', 'vehicleyear'],
} satisfies Record<string, string[]>;

export type SheetField = keyof typeof ALIASES;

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
  const known = new Set<string>([...ALIASES.sku, ...ALIASES.partNumber]);
  const header = rows.slice(0, 8).findIndex((row) => row.some((c) => known.has(norm(c))));
  if (header < 0) return [];
  const headings = rows[header].map((c) => String(c ?? '').trim());
  const column = Object.fromEntries(
    Object.entries(ALIASES).map(([field, names]) => [
      field,
      names.map((n) => headings.findIndex((h) => norm(h) === n)).find((i) => i >= 0) ?? -1,
    ]),
  ) as Record<SheetField, number>;
  return rows.slice(header + 1).flatMap((row, index) => {
    const get = (field: SheetField) => String(row[column[field]] ?? '').trim() || null;
    const sku = cleanSku(get('sku'));
    const partNumber = get('partNumber');
    if (!sku && numberKey(partNumber).length < 4) return [];
    const description = get('description');
    const cells = Object.fromEntries(
      headings.flatMap((h, i) => {
        const value = String(row[i] ?? '').trim();
        return h && value ? [[h, cut(value, 8000)]] : [];
      }),
    );
    const list = (field: SheetField) =>
      get(field)?.split(/[,;\n]/).map((v) => v.trim()).filter(Boolean) ?? null;
    const fits = parseVehicleText(get('fits'));
    return [{
      rowNo: header + index + 2,
      sku,
      partNumber,
      title: cut(get('title'), 80) ?? null,
      brand: get('brand'),
      partName: get('partName'),
      position: get('position'),
      price: amount(get('price')) || null,
      quantity: positive(get('quantity')) && Math.floor(positive(get('quantity'))!),
      weightKg: positive(get('weight')?.replace(',', '.') ?? null),
      condition: condition(get('condition')),
      description: description && description.length >= LISTING_TEXT_LENGTH ? description : null,
      vehicles: fits.length ? fits : vehicles(get('make'), get('model'), get('year')),
      cells,
      empty: headings.filter((h) => h && !cells[h]),
      otherPartNumbers: list('otherPartNumbers'),
      color: get('color'),
      material: get('material'),
      countryOfOrigin: get('countryOfOrigin'),
      features: list('features'),
      categoryId: get('categoryId')?.match(/^\d{2,9}$/)?.[0] ?? null,
      folder: get('folder'),
    }];
  });
}

/** Excel drops the zeros in front of a number and the ones behind its decimals. */
function sameCell(a: string, b: string): boolean {
  const flat = (value: string) => value.replace(/\s+/g, ' ').trim();
  if (flat(a) === flat(b)) return true;
  const number = /^\d+(\.\d+)?$/;
  return number.test(flat(a)) && number.test(flat(b)) && Number(flat(a)) === Number(flat(b));
}

/**
 * The cells a person filled in or changed, an emptied one as ''. Without the
 * downloaded row to compare with, everything in the sheet is theirs.
 */
export function personCells(
  row: Pick<SheetRow, 'cells' | 'empty'>,
  issued: Record<string, string> | null,
): Record<string, string> {
  if (!issued) return row.cells;
  const changed = Object.entries(row.cells).filter(
    ([heading, value]) => !(heading in issued) || !sameCell(value, issued[heading]),
  );
  const emptied = (row.empty ?? []).filter((heading) => issued[heading]);
  return Object.fromEntries([...changed, ...emptied.map((heading) => [heading, ''])]);
}

/** Headings that tell nothing about the part. */
export const NOT_ABOUT_THE_PART =
  /^(image urls|check|drive folder|filled from|already listed|exported before|status|ebay prices|sku|price|quantity)$/i;

/** Only what is said about the part. */
export const aboutThePart = (cells: Record<string, string>) =>
  Object.fromEntries(Object.entries(cells).filter(([heading]) => !NOT_ABOUT_THE_PART.test(heading)));

/** Both rows say the same about the part. */
export function samePartCells(a: Record<string, string>, b: Record<string, string>): boolean {
  const [x, y] = [aboutThePart(a), aboutThePart(b)];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((heading) =>
    sameCell(x[heading] ?? '', y[heading] ?? ''),
  );
}

/**
 * The start of a text. Half of a character outside the basic plane, such as the
 * decorative letters some sellers use, is left out: PostgreSQL refuses it in JSON.
 */
export function cut<T extends string | null | undefined>(text: T, length: number): T {
  return text?.slice(0, length).replace(/[\uD800-\uDBFF]$/, '') as T;
}

/** The SKU as typed, also when it is not in the form of a sticker. */
export function typedSku(row: Pick<SheetRow, 'sku' | 'cells'>): string | null {
  if (row.sku) return row.sku;
  const cell = Object.entries(row.cells).find(([heading]) =>
    (ALIASES.sku as string[]).includes(norm(heading)),
  );
  return cell?.[1].toUpperCase().replace(/\s+/g, '') || null;
}

/** Whether one of these cells is the column for the field. */
export const hasField = (cells: Record<string, string>, field: SheetField): boolean =>
  Object.keys(cells).some((heading) => (ALIASES[field] as string[]).includes(norm(heading)));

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
    packedWeightKg: row.weightKg ?? item.packedWeightKg,
    description: row.description ?? item.description,
    otherPartNumbers: row.otherPartNumbers ?? item.otherPartNumbers,
    color: row.color ?? item.color,
    material: row.material ?? item.material,
    countryOfOrigin: row.countryOfOrigin ?? item.countryOfOrigin,
    features: row.features ?? item.features,
    categoryId: row.categoryId ?? item.categoryId,
    vehicles: row.vehicles.length ? row.vehicles : item.vehicles,
  };
}
