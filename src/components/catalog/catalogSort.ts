import type { SortMode } from '../../types/search';
import type { SortDirection } from '../ui/SortHeader';

/** Sortable catalog table columns (the serial `#` and checkbox columns are not). */
export type SortColumn =
  | 'sku'
  | 'image'
  | 'title'
  | 'team'
  | 'condition'
  | 'stock'
  | 'price'
  | 'date'
  | 'status'
  | 'ebay'
  // Intake view columns (Phase 3 slice 3f).
  | 'location'
  | 'validation'
  | 'enrichment'
  | 'fitments';

const SORT_MODES: Record<SortColumn, Record<SortDirection, SortMode>> = {
  sku: { asc: 'sku_asc', desc: 'sku_desc' },
  image: { asc: 'image_asc', desc: 'image_desc' },
  title: { asc: 'title_asc', desc: 'title_desc' },
  team: { asc: 'team_asc', desc: 'team_desc' },
  condition: { asc: 'condition_asc', desc: 'condition_desc' },
  stock: { asc: 'stock_asc', desc: 'stock_desc' },
  price: { asc: 'price_asc', desc: 'price_desc' },
  // Date Added: "ascending" = oldest first.
  date: { asc: 'oldest', desc: 'newest' },
  status: { asc: 'status_asc', desc: 'status_desc' },
  ebay: { asc: 'ebay_asc', desc: 'ebay_desc' },
  location: { asc: 'location_asc', desc: 'location_desc' },
  validation: { asc: 'validation_asc', desc: 'validation_desc' },
  enrichment: { asc: 'enrichment_asc', desc: 'enrichment_desc' },
  fitments: { asc: 'fitments_asc', desc: 'fitments_desc' },
};

/** Columns whose first click should show the biggest / newest values first. */
const DESC_FIRST = new Set<SortColumn>([
  'stock',
  'price',
  'date',
  'image',
  'status',
  'ebay',
  'validation',
  'enrichment',
  'fitments',
]);

/** Sorts that only make sense in the Intake view. */
export const INTAKE_SORT_COLUMNS: readonly SortColumn[] = ['location', 'validation', 'enrichment', 'fitments'];

export function isIntakeSort(mode: SortMode): boolean {
  return INTAKE_SORT_COLUMNS.some((c) => sortDirectionFor(mode, c) !== null);
}

export function sortDirectionFor(mode: SortMode, column: SortColumn): SortDirection | null {
  if (SORT_MODES[column].asc === mode) return 'asc';
  if (SORT_MODES[column].desc === mode) return 'desc';
  return null;
}

/** Click behaviour: unsorted → default direction, then flip on every further click. */
export function nextSortMode(mode: SortMode, column: SortColumn): SortMode {
  const current = sortDirectionFor(mode, column);
  const next: SortDirection = current
    ? current === 'asc' ? 'desc' : 'asc'
    : DESC_FIRST.has(column) ? 'desc' : 'asc';
  return SORT_MODES[column][next];
}
