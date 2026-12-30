import assert from 'node:assert/strict';
import test from 'node:test';
import { addMissing, buyerText, cleanSku, isTwinNumber, numbersFromCodes, photoBatches, photoSeries, planPause, planUse, readClaudeOutput, skusFromCodes, tidyItems, tidyVehicles } from './lib.mjs';

const photos = [
  { id: 'a', codes: ['BU1-18514', '1160290301'] },
  { id: 'b', codes: ['7058117', 'https://example.com', 'BU1-18534'] },
];

test('tells our SKUs from other codes', () => {
  assert.deepEqual(skusFromCodes(photos), ['BU1-18514', 'BU1-18534']);
  assert.deepEqual(numbersFromCodes(photos), ['1160290301', '7058117']);
  assert.equal(cleanSku(' bu1- 14062'), 'BU1-14062');
  assert.equal(cleanSku('89245-0D080'), null);
  assert.equal(cleanSku('BU1-1?062'), null);
});

test('keeps units photographed at different times apart', () => {
  const at = (id, addedAt) => ({ id, addedAt });
  const batches = photoBatches([
    at('new1', '2026-12-29T15:40:42Z'), at('old2', '2026-10-08T14:50:00Z'),
    at('old1', '2026-10-08T14:44:41Z'), at('new2', '2026-12-29T18:00:00Z'),
  ]);
  assert.deepEqual(batches.map((b) => b.map((p) => p.id)), [['old1', 'old2'], ['new1', 'new2']]);
  assert.deepEqual(photoBatches([]), []);
});

const item = (extra) => ({
  sku: 'BU1-18514', skuSource: 'code', partNumber: 'GX7353508AC', otherPartNumbers: [], brand: 'Jaguar',
  partName: 'Sunroof Motor', position: null, vehicles: [], condition: 'used', description: 'A motor.', color: null,
  material: null, countryOfOrigin: null, features: [], packedWeightKg: 1, categoryId: null, comparableIds: [],
  photoIds: ['a'], confidence: 'high', problems: [], ...extra,
});

test('drops photos, listings and vehicles that cannot be true', () => {
  const [tidy] = tidyItems(
    { items: [item({ photoIds: ['a', 'zz', 'a'], comparableIds: ['1', '9'], vehicles: [
      { make: 'Jaguar', model: 'XF', yearFrom: 2016, yearTo: 2019 },
      { make: 'Jaguar', model: 'XE', yearFrom: 2019, yearTo: 2016 },
      { make: 'Jaguar', model: 'XJ', yearFrom: 1970, yearTo: 2024 },
    ] })] },
    { photos: [photos[0]], market: [{ id: '1' }] },
  );
  assert.deepEqual(tidy.photoIds, ['a']);
  assert.deepEqual(tidy.comparableIds, ['1']);
  assert.deepEqual(tidy.vehicles.map((v) => v.model), ['XF']);
});

test('a decoded SKU beats a misread one and says so', () => {
  const [tidy] = tidyItems({ items: [item({ sku: 'BU1-18574' })] }, { photos: [photos[0]], market: [] });
  assert.equal(tidy.sku, 'BU1-18514');
  assert.equal(tidy.problems.length, 1);
});

test('only claims a code for a SKU the decoder gave', () => {
  const [tidy] = tidyItems({ items: [item({ sku: 'BU1-15209' })] }, { photos: [{ id: 'a', codes: [] }], market: [] });
  assert.equal(tidy.skuSource, 'sticker');
});

test('keeps our own notes out of the buyer text', () => {
  assert.equal(
    buyerText('Sunroof motor, 12 V. Matching market listings place it on the XF. Light wear. Included: one unit with the white SKU sticker.'),
    'Sunroof motor, 12 V. Light wear.',
  );
  assert.equal(buyerText('See www.shop.com'), null);
});

test('understands how Claude ends', () => {
  const line = (r) => JSON.stringify(r);
  assert.deepEqual(readClaudeOutput(line({ is_error: false, structured_output: { items: [] }, result: '' })), { answer: { items: [] } });
  assert.deepEqual(readClaudeOutput(line({ is_error: false, result: 'Here:\n{"items":[]}' })), { answer: { items: [] } });
  assert.equal(readClaudeOutput(line({ is_error: true, result: 'Failed to authenticate: OAuth session expired' })).kind, 'signed_out');
  assert.equal(readClaudeOutput(line({ is_error: true, result: "You've hit your limit" })).kind, 'limit');
  assert.equal(readClaudeOutput('garbage').kind, 'answer');
});

test('leaves out the number of the part for the other side', () => {
  assert.ok(isTwinNumber('8R0827279', '8R0827280'));
  assert.ok(isTwinNumber('8K0 867 239 C', '8K0867240C'));
  assert.ok(isTwinNumber('A2047600834', 'A2047600934') === false);
  assert.ok(!isTwinNumber('31357757AA', '31344900AA'));
  const [tidy] = tidyItems(
    { items: [item({ partNumber: '8R0827279', otherPartNumbers: ['8R0827280', '8R0 827 279', '10027987E'] })] },
    { photos: [photos[0]], market: [] },
  );
  assert.deepEqual(tidy.otherPartNumbers, ['10027987E']);
});

test('counts how often the part was photographed', () => {
  assert.equal(photoSeries(['X_01.jpg', 'X_02.jpg']), 1);
  assert.equal(photoSeries(['X_01.jpg', 'X_01-1a2b3c4d.jpg', 'X_01-_b-3c4dZ.jpg', 'X_02.jpg']), 3);
  // A dash in the part number is not a copy.
  assert.equal(photoSeries(['1J1-723-143-K_01.jpg', '1J1-723-143-K_02.jpg']), 1);
});

test('two items in a folder: a second SKU is not a misread code', () => {
  const job = { photos: [photos[0]], market: [], skus: ['BU1-18514', 'BU1-19420'] };
  const [tidy] = tidyItems({ items: [item({ sku: 'BU1-19420' })] }, job);
  assert.equal(tidy.sku, 'BU1-19420');
  assert.deepEqual(tidy.problems, []);
});

test('an item Claude left out goes to a person, a listed one does not', () => {
  const all = addMissing([{ sku: 'BU1-1' }], ['BU1-1', 'BU1-2', 'BU1-3'], ['BU1-3'], 'X1');
  assert.deepEqual(all.map((i) => i.sku), ['BU1-1', 'BU1-2']);
  assert.equal(all[1].confidence, 'low');
});

test('pauses before the Claude plan is full, and until the right reset', () => {
  const now = Date.parse('2026-12-21T09:00:00Z');
  const seconds = (iso) => Date.parse(iso) / 1000;
  const event = (fiveHour, week, status = 'allowed') =>
    `${JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status,
        resetsAt: seconds('2026-12-21T11:00:00Z'),
        unifiedWindows: {
          five_hour: { utilization: fiveHour, resetsAt: seconds('2026-12-21T11:00:00Z') },
          seven_day: { utilization: week, resetsAt: seconds('2026-12-25T03:00:00Z') },
        },
      },
    })}\n${JSON.stringify({ type: 'result', is_error: false, structured_output: { items: [] } })}\n`;
  const limits = { fiveHour: 0.85, week: 0.9 };
  const until = (...args) => {
    const paused = planPause(planUse(event(...args)), limits, now);
    return paused && new Date(paused.until).toISOString();
  };
  assert.equal(until(0.4, 0.6), null);
  assert.equal(until(0.85, 0.6), '2026-12-21T11:00:00.000Z');
  assert.equal(until(0.9, 0.95), '2026-12-25T03:00:00.000Z');
  assert.equal(until(0.4, 0.6, 'rejected'), '2026-12-21T11:00:00.000Z');
  assert.match(planPause(planUse(event(0.9, 0.1)), limits, now).reason, /21 Dec 2026 11:00 UTC/);
  // The answer is still read from the same output, and no report means no pause.
  assert.deepEqual(readClaudeOutput(event(0.9, 0.1)), { answer: { items: [] } });
  assert.equal(planPause(planUse('{"type":"result","is_error":false}'), limits, now), null);
});

test('takes only vehicles that were offered, under their own name', () => {
  const models = { Audi: { Q7: '2007-2027' }, BMW: { '528i': '1996-2016' } };
  const v = (make, model, yearFrom, yearTo) => ({ make, model, yearFrom, yearTo, evidence: 'page', source: 'x' });
  const tidy = tidyVehicles(
    { vehicles: [v('audi', 'Q7 2007-2027', 2007, 2015), v('BMW', '5 Series', 2010, 2016), v('BMW', '528i', 2016, 2010)], sure: true, reason: 'r' },
    models,
  );
  assert.deepEqual(tidy, {
    vehicles: [{ make: 'Audi', model: 'Q7', yearFrom: 2007, yearTo: 2015, evidence: 'page' }],
    sure: true,
    reason: 'r',
  });
  assert.deepEqual(tidyVehicles({}, models), { vehicles: [], sure: false, reason: '' });
});
