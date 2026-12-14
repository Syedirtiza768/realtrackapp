/**
 * CSV for the PIM exports made in the browser (the selection on screen).
 * The rules match the server export: quotes where needed, and text that a
 * spreadsheet would run as a formula is prefixed with an apostrophe.
 */

export interface CsvColumn {
  key: string;
  label: string;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = Array.isArray(value) ? value.join(", ") : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvText(rows: object[], columns: CsvColumn[]): string {
  const head = columns.map((c) => csvCell(c.label)).join(",");
  const body = rows.map((row) => {
    const record = row as Record<string, unknown>;
    return columns.map((c) => csvCell(record[c.key])).join(",");
  });
  return [head, ...body].join("\r\n") + "\r\n";
}

/** Saves text as a CSV file. A byte-order mark makes Excel read UTF-8 correctly. */
export function downloadText(text: string, filename: string): void {
  const blob = new Blob(["﻿", text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
