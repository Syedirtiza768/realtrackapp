export const PIM_STOCK_SOURCES = [
  'blackline',
  'owned_new',
  'donor_600',
  'new_vendor',
  'used_vendor',
] as const;
export const PIM_PRODUCTION_TYPES = ['studio', 'catalog'] as const;
export const PIM_PART_CLASSES = ['engine', 'bumper', 'other'] as const;
export const PIM_ENGINE_CONDITIONS = ['ENG OK', 'ENG WD', 'ENG PO'] as const;
export const PIM_REVIEW_STATES = ['pending', 'submitted', 'approved'] as const;

export type PimStockSource = (typeof PIM_STOCK_SOURCES)[number];
export type PimProductionType = (typeof PIM_PRODUCTION_TYPES)[number];
export type PimPartClass = (typeof PIM_PART_CLASSES)[number];
export type PimEngineCondition = (typeof PIM_ENGINE_CONDITIONS)[number];
export type PimReviewState = (typeof PIM_REVIEW_STATES)[number];

export function isPimDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
