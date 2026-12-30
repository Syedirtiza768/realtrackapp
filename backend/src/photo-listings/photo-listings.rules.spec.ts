import {
  blockingReasons,
  buildDescriptionHtml,
  choosePrice,
  cleanSku,
  composeTitle,
  fitmentRows,
  HOUSE_PRICE,
  listedModels,
  marketCategory,
  plainModel,
  readinessGaps,
  samePart,
  shippingProfileFor,
  NO_LISTED_VEHICLE,
  carCodeVehicles,
  listedSpelling,
  sisterMakes,
  titleNames,
  withoutVehicleGaps,
  titleYears,
  vehiclesFromTitles,
  votedCategory,
  type MarketListing,
  type PhotoItem,
} from './photo-listings.rules.js';

const item = (extra: Partial<PhotoItem> = {}): PhotoItem => ({
  sku: 'BU1-18514',
  skuSource: 'code',
  partNumber: 'GX7353508AC',
  otherPartNumbers: [],
  brand: 'Jaguar',
  partName: 'Sunroof Motor',
  position: null,
  vehicles: [{ make: 'Jaguar', model: 'XF', yearFrom: 2016, yearTo: 2019 }],
  condition: 'used',
  description: 'Sunroof motor with gearbox and connector.',
  color: 'Black',
  material: null,
  countryOfOrigin: null,
  features: [],
  packedWeightKg: 1.2,
  categoryId: null,
  comparableIds: [],
  photoIds: ['a', 'b'],
  confidence: 'high',
  problems: [],
  ...extra,
});
const offer = (
  id: string,
  price: number,
  extra: Partial<MarketListing> = {},
) => ({
  id,
  title: 't',
  price,
  condition: 'Used',
  seller: `s${id}`,
  categoryId: '262172',
  categoryName: 'Sunroofs & Parts',
  ...extra,
});

describe('samePart', () => {
  it.each([
    ['4FO857511AA', '4F0857511AA'],
    ['89245-0D080', '892450D080'],
    ['31357757', '31357757AA'],
    ['GM22786827', '22786827'],
  ])('%s is %s', (a, b) => expect(samePart(a, b)).toBe(true));

  it.each([
    ['34147423', '31357757AA'],
    ['224257', '285820'],
    ['8K0864376', '8K0864377'],
    ['', '8K0864376'],
    ['1234', '12345'],
  ])('%s is not %s', (a, b) => expect(samePart(a, b)).toBe(false));
});

describe('titleNames', () => {
  const title =
    'BMW Rear Left Push Rod Axle Suspension 33326766053 E88 OEM Used';
  it('finds a number the title kept', () => {
    expect(titleNames(title, [null, '33 32 6 766 053'])).toBe(true);
    expect(titleNames(title, ['33326766054', 'E88', ''])).toBe(false);
    expect(titleNames(null, ['33326766053'])).toBe(false);
  });
});

describe('vehiclesFromTitles', () => {
  const models = new Map([
    ['Audi', ['A4', 'A4 Quattro', 'A6', 'A8', 'S8', 'Quattro']],
    ['Fiat', ['500']],
    ['Ford', ['Focus', 'GT']],
    ['Land Rover', ['LR3', 'Range Rover', 'Range Rover Sport']],
  ]);
  const of = (number: string, ...titles: string[]) =>
    vehiclesFromTitles(
      titles.map((title, i) => ({ title, seller: `s${i}` })),
      [number],
      models,
    ).map((v) => `${v.make} ${v.model} ${v.yearFrom}-${v.yearTo}`);

  it('takes models two sellers name, with the years they share', () => {
    expect(
      of(
        '4H0012635',
        '2011-2017 Audi A8 Rear Trunk Emergency Jack Lift Tool Kit 4H0012635 OEM',
        'Jack Mount Bracket Audi A8 S8 D4 2011-2018 OEM 4H0012635',
        '11-18 Audi A8 A8L S8 D4 Emergency Tire Jack OEM 4H0012635',
        'Audi A6 Jack 2012-2018 4H0012635',
      ),
    ).toEqual(['Audi A8 2011-2018', 'Audi S8 2011-2018']);
  });

  it('counts copied titles once and ignores listings without the number', () => {
    const copied =
      '2010-2013 Land Rover Range Rover LR3 Air Duct JKB500102 OEM';
    expect(of('JKB500102', copied, copied, copied)).toEqual([]);
    expect(
      of(
        'JKB500102',
        copied,
        '2010-2012 Range Rover Sport Vent JKB500102',
        '2010-2012 Range Rover Vent JKB500102 L320',
        '2006 Land Rover LR3 other part',
      ),
    ).toEqual(['Land Rover Range Rover 2010-2012']);
  });

  it('is not misled by words, numbers and catch-all years', () => {
    expect(
      of(
        'BM51F312A14A',
        '12-14 Ford Focus GT line cover BM51F312A14A 500',
        '2012-2014 FORD FOCUS GT cover BM51F312A14A03 Fiat x 500',
      ),
    ).toEqual(['Ford Focus 2012-2014']);
    expect(
      of(
        '1K0864203',
        '2004-2024 Audi A4 hook 1K0864203',
        'Audi A4 hook 1K0864203',
      ),
    ).toEqual([]);
    expect(titleYears('Trim 09/30/18 Mercedes 2003 2006 W211')).toEqual({
      from: 2003,
      to: 2006,
    });
  });
});

describe('carCodeVehicles', () => {
  const cars = (number: string | null) =>
    carCodeVehicles(number).vehicles.map(
      (v) => `${v.model} ${v.yearFrom}-${v.yearTo}`,
    );

  it('reads the car from numbers that name one', () => {
    expect(cars('4L0820681')).toEqual(['Q7 2007-2015']);
    expect(cars('4L0 864 375 6PS')).toEqual(['Q7 2007-2015']);
    expect(cars('4LO867294')).toEqual(['Q7 2007-2015']);
    expect(cars('4G0819724A')).toEqual(['A6 2012-2018', 'A7 2012-2018']);
    expect(cars('C1BB-A240A40-A')).toEqual(['Fiesta 2011-2019']);
    expect(cars('GX63-519A96-BJ')).toEqual(['XF 2016-2024']);
  });

  it('says nothing for shared codes, other makers and short numbers', () => {
    for (const number of ['1K0909606C', '8P0820951', '06E121044AB']) {
      expect(cars(number)).toEqual([]);
    }
    expect(cars('86160-06400')).toEqual([]);
    expect(cars('4L0')).toEqual([]);
    expect(cars(null)).toEqual([]);
  });

  it('tells body parts from parts that cars share', () => {
    expect(carCodeVehicles('4L0820681').body).toBe(true);
    expect(carCodeVehicles('4H0907064GF').body).toBe(false);
    expect(carCodeVehicles('C1BB-A240A40-A').body).toBe(false);
  });
});

it('spells a model like eBay’s vehicle list, and leaves others alone', () => {
  const models = new Map([
    ['GMC', ['Sierra 2500', 'Sierra 2500 HD']],
    ['Lexus', ['IS250']],
  ]);
  const spelled = (make: string, model: string) =>
    listedSpelling({ make, model }, models);
  expect(spelled('GMC', 'Sierra 2500HD')).toBe('Sierra 2500 HD');
  expect(spelled('lexus', 'IS 250')).toBe('IS250');
  expect(spelled('Lexus', 'IS')).toBe('IS');
  expect(spelled('Fiat', 'Panda')).toBe('Panda');
});

it('reads a trim word behind a model as the model the list has', () => {
  const models = new Map([
    ['Bentley', ['Continental', 'Continental Flying Spur', 'Bentayga']],
    ['Ford', ['Mustang', 'Mustang GT']],
    ['Toyota', ['Supra']],
  ]);
  const spelled = (make: string, model: string) =>
    listedSpelling({ make, model }, models);
  expect(spelled('Bentley', 'Continental GT')).toBe('Continental');
  expect(spelled('Bentley', 'Continental GT Speed')).toBe('Continental');
  expect(spelled('Bentley', 'continental gt')).toBe('Continental');
  // A model the list has is never cut, and the longer one wins.
  expect(spelled('Ford', 'Mustang GT')).toBe('Mustang GT');
  expect(spelled('Bentley', 'Continental Flying Spur')).toBe(
    'Continental Flying Spur',
  );
  // Only trim words go, and only when what is left is listed.
  expect(spelled('Bentley', 'Mulsanne GT')).toBe('Mulsanne GT');
  expect(spelled('Bentley', 'Continental Turbo')).toBe('Continental Turbo');
  expect(spelled('Toyota', 'GT')).toBe('GT');
});

it('offers sister makes for the vehicle research', () => {
  expect(sisterMakes('lexus')).toContain('Toyota');
  expect(sisterMakes('General Motors')).toContain('GMC');
  expect(sisterMakes('Cadillac Cts')).toContain('Cadillac');
  expect(sisterMakes('Volvo')).toEqual(['Volvo']);
  expect(sisterMakes(null)).toEqual([]);
});

it('drops notes about vehicles once they are settled, and no others', () => {
  expect(withoutVehicleGaps([NO_LISTED_VEHICLE, 'Only one photo'])).toEqual([
    'Only one photo',
  ]);
});

it('does not take the word Chevy for a model', () => {
  const models = new Map([['Chevrolet', ['Chevy', 'Traverse']]]);
  const listings = ['a', 'b'].map((seller) => ({
    seller,
    title: `${seller} 2009-2012 Chevy Chevrolet Traverse Yaw Sensor 0265005764`,
  }));
  expect(
    vehiclesFromTitles(listings, ['0265005764'], models).map((v) => v.model),
  ).toEqual(['Traverse']);
});

describe('photo listing rules', () => {
  it('accepts our SKUs only', () => {
    expect(cleanSku('bu1- 14062')).toBe('BU1-14062');
    expect(cleanSku('BLA-06947')).toBe('BLA-06947');
    expect(cleanSku('GX7353508AC')).toBeNull();
  });

  it('never goes below the house price, and needs three sellers to go above', () => {
    const cheap = [offer('1', 36), offer('2', 55), offer('3', 47)];
    expect(choosePrice(cheap, ['1', '2', '3']).price).toBe(HOUSE_PRICE);
    const dear = [offer('1', 331.83), offer('2', 456.26), offer('3', 288.69)];
    expect(choosePrice(dear, ['1', '2', '3']).price).toBe(331.99);
    // One or two sellers: the lower price, still not the house price.
    expect(choosePrice(dear, ['1', '2']).price).toBe(331.99);
    expect(choosePrice(cheap, ['1']).price).toBe(HOUSE_PRICE);
    const oneSeller = dear.map((o) => ({ ...o, seller: 'same' }));
    expect(choosePrice(oneSeller, ['1', '2', '3']).price).toBe(288.99);
    // Others that show the number count when Claude picked too few.
    const named = dear.map((o, i) => ({
      ...o,
      title: [
        'Audi amplifier 4N1035223B',
        'Amp 4N1035223',
        'Set of 2 4N1035223',
      ][i],
    }));
    expect(choosePrice(named, ['1'], '4N1035223').price).toBe(331.99);
    expect(choosePrice(named, [], '4N1035223').basis).toMatch(/lowest of 2/);
    expect(choosePrice(named, [], '4F0035223N').price).toBe(HOUSE_PRICE);
    const brandNew = dear.map((o) => ({ ...o, condition: 'New' }));
    expect(choosePrice(brandNew, ['1', '2', '3']).price).toBe(HOUSE_PRICE);
  });

  it('takes the category other sellers use, not the generic one', () => {
    const market = [
      offer('1', 1, { categoryId: '9886', categoryName: 'Other' }),
      offer('2', 1, {
        categoryId: '33543',
        categoryName: 'Starter Motor Parts',
      }),
      offer('3', 1),
      offer('4', 1),
    ];
    expect(
      marketCategory(item({ comparableIds: ['1', '2', '3', '4'] }), market),
    ).toEqual({ categoryId: '262172', categoryName: 'Sunroofs & Parts' });
    expect(marketCategory(item({ comparableIds: ['1'] }), market)).toBeNull();
    expect(marketCategory(item({ categoryId: '77' }), market)).toBeNull();
  });

  it('follows the category most sellers use for the part name, or none', () => {
    const of = (id: string, name: string, n: number) =>
      Array.from({ length: n }, () => ({ categoryId: id, categoryName: name }));
    expect(
      votedCategory([
        ...of('177711', 'Airbag Parts', 18),
        ...of('50459', 'Switches & Controls', 4),
        ...of('9886', 'Other Car & Truck Parts & Accessories', 3),
      ]),
    ).toEqual({ categoryId: '177711', categoryName: 'Airbag Parts' });
    expect(
      votedCategory([
        ...of('107062', 'Other', 7),
        ...of('262221', 'Fuses & Fuse Boxes', 6),
        ...of('33578', 'Wiring', 12).map((x, i) => ({
          ...x,
          categoryId: `${i}`,
        })),
      ]),
    ).toBeNull();
    expect(votedCategory(of('1', 'Airbag Parts', 3))).toBeNull();
  });

  it('writes the title in the app’s structure, within 80 characters', () => {
    expect(composeTitle(item())).toBe(
      '2016-2019 Jaguar XF Sunroof Motor GX7353508AC OEM Used',
    );
    expect(composeTitle(item({ vehicles: [] }))).toBe(
      'Jaguar Sunroof Motor GX7353508AC OEM Used',
    );
    expect(
      composeTitle(item({ partName: 'Very '.repeat(20) + 'Long Name' })).length,
    ).toBeLessThanOrEqual(80);
  });

  it('puts one fitment row per year', () => {
    expect(fitmentRows(item().vehicles).map((r) => r.Year)).toEqual([
      '2016',
      '2017',
      '2018',
      '2019',
    ]);
  });

  it.each([
    ['New Beetle', 'Beetle'],
    ['A4 B8 Avant', 'A4'],
    ['XF (X250)', 'XF'],
    ['Golf Mk6', 'Golf'],
    ['X5 E70', 'X5'],
    ['Range Rover Sport', null],
    ['Q50', null],
    ['C300', null],
  ])('eBay’s plain name for %s is %s', (model, plain) =>
    expect(plainModel(model)).toBe(plain),
  );

  it('also tries Audi’s Quattro models', () => {
    expect(listedModels({ make: 'Audi', model: 'A8 D4' })).toEqual([
      ['A8 D4', 'A8 D4 Quattro'],
      ['A8', 'A8 Quattro'],
    ]);
    expect(listedModels({ make: 'Jaguar', model: 'XF' })).toEqual([['XF']]);
  });

  it('escapes what came from photos and notes', () => {
    const html = buildDescriptionHtml(
      item({ description: '<script>x</script>', color: '"red"' }),
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;red&quot;');
  });

  it('rounds the weight up to a shipping band, 3 kg at least', () => {
    expect(shippingProfileFor(1.2)).toBe('BLAP shipping policy 3 KG');
    expect(shippingProfileFor(6.1)).toBe('BLAP shipping policy 7 KG');
    expect(shippingProfileFor(null)).toBe('BLAP shipping policy 3 KG');
    expect(shippingProfileFor(2, 1)).toBe('BLAP shipping policy 2 KG');
  });

  it('says why something cannot become a listing', () => {
    expect(blockingReasons(item())).toEqual([]);
    expect(
      blockingReasons(item({ sku: null, brand: ' ', confidence: 'low' })),
    ).toHaveLength(3);
    expect(
      readinessGaps({
        title: 'Jaguar Sunroof Motor GX7353508AC OEM Used',
        photoCount: 1,
        categoryId: '1',
        descriptionText: 'x'.repeat(90),
        problems: [],
      }),
    ).toEqual(['Only one photo']);
  });
});
