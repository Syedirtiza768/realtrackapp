import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import { storedItemSpecifics } from '../channels/ebay/ebay-listing-aspects.util.js';
import { readQuotas } from '../integrations/ebay/services/ebay-quota.service.js';
import { studioDay } from './photo-drafts.service.js';
import { addFacts, parseFacts, readFacts, rowPartNumber, stickerSku, type PhotoFacts } from './photo-facts.js';
import {
  composeTitle,
  ebayPrice,
  sellerSpecifics,
  shippingCost,
  type MarketListing,
  type PhotoItem,
  type PhotoVehicle,
} from './photo-listings.rules.js';
import {
  NO_STICKER,
  draftOf,
  listingNames,
  parseVehicleText,
  vehicleText,
  withoutWholeModels,
} from './sheet-draft.js';
import { samePartCells } from './sheet.js';
import {
  checkedSpecifics,
  finishedDescription,
  missingSpecifics,
  splitVehicles,
  withoutRemoved,
} from './sheet-finish.js';

const car = (make: string, model: string, yearFrom: number, yearTo: number): PhotoVehicle => ({
  make, model, yearFrom, yearTo,
});
const listing = (id: string, price: number, more: Partial<MarketListing> = {}): MarketListing => ({
  id, title: 'Audi A6 module 4H0907064', price, condition: 'Used', seller: id,
  categoryId: null, categoryName: null, ...more,
});
const item = (more: Partial<PhotoItem> = {}) =>
  ({
    partNumber: '4H0907064', otherPartNumbers: [], brand: 'Audi', partName: 'Body Control Module',
    position: null, vehicles: [car('Audi', 'A6', 2012, 2018)], condition: 'used', comparableIds: [],
    features: [], ...more,
  }) as unknown as PhotoItem;

describe("eBay's price for a sheet", () => {
  it('is the middle price with shipping, also below the house price', () => {
    const market = [listing('a', 20, { shipping: 5 }), listing('b', 30), listing('c', 60, { shipping: 10 })];
    expect(ebayPrice(market, item())).toMatchObject({ price: 30.99 });
  });

  it('is the lowest one while fewer than three sellers have the part', () => {
    expect(ebayPrice([listing('a', 80), listing('b', 40)], item())?.price).toBe(40.99);
  });

  it('compares new with new, and is empty when eBay has nothing', () => {
    const market = [listing('a', 40), listing('b', 200, { condition: 'New' })];
    expect(ebayPrice(market, item({ condition: 'new' }))?.price).toBe(200.99);
    expect(ebayPrice([listing('a', 40, { title: 'BMW door' })], item())).toBeNull();
  });

  it('reads shipping and item specifics of a search', () => {
    expect(shippingCost([{ type: 'x', shippingCost: { value: '12.50', currency: 'USD' } }])).toBe(12.5);
    expect(shippingCost(undefined)).toBeNull();
    expect(
      sellerSpecifics({
        aspectDistributions: [
          {
            localizedAspectName: 'Material',
            aspectValueDistributions: [
              { localizedAspectValue: 'Not Specified', matchCount: 90 },
              { localizedAspectValue: 'Steel', matchCount: 2 },
              { localizedAspectValue: 'Plastic', matchCount: 7 },
            ],
          },
        ],
      }),
    ).toEqual({ Material: 'Plastic (7), Steel (2)' });
  });
});

describe('titles', () => {
  it('uses the room for more models and stays within 80 characters', () => {
    const title = composeTitle(
      item({ vehicles: ['A6', 'A7', 'S6', 'A8'].map((m) => car('Audi', m, 2012, 2018)) }),
    );
    expect(title).toBe('2012-2018 Audi A6 A7 S6 A8 Body Control Module 4H0907064 OEM Used');
    expect(title.length).toBeLessThanOrEqual(80);
  });

  it('says nothing twice and keeps the model of a Range Rover', () => {
    expect(
      composeTitle(
        item({
          position: 'Center', partName: 'Center Dash Air Vent',
          vehicles: [car('BMW', '528i', 2011, 2016), car('BMW', '528i xDrive', 2012, 2016)],
        }),
      ),
    ).toBe('2011-2016 BMW 528i Center Dash Air Vent 4H0907064 OEM Used');
    expect(
      composeTitle(
        item({
          partNumber: 'DK62-27421-A', position: 'Rear Left', partName: 'Door Trim Insert',
          vehicles: [car('Land Rover', 'Range Rover Sport', 2014, 2019)], condition: 'new',
        }),
      ),
    ).toBe('2014-2019 Range Rover Sport Rear Left Door Trim Insert DK62-27421-A OEM New');
  });
});

describe('vehicles', () => {
  it('survive the way through the sheet', () => {
    const vehicles = [car('Audi', 'A6', 2012, 2018), car('Audi', 'S6', 2013, 2013)];
    expect(parseVehicleText(vehicleText(vehicles))).toEqual(vehicles);
  });

  it('need a listing that shows the number', () => {
    const market = [
      { title: 'Audi A7 module 4H0907064', seller: 'a' },
      { title: 'Audi A4 module 8K0907064', seller: 'b' },
      { title: 'Module', description: '4H0907064 fits A8', seller: 'c' },
    ];
    const names = (model: string) => listingNames({ model }, market, ['4H0907064']);
    expect([names('A7'), names('A4'), names('A8')]).toEqual([true, false, false]);
  });

  it('do not get the years of the whole model', () => {
    const models = { Audi: { S5: '2008-2027', A5: '2008-2027' } };
    const s5 = car('Audi', 'S5', 2008, 2027);
    expect(withoutWholeModels([s5], models, [car('Audi', 'A5', 2008, 2016)]).vehicles).toEqual([
      car('Audi', 'S5', 2008, 2016),
    ]);
    expect(withoutWholeModels([s5], models, []).whole).toEqual([s5]);
  });

  it('are sure for sister models of a confirmed car, not for others', () => {
    const said = (make: string, model: string, evidence: string, sure = true) => ({
      ...car(make, model, 2000, 2006), evidence, sure,
    });
    const [sure, unsure] = splitVehicles(
      [
        said('Mercedes-Benz', 'S430', 'listing'),
        said('Mercedes-Benz', 'E320', 'listing'),
        said('Mercedes-Benz', 'CL500', 'number', false),
      ],
      [car('Mercedes-Benz', 'S600', 2000, 2006)],
      [],
      ['A2206801378'],
    );
    expect(sure.map((v) => v.model)).toEqual(['S430']);
    expect(unsure.map((v) => v.model)).toEqual(['E320', 'CL500']);
    const [byNumber] = splitVehicles(
      [said('Mercedes-Benz', 'S430', 'listing'), said('Mercedes-Benz', 'S65 AMG', 'number')],
      [], [], ['A2206932291'],
    );
    expect(byNumber.map((v) => v.model)).toEqual(['S430', 'S65 AMG']);
  });

  it('a person removed stay out', () => {
    const [a6, a7] = [car('Audi', 'A6', 2012, 2018), car('Audi', 'A7', 2012, 2018)];
    expect(withoutRemoved([a6, a7], [a6, a7], [a6])).toEqual([a6]);
  });
});

describe('item specifics', () => {
  const aspect = (name: string, values: string[] = [], closed = false, more = {}): EbayAspect =>
    ({
      localizedAspectName: name,
      aspectConstraint: { aspectMode: closed ? 'SELECTION_ONLY' : 'FREE_TEXT', itemToAspectCardinality: 'SINGLE', ...more },
      aspectValues: values.map((localizedValue) => ({ localizedValue })),
    }) as unknown as EbayAspect;
  const aspects = [
    aspect('Material', ['Plastic', 'Steel'], true),
    aspect('Interchange Part Number', [], false, { itemToAspectCardinality: 'MULTI' }),
    aspect('Type', [], false, { aspectRequired: true }),
    aspect('Voltage', [], false, { aspectRequired: true }),
  ];

  it('keeps what eBay takes and drops made-up numbers', () => {
    expect(
      checkedSpecifics(
        [
          { name: 'material', values: ['plastic'] },
          { name: 'Interchange Part Number', values: ['C2P15218', 'ZZ99999'] },
          { name: 'Not an aspect', values: ['x'] },
        ],
        aspects,
        '{"listings":["C2P 15218"]}',
      ),
    ).toEqual({ Material: ['Plastic'], 'Interchange Part Number': ['C2P15218'] });
    expect(missingSpecifics(aspects, {}, { partName: 'Module' })).toEqual(['Voltage']);
  });

  it('go to English sites until a person edits the column', () => {
    const product = {
      material: 'Plastic',
      verticalAttributes: {
        _itemSpecifics: { Material: ['Plastic'], Finish: ['Matte'] },
        _sheetFinish: { columns: { material: 'Plastic' } },
      },
    };
    expect(storedItemSpecifics(product, 'EBAY_US')).toEqual({ Material: ['Plastic'], Finish: ['Matte'] });
    expect(storedItemSpecifics({ ...product, material: 'Steel' }, 'EBAY_US')).toEqual({ Finish: ['Matte'] });
    expect(storedItemSpecifics(product, 'EBAY_DE')).toEqual({});
  });
});

it('takes the number with a zero over the folder name with an O', () => {
  expect(rowPartNumber('3WO129654G', { stickerNumber: '3W0129654G', markedNumber: null }).partNumber).toBe('3W0129654G');
  expect(rowPartNumber('4L0857818', { stickerNumber: '4L0 857 818', markedNumber: null }).partNumber).toBe('4L0857818');
  // A folder named after our sticker is not a part number.
  expect(rowPartNumber('OOBU1-18639', { stickerNumber: '609207700', markedNumber: null }).partNumber).toBe('609207700');
});

it('escapes everything in the listing page', () => {
  const html = finishedDescription({
    title: 'Audi <script>', item: item(), ownText: null, specifics: {},
    answer: { overview: '<img onerror=x>', highlights: [], conditionText: '', included: '' } as never,
  });
  expect(html).not.toMatch(/<script|<img/);
});

it('reads the daily eBay limits', () => {
  const day = (limit: number, remaining: number) => [
    { limit: 9, remaining: 9, timeWindow: 300 },
    { limit, remaining, reset: '2026-12-31T08:00:00.000Z', timeWindow: 86_400 },
  ];
  expect(
    readQuotas({
      rateLimits: [
        { apiName: 'Browse', resources: [{ name: 'buy.browse.item.bulk', rates: day(1, 1) }, { name: 'buy.browse', rates: day(5000, 4200) }] },
        { apiName: 'TradingAPI', resources: [{ name: 'AddItem', rates: day(100_000, 100_000) }] },
      ],
    }).map((q) => [q.key, q.used, q.remaining]),
  ).toEqual([['browse', 800, 4200], ['create', 0, 100_000]]);
});

describe('photos read in two goes', () => {
  const read = (sku: string | null, photoIds: string[]) =>
    ({ sku, photoIds, otherNumbers: [], features: [], problems: [] }) as unknown as PhotoFacts;
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 30, 10, minute)).toISOString();

  it('joins the half without the sticker to the item photographed just before', () => {
    expect(addFacts([read('BU1-1001', ['a'])], [read(null, ['b'])], at(0), at(5))).toMatchObject([
      { sku: 'BU1-1001', photoIds: ['a', 'b'] },
    ]);
    expect(addFacts([read(null, ['a'])], [read('BU1-1001', ['b'])], at(0), at(5))).toHaveLength(1);
  });

  it('keeps a unit that came later, or has its own sticker, apart', () => {
    const later = new Date(Date.UTC(2026, 11, 31)).toISOString();
    expect(addFacts([read('BU1-1001', ['a'])], [read(null, ['b'])], at(0), later)).toHaveLength(2);
    expect(addFacts([read('BU1-1001', ['a'])], [read('BU1-1002', ['b'])], at(0), at(5))).toHaveLength(2);
  });

  it('reuses the row on record with the photos as they are now', () => {
    const before = [{ item: { sku: null, photoIds: ['a'] }, checks: [NO_STICKER, 'x'], title: 'kept' }];
    expect(draftOf(read('BU1-1001', ['a', 'b']), before as never)).toMatchObject({
      title: 'kept', checks: ['x'], item: { sku: 'BU1-1001', photoIds: ['a', 'b'] },
    });
    expect(draftOf(read('BU1-1001', ['c']), before as never)).toBeNull();
  });
});

describe('stickers that are hard to read', () => {
  it('reads a B among the digits as an 8, and leaves the letters before the hyphen alone', () => {
    expect(['BU1-22B63', 'bu1-22O7B', 'BLA-06947', 'BU1-22G70', '4H0-953-502B', null].map(stickerSku)).toEqual([
      'BU1-22863', 'BU1-22078', 'BLA-06947', null, null, null,
    ]);
  });

  it('keeps what an unclear one may say, and no SKU', () => {
    const [unclear, clear] = parseFacts(
      {
        items: [
          { sku: 'BU1-22B45', skuCertain: false, skuOptions: ['BU1-22845', 'BU1-22846'], photos: [1] },
          { sku: 'BU1-22863', skuCertain: true, skuOptions: ['BU1-22861'], photos: [2] },
        ],
      },
      ['a', 'b'],
    );
    expect([unclear.sku, unclear.skuOptions]).toEqual([null, ['BU1-22845', 'BU1-22846']]);
    expect([clear.sku, clear.skuOptions]).toEqual(['BU1-22863', []]);
  });

  it('keeps a unit without a clear sticker beside the units of other days', async () => {
    const photo = (id: string, addedAt: string) => ({ id, filename: `${id}.jpg`, addedAt });
    const answers = [
      { items: [{ sku: 'BU1-22446', skuCertain: true, photos: [1] }, { sku: null, photos: [2] }] },
      { items: [{ sku: 'BU1-22832', skuCertain: false, photos: [1] }] },
    ];
    const { items, readIds } = await readFacts(
      'A046057',
      [
        photo('a', '2026-12-29T10:00:00Z'), photo('b', '2026-12-29T10:01:00Z'),
        photo('c', '2026-12-30T14:40:00Z'),
      ],
      (p) => Promise.resolve({ id: p.id, data: '' }),
      () => Promise.resolve(answers.shift()),
    );
    expect(readIds).toEqual(['a', 'b', 'c']);
    expect(items.map((i) => [i.sku, i.photoIds, i.skuOptions])).toEqual([
      ['BU1-22446', ['a', 'b'], []],
      [null, ['c'], ['BU1-22832']],
    ]);
  });
});

it('joins an unclear sticker to the same SKU in the folder, not to another one', () => {
  const read = (sku: string | null, id: string, skuOptions: string[] = []) =>
    ({ sku, skuOptions, photoIds: [id], otherNumbers: [], features: [], problems: [] }) as unknown as PhotoFacts;
  const later = ['2026-12-28T10:00:00Z', '2026-12-29T10:00:00Z'] as const;
  expect(addFacts([read('BU1-22374', 'a')], [read(null, 'b', ['BU1-22374'])], ...later)).toMatchObject([
    { sku: 'BU1-22374', photoIds: ['a', 'b'] },
  ]);
  expect(addFacts([read('BU1-22374', 'a')], [read(null, 'b', ['BU1-22374', 'BU1-22314'])], ...later)).toHaveLength(2);
});

describe('the daily run', () => {
  it('prepares the Pakistan day that is ending, also just after midnight', () => {
    expect(studioDay(new Date('2026-12-30T16:15:00Z'))).toEqual({
      day: '2026-12-30', from: '2026-12-29T19:00:00.000Z', to: '2026-12-30T19:00:00.000Z',
    });
    expect(studioDay(new Date('2026-12-30T19:15:00Z')).day).toBe('2026-12-30');
  });
});

describe('a row uploaded again', () => {
  it('counts as the same unless something about the part changed', () => {
    const cells = { 'Part Number': '8J0609721E', Price: '99', Color: 'Red' };
    expect(samePartCells(cells, { ...cells, Price: '120', Check: 'seen', Position: '' })).toBe(true);
    expect(samePartCells(cells, { ...cells, Color: 'Blue' })).toBe(false);
  });
});
