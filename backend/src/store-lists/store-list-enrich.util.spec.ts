import {
  ENRICH_FIELDS,
  fieldHash,
  formatSpecifics,
  groupVehicles,
  isTagOf,
  mergeSpecifics,
  readDescription,
  readPrice,
  readSpecifics,
  readTitle,
  readVersion,
  readYears,
  unknownPartNumbers,
  versionCode,
  type EnrichValues,
} from './store-list-enrich.util.js';

const values: EnrichValues = {
  title: 'Audi A6 Bumper',
  description: 'Used bumper',
  specifics: { Brand: ['Audi'], Type: ['Bumper'] },
  category: '33640',
  conditionNote: 'Used',
  price: 100,
  vehicles: [{ year: '2006', make: 'Audi', model: 'A6' }],
};
const product = 'a1b2c3d4-0000-4000-8000-000000000001';
const store = 'e5f6a7b8-0000-4000-8000-000000000002';

describe('store list enrichment file', () => {
  it('tells which fields changed since the export from the version code', () => {
    const version = readVersion(versionCode(product, store, values))!;
    expect(isTagOf(version.product, product)).toBe(true);
    expect(isTagOf(version.store, product)).toBe(false);
    const now = { ...values, title: 'Audi A6 C6 Bumper', price: 120 };
    expect(
      ENRICH_FIELDS.filter((f) => version.hash(f) !== fieldHash(f, now)),
    ).toEqual(['title', 'price']);
    expect(readVersion('a1b2c3d4.e5f6a7b8')).toBeNull();
  });

  it('ignores the order of specifics and vehicles in the version code', () => {
    const vehicles = [
      { year: '2006', make: 'Audi', model: 'A6' },
      { year: '2007', make: 'Audi', model: 'A6' },
    ];
    const one = { ...values, vehicles };
    const two = {
      ...values,
      vehicles: [...vehicles].reverse(),
      specifics: { Type: ['Bumper'], Brand: ['Audi'] },
    };
    expect(versionCode(product, store, one)).toBe(
      versionCode(product, store, two),
    );
  });

  it('refuses titles over 80 characters and HTML', () => {
    expect(readTitle('  Audi   A6 ')).toEqual({ value: 'Audi A6' });
    expect(readTitle('x'.repeat(81))).toEqual({
      error: expect.stringContaining('81 characters') as string,
    });
    expect(readTitle('<b>Audi</b>')).toHaveProperty('error');
  });

  it('allows simple HTML in descriptions but no active content', () => {
    expect(readDescription('<p>Good <b>bumper</b></p>', 4000)).toHaveProperty(
      'value',
    );
    for (const bad of [
      '<script>x</script>',
      '<style>p{}</style>',
      '<a onclick="x()">a</a>',
      '<a href="javascript:x">a</a>',
      '<iframe src="x">',
    ])
      expect(readDescription(bad, 4000)).toHaveProperty('error');
    expect(readDescription('x'.repeat(4001), 4000)).toHaveProperty('error');
  });

  it.each([
    ['149.99', 149.99],
    ['$1,249.50', 1249.5],
    ['AUD 80', 80],
    ['A$80.5', 80.5],
    ['93.9900', 93.99],
  ])('reads the price %s', (text, value) => {
    expect(readPrice(text)).toEqual({ value });
  });

  it.each(['1.249,50', '12,5', 'free', '0', '-5', '149.999'])(
    'refuses the price %s',
    (text) => {
      expect(readPrice(text)).toHaveProperty('error');
    },
  );

  it('reads specifics by line, with several values for one name', () => {
    expect(
      readSpecifics('Placement on Vehicle: Front\nplacement on vehicle: Left'),
    ).toEqual({ value: { 'Placement on Vehicle': ['Front', 'Left'] } });
    expect(readSpecifics('Colour: Black | Material: Steel')).toEqual({
      value: { Colour: ['Black'], Material: ['Steel'] },
    });
    expect(readSpecifics('Black')).toHaveProperty('error');
    expect(readSpecifics(`Type: ${'x'.repeat(66)}`)).toHaveProperty('error');
  });

  it('keeps brand and part number with the PIM, but accepts them unchanged', () => {
    expect(readSpecifics('Brand: BMW', values.specifics)).toEqual({
      error: expect.stringContaining('PIM') as string,
    });
    expect(
      readSpecifics('Brand: Audi\nColour: Black', values.specifics),
    ).toEqual({ value: { Colour: ['Black'] } });
  });

  it('merges specifics by name whatever the case', () => {
    expect(
      mergeSpecifics(values.specifics, { type: ['Grille'], Colour: ['Black'] }),
    ).toEqual({ Brand: ['Audi'], Type: ['Grille'], Colour: ['Black'] });
    expect(formatSpecifics({ A: ['1', '2'] })).toBe('A: 1\nA: 2');
  });

  it('reads years and year ranges', () => {
    const now = new Date('2026-12-21');
    expect(readYears('2010', now)).toEqual(['2010']);
    expect(readYears('2010-2012, 2015', now)).toEqual([
      '2010',
      '2011',
      '2012',
      '2015',
    ]);
    for (const bad of ['', '10-12', '2015-2010', '2040', 'all'])
      expect(readYears(bad, now)).toBeNull();
  });

  it('groups vehicles into year ranges', () => {
    const audi = { make: 'Audi', model: 'A6' };
    expect(
      groupVehicles([
        { ...audi, year: '2008' },
        { ...audi, year: '2006' },
        { ...audi, year: '2007' },
        { ...audi, year: '2011' },
        { ...audi, year: '2011', trim: 'Base' },
      ]).map((v) => [v.year, v.trim]),
    ).toEqual([
      ['2006-2008, 2011', undefined],
      ['2011', 'Base'],
    ]);
  });

  it('points at part numbers that are on nothing we know', () => {
    const known = ['8K0 807 105', 'Audi bumper'];
    expect(
      unknownPartNumbers(
        'Bumper 8K0807105 replaces 8K0-807-999, fits 2010-2015, 1200x300mm',
        known,
      ),
    ).toEqual(['8K0-807-999']);
  });
});
