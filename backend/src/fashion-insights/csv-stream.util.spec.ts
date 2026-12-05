import { CsvStreamParser } from './csv-stream.util';

function parseInChunks(text: string, size: number): string[][] {
  const p = new CsvStreamParser();
  const rows: string[][] = [];
  for (let i = 0; i < text.length; i += size)
    rows.push(...p.push(text.slice(i, i + size)));
  rows.push(...p.end());
  return rows;
}

describe('CsvStreamParser', () => {
  const text =
    '﻿a,b,c\r\n1,"two, ""quoted""",3\r\n"multi\nline",,x\n\nlast,row,"end"';
  const expected = [
    ['a', 'b', 'c'],
    ['1', 'two, "quoted"', '3'],
    ['multi\nline', '', 'x'],
    ['last', 'row', 'end'],
  ];

  it('parses quotes, embedded commas, newlines and CRLF; skips blank lines and the BOM', () => {
    expect(parseInChunks(text, text.length)).toEqual(expected);
  });

  it('gives the same rows whatever the chunk size (split quotes, split CRLF)', () => {
    for (const size of [1, 2, 3, 5, 7, 13]) {
      expect(parseInChunks(text, size)).toEqual(expected);
    }
  });
});
