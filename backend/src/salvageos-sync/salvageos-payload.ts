import { catalogCondition } from '../pim/pim-catalog-sync.js';
import { UNREACHABLE_IMAGE_URL } from '../pim/pim-rules.js';

/** One catalogue product, with what PIM knows about the same SKU. */
export interface SalvageosSourceRow {
  sku: string;
  title: string;
  description: string | null;
  brand: string | null;
  mpn: string | null;
  part_type: string | null;
  placement: string | null;
  material: string | null;
  features: string | null;
  country_of_origin: string | null;
  oem_part_number: string | null;
  price: string | number | null;
  quantity: number | null;
  condition_id: string | null;
  condition_label: string | null;
  category_id: string | null;
  category_name: string | null;
  image_urls: string[] | null;
  weight: string | number | null;
  donor_make: string | null;
  fitment_rows: unknown;
  fitment_data: unknown;
  car_make: string | null;
  specifics: Record<string, unknown> | null;
  /** The catalogue's item specifics without a column of their own. */
  item_specifics?: Record<string, unknown> | null;
  shipping_profile: string | null;
  return_profile: string | null;
  payment_profile: string | null;
}

export type SalvageosPolicyField =
  | 'shipping_policy'
  | 'return_policy'
  | 'payment_policy';

/** The policy names Salvage OS accepts, per product field. */
export type SalvageosPolicies = Record<SalvageosPolicyField, string[]>;

const POLICIES: Array<[SalvageosPolicyField, keyof SalvageosSourceRow]> = [
  ['shipping_policy', 'shipping_profile'],
  ['return_policy', 'return_profile'],
  ['payment_policy', 'payment_profile'],
];

/** The body of one product for POST /irtza/products. Empty fields are left out. */
export type SalvageosProduct = { sku: string } & Record<string, unknown>;

const SPECIFICS: Array<[keyof SalvageosSourceRow, string]> = [
  ['brand', 'Brand'],
  ['mpn', 'Manufacturer Part Number'],
  ['part_type', 'Type'],
  ['placement', 'Placement on Vehicle'],
  ['material', 'Material'],
  ['features', 'Features'],
  ['country_of_origin', 'Country of Origin'],
  ['oem_part_number', 'OE/OEM Part Number'],
];

const VEHICLE_KEYS = [
  'make',
  'model',
  'year',
  'trim',
  'submodel',
  'engine',
] as const;

const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';

/** Owner's choice of 2026-12-26: what to send for a name Salvage OS lacks. */
const SUBSTITUTES: Partial<
  Record<SalvageosPolicyField, Record<string, string>>
> = {
  payment_policy: {
    'salvage auto parts payment policy': 'BL Auto Payment Policy 1',
  },
};

/** Omni Core stores some names as "Name - (ID: 123)"; eBay's name has no ID. */
const policyKey = (name: string): string =>
  name
    .replace(/\s*-\s*\(ID:\s*\d+\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * The product's policies under the names Salvage OS lists. It rejects the whole
 * product over a name it does not list, so such a name is reported, not sent.
 */
export function matchPolicies(
  row: SalvageosSourceRow,
  policies: SalvageosPolicies,
): {
  matched: Partial<Record<SalvageosPolicyField, string>>;
  unknown: string[];
} {
  const matched: Partial<Record<SalvageosPolicyField, string>> = {};
  const unknown: string[] = [];
  for (const [field, column] of POLICIES) {
    const wanted = text(row[column]);
    if (!wanted) continue;
    const listed = (name: string | undefined) =>
      name && policies[field].find((n) => policyKey(n) === policyKey(name));
    const name =
      listed(wanted) || listed(SUBSTITUTES[field]?.[policyKey(wanted)]);
    if (name) matched[field] = name;
    else unknown.push(`${field} "${wanted}"`);
  }
  return { matched, unknown };
}

/** Fitment rows are stored with either "Make" or "make" style keys. */
function vehicles(rows: unknown): Array<Record<string, string>> {
  if (!Array.isArray(rows)) return [];
  const out = new Map<string, Record<string, string>>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const entry = Object.fromEntries(
      Object.entries(row as Record<string, unknown>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    if (
      /invalid/i.test(text(entry.mvlstatus) || text(entry.validationstatus))
    ) {
      continue;
    }
    const vehicle: Record<string, string> = {};
    for (const key of VEHICLE_KEYS) {
      if (text(entry[key])) vehicle[key] = text(entry[key]);
    }
    if (vehicle.make && vehicle.model) {
      out.set(JSON.stringify(vehicle), vehicle);
    }
  }
  return [...out.values()].slice(0, 5000);
}

export function buildProduct(
  row: SalvageosSourceRow,
  imageBase: string,
): SalvageosProduct {
  const product: SalvageosProduct = { sku: row.sku.trim() };
  const put = (key: string, value: unknown, max?: number) => {
    const s = text(value);
    if (s) product[key] = max ? s.slice(0, max) : s;
  };
  put('title', row.title, 500);
  put('description', row.description, 500_000);
  put('brand', row.brand, 200);
  put('mpn', row.mpn, 200);
  put('category_id', row.category_id, 100);
  put('category_name', row.category_name, 500);

  const fromRows = vehicles(row.fitment_rows);
  const fitment = fromRows.length ? fromRows : vehicles(row.fitment_data);
  const makes = [...new Set(fitment.map((v) => v.make))];
  put(
    'car_make',
    row.car_make || row.donor_make || (makes.length === 1 ? makes[0] : ''),
    200,
  );

  const condition = catalogCondition(row.condition_label, row.condition_id);
  put(
    'condition',
    row.condition_label?.trim() ||
      (condition ? condition[0].toUpperCase() + condition.slice(1) : ''),
    100,
  );
  const conditionId = /^\s*(\d+)/.exec(row.condition_id ?? '');
  if (conditionId) product.condition_id = Number(conditionId[1]);

  const price = Number(row.price);
  if (price > 0) {
    product.price = Math.round(price * 100) / 100;
    product.currency = 'USD';
  }
  if (row.quantity !== null && row.quantity >= 0) {
    product.quantity = row.quantity;
  }

  const unreachable = new RegExp(UNREACHABLE_IMAGE_URL, 'i');
  const images = [
    ...new Set(
      (row.image_urls ?? [])
        .map((u) => text(u).replace(unreachable, imageBase))
        .filter((u) => /^https?:\/\/[^\s{}]+$/i.test(u)),
    ),
  ].slice(0, 50);
  if (images.length) product.images = images;

  const specifics = new Map<string, string | string[]>();
  // The catalogue is newer than PIM's daily copy, so its values win.
  for (const [name, value] of [
    ...Object.entries(row.specifics ?? {}),
    ...Object.entries(row.item_specifics ?? {}),
  ]) {
    const values = (Array.isArray(value) ? value : [value])
      .map(text)
      .filter(Boolean);
    if (values.length) {
      specifics.set(name, values.length > 1 ? values : values[0]);
    }
  }
  // The columns, which people edit, win over both.
  for (const [column, name] of SPECIFICS) {
    if (text(row[column])) specifics.set(name, text(row[column]));
  }
  if (specifics.size) {
    product.item_specifics = [...specifics]
      .slice(0, 200)
      .map(([name, value]) => ({ name, value }));
  }

  if (fitment.length) product.item_compatibility = fitment;
  if (Number(row.weight) > 0) product.weight = { value: Number(row.weight) };
  return product;
}
