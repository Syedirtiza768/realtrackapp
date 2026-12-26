import {
  measurementPatch,
  measurementsOf,
  measurementText,
  messageProblems,
  SUGGESTED_MESSAGES,
} from './auto-message.util.js';
import { renderMessage } from './store-auto-messages.service.js';
import { parcelFacts, parseDeliveredOrders } from './store-parcels.service.js';

const SOURCE = JSON.stringify([
  { Name: 'Shoulder Width', Label: 'A', Value: 17.6 },
  { Name: 'Chest / Bust', Label: 'B', Value: 21 },
]);

describe('What may be in a message', () => {
  it('knows its placeholders and when they have a value', () => {
    expect(messageProblems('sold', 'Hi', 'Hi {buyer}, {items}')).toEqual([]);
    expect(messageProblems('sold', 'Hi', '{byer}')[0]).toMatch(/not a known/);
    expect(messageProblems('sold', 'Hi', '{constructor}')[0]).toMatch(
      /not a known/,
    );
    expect(messageProblems('sold', 'Hi', '{tracking_number}')[0]).toMatch(
      /once the order is shipped/,
    );
    expect(messageProblems('shipped', 'Hi', '{feedback_link}')[0]).toMatch(
      /once the parcel is delivered/,
    );
    expect(messageProblems('sold', '{measurements}', 'Hi')).toHaveLength(1);
  });

  it('keeps out what eBay forbids', () => {
    const bad = (body: string) => messageProblems('sold', 'Hi', body).length;
    expect(bad('Write to help@shop.com')).toBe(1);
    expect(bad('See https://shop.com')).toBe(1);
    expect(bad('See www.shop.com')).toBe(1);
    expect(bad('See https://ebay.com.shop.net/x')).toBe(1);
    expect(bad('See https://shop.com/?u=https://www.ebay.com')).toBe(1);
    expect(bad('See https://www.ebay.co.uk/itm/1 and ebay.com')).toBe(0);
  });

  it('suggests only messages that pass its own rules', () => {
    for (const m of SUGGESTED_MESSAGES)
      expect(messageProblems(m.trigger, m.subject, m.body)).toEqual([]);
  });
});

describe('Measurements', () => {
  it('sends only values with a unit someone can trust', () => {
    expect(measurementsOf(null).state).toBe('missing');
    expect(measurementsOf({ categoryFamily: 'footwear' }).state).toBe(
      'not_needed',
    );
    expect(measurementsOf({ _sourceMeasurements: SOURCE }).state).toBe('unit');
    expect(
      measurementsOf({
        _sourceMeasurements: SOURCE,
        measurementsUnit: 'in',
        _measurementUnitReviewRequired: true,
      }).state,
    ).toBe('unit');
    const ok = measurementsOf({
      _sourceMeasurements: SOURCE,
      measurementsUnit: 'in',
      size: 'L',
    });
    expect(ok).toMatchObject({ state: 'ok', unit: 'in', size: 'L' });
    expect(measurementText([{ title: 'Coat', measurements: ok }])).toBe(
      'Tag size: L\nShoulder Width: 17.6 inches\nChest (armpit to armpit): 21 inches',
    );
  });

  it('does not believe a unit that cannot be right', () => {
    expect(
      measurementsOf({ _sourceMeasurements: SOURCE, measurementsUnit: 'cm' })
        .state,
    ).toBe('unit');
    expect(
      measurementsOf({
        chestMeasurement: '110',
        bodyLengthMeasurement: '70',
        measurementsUnit: 'in',
      }).state,
    ).toBe('unit');
  });

  it('survives a broken import', () => {
    expect(measurementsOf({ _sourceMeasurements: '[{' }).state).toBe('missing');
    expect(
      measurementsOf({ _sourceMeasurements: '[null,{"Name":"X","Value":"a"}]' })
        .state,
    ).toBe('missing');
  });

  it('saves what a person typed and drops values of another garment', () => {
    const patch = measurementPatch(
      { waistMeasurement: '30', _confirmedKeys: ['brand'] },
      {
        unit: 'in',
        templateId: 'tshirt',
        values: { chestMeasurement: 21, bodyLengthMeasurement: 28.5 },
      },
    );
    expect(patch).toMatchObject({
      chestMeasurement: '21',
      bodyLengthMeasurement: '28.5',
      waistMeasurement: '',
      sizeChartTemplate: 'tshirt',
      measurementsUnit: 'in',
      _measurementUnitReviewRequired: false,
    });
    expect(patch._confirmedKeys).toEqual(
      expect.arrayContaining(['brand', 'chestMeasurement', 'measurementsUnit']),
    );
    expect(patch._confirmedKeys).not.toContain('waistMeasurement');
  });

  it('refuses what cannot be right', () => {
    const tee = (values: Record<string, number>, unit: 'in' | 'cm' = 'in') =>
      measurementPatch({}, { unit, templateId: 'tshirt', values });
    expect(() => tee({ chestMeasurement: 21 })).toThrow(/at least two/);
    expect(() => tee({ chestMeasurement: 21, inseamMeasurement: 30 })).toThrow(
      /does not belong/,
    );
    expect(() =>
      tee({ chestMeasurement: 110, bodyLengthMeasurement: 70 }),
    ).toThrow(/can't be inches/);
    expect(() => measurementPatch({}, { unit: 'in' })).toThrow(/Type them in/);
    expect(
      measurementPatch({ _sourceMeasurements: SOURCE }, { unit: 'in' }),
    ).toMatchObject({ measurementsUnit: 'in' });
  });
});

describe('Filling in a message', () => {
  const line = {
    itemId: '1',
    sku: 'A',
    title: 'Levi&apos;s coat',
    transactionId: null,
    productId: 'p',
    attributes: null as Record<string, unknown> | null,
  };
  const order = {
    buyer: 'ann',
    orderNumber: '1-2-3',
    trackingNumber: null,
    carrier: null,
    storeName: 'Shop',
    items: [line],
  };

  it('writes names plainly and never fills text that came with an order', () => {
    expect(
      renderMessage('{items}', 'Hi {buyer}', {
        ...order,
        buyer: '{store_name}',
      }),
    ).toMatchObject({ subject: "Levi's coat", body: 'Hi {store_name}' });
  });

  it('waits for every garment of an order, and leaves shoes out', () => {
    const measured = {
      ...line,
      attributes: { _sourceMeasurements: SOURCE, measurementsUnit: 'in' },
    };
    const shoes = {
      ...line,
      sku: 'S',
      attributes: { categoryFamily: 'footwear' },
    };
    const go = (items: (typeof line)[]) =>
      renderMessage('Hi', '{measurements}', { ...order, items });
    expect(go([measured, line])).toMatchObject({
      waitFor: 'measurements',
      reason: 'A: no measurements',
    });
    expect(go([measured, shoes])).toMatchObject({ ready: true });
    expect(go([shoes])).toMatchObject({ skip: expect.any(String) as string });
  });

  it('waits for tracking and for the sale number of the feedback link', () => {
    expect(renderMessage('Hi', '{tracking_number}', order)).toMatchObject({
      waitFor: 'tracking',
    });
    expect(renderMessage('Hi', '{feedback_link}', order)).toMatchObject({
      waitFor: 'feedback_link',
    });
    expect(
      renderMessage('Hi', '{feedback_link}', {
        ...order,
        items: [{ ...line, transactionId: '99' }],
      }),
    ).toMatchObject({
      body: 'https://www.ebay.com/fdbk/leave_single_feedback?item_id=1&transaction_id=99',
    });
  });
});

describe('Parcels', () => {
  it('joins the parcels of one order', () => {
    expect(
      parcelFacts([
        {
          shipmentTrackingNumber: 'A1',
          shippingCarrierCode: 'ROYAL_MAIL',
          shippedDate: '2026-12-20T10:00:00.000Z',
        },
        {
          shipmentTrackingNumber: 'B2',
          shippingCarrierCode: 'ROYAL_MAIL',
          shippedDate: '2026-12-21T10:00:00.000Z',
        },
      ] as never),
    ).toEqual({
      trackingNumber: 'A1, B2',
      carrier: 'ROYAL MAIL',
      shippedAt: new Date('2026-12-21T10:00:00.000Z'),
    });
    expect(parcelFacts([])).toEqual({
      trackingNumber: null,
      carrier: null,
      shippedAt: null,
    });
  });

  it('counts an order as delivered once every parcel arrived', () => {
    const sale = (id: string, at?: string) =>
      `<Transaction><Item><ItemID>${id}</ItemID></Item><TransactionID>9${id}</TransactionID>${at ? `<ShippingServiceSelected><ShippingPackageInfo><ActualDeliveryTime>${at}</ActualDeliveryTime></ShippingPackageInfo></ShippingServiceSelected>` : ''}</Transaction>`;
    const order = (id: string, lines: string, extra = '') =>
      `<Order><OrderID>${id}</OrderID>${extra}<TransactionArray>${lines}</TransactionArray></Order>`;
    const t1 = '2026-12-20T10:00:00.000Z';
    const t2 = '2026-12-22T10:00:00.000Z';
    const [a, b, c, d] = parseDeliveredOrders(
      `<OrderArray>${order('A', sale('1', t1) + sale('2', t2))}${order('B', sale('1', t1) + sale('2'))}${order('C', sale('1'), `<ShippingServiceSelected><ShippingPackageInfo><ActualDeliveryTime>${t1}</ActualDeliveryTime></ShippingPackageInfo></ShippingServiceSelected>`)}${order('D', sale('1'))}</OrderArray>`,
    );
    expect(a).toEqual({
      orderNumber: 'A',
      deliveredAt: new Date(t2),
      sales: [
        { itemId: '1', transactionId: '91' },
        { itemId: '2', transactionId: '92' },
      ],
    });
    expect(b.deliveredAt).toBeNull();
    expect(c.deliveredAt).toEqual(new Date(t1));
    expect(d.deliveredAt).toBeNull();
  });
});
