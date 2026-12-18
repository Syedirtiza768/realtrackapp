import { containsPrice, detailPrice, listedPrice, withPriceReference } from './wati-assistant.service.js';

describe('containsPrice (agents quote prices, the assistant never does)', () => {
  it.each([
    'Price: 199.99 USD',
    'It is 185 AED',
    'AED 185',
    '$160 only',
    'only 650$',
    'Rs. 4500',
    'priced at 120',
    'It costs 90',
    'السعر 185 درهم',
    'سعره ١٨٥ ريال',
    '٥٠ ريال',
    '45 riyals',
  ])('blocks %s', (text) => expect(containsPrice(text)).toBe(true));

  it.each([
    'For a 2018 Toyota Camry 2.5 I found 2 options',
    'I found a total of 3 tail lights for your car (2016-2018 years)',
    'Front left headlight, OEM 81591-33420, in stock',
    'Which side do you need, left or right? Send me your 17-character VIN.',
    'Our sales specialist will send you the best price here shortly.',
    'سيرسل لك أحد موظفي المبيعات أفضل سعر هنا قريباً',
    'Mirrors 2 pieces, model years 2012-2015',
    'Dodge Ram 2013 4x4, differential ratio 47/12',
  ])('allows %s', (text) => expect(containsPrice(text)).toBe(false));
});

describe('price reference for agents', () => {
  it('formats listed and detail prices', () => {
    expect(listedPrice({ id: 'a', minPrice: 160, maxPrice: 185, currencies: ['AED'] })).toBe('160-185 AED');
    expect(listedPrice({ id: 'a', minPrice: 199.99, currencies: ['USD'] })).toBe('199.99 USD');
    expect(listedPrice({ id: 'a' })).toBe('');
    expect(detailPrice({ currency: 'USD', offers: [{ price: 210 }, { price: '199.5' }] })).toBe('199.50 USD');
  });

  it('lists only the parts named in the summary, by id or part number', () => {
    const parts = [
      { id: 'p1', title: '2018 Camry Door Frame Used OEM 67404-33091', price: '54.99 USD' },
      { id: 'p2', title: '2018 Camry High Mount Lamp Used OEM 81006-33070-C0', price: '99.99 USD' },
      { id: 'p3', title: '2018 Camry Tail Lamp Left', price: '199.99 USD' },
    ];
    const byNumber = withPriceReference('Wants the high mount lamp 8100633070C0', parts);
    expect(byNumber).toContain('parts in this request');
    expect(byNumber).toContain('(id p2): 99.99 USD');
    expect(byNumber).not.toContain('Door Frame');
    const byId = withPriceReference('price for part-0003, qty 1', parts.map((p) => (p.id === 'p3' ? { ...p, id: 'part-0003' } : p)));
    expect(byId).toContain('(id part-0003): 199.99 USD');
    expect(byId).not.toContain('(id p2)');
  });

  it('lists recent finds as unconfirmed when nothing is named', () => {
    const out = withPriceReference('Asked for a price, part not found', [
      { id: 'a', title: 'A', price: '1 USD' },
      { id: 'b', title: 'B', price: '2 USD' },
    ]);
    expect(out).toContain('none confirmed by the customer');
    expect(out.indexOf('(id b)')).toBeLessThan(out.indexOf('(id a)'));
  });

  it('leaves the summary alone when no price is known', () => {
    expect(withPriceReference('x', [])).toBe('x');
  });
});
