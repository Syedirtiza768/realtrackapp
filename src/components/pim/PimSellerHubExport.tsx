import { useState } from 'react';
import { Store } from 'lucide-react';
import { downloadPimCsv, pimApi } from '../../lib/pimApi';

/**
 * "Export for eBay Seller Hub": a zip of upload-ready CSV files (Action=Add,
 * eBay Motors) with every item specific, full-size photo URLs and one vehicle
 * compatibility row per year, plus a per-SKU report. Backend:
 * GET /api/pim/products/export-ebay.zip (pim-ebay-export.ts).
 */
export default function PimSellerHubExport({ filters, selectedIds, total, buttonClass }: {
  filters: Record<string, string>;
  selectedIds: string[];
  total: number | null;
  buttonClass: string;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<'all' | 'selected'>('all');
  const [form, setForm] = useState({
    location: 'Dubai',
    country: 'AE',
    shippingProfile: '',
    returnProfile: '',
    paymentProfile: '',
    fitment: true,
    skipProblems: true,
    zeroQtyAsOne: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const useSelected = scope === 'selected' && selectedIds.length > 0;
  const tooMany = useSelected && selectedIds.length > 1000;

  async function run() {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const params: Record<string, string> = {
        ...(useSelected ? {} : filters),
        ...(useSelected ? { ids: selectedIds.join(',') } : {}),
        location: form.location.trim(),
        country: form.country.trim().toUpperCase(),
        shippingProfile: form.shippingProfile.trim(),
        returnProfile: form.returnProfile.trim(),
        paymentProfile: form.paymentProfile.trim(),
        fitment: String(form.fitment),
        skipProblems: String(form.skipProblems),
        zeroQtyAsOne: String(form.zeroQtyAsOne),
      };
      delete params.page;
      delete params.pageSize;
      delete params.sort;
      delete params.view;
      delete params.product;
      await downloadPimCsv(pimApi.sellerHubUrl(params));
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setBusy(false);
    }
  }

  const field = 'mt-1 block w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900';
  return (
    <div className="relative">
      <button type="button" className={buttonClass} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Store size={14} aria-hidden="true" />
        Export for eBay Seller Hub
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Export for eBay Seller Hub"
          className="absolute right-0 z-30 mt-2 w-[22rem] space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <p className="text-slate-600 dark:text-slate-300">
            A zip of Seller Hub upload files (Add, eBay Motors, USD) with all item specifics, photo URLs and one
            compatibility row per vehicle year, plus a report of what was left out and why.
          </p>
          <fieldset className="space-y-1">
            <legend className="font-medium">Products</legend>
            <label className="flex items-center gap-2">
              <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />
              All matching the filters{total !== null ? ` (${total.toLocaleString()})` : ''}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={scope === 'selected'} disabled={!selectedIds.length} onChange={() => setScope('selected')} />
              Selected rows ({selectedIds.length.toLocaleString()})
            </label>
          </fieldset>
          <div className="grid grid-cols-[1fr_5rem] gap-2">
            <label className="block font-medium">Item location
              <input className={field} value={form.location} maxLength={45} onChange={(e) => set('location', e.target.value)} />
            </label>
            <label className="block font-medium">Country
              <input className={field} value={form.country} maxLength={2} onChange={(e) => set('country', e.target.value.toUpperCase())} />
            </label>
          </div>
          <label className="block font-medium">Shipping policy name
            <input className={field} value={form.shippingProfile} maxLength={80} placeholder="Leave empty to set in Seller Hub" onChange={(e) => set('shippingProfile', e.target.value)} />
          </label>
          <label className="block font-medium">Return policy name
            <input className={field} value={form.returnProfile} maxLength={80} onChange={(e) => set('returnProfile', e.target.value)} />
          </label>
          <label className="block font-medium">Payment policy name
            <input className={field} value={form.paymentProfile} maxLength={80} onChange={(e) => set('paymentProfile', e.target.value)} />
          </label>
          <div className="space-y-1">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.fitment} onChange={(e) => set('fitment', e.target.checked)} />
              Vehicle compatibility rows (up to 3,000 per listing)
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.skipProblems} onChange={(e) => set('skipProblems', e.target.checked)} />
              Leave out products eBay would reject
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.zeroQtyAsOne} onChange={(e) => set('zeroQtyAsOne', e.target.checked)} />
              List out-of-stock products with quantity 1
            </label>
          </div>
          {tooMany ? <p className="text-red-600 dark:text-red-400">Select at most 1,000 rows, or export all matching the filters.</p> : null}
          {error ? <p role="alert" className="text-red-600 dark:text-red-400">{error}</p> : null}
          {done ? <p role="status" className="text-emerald-700 dark:text-emerald-300">Downloaded. Open the report and README in the zip before uploading.</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setOpen(false)}>Close</button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              disabled={busy || tooMany || !/^[A-Za-z]{2}$/.test(form.country)}
              onClick={run}
            >
              {busy ? 'Building files…' : 'Download zip'}
            </button>
          </div>
          {busy ? <p className="text-xs text-slate-500">Large exports take a few minutes; keep this tab open.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
