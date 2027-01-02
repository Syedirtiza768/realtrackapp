import { applyCodes, photoBatches, readFacts, type PhotoFacts, type PhotoImage } from './photo-facts.js';

const item = (sku: string | null, photoIds: string[], more: Partial<PhotoFacts> = {}) =>
  ({
    sku, photoIds, skuOptions: [], stickerNumber: null, markedNumber: null,
    otherNumbers: [], features: [], problems: [], ...more,
  }) as unknown as PhotoFacts;
const codes = (...all: Array<[string, string, string?]>) =>
  new Map(all.map(([id, sku, number]) => [id, { skus: [sku], numbers: number ? [number] : [] }]));

describe('QR codes of our stickers', () => {
  it('name an item whose sticker Claude did not find', () => {
    const { items, doubts } = applyCodes([item(null, [])], codes(['p9', 'BU1-17882', '4H0959655H']));
    expect(items[0]).toMatchObject({ sku: 'BU1-17882', skuFromCode: true, stickerNumber: '4H0959655H' });
    expect(doubts).toEqual([]);
  });

  it('settle an unclear print that may say the same', () => {
    const { items } = applyCodes(
      [item(null, ['p1'], { skuOptions: ['BU1-22845', 'BU1-22846'] })],
      codes(['p1', 'BU1-22846']),
    );
    expect(items[0]).toMatchObject({ sku: 'BU1-22846', skuOptions: [] });
  });

  it('keep two items apart, and doubt the one that differs', () => {
    const { items, doubts } = applyCodes(
      [item('BU1-21000', ['p1']), item('BU1-19428', ['p2'])],
      codes(['p1', 'BU1-21000'], ['p2', 'BU1-19420']),
    );
    expect(items[0].skuFromCode).toBe(true);
    expect(doubts).toEqual([{ item: 1, code: 'BU1-19420' }]);
  });

  it('say so when a second sticker is in the photos of one item', () => {
    const { items } = applyCodes(
      [item('BU1-18349', ['p1'])],
      codes(['p1', 'BU1-18349'], ['p2', 'BU1-4500']),
    );
    expect(items[0].sku).toBe('BU1-18349');
    expect(items[0].problems[0]).toContain('BU1-4500');
  });

  it('leave a part alone whose SKU is next to that of another part', () => {
    const { items, doubts } = applyCodes(
      [item('BU1-19027', ['p1']), item('BU1-19032', ['p2'])],
      codes(['p1', 'BU1-19027']),
    );
    expect(items[1].sku).toBe('BU1-19032');
    expect(doubts).toEqual([]);
  });

  it('change nothing when no code was read', () => {
    const items = [item('BU1-1001', ['p1'])];
    expect(applyCodes(items, new Map()).items).toBe(items);
  });
});

describe('a sticker whose print and QR code differ', () => {
  const read = async (print: string, code: string, second: string | null) => {
    const looks = jest.fn().mockResolvedValue(second);
    const { items } = await readFacts(
      'P05150911AD',
      [{ id: 'p1', filename: 'a', addedAt: '2026-12-01T10:00:00Z' }],
      (p): Promise<PhotoImage> =>
        Promise.resolve({ id: p.id, data: '', codes: { skus: [code], numbers: [], label: 'x' } }),
      () => Promise.resolve({ items: [{ sku: print, skuCertain: true, photos: [1] }] }),
      looks,
    );
    return { ...items[0], looks: looks.mock.calls.length };
  };

  it('takes the code when the print was misread', async () => {
    expect(await read('BU1-10614', 'BU1-18614', 'BU1-18614')).toMatchObject({
      sku: 'BU1-18614', problems: [], looks: 1,
    });
  });

  it('takes the print when two looks agree, and asks for a new sticker', async () => {
    const one = await read('BU1-17968', 'BU1-17967', 'BU1-17968');
    expect(one.sku).toBe('BU1-17968');
    expect(one.problems[0]).toContain('its QR code says BU1-17967');
  });

  it('takes the code when only look-alike digits differ, however often they are read', async () => {
    const one = await read('BU1-10614', 'BU1-18614', 'BU1-10614');
    expect(one.sku).toBe('BU1-18614');
    expect(one.problems[0]).toContain('the print looks like BU1-10614');
  });

  it('leaves the SKU to a person when the second look is unclear', async () => {
    expect(await read('BU1-17968', 'BU1-17967', null)).toMatchObject({
      sku: null, skuOptions: ['BU1-17968', 'BU1-17967'],
    });
  });

  it('does not look twice when both agree', async () => {
    expect((await read('BU1-17968', 'BU1-17968', null)).looks).toBe(0);
  });
});

describe('photoBatches', () => {
  it('keeps units of two days apart that were copied in one go', () => {
    const photo = (id: string, day: string) => ({
      id, filename: id, addedAt: '2026-12-21T10:00:00Z', day,
    });
    expect(
      photoBatches([photo('a', '2026-12-23'), photo('b', '2026-12-12'), photo('c', '2026-12-23')])
        .map((batch) => batch.map((p) => p.id)),
    ).toEqual([['b'], ['a', 'c']]);
  });
});
