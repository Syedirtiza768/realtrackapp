import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Info, Loader2, Pencil, X } from 'lucide-react';

/**
 * Bulk price / category / status edit for the Catalog selection.
 *
 * Replaces the separate Bulk Actions page (retired 2026-12-19, Phase 3 slice 1,
 * docs/audits/2026-12-19-phase3-plan.md). It works on any selection, not just
 * the first 100 rows, and the % markup / markdown is computed by the backend per
 * listing (`priceAdjust`). All of these change Omni's listing records only; live
 * eBay listings are changed from Published Listings or by publishing again.
 */
export type BulkEditKind = 'price' | 'category' | 'status';

export type BulkEditRequest =
  | { changes: Record<string, unknown>; priceAdjust?: undefined; summary: string }
  | { changes: Record<string, never>; priceAdjust: { mode: 'markup' | 'markdown'; percentage: number }; summary: string };

const STATUSES = [
  { value: 'draft', label: 'Draft' },
  { value: 'active', label: 'Active' },
  { value: 'ended', label: 'Ended' },
  { value: 'archived', label: 'Archived' },
];

const input =
  'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100';
const primary =
  'inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50';

export default function CatalogBulkEditPanel({
  kind,
  count,
  processing,
  onKindChange,
  onApply,
  onClose,
}: {
  kind: BulkEditKind;
  count: number;
  processing: boolean;
  onKindChange: (kind: BulkEditKind) => void;
  onApply: (request: BulkEditRequest) => void;
  onClose: () => void;
}) {
  const [priceMode, setPriceMode] = useState<'set' | 'markup' | 'markdown'>('set');
  const [priceValue, setPriceValue] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const items = `${count} item${count === 1 ? '' : 's'}`;

  const applyPrice = () => {
    const num = parseFloat(priceValue);
    if (!Number.isFinite(num) || num <= 0) return;
    if (priceMode === 'set') {
      onApply({ changes: { startPrice: num.toFixed(2) }, summary: `Price set to ${num.toFixed(2)}` });
    } else {
      onApply({
        changes: {},
        priceAdjust: { mode: priceMode, percentage: num },
        summary: `${priceMode === 'markup' ? 'Marked up' : 'Marked down'} ${num}%`,
      });
    }
  };

  return (
    <div className="mb-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-sm dark:bg-slate-800" role="tablist" aria-label="Bulk edit">
          {(['price', 'category', 'status'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => onKindChange(k)}
              className={`rounded-md px-3 py-1 capitalize ${kind === k ? 'bg-white font-medium text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'}`}
            >
              {k}
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose} aria-label="Close bulk edit" className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
          <X size={16} />
        </button>
      </div>

      {kind === 'price' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-sm">
            {([
              ['set', 'Set price', Pencil],
              ['markup', 'Markup %', ArrowUpRight],
              ['markdown', 'Markdown %', ArrowDownRight],
            ] as const).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setPriceMode(mode)}
                aria-pressed={priceMode === mode}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 ${priceMode === mode ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/40 dark:text-blue-200' : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}
              >
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="number"
              step="0.01"
              min="0.01"
              aria-label={priceMode === 'set' ? 'New price' : 'Percentage'}
              value={priceValue}
              onChange={(e) => setPriceValue(e.target.value)}
              placeholder={priceMode === 'set' ? 'New price, e.g. 49.99' : 'Percent, e.g. 10'}
              className={`${input} max-w-[14rem]`}
            />
            <button type="button" onClick={applyPrice} disabled={processing || !(parseFloat(priceValue) > 0)} className={primary}>
              {processing && <Loader2 size={14} className="animate-spin" />} Apply to {items}
            </button>
          </div>
        </div>
      )}

      {kind === 'category' && (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              eBay category ID
              <input value={categoryId} onChange={(e) => setCategoryId(e.target.value)} placeholder="e.g. 33559" className={`${input} mt-1`} />
            </label>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Category name (optional)
              <input value={categoryName} onChange={(e) => setCategoryName(e.target.value)} placeholder="e.g. Turbochargers" className={`${input} mt-1`} />
            </label>
          </div>
          <button
            type="button"
            disabled={processing || (!categoryId.trim() && !categoryName.trim())}
            onClick={() => {
              const changes: Record<string, unknown> = {};
              if (categoryId.trim()) changes.categoryId = categoryId.trim();
              if (categoryName.trim()) changes.categoryName = categoryName.trim();
              onApply({ changes, summary: `Category set to ${categoryId.trim() || categoryName.trim()}` });
            }}
            className={primary}
          >
            {processing && <Loader2 size={14} className="animate-spin" />} Apply to {items}
          </button>
        </div>
      )}

      {kind === 'status' && (
        <div className="flex flex-wrap gap-2">
          {STATUSES.map((s) => (
            <button
              key={s.value}
              type="button"
              disabled={processing}
              onClick={() => onApply({ changes: { status: s.value }, summary: `Status set to ${s.label}` })}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Set {items} to {s.label}
            </button>
          ))}
        </div>
      )}

      <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500 dark:text-slate-400">
        <Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
        Changes Omni&apos;s records only. Live eBay listings keep their price, category and status until you
        publish again or change them in Published Listings. Status here does not publish or end anything on eBay.
      </p>
    </div>
  );
}
