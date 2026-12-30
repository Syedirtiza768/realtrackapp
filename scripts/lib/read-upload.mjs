/**
 * Reads an uploaded sheet as the person saved it. Keep in step with
 * backend/src/ingestion/pipeline-gridx-format.ts (readUpload, amount).
 */
import fs from 'fs';

/** The text of a CSV: UTF-8, or the Windows code page Excel's plain "CSV" uses. */
function csvText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/** Cells of a CSV stay text: "0014051121" keeps its zeros, "08092-001" is no date. */
export function readUploadWorkbook(XLSX, file) {
  const buffer = fs.readFileSync(file);
  const excel =
    (buffer[0] === 0x50 && buffer[1] === 0x4b) || (buffer[0] === 0xd0 && buffer[1] === 0xcf);
  return excel
    ? XLSX.read(buffer, { type: 'buffer', cellStyles: true })
    : XLSX.read(csvText(buffer), { type: 'string', raw: true });
}

/** "93.99", "$1,250.00", "1.250,00" and "95,50 USD" as a number; 0 when there is none. */
export function amount(value) {
  if (typeof value === 'number') return value > 0 ? value : 0;
  let text = String(value ?? '').replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
  const comma = text.lastIndexOf(',');
  if (comma > text.lastIndexOf('.') && (text.includes('.') || /,\d{1,2}$/.test(text))) {
    text = `${text.slice(0, comma).replace(/[.,]/g, '')}.${text.slice(comma + 1)}`;
  }
  const number = Number(text.replace(/,/g, ''));
  return number > 0 ? number : 0;
}
