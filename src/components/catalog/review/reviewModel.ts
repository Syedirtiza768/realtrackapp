import { CONDITION_MAP } from '../../../types/search';
import type { CatalogListingStatus } from '../../../types/search';

export interface ReviewRow {
  id: string;
  version: number;
  sku: string | null;
  title: string | null;
  price: string | null;
  quantity: string | null;
  conditionId: string | null;
  brand: string | null;
  mpn: string | null;
  oem: string | null;
  partType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  location: string | null;
  marketplace: string | null;
  marketplaces: string[] | null;
  photo: string | null;
  photoCount: number;
  hasDescription: boolean;
  catalogStatus: CatalogListingStatus;
  reviewStatus: ReviewStatus | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export type ReviewStatus = 'reviewed' | 'follow_up';

export type EditField =
  | 'title'
  | 'price'
  | 'quantity'
  | 'conditionId'
  | 'brand'
  | 'mpn'
  | 'oem'
  | 'partType'
  | 'categoryId'
  | 'location';

export interface Column {
  field: EditField;
  label: string;
  width: number;
  /** Shared by every marketplace version of the SKU: needs `catalog.update`. */
  shared?: boolean;
}

export const COLUMNS: Column[] = [
  { field: 'title', label: 'Title', width: 380 },
  { field: 'price', label: 'Price', width: 90 },
  { field: 'quantity', label: 'Qty', width: 60 },
  { field: 'conditionId', label: 'Condition', width: 150 },
  { field: 'brand', label: 'Brand', width: 130, shared: true },
  { field: 'mpn', label: 'Part number', width: 140, shared: true },
  { field: 'oem', label: 'OEM number', width: 140, shared: true },
  { field: 'partType', label: 'Part type', width: 160, shared: true },
  { field: 'categoryId', label: 'eBay category', width: 110 },
  { field: 'location', label: 'Location', width: 110 },
];

export const TITLE_MAX = 80;

export const CONDITION_OPTIONS = Object.entries(CONDITION_MAP).filter(([id]) => /^\d+$/.test(id));

export const conditionLabel = (id: string | null): string =>
  id ? ((CONDITION_MAP as Record<string, string>)[id] ?? id) : '';

/** What PATCH /api/listings/:id/product expects for one changed field. */
export function editBody(field: EditField, value: string) {
  switch (field) {
    case 'price':
      return { product: { startPrice: value } };
    case 'quantity':
      return { product: { quantity: value } };
    case 'brand':
    case 'mpn':
    case 'partType':
      return { product: { [field]: value } };
    case 'oem':
      return { product: { oemPartNumber: value } };
    default:
      return { listing: { [field]: value } };
  }
}

/** Tidies a typed value, or says why it cannot be saved. */
export function cleanValue(field: EditField, raw: string): { value: string } | { error: string } {
  let value = raw.trim();
  if (field === 'title') {
    if (!value) return { error: 'A title is required' };
    if (value.length > TITLE_MAX) return { error: `Title is ${value.length} characters; the limit is ${TITLE_MAX}` };
  }
  if (field === 'price') {
    value = value.replace(/^\$/, '').replace(',', '.');
    if (!/^\d+(\.\d{1,2})?$/.test(value)) return { error: 'Enter a price such as 19.99' };
  }
  if (field === 'quantity' && !/^\d+$/.test(value)) return { error: 'Enter a whole number' };
  if (field === 'categoryId' && !/^\d{1,10}$/.test(value)) return { error: 'Enter an eBay category number' };
  if (field === 'conditionId') {
    const match = CONDITION_OPTIONS.find(
      ([id, label]) => id === value || String(label).toLowerCase() === value.toLowerCase(),
    );
    if (!match) return { error: `Unknown condition "${value}"` };
    value = match[0];
  }
  return { value };
}

export type Flag =
  | 'no_photo'
  | 'one_photo'
  | 'no_price'
  | 'no_title'
  | 'long_title'
  | 'no_category'
  | 'no_part_number'
  | 'no_description';

export const FLAG_LABELS: Record<Flag, string> = {
  no_photo: 'No photo',
  one_photo: 'Only 1 photo',
  no_price: 'No price',
  no_title: 'No title',
  long_title: 'Title too long',
  no_category: 'No category',
  no_part_number: 'No part number',
  no_description: 'No description',
};

export function flagsOf(row: ReviewRow): Flag[] {
  const flags: Flag[] = [];
  if (row.photoCount === 0) flags.push('no_photo');
  else if (row.photoCount === 1) flags.push('one_photo');
  if (!(Number(String(row.price ?? '').replace(',', '.')) > 0)) flags.push('no_price');
  if (!row.title?.trim()) flags.push('no_title');
  else if (row.title.length > TITLE_MAX) flags.push('long_title');
  if (!row.categoryId?.trim()) flags.push('no_category');
  if (!row.mpn?.trim() && !row.oem?.trim()) flags.push('no_part_number');
  if (!row.hasDescription) flags.push('no_description');
  return flags;
}

export type RowView = 'all' | 'attention' | 'unreviewed' | 'follow_up' | 'reviewed' | Flag;

export function matchesView(row: ReviewRow, view: RowView): boolean {
  switch (view) {
    case 'all':
      return true;
    case 'attention':
      return flagsOf(row).length > 0;
    case 'unreviewed':
      return row.reviewStatus === null;
    case 'follow_up':
    case 'reviewed':
      return row.reviewStatus === view;
    default:
      return flagsOf(row).includes(view);
  }
}
