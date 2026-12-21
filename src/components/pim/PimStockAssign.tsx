import { useEffect, useState } from 'react';
import { Tags } from 'lucide-react';
import { pimApi, type PimFilters, type PimStockSource } from '../../lib/pimApi';
import { fmtInt, inputClass, primaryButtonClass } from './pimShared';

const NEW_VENDOR = '__new__';
const NO_VENDOR = '';
const CLEAR_SOURCE = '__clear__';

/**
 * "Set source / vendor": gives the ticked rows, or every product matching the
 * current filters, a stock source and a vendor under it (a new vendor name is
 * created on the spot), or clears both. Backend: POST /api/pim/products/stock-source.
 * A filtered change sends the count shown, so the server refuses it when the
 * list has changed since.
 */
export default function PimStockAssign({
  sources,
  filters,
  selectedIds,
  total,
  buttonClass,
  onDone,
  align = 'left',
}: {
  sources: PimStockSource[];
  filters: PimFilters;
  selectedIds: string[];
  total: number | null;
  buttonClass: string;
  onDone: (message: string) => void;
  /** Which edge of the button the panel lines up with. */
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const hasFilters = Object.keys(filters).length > 0;
  const [scope, setScope] = useState<'selected' | 'all'>(selectedIds.length > 0 ? 'selected' : 'all');
  const [source, setSource] = useState('');
  const [vendor, setVendor] = useState(NO_VENDOR);
  const [newVendor, setNewVendor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // With rows ticked the choice starts on them; without, only the filtered set is possible.
  useEffect(() => {
    if (!open) return;
    setScope(selectedIds.length > 0 ? 'selected' : 'all');
    setError(null);
  }, [open, selectedIds.length]);

  const chosen = sources.find((s) => s.name === source) ?? null;
  const clearing = source === CLEAR_SOURCE;
  const useSelected = scope === 'selected' && selectedIds.length > 0;
  const count = useSelected ? selectedIds.length : (total ?? 0);
  const canApply =
    !busy &&
    source !== '' &&
    count > 0 &&
    (useSelected || hasFilters) &&
    (vendor !== NEW_VENDOR || newVendor.trim() !== '');

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const vendorName = clearing ? null : vendor === NEW_VENDOR ? newVendor.trim() : vendor || null;
      const out = await pimApi.assignStock(
        useSelected ? { ids: selectedIds } : { filters, expectedCount: total ?? 0 },
        clearing ? null : source,
        vendorName,
      );
      setOpen(false);
      setSource('');
      setVendor(NO_VENDOR);
      setNewVendor('');
      const noun = out.updated === 1 ? 'product' : 'products';
      onDone(
        clearing
          ? `Cleared the source of ${fmtInt(out.updated)} ${noun}.`
          : `${fmtInt(out.updated)} ${noun} set to ${out.source}${out.vendor ? ` / ${out.vendor}` : ''}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative">
      <button type="button" className={buttonClass} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Tags size={14} aria-hidden="true" />
        Set source / vendor
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Set source and vendor"
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} z-30 mt-2 w-[22rem] max-w-[90vw] space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900`}
        >
          <fieldset className="space-y-1">
            <legend className="font-medium">Products</legend>
            {selectedIds.length > 0 ? (
              <label className="flex items-center gap-2">
                <input type="radio" checked={scope === 'selected'} onChange={() => setScope('selected')} />
                {selectedIds.length === 1 ? 'The ticked row' : `The ${fmtInt(selectedIds.length)} ticked rows`}
              </label>
            ) : null}
            <label className="flex items-center gap-2">
              <input
                type="radio"
                checked={scope === 'all' || selectedIds.length === 0}
                disabled={!hasFilters}
                onChange={() => setScope('all')}
              />
              <span className={hasFilters ? '' : 'text-slate-400'}>
                All matching the filters{total !== null ? ` (${fmtInt(total)})` : ''}
              </span>
            </label>
            {!hasFilters && selectedIds.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Tick rows or narrow the list with a filter first.
              </p>
            ) : null}
          </fieldset>

          <label className="block space-y-1">
            <span className="font-medium">Source</span>
            <select
              className={`${inputClass} w-full`}
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setVendor(NO_VENDOR);
                setNewVendor('');
              }}
            >
              <option value="">Choose…</option>
              {sources.map((s) => (
                <option key={s.id} value={s.name}>
                  {s.name}
                </option>
              ))}
              <option value={CLEAR_SOURCE}>Clear (back to automatic)</option>
            </select>
          </label>

          {chosen ? (
            <label className="block space-y-1">
              <span className="font-medium">Vendor</span>
              <select className={`${inputClass} w-full`} value={vendor} onChange={(e) => setVendor(e.target.value)}>
                <option value={NO_VENDOR}>No vendor</option>
                {chosen.vendors.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name}
                  </option>
                ))}
                <option value={NEW_VENDOR}>New vendor…</option>
              </select>
              {vendor === NEW_VENDOR ? (
                <input
                  className={`${inputClass} w-full`}
                  value={newVendor}
                  maxLength={120}
                  placeholder={`Name of the new ${chosen.name} vendor`}
                  onChange={(e) => setNewVendor(e.target.value)}
                  autoFocus
                />
              ) : null}
            </label>
          ) : null}

          {error ? <p className="text-red-600 dark:text-red-400">{error}</p> : null}
          <div className="flex items-center gap-3">
            <button type="button" className={primaryButtonClass} disabled={!canApply} onClick={apply}>
              {busy ? 'Saving…' : `Apply to ${fmtInt(count)} ${count === 1 ? 'product' : 'products'}`}
            </button>
            <button type="button" className="text-slate-600 underline-offset-2 hover:underline dark:text-slate-300" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
