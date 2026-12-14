/**
 * SKU lists typed, pasted or uploaded by an operator. Shared by Publish
 * Studio and the catalogue's "SKU list" filter so both read a list the same
 * way (the backend's `parseSkuInput` uses the same rule).
 */

/**
 * Split pasted text into SKUs. Commas, semicolons and tabs always separate;
 * several lines with none = one SKU per line (keeps SKUs with spaces); a
 * single line with none splits on spaces. Duplicates are dropped
 * case-insensitively, keeping the first spelling.
 */
export function parseSkuText(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const sep = lines.some((l) => /[,;\t]/.test(l));
  const parts = sep ? lines.flatMap((l) => l.split(/[,;\t]+/)) : lines.length === 1 ? lines[0].split(/\s+/) : lines;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const sku = raw.trim().replace(/^["']|["']$/g, '');
    if (!sku || seen.has(sku.toLowerCase())) continue;
    seen.add(sku.toLowerCase());
    out.push(sku);
  }
  return out;
}

export const SKU_HEADERS = ['sku', 'custom label', 'custom label (sku)', 'customlabel', 'item sku', 'seller sku', 'inventory sku'];

/**
 * Read SKUs from the first sheet of a CSV/XLSX/XLS file in the browser. Picks
 * a SKU-like column by its header unless `column` is given; returns the
 * column used and all columns so the caller can offer a choice.
 */
export async function skusFromFile(file: File, column?: string): Promise<{ skus: string[]; columns: string[]; column: string | null }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false });
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const chosen =
    column ??
    columns.find((c) => SKU_HEADERS.includes(c.trim().toLowerCase())) ??
    columns.find((c) => /sku/i.test(c)) ??
    null;
  if (!chosen) return { skus: [], columns, column: null };
  // One SKU per cell: join with newlines so SKUs with spaces stay whole.
  const skus = parseSkuText(rows.map((r) => String(r[chosen] ?? '').trim()).filter(Boolean).join('\n'));
  return { skus, columns, column: chosen };
}
