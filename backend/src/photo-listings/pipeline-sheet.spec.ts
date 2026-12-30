import {
  parsePipelineUploadRows,
  unfilledDriveSheetRows,
  validatePipelineGridxHeaders,
} from '../ingestion/pipeline-gridx-format.js';
import { buildDriveSheet, driveSheetRows } from './pipeline-sheet.js';
import { parseSheet } from './sheet.js';

const folder = (
  partNumber: string,
  stickerSkus: string[] = [],
  catalogueSkus: string[] = [],
) => ({ name: partNumber, partNumber, stickerSkus, catalogueSkus, status: 'Processed' });

const folders = [
  folder('8J0609721E', ['BU1-1', 'BU1-2'], ['BU1-9']),
  folder('31357757', [], ['BU1-3']),
  folder('4H0907064', [], ['BU1-4', 'BU1-5']),
  folder('0012345678'),
];

describe('Image Drive pipeline sheet', () => {
  it('takes sticker SKUs first, then only an unambiguous catalogue SKU', () => {
    expect(driveSheetRows(folders).map((r) => [r.partNumber, r.sku])).toEqual([
      ['8J0609721E', 'BU1-1'],
      ['8J0609721E', 'BU1-2'],
      ['31357757', 'BU1-3'],
      ['4H0907064', ''],
      ['0012345678', ''],
    ]);
  });

  it('is a sheet the pipeline and the photo pass can read', () => {
    const rows = parsePipelineUploadRows(buildDriveSheet(folders, new Set(['BU1-3'])));
    expect(validatePipelineGridxHeaders(rows).ok).toBe(true);
    expect(parseSheet(buildDriveSheet(folders, new Set())).map((r) => r.partNumber)).toContain(
      '0012345678',
    );
    expect(rows[4].slice(-2)).toEqual(['Yes: uploading updates it', 'Processed']);
  });

  it('refuses rows nobody filled in, and leaves other sheets alone', () => {
    const rows = parsePipelineUploadRows(buildDriveSheet(folders, new Set()));
    expect(unfilledDriveSheetRows(rows)).toBe(5);
    const filled = [...rows.slice(0, 2), ['X1', '93.99', '', '', 'Audi TT cable', '', 'BU1-1']];
    expect(unfilledDriveSheetRows(filled)).toBe(0);
    expect(unfilledDriveSheetRows(rows.slice(1))).toBe(0);
  });
});
