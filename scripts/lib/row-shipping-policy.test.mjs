// node --test scripts/lib/row-shipping-policy.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWeightKg, rowShippingPolicy, weightColumn } from './row-shipping-policy.mjs';

const byKg = Array.from({ length: 200 }, (_, i) => `P${i + 1}`);
const pick = (weight) => rowShippingPolicy(weight, byKg, 'upload');

test('rounds up to a whole kg', () => {
  assert.equal(pick('3'), 'P3');
  assert.equal(pick('3.0000000000000004'), 'P3');
  assert.equal(pick('5.7'), 'P6');
  assert.equal(pick('16.850000000000001'), 'P17');
  assert.equal(pick('0.4'), 'P1');
  assert.equal(pick('5,7 kg'), 'P6');
  assert.equal(pick('3500'), 'P200');
});

test('keeps the upload policy without a usable weight or without weight policies', () => {
  for (const weight of ['', null, '0', 'n/a', '3-4']) assert.equal(pick(weight), 'upload');
  assert.equal(rowShippingPolicy('5', [], 'upload'), 'upload');
  assert.equal(parseWeightKg('12 lbs'), 0);
});

test('finds the weight column by its heading only', () => {
  assert.equal(weightColumn(['SKU', 'Weight Major', 'Weight Minor']), 1);
  assert.equal(weightColumn(['SKU', 'Weight (kg)']), 1);
  assert.equal(weightColumn(['SKU', 'Weight Minor', 'Package Length']), -1);
});
