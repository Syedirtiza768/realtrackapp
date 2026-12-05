import * as fs from 'fs';

/**
 * Incremental RFC 4180 CSV parser. Feed it text chunks of any size; it returns
 * the rows completed so far and keeps a partly read row (or a quoted field that
 * spans lines) for the next chunk. Used for 3Dsellers exports, which run to
 * 25 MB with 200+ columns and HTML-free but multi-line quoted fields: the file
 * is streamed from disk so the whole export is never held in memory.
 */
export class CsvStreamParser {
  private row: string[] = [];
  private field = '';
  private quoted = false;
  /** A `"` was the last character of the previous chunk inside a quoted field. */
  private pendingQuote = false;
  /** A `\r` ended the previous chunk; swallow a following `\n`. */
  private pendingCr = false;
  private started = false;

  push(chunk: string): string[][] {
    const rows: string[][] = [];
    let i = 0;
    if (!this.started) {
      this.started = true;
      if (chunk.charCodeAt(0) === 0xfeff) i = 1;
    }
    if (this.pendingCr) {
      this.pendingCr = false;
      if (chunk[i] === '\n') i++;
    }
    if (this.pendingQuote) {
      this.pendingQuote = false;
      if (chunk[i] === '"') {
        this.field += '"';
        i++;
      } else {
        this.quoted = false;
      }
    }
    const n = chunk.length;
    for (; i < n; i++) {
      const c = chunk[i];
      if (this.quoted) {
        if (c === '"') {
          if (i + 1 >= n) {
            this.pendingQuote = true;
          } else if (chunk[i + 1] === '"') {
            this.field += '"';
            i++;
          } else {
            this.quoted = false;
          }
        } else {
          this.field += c;
        }
        continue;
      }
      if (c === '"') {
        this.quoted = true;
      } else if (c === ',') {
        this.row.push(this.field);
        this.field = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r') {
          if (i + 1 >= n) this.pendingCr = true;
          else if (chunk[i + 1] === '\n') i++;
        }
        this.finishRow(rows);
      } else {
        this.field += c;
      }
    }
    return rows;
  }

  /** Rows left when the input ends (a last line without a newline). */
  end(): string[][] {
    const rows: string[][] = [];
    if (this.pendingQuote) {
      this.pendingQuote = false;
      this.quoted = false;
    }
    if (this.field !== '' || this.row.length) this.finishRow(rows);
    return rows;
  }

  private finishRow(out: string[][]): void {
    this.row.push(this.field);
    this.field = '';
    const row = this.row;
    this.row = [];
    // Blank lines carry no data.
    if (row.length === 1 && row[0] === '') return;
    out.push(row);
  }
}

/** Stream a CSV file from disk, one parsed row at a time. */
export async function* readCsvRows(
  filePath: string,
): AsyncGenerator<string[], void, void> {
  const parser = new CsvStreamParser();
  const stream = fs.createReadStream(filePath, {
    encoding: 'utf8',
    highWaterMark: 1024 * 1024,
  });
  for await (const chunk of stream) {
    for (const row of parser.push(chunk as string)) yield row;
  }
  for (const row of parser.end()) yield row;
}
