// Run: node --test src/lib/warehouseSheet.test.mjs   (Node 22.18 or later reads the .ts file itself)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTab, suggestedTabs } from './warehouseSheet.ts';

test('list: the heading row can be the last one, and column A is not the box', () => {
  const t = readTab('4840 stock ', [['1', 'AVP-WSC-3035-M', '19'], ['1', 'FA4-287-SU', '0'], ['', 'SKU', 'Box Number'], ['', '', '']]);
  assert.equal(t.kind, 'list');
  assert.deepEqual(t.rows, [{ sku: 'AVP-WSC-3035-M', box: '19', quantity: null }, { sku: 'FA4-287-SU', box: '0', quantity: null }]);
});

test('list: a quantity column is read, other text is not', () => {
  const t = readTab('Stock', [['Custom label (SKU)', 'Title', 'Qty'], ['AV1-018', 'Zara coat', '3'], ['total', '', '3']]);
  assert.deepEqual(t.rows, [{ sku: 'AV1-018', box: null, quantity: 3 }]);
});

test('boxes: one column per box, in every spelling in use', () => {
  const t = readTab('Sheet1', [['BOX 1', 'Box# 29', '', 'BOX2 ', 'B0X 23', 'Box # K', 'Boxers'], ['AV1-1', 'AV1-2', 'AV1-3', 'AV1-4', 'AV1-5', 'AV1-6', 'AV1-7'], ['', 'AV10--1424']]);
  assert.equal(t.kind, 'boxes');
  assert.deepEqual(t.rows.map((r) => `${r.box}:${r.sku}`), ['1:AV1-1', '29:AV1-2', '29:AV10--1424', '2:AV1-4', '23:AV1-5', 'K:AV1-6']);
  assert.equal(t.boxes, 5);
});

test('orders and returns are never read, by name or by heading', () => {
  const rows = [['Order Number', 'Customer Name', 'SKU', 'Box'], ['11-11111-11111', 'A Buyer', 'AV1-1', '4']];
  for (const [name, table] of [['Order Information', rows], ['Returns Sheet', [['SKU'], ['AV1-1']]], ['Sheet7', rows], ['Sheet8', [['SKU', 'Shipping Address'], ['AV1-1', '1 Road']]]]) {
    const t = readTab(name, table);
    assert.equal(t.kind, 'orders', name);
    assert.deepEqual(t.rows, []);
  }
  // The heading row may sit at the bottom, below the buyers.
  assert.deepEqual(readTab('Sheet9', [...Array(9).fill(['AV1-1', 'A Buyer']), ['SKU', 'Buyer name']]).rows, []);
});

test('of two tabs with mostly the same items, the later one is suggested', () => {
  const list = (name, skus) => readTab(name, [['SKU'], ...skus.map((s) => [s])]);
  assert.deepEqual(suggestedTabs([list('Craig | UK Stock', ['A-1', 'A-2', 'A-3']), list('Updated | UK Stock', ['A--1 ', 'A-2'])]), ['Updated | UK Stock']);
  assert.deepEqual(suggestedTabs([list('4840 stock', ['A-1', 'A-2']), list('Sheet1', ['B-1']), readTab('Notes', [['hello']])]), ['4840 stock', 'Sheet1']);
});
