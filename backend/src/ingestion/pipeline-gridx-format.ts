/**
 * GridX Connect input format for /pipeline bulk upload.
 * Keep in sync with src/lib/pipelineGridxFormat.ts
 * and public/pipeline-gridx-sample.xlsx.
 */

import type { WorkBook, WorkSheet } from 'xlsx';

/** Columns are found by name, so sheets in another order upload as well. */
export const PIPELINE_GRIDX_REQUIRED_HEADERS = [
  'SKU',
  'Part Number',
  'Price',
  'Quantity',
  'Vehicle Make',
  'Description',
  'Image URLs',
] as const;

export type PipelineGridxValidationResult =
  | { ok: true; headers: string[] }
  | { ok: false; missing: string[]; headers: string[]; message: string };

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const row = rows[i];
    if (!row) continue;
    if (row.some((c) => /part\s*number/i.test(String(c ?? '')))) return i;
  }
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const row = rows[i];
    if (!row) continue;
    if (row.some((c) => /^part$/i.test(String(c ?? '').trim()))) return i;
  }
  return -1;
}

/**
 * Validate that a parsed sheet follows the GridX sample header contract.
 * Rejects missing columns and corrupted rows where every cell is the same label.
 */
export function validatePipelineGridxHeaders(
  rows: unknown[][],
): PipelineGridxValidationResult {
  if (!rows.length) {
    return {
      ok: false,
      missing: [...PIPELINE_GRIDX_REQUIRED_HEADERS],
      headers: [],
      message:
        'File is empty. Download the GridX sample template and keep the header row unchanged.',
    };
  }

  const headerIdx = findHeaderRow(rows);
  if (headerIdx < 0) {
    return {
      ok: false,
      missing: [...PIPELINE_GRIDX_REQUIRED_HEADERS],
      headers: [],
      message:
        'Could not find a header row with "Part Number". Download the GridX sample template from Pipeline.',
    };
  }

  const headers = (rows[headerIdx] ?? []).map((h) => String(h ?? '').trim());
  const unique = new Set(headers.map(norm).filter(Boolean));
  if (headers.filter(Boolean).length >= 4 && unique.size <= 2) {
    return {
      ok: false,
      missing: [...PIPELINE_GRIDX_REQUIRED_HEADERS],
      headers,
      message:
        'Header row looks corrupted (duplicate column names). Keep the sample headers exactly: SKU, Part Number, Price, Quantity, Vehicle Make, Description, Image URLs.',
    };
  }

  const missing = PIPELINE_GRIDX_REQUIRED_HEADERS.filter((required) => {
    const want = norm(required);
    return !headers.some((h) => {
      const got = norm(h);
      return got === want || got.includes(want);
    });
  });

  if (missing.length) {
    return {
      ok: false,
      missing: [...missing],
      headers,
      message: `Missing required columns: ${missing.join(', ')}. Download the GridX sample template and do not rename those headers.`,
    };
  }

  return { ok: true, headers };
}

/**
 * Convert a worksheet to an array-of-arrays, dropping Excel-hidden rows.
 *
 * Soft-deleted / Hide Rows in Excel keep cell values in the file with
 * `hidden: true` on `sheet['!rows'][i]`. SheetJS still returns those rows via
 * `sheet_to_json`, which previously caused pipeline jobs to re-import
 * cross-vehicle junk the operator thought they had deleted.
 */
export function sheetToVisibleAoa(ws: WorkSheet): unknown[][] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const XLSX = require('xlsx') as typeof import('xlsx');
  const rows = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
  }) as unknown[][];
  const rowMeta = ws['!rows'] ?? [];
  if (!rowMeta.length) return rows;
  return rows.filter((_, index) => !rowMeta[index]?.hidden);
}

/** Count how many data-bearing rows were skipped because they are Excel-hidden. */
export function countHiddenDataRows(ws: WorkSheet): number {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const XLSX = require('xlsx') as typeof import('xlsx');
  const rows = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    defval: '',
  }) as unknown[][];
  const rowMeta = ws['!rows'] ?? [];
  if (!rowMeta.length) return 0;
  let skipped = 0;
  for (let i = 0; i < rows.length; i++) {
    if (!rowMeta[i]?.hidden) continue;
    const row = rows[i];
    if (!row) continue;
    const hasData = row.some((c) => String(c ?? '').trim() !== '');
    if (hasData) skipped++;
  }
  return skipped;
}

/** The text of a CSV: UTF-8, or the Windows code page Excel's plain "CSV" uses. */
function csvText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/**
 * An uploaded sheet as the person saved it. Cells of a CSV stay text:
 * "0014051121" keeps its zeros and "08092-001" is no date.
 * Keep in step with scripts/lib/read-upload.mjs.
 */
function readUpload(buffer: Buffer): WorkBook {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const XLSX = require('xlsx') as typeof import('xlsx');
  const excel =
    (buffer[0] === 0x50 && buffer[1] === 0x4b) || (buffer[0] === 0xd0 && buffer[1] === 0xcf);
  return excel
    ? // cellStyles helps preserve row hidden flags from xlsx row XML.
      XLSX.read(buffer, { type: 'buffer', cellStyles: true })
    : XLSX.read(csvText(buffer), { type: 'string', raw: true });
}

/** "93.99", "$1,250.00", "1.250,00" and "95,50 USD" as a number; 0 when there is none. */
export function amount(value: unknown): number {
  if (typeof value === 'number') return value > 0 ? value : 0;
  let text = cellText(value).replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
  const comma = text.lastIndexOf(',');
  if (comma > text.lastIndexOf('.') && (text.includes('.') || /,\d{1,2}$/.test(text))) {
    text = `${text.slice(0, comma).replace(/[.,]/g, '')}.${text.slice(comma + 1)}`;
  }
  const number = Number(text.replace(/,/g, ''));
  return number > 0 ? number : 0;
}

/** Parse an uploaded CSV/XLSX buffer into visible row arrays for header validation. */
export function parsePipelineUploadRows(fileBuffer: Buffer): unknown[][] {
  const wb = readUpload(fileBuffer);
  const sheetName =
    wb.SheetNames.find((n) => !/instruction/i.test(n)) || wb.SheetNames[0];
  if (!sheetName) return [];
  const ws = wb.Sheets[sheetName];
  if (!ws) return [];
  return sheetToVisibleAoa(ws);
}

/** Inspect an upload buffer for Excel-hidden data rows (pre-enqueue warning). */
export function countHiddenDataRowsInUpload(fileBuffer: Buffer): number {
  const wb = readUpload(fileBuffer);
  const sheetName =
    wb.SheetNames.find((n) => !/instruction/i.test(n)) || wb.SheetNames[0];
  if (!sheetName) return 0;
  const ws = wb.Sheets[sheetName];
  if (!ws) return 0;
  return countHiddenDataRows(ws);
}

/** First cell of the notice row in a sheet downloaded from Image Drive. */
export const DRIVE_SHEET_NOTICE =
  'Image Drive sheet. Check every row, correct what is wrong, fill SKU, Price, Quantity and Description, and delete the rows you do not want. What you change always wins.';

const cellText = (value: unknown) => String(value ?? '').trim();

/** The product rows of an Image Drive sheet; null for any other sheet. */
function driveSheetBody(rows: unknown[][]) {
  const header = findHeaderRow(rows);
  if (header < 0) return null;
  // People delete the notice row, so the headings tell as well.
  const headings = rows[header].map((h) => norm(cellText(h)));
  if (
    !(headings.includes('drivefolder') && headings.includes('filledfrom')) &&
    !rows.slice(0, 8).some((row) => row.some((c) => cellText(c).startsWith('Image Drive sheet.')))
  ) {
    return null;
  }
  return {
    column: (name: string) => headings.indexOf(name),
    body: rows.slice(header + 1).filter((row) => row.some((c) => cellText(c))),
  };
}

/**
 * SKUs that are in an Image Drive sheet more than once. Each would become one
 * listing, written over by its last row. Case and spaces do not count.
 */
export function repeatedDriveSheetSkus(rows: unknown[][]): string[] {
  const sheet = driveSheetBody(rows);
  if (!sheet) return [];
  const at = sheet.column('sku');
  const seen = new Map<string, number>();
  for (const row of sheet.body) {
    const sku = cellText(row[at]).toUpperCase().replace(/\s/g, '');
    if (sku) seen.set(sku, (seen.get(sku) ?? 0) + 1);
  }
  return [...seen].filter(([, times]) => times > 1).map(([sku]) => sku);
}

export const isDriveSheet = (rows: unknown[][]): boolean => driveSheetBody(rows) !== null;

/**
 * Rows of an Image Drive sheet that nobody filled in, as "228A67CA (no SKU)".
 * An upload overwrites the listing of a SKU, so such a row would blank its
 * title and set its price to 0. Other sheets are not checked.
 */
export function unfilledDriveSheetRows(rows: unknown[][]): string[] {
  const sheet = driveSheetBody(rows);
  if (!sheet) return [];
  const part = sheet.column('partnumber');
  const folder = sheet.column('drivefolder');
  const needed = ['Part Number', 'SKU', 'Price', 'Quantity', 'Description'].map((name) => ({
    name,
    at: sheet.column(norm(name)),
    // Quantity: blank or 0 would be listed as 1, also for an item already sold.
    filled: name === 'Price' || name === 'Quantity' ? (v: unknown) => amount(v) > 0 : cellText,
  }));
  return sheet.body.flatMap((row) => {
    const missing = needed.filter(({ at, filled }) => !filled(row[at])).map(({ name }) => name);
    const label = cellText(row[part]) || cellText(row[folder]) || 'a row';
    return missing.length ? [`${label} (no ${missing.join(', ')})`] : [];
  });
}
