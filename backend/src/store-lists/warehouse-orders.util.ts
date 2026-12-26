import { skuKey } from '../stock/warehouse-sheet.util.js';
import { cleanTracking } from './store-orders.service.js';

/**
 * Reading and filling the order tab of a warehouse's Google Sheet. No access to
 * anything: only cells in, cells out. Rules: docs/product/warehouse-orders.md.
 */

/** The headings the warehouses use for the same thing. */
const HEADINGS = {
  label: /^s\.?\s*no\.?$|^date$|^store$/i,
  order: /^order\s*(id|no\.?|number|#)$/i,
  item: /^(item(\s*(name|title|link))?|title)$/i,
  sku: /^sku/i,
  box: /^box/i,
  address: /^(customer\s*details|(shipping\s*)?address|ship\s*to)$/i,
  tracking: /^tracking/i,
  carrier: /^carrier/i,
  status: /^status$/i,
  reason: /^(reason|remarks?|notes?)$/i,
} as const;
export type SheetColumn = keyof typeof HEADINGS;
const NEEDED: Array<[SheetColumn, string]> = [
  ['order', 'Order ID'],
  ['sku', 'SKU'],
  ['address', 'Customer Details'],
  ['tracking', 'Tracking'],
  ['carrier', 'Carrier'],
];

export type OrderRow = {
  /** As Google counts, from 1. */
  row: number;
  order: string;
  sku: string;
  tracking: string;
  carrier: string;
  status: string;
  reason: string;
};
export type OrderTab = {
  columns: Partial<Record<SheetColumn, number>>;
  rows: OrderRow[];
  /** The last row with anything in it, from 1. */
  lastRow: number;
};

/** The id in a Google Sheets link, or the id itself. */
export function spreadsheetId(link: string): string | null {
  const text = link.trim();
  return (
    /\/spreadsheets\/d\/([\w-]{20,100})/.exec(text)?.[1] ??
    (/^[\w-]{20,100}$/.test(text) ? text : null)
  );
}

export const orderNumber = (cell: string) =>
  /\b\d{2}-\d{5}-\d{5}\b/.exec(cell)?.[0] ?? '';

/** null when the tab has no heading row with an order number and a SKU. */
export function readOrderTab(cells: string[][]): OrderTab | null {
  for (let at = 0; at < Math.min(cells.length, 10); at++) {
    const columns: OrderTab['columns'] = {};
    cells[at].forEach((cell, i) => {
      const name = (Object.keys(HEADINGS) as SheetColumn[]).find((k) =>
        HEADINGS[k].test(cell.trim()),
      );
      if (name && columns[name] === undefined) columns[name] = i;
    });
    if (columns.order === undefined || columns.sku === undefined) continue;
    const text = (r: string[], c: SheetColumn) =>
      columns[c] === undefined ? '' : (r[columns[c]] ?? '').trim();
    let lastRow = at + 1;
    const rows: OrderRow[] = [];
    cells.forEach((r, i) => {
      if (r.some((c) => c.trim())) lastRow = Math.max(lastRow, i + 1);
      if (i <= at) return;
      const order = orderNumber(text(r, 'order'));
      if (order)
        rows.push({
          row: i + 1,
          order,
          sku: skuKey(text(r, 'sku')),
          tracking: text(r, 'tracking'),
          carrier: text(r, 'carrier'),
          status: text(r, 'status'),
          reason: text(r, 'reason'),
        });
    });
    return { columns, rows, lastRow };
  }
  return null;
}

/** Headings a tab lacks before Omni can work with it. */
export const missingHeadings = (tab: OrderTab): string[] =>
  NEEDED.filter(([c]) => tab.columns[c] === undefined).map(([, name]) => name);

/**
 * The row of an order line. When an order was typed twice (sent again), the
 * last row counts. 'other' = the order is there, but with a different SKU, and
 * it has more than one line, so a person has to look.
 */
export function rowOf(
  tab: OrderTab,
  line: { orderNumber: string; sku: string | null; linesInOrder: number },
): OrderRow | 'other' | null {
  const rows = tab.rows.filter((r) => r.order === line.orderNumber);
  if (!rows.length) return null;
  const same = rows.filter((r) => r.sku && r.sku === skuKey(line.sku ?? ''));
  if (same.length) return same.at(-1)!;
  return line.linesInOrder === 1 ? rows.at(-1)! : 'other';
}

const CARRIERS: Array<[RegExp, string]> = [
  [/usps|postal service/i, 'USPS'],
  [/ups/i, 'UPS'],
  [/fed\s*-?ex/i, 'FedEx'],
  [/dhl/i, 'DHL'],
  [/royal\s*mail/i, 'Royal Mail'],
  [/emirates/i, 'Emirates Post'],
  [/aramex/i, 'Aramex'],
];

export type SheetTracking = {
  tracking: string;
  carrier: string | null;
  /** Why a person has to look before eBay gets it. */
  issue: string | null;
};

/** "9.40011E+21": the sheet kept only the first digits of a long number. */
export const isShortened = (number: string) =>
  /^\d[\d.,]*E\+?\d+$/i.test(number.replace(/\s/g, ''));

/** What the warehouse typed as tracking; null while the cell is empty. */
export function trackingIn(tab: OrderTab, row: OrderRow): SheetTracking | null {
  const parts = row.tracking
    .split(/[\n,;/]+/)
    .map((p) => cleanTracking(p))
    .filter(Boolean);
  if (!parts.length) return null;
  const tracking = parts[0];
  const ups = /^1Z[0-9A-Z]{16}$/i.test(tracking);
  const usps = /^9[1-5]\d{18,20}$/.test(tracking);
  const typed = row.carrier.trim();
  const carrier =
    CARRIERS.find(([re]) => re.test(typed))?.[1] ??
    (typed.slice(0, 60) || (ups ? 'UPS' : usps ? 'USPS' : null));
  const digits = tracking.replace(/\D/g, '').length;
  const twin = tab.rows.find(
    (r) =>
      r.order !== row.order &&
      r.tracking.split(/[\n,;/]+/).some((p) => cleanTracking(p) === tracking),
  );
  const issue = isShortened(row.tracking)
    ? 'Google Sheets shortened this number. Type it again with a space after every 4 digits.'
    : parts.length > 1
      ? 'There is more than one tracking number in the cell.'
      : tracking.length < 8 || tracking.length > 40 || digits < 6
        ? 'This does not look like a tracking number.'
        : twin
          ? `The same number is on order ${twin.order} (row ${twin.row}).`
          : !carrier
            ? 'The carrier is missing.'
            : ups && carrier !== 'UPS'
              ? `This looks like a UPS number, but the carrier is ${carrier}.`
              : null;
  return { tracking: tracking.slice(0, 80), carrier, issue };
}

/** What the warehouse wrote when it can't send the item, or null. */
export function warehouseRefusal(row: OrderRow): string | null {
  if (/cancel|not\s*found|missing|damage/i.test(`${row.status} ${row.reason}`))
    return `The warehouse wrote: ${[row.status, row.reason].filter(Boolean).join(', ')}`;
  return null;
}

type ShipTo = {
  fullName?: string;
  contactAddress?: Record<string, string | undefined>;
  primaryPhone?: { phoneNumber?: string };
};

export function countryName(code: string | null | undefined): string {
  if (!code || !/^[A-Z]{2}$/.test(code)) return code ?? '';
  return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
}

/**
 * Name, street, town, country and phone below each other, as on the sheets.
 * `reference`: eBay's shipping centre needs it on the label of an order that
 * goes abroad through eBay.
 */
export function addressText(
  to: ShipTo | undefined,
  reference?: string,
): string | null {
  const a = to?.contactAddress;
  if (!to?.fullName || !a?.addressLine1 || !(a.city || a.postalCode))
    return null;
  const region = [a.stateOrProvince, a.postalCode].filter(Boolean).join(' ');
  return [
    to.fullName,
    reference && `Reference: ${reference}`,
    a.addressLine1,
    a.addressLine2,
    [a.city, region].filter(Boolean).join(', '),
    countryName(a.countryCode),
    to.primaryPhone?.phoneNumber,
  ]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join('\n');
}

export type RowFacts = {
  storeName: string;
  orderNumber: string;
  itemId: string | null;
  title: string;
  sku: string;
  box: string | null;
  quantity: number;
  address: string;
};

/** "27 Dec - Artistic Haul", in the time zone of the sheet. */
export function rowLabel(f: RowFacts, timeZone: string, now = new Date()) {
  let day: string;
  const format = (zone?: string) =>
    new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: zone,
    }).format(now);
  try {
    day = format(timeZone);
  } catch {
    day = format('UTC');
  }
  const pieces = f.quantity > 1 ? ` - ${f.quantity} PIECES` : '';
  return `${day} - ${f.storeName}${pieces}`;
}

/** The text of each cell Omni fills. "BOX-21" becomes 21, as people type it. */
export function rowTexts(
  f: RowFacts,
  timeZone: string,
  now?: Date,
): Partial<Record<SheetColumn, string>> {
  return {
    label: rowLabel(f, timeZone, now),
    order: f.orderNumber,
    item: f.itemId ? `https://www.ebay.com/itm/${f.itemId}` : f.title,
    sku: f.sku,
    box: (f.box ?? '').replace(/^BOX-/, ''),
    address: f.address,
  };
}

/**
 * Puts rows below the last filled one. New rows are inserted first, so nothing
 * that someone types at the same moment can be overwritten, and everything is
 * stored as plain text, so no cell is ever read as a formula.
 */
export function addRowsRequests(
  tab: OrderTab,
  sheet: { sheetId: number; rowCount: number },
  rows: Array<Partial<Record<SheetColumn, string>>>,
): object[] {
  const start = tab.lastRow;
  const width = Math.max(...Object.values(tab.columns)) + 1;
  const cell = (row: Partial<Record<SheetColumn, string>>, i: number) => {
    const name = (Object.keys(tab.columns) as SheetColumn[]).find(
      (c) => tab.columns[c] === i,
    );
    // Google would shorten a long tracking number typed into a plain cell.
    if (name === 'tracking')
      return { userEnteredFormat: { numberFormat: { type: 'TEXT' } } };
    const text = name && row[name];
    if (!text) return {};
    if (name === 'box' && /^\d{1,6}$/.test(text))
      return { userEnteredValue: { numberValue: Number(text) } };
    return {
      userEnteredValue: { stringValue: text },
      ...(name === 'item' && text.startsWith('https://')
        ? { userEnteredFormat: { textFormat: { link: { uri: text } } } }
        : {}),
    };
  };
  return [
    start >= sheet.rowCount
      ? {
          appendDimension: {
            sheetId: sheet.sheetId,
            dimension: 'ROWS',
            length: start + rows.length - sheet.rowCount,
          },
        }
      : {
          insertDimension: {
            range: {
              sheetId: sheet.sheetId,
              dimension: 'ROWS',
              startIndex: start,
              endIndex: start + rows.length,
            },
            // Colours of the row above ("done", "cancelled") must not carry over.
            inheritFromBefore: false,
          },
        },
    {
      updateCells: {
        start: { sheetId: sheet.sheetId, rowIndex: start, columnIndex: 0 },
        rows: rows.map((r) => ({
          values: Array.from({ length: width }, (_, i) => cell(r, i)),
        })),
        fields:
          'userEnteredValue,userEnteredFormat.numberFormat,userEnteredFormat.textFormat.link',
      },
    },
  ];
}
