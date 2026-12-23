// Run: node --test scripts/lib/row-vehicle.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalMake, rowMake, rowModels, rowYears, stripVehicleText } from './row-vehicle.mjs';

const ROVER = ['Range Rover', 'Range Rover Sport', 'Discovery', 'Land Rover'];

test('a row names its own vehicle', () => {
  const desc = '05-11 Range Rover Sport Bose Radio Amplifier ah3219c164ab';
  const make = rowMake('RANGE ROVER', desc);
  assert.equal(make, 'Land Rover');
  assert.deepEqual(rowModels(desc, make, ROVER), ['Range Rover Sport']);
  assert.deepEqual(rowYears(desc), { from: 2005, to: 2011 });
  assert.equal(
    stripVehicleText(desc, make, ['Range Rover Sport'], 'AH3219C164AB'),
    'Bose Radio Amplifier',
  );
});

test('a row that names no model or year gets none', () => {
  assert.deepEqual(rowModels('Bracket', 'Bentley', ['Flying Spur', 'Bentayga']), []);
  assert.equal(rowYears('Bracket 36A821228'), null);
});

test('part numbers and open-ended years are not read as years', () => {
  assert.equal(rowYears('Audi Air Vent 8K0-819-503 45287-33360'), null);
  assert.equal(rowYears('BMW -13 328i Convertible Lock Plate'), null);
  assert.deepEqual(rowYears('Bentayga Trim 2016 2017 2018'), { from: 2016, to: 2018 });
  assert.deepEqual(rowYears('2016-20 Bentayga Bracket'), { from: 2016, to: 2020 });
});

test('the column make stands unless the description names only another', () => {
  assert.equal(rowMake('AUDI', 'Front Console Bezel 4G1919610A'), 'Audi');
  assert.equal(rowMake('Bentley', '2006 Bentley Flying Spur Motor'), 'Bentley');
  assert.equal(rowMake('Audi', '2012 Jaguar Washer Pump'), 'Jaguar');
  assert.equal(rowMake('Audi', 'Fuse Box Mini Ram Air Duct'), 'Audi');
  assert.equal(rowMake('Audi', '07-13 Mini Cooper Hinge'), 'Mini');
  assert.equal(canonicalMake('VW'), 'Volkswagen');
});

test('a number is a model only right behind its make', () => {
  assert.deepEqual(rowModels('Fuse 500 amp', 'Fiat', ['500']), []);
  assert.deepEqual(rowModels('Fiat 500 Sun Visor', 'Fiat', ['500']), ['500']);
});
