/**
 * The "Download pipeline sheet" button of Image Drive: a GridX upload sheet with
 * the part number and, where it is certain, the SKU of each photo folder.
 */
import {
  DRIVE_SHEET_NOTICE,
  PIPELINE_GRIDX_REQUIRED_HEADERS,
} from '../ingestion/pipeline-gridx-format.js';

/** "Drive Folder" onwards are for the reader; the pipeline ignores them. */
export const DRIVE_SHEET_HEADERS = [
  ...PIPELINE_GRIDX_REQUIRED_HEADERS,
  'Drive Folder',
  'Filled From',
  'Already Listed',
  'Status',
];

export interface DriveSheetFolder {
  name: string;
  partNumber: string;
  /** Read from the stickers in its photos. */
  stickerSkus: string[];
  /** Catalogue SKUs with this part number. */
  catalogueSkus: string[];
  /** Where photo processing stands. */
  status: string;
}

/** One row per item: each sticker SKU, else the only catalogue SKU, else blank. */
export function driveSheetRows(folders: DriveSheetFolder[]) {
  return folders.flatMap((folder) => {
    const row = (sku: string, from: string) => ({
      folder: folder.name,
      partNumber: folder.partNumber,
      sku,
      from,
      status: folder.status,
    });
    if (folder.stickerSkus.length) {
      return folder.stickerSkus.map((sku) => row(sku, 'Sticker'));
    }
    const count = folder.catalogueSkus.length;
    if (count === 1) return [row(folder.catalogueSkus[0], 'Catalogue (check the sticker)')];
    return [row('', count ? `Blank: ${count} catalogue SKUs` : 'Blank: no SKU found')];
  });
}

export function buildDriveSheet(
  folders: DriveSheetFolder[],
  listed: ReadonlySet<string>,
): Buffer {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const XLSX = require('xlsx') as typeof import('xlsx');
  const sheet = XLSX.utils.aoa_to_sheet([
    ['#INFO', DRIVE_SHEET_NOTICE],
    DRIVE_SHEET_HEADERS,
    ...driveSheetRows(folders).map((r) => [
      r.partNumber, '', '', '', '', '', r.sku,
      r.folder, r.from, listed.has(r.sku) ? 'Yes: uploading updates it' : '',
      r.status,
    ]),
  ]);
  sheet['!cols'] = [20, 10, 10, 14, 50, 20, 16, 20, 30, 24, 18].map((wch) => ({ wch }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Pipeline');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
