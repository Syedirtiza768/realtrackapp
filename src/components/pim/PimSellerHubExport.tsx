import { useEffect, useState } from 'react';
import { Store } from 'lucide-react';
import { downloadPimCsv, pimApi, type PimSellerHubStore } from '../../lib/pimApi';

/**
 * "Export for eBay Seller Hub": a zip of upload-ready CSV files (Action=Add,
 * eBay Motors) with every item specific, full-size photo URLs and one vehicle
 * compatibility row per year, plus a per-SKU report. The connected store is
 * chosen here, the same way as in the catalogue publish dialog; each listing's
 * shipping, return and payment policy is the one already stored for it on
 * that store. Backend: GET /api/pim/products/export-ebay.zip (pim.service.ts)
 * and GET /api/pim/export/stores.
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
    storeId: '',
    policyFallback: false,
    fitment: true,
    skipProblems: true,
    zeroQtyAsOne: false,
  });
  const [stores, setStores] = useState<PimSellerHubStore[] | null>(null);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const useSelected = scope === 'selected' && selectedIds.length > 0;
  const tooMany = useSelected && selectedIds.length > 1000;
  const chosen = stores?.find((s) => s.id === form.storeId) ?? null;

  useEffect(() => {
    if (!open || stores !== null) return;
    let cancelled = false;
    pimApi
      .sellerHubStores()
      .then((list) => {
        if (!cancelled) setStores(list);
      })
      .catch((e) => {
        if (!cancelled) setStoresError(e instanceof Error ? e.message : 'Could not load the stores.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, stores]);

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
        storeId: form.storeId,
        policyFallback: String(form.policyFallback),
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
          className="absolute right-0 z-30 mt-2 w-[24rem] space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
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
          <label className="block font-medium">eBay store
            <select
              className={field}
              value={form.storeId}
              disabled={!stores}
              onChange={(e) => set('storeId', e.target.value)}
            >
              <option value="">{stores ? 'Choose a connected store' : 'Loading stores…'}</option>
              {(stores ?? []).map((s) => (
                <option key={s.id} value={s.id} disabled={!s.usable}>
                  {s.name}{s.marketplaceId ? ` (${s.marketplaceId})` : ''}{s.usable ? '' : ' — not usable'}
                </option>
              ))}
            </select>
          </label>
          {storesError ? <p role="alert" className="text-red-600 dark:text-red-400">{storesError}</p> : null}
          {chosen && !chosen.usable ? (
            <p className="text-red-600 dark:text-red-400">{chosen.reason}</p>
          ) : null}
          <div className="rounded-md bg-slate-50 p-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            Each listing&apos;s shipping, return and payment policy is the one already stored for it on this store:
            the store override, then the catalogue profile. A listing with none stored is left out and listed in the report.
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.policyFallback} onChange={(e) => set('policyFallback', e.target.checked)} />
            For listings with none stored, use this store&apos;s default policy
          </label>
          <div className="grid grid-cols-[1fr_5rem] gap-2">
            <label className="block font-medium">Item location
              <input className={field} value={form.location} maxLength={45} onChange={(e) => set('location', e.target.value)} />
            </label>
            <label className="block font-medium">Country
              <input className={field} value={form.country} maxLength={2} onChange={(e) => set('country', e.target.value.toUpperCase())} />
            </label>
          </div>
          <div className="space-y-1">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.fitment} onChange={(e) => set('fitment', e.target.checked)} />
              Vehicle compatibility rows (up to 2,999 per listing)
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
              disabled={busy || tooMany || !chosen?.usable || !/^[A-Za-z]{2}$/.test(form.country)}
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
