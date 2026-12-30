import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { amount, readUploadWorkbook } from './read-upload.mjs';

test('prices in the ways people type them', () => {
  const cases = [
    ['93.99', 93.99], [93.99, 93.99], ['$95', 95], ['$1,250.00', 1250], ['1,250', 1250],
    ['1.250,00', 1250], ['95,50 USD', 95.5], ['US $ 12.5', 12.5], ['', 0], ['ask', 0], [undefined, 0],
  ];
  for (const [typed, expected] of cases) assert.equal(amount(typed), expected, String(typed));
});

test('a CSV goes to the reader as text, in UTF-8 and in the Windows code page', () => {
  const seen = [];
  const XLSX = { read: (data, options) => seen.push([data, options]) };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upload-')), 'a.csv');
  for (const encoding of ['utf8', 'latin1']) {
    fs.writeFileSync(file, Buffer.from('SKU\n0014,Röchling', encoding));
    readUploadWorkbook(XLSX, file);
  }
  for (const [data, options] of seen) {
    assert.equal(data, 'SKU\n0014,Röchling');
    assert.deepEqual(options, { type: 'string', raw: true });
  }
});
