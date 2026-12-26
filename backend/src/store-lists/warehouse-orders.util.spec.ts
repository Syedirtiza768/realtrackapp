/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import {
  addressText,
  addRowsRequests,
  missingHeadings,
  readOrderTab,
  rowLabel,
  rowOf,
  rowTexts,
  spreadsheetId,
  trackingIn,
  warehouseRefusal,
  type OrderTab,
} from './warehouse-orders.util.js';

// Headings as on the real sheets; every order and person here is invented.
const PREBBIZ = [
  ['', '', 'ORDERS'],
  [
    'S.No',
    'Order ID',
    'Item Name',
    'SKU',
    'Box#',
    'Customer Details',
    '',
    'Weight & Dimensions',
    'Tracking',
    'Carrier',
    'LABEL COST',
    'LABEL URL',
    'Status',
    'Reason ',
  ],
];
const UK = [
  [
    'Order Number',
    'Title',
    'SKU',
    'Box no',
    'Address',
    '',
    '',
    'Weight & Dimensions',
    'Tracking',
    'Carrier',
    'LABEL COST',
    'LABEL URL',
  ],
];
const row = (
  order: string,
  sku: string,
  tracking = '',
  carrier = '',
  status = '',
  reason = '',
) => [
  '1 Dec Shop',
  order,
  'link',
  sku,
  '21',
  'A',
  '',
  '',
  tracking,
  carrier,
  '',
  '',
  status,
  reason,
];
const tab = (...rows: string[][]) =>
  readOrderTab([...PREBBIZ, ...rows]) as OrderTab;
const A = '11-11111-11111';
const B = '22-22222-22222';

describe('order tab of a warehouse sheet', () => {
  it('finds the columns by their headings', () => {
    expect(tab().columns).toMatchObject({
      label: 0,
      order: 1,
      item: 2,
      sku: 3,
      box: 4,
      address: 5,
      tracking: 8,
      carrier: 9,
      status: 12,
      reason: 13,
    });
    const uk = readOrderTab(UK)!;
    expect(uk.columns).toMatchObject({
      order: 0,
      item: 1,
      sku: 2,
      box: 3,
      address: 4,
      tracking: 8,
    });
    expect(uk.columns.label).toBeUndefined();
    expect(missingHeadings(uk)).toEqual([]);
    expect(readOrderTab([['Box', 'SKU', 'Quantity']])).toBeNull();
    expect(missingHeadings(readOrderTab([['Order ID', 'SKU']])!)).toEqual([
      'Customer Details',
      'Tracking',
      'Carrier',
    ]);
  });

  it('reads order numbers with line breaks and leaves other rows out', () => {
    const t = tab(
      row(`\n${A} `, 'fa25 -5511'),
      ['', '', 'a note'],
      row('', 'X'),
      [],
    );
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]).toMatchObject({ row: 3, order: A, sku: 'FA25-5511' });
    expect(t.lastRow).toBe(5);
  });

  it('finds the row of an order line', () => {
    const t = tab(row(A, 'X-1'), row(A, 'X-2'), row(B, 'typo'), row(A, 'X-1'));
    const find = (orderNumber: string, sku: string, linesInOrder: number) =>
      rowOf(t, { orderNumber, sku, linesInOrder });
    expect(find(A, 'x 1', 2)).toMatchObject({ row: 6 }); // typed again: the last one
    expect(find(A, 'X-2', 2)).toMatchObject({ row: 4 });
    expect(find(A, 'X-3', 2)).toBe('other');
    expect(find(B, 'Y-9', 1)).toMatchObject({ row: 5 });
    expect(find('33-33333-33333', 'X-1', 1)).toBeNull();
  });

  it.each([
    [
      '9400 1111 2222 3333 4444 55\n',
      'USPS',
      '9400111122223333444455',
      'USPS',
      null,
    ],
    ['9400111122223333444455', '', '9400111122223333444455', 'USPS', null],
    [
      '1Z999AA10123456784',
      'usps',
      '1Z999AA10123456784',
      'USPS',
      'looks like a UPS number',
    ],
    ['1Z999AA10123456784', '', '1Z999AA10123456784', 'UPS', null],
    ['770011223344', 'Fed Ex', '770011223344', 'FedEx', null],
    ['770011223344', '', '770011223344', null, 'carrier is missing'],
    ['9.40011E+21', 'USPS', '940011E21', 'USPS', 'shortened'],
    [
      '770011223344, 770011223355',
      'FedEx',
      '770011223344',
      'FedEx',
      'more than one',
    ],
    ['pending', 'USPS', 'pending', 'USPS', 'does not look like'],
  ])(
    'reads tracking %j with carrier %j',
    (typed, by, tracking, carrier, issue) => {
      const t = tab(row(A, 'X', typed, by));
      const got = trackingIn(t, t.rows[0])!;
      expect(got).toMatchObject({ tracking, carrier });
      if (issue) expect(got.issue).toContain(issue);
      else expect(got.issue).toBeNull();
    },
  );

  it('asks a person when one number is on two orders', () => {
    const t = tab(
      row(A, 'X', '770011223344', 'FedEx'),
      row(B, 'Y', '7700 1122 3344', 'FedEx'),
    );
    expect(trackingIn(t, t.rows[0])!.issue).toContain(B);
    expect(trackingIn(tab(row(A, 'X')), tab(row(A, 'X')).rows[0])).toBeNull();
  });

  it('knows when the warehouse can not send', () => {
    const say = (s: string, r = '') =>
      warehouseRefusal(tab(row(A, 'X', '', '', s, r)).rows[0]);
    expect(say('Canceled', 'Not Found')).toContain('Canceled, Not Found');
    expect(say('', 'not  found')).not.toBeNull();
    expect(say('done')).toBeNull();
  });
});

describe('a new row', () => {
  const facts = {
    storeName: 'Shop',
    orderNumber: A,
    itemId: '110000000001',
    title: '=1+1',
    sku: 'X-1',
    box: 'BOX-21',
    quantity: 1,
    address: 'Name\nStreet',
  };
  const now = new Date('2026-12-27T21:30:00Z');

  it('uses the day of the sheet and says when it is more than one piece', () => {
    expect(rowLabel(facts, 'America/New_York', now)).toBe('27 Dec - Shop');
    expect(rowLabel({ ...facts, quantity: 2 }, 'Asia/Karachi', now)).toBe(
      '28 Dec - Shop - 2 PIECES',
    );
    expect(rowLabel(facts, 'nonsense', now)).toBe('27 Dec - Shop');
  });

  it('goes below the last row, as text, into the right columns', () => {
    const t = tab(row(B, 'Y'));
    const [insert, update] = addRowsRequests(t, { sheetId: 7, rowCount: 900 }, [
      rowTexts(facts, 'UTC', now),
    ]) as Array<Record<string, any>>;
    expect(insert.insertDimension).toMatchObject({
      range: { sheetId: 7, startIndex: 3, endIndex: 4 },
      inheritFromBefore: false,
    });
    expect(update.updateCells.start).toEqual({
      sheetId: 7,
      rowIndex: 3,
      columnIndex: 0,
    });
    const cells = update.updateCells.rows[0].values;
    expect(cells[1].userEnteredValue).toEqual({ stringValue: A });
    expect(cells[2].userEnteredFormat.textFormat.link.uri).toBe(
      'https://www.ebay.com/itm/110000000001',
    );
    expect(cells[4].userEnteredValue).toEqual({ numberValue: 21 });
    expect(cells[5].userEnteredValue).toEqual({ stringValue: 'Name\nStreet' });
    expect(cells[8].userEnteredFormat.numberFormat.type).toBe('TEXT');
    // A title that looks like a formula stays text.
    const titled = addRowsRequests(t, { sheetId: 7, rowCount: 900 }, [
      rowTexts({ ...facts, itemId: null }, 'UTC', now),
    ]) as Array<Record<string, any>>;
    expect(titled[1].updateCells.rows[0].values[2].userEnteredValue).toEqual({
      stringValue: '=1+1',
    });
  });

  it('makes the sheet longer when it is full', () => {
    const t = tab(row(B, 'Y'));
    const [grow] = addRowsRequests(t, { sheetId: 7, rowCount: 3 }, [
      {},
      {},
    ]) as Array<Record<string, any>>;
    expect(grow.appendDimension).toEqual({
      sheetId: 7,
      dimension: 'ROWS',
      length: 2,
    });
  });

  it('writes an address only when it is complete', () => {
    const to = {
      fullName: 'Test Person',
      contactAddress: {
        addressLine1: '1 Test St',
        city: 'Testville',
        stateOrProvince: 'TX',
        postalCode: '00000',
        countryCode: 'US',
      },
      primaryPhone: { phoneNumber: '000' },
    };
    expect(addressText(to)).toBe(
      'Test Person\n1 Test St\nTestville, TX 00000\nUnited States\n000',
    );
    expect(addressText(to, 'R-1')).toContain(
      'Test Person\nReference: R-1\n1 Test St',
    );
    expect(addressText({ ...to, fullName: undefined })).toBeNull();
    expect(addressText(undefined)).toBeNull();
  });
});

it('takes the id out of a link', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  expect(
    spreadsheetId(
      `https://docs.google.com/spreadsheets/d/${id}/edit?gid=5#gid=5`,
    ),
  ).toBe(id);
  expect(spreadsheetId(id)).toBe(id);
  expect(spreadsheetId('https://example.com/x')).toBeNull();
});
