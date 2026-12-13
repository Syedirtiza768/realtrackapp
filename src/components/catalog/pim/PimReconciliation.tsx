import { useEffect, useState, type FormEvent } from 'react';
import { fetchWithAuth } from '../../../lib/authApi';
import { PrimaryButton, btn } from '../../stock/stockUi';
import { PimSelect, cell, field, panel } from './pimUi';
import PimDraftBatches from './PimDraftBatches';

type Store = { storeId: string; name: string; lastSyncedAt: string | null; syncStatus: string };
type MirrorMatch = { itemId: string | null; status: string; marketplace: string; price: string | null; currency: string };
type Reconciliation = {
  mirrored: number;
  incoming: number;
  uniqueIncoming: number;
  overlappingSkus: number;
  mirrorRowsWithoutIncomingSku: number;
  statusCounts: Array<{ status: string; count: number }>;
  rows: Array<{ sku: string; incomingCount: number; matches: MirrorMatch[] }>;
};

const SKU_HEADERS = ['sku', 'custom label', 'custom label (sku)', 'customlabelsku'];
const LIMIT = 25000;

export default function PimReconciliation({ org }: { org: string }) {
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState('');
  const [keys, setKeys] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Reconciliation | null>(null);
  const [onlyReview, setOnlyReview] = useState(false);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetchWithAuth<{ items: Store[] }>(`/api/published-listings/stores?${new URLSearchParams({ organizationId: org })}`,
      { signal: controller.signal }).then((result) => setStores(result.items)).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [org]);

  async function compare(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setPreview(null);
    setError('');
    setPage(0);
    try {
      let skus: string[];
      if (file) {
        if (file.size > 20 * 1024 * 1024) throw new Error('Choose a sheet under 20 MB or paste the SKU column.');
        const xlsx = await import('xlsx');
        const book = xlsx.read(await file.arrayBuffer(), { type: 'array', raw: true, sheetRows: LIMIT + 2 });
        const sheet = book.Sheets[book.SheetNames[0]];
        if (!sheet) throw new Error('The workbook has no sheets.');
        const rows = xlsx.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '' });
        const [headers, ...data] = rows;
        const skuIndex = headers?.findIndex((header) => SKU_HEADERS.includes(String(header).trim().toLowerCase())) ?? -1;
        if (skuIndex < 0) throw new Error('The first sheet must have a SKU or Custom Label column.');
        skus = data.map((row) => String(row[skuIndex] ?? '').trim()).filter(Boolean);
      } else {
        skus = keys.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (SKU_HEADERS.includes(skus[0]?.toLowerCase())) skus.shift();
      }
      if (!skus.length || skus.length > LIMIT) throw new Error('Enter between 1 and 25,000 SKUs.');
      if (skus.some((sku) => sku.length > 160)) throw new Error('SKU values can be at most 160 characters.');
      const result = await fetchWithAuth<Reconciliation>('/api/published-listings/pim-reconciliation', {
        method: 'POST', body: JSON.stringify({ organizationId: org, storeId, skus }),
      });
      setPreview(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function download(result: Reconciliation) {
    try {
      const xlsx = await import('xlsx');
      const rows = result.rows.flatMap(({ sku, incomingCount, matches }) => matches.length
        ? matches.map((match) => [sku, incomingCount, matches.length, match.itemId, match.status, match.marketplace, match.price, match.currency])
        : [[sku, incomingCount, 0]]);
      const book = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
        ['SKU', 'Incoming rows', 'Mirror matches', 'eBay item ID', 'Status', 'Marketplace', 'Price', 'Currency'],
        ...rows,
      ]), 'Comparison');
      xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
        ['Mirrored listings', result.mirrored],
        ['Incoming rows', result.incoming],
        ['Unique incoming SKUs', result.uniqueIncoming],
        ['Overlapping SKUs', result.overlappingSkus],
        ['Mirror rows without an incoming SKU', result.mirrorRowsWithoutIncomingSku],
        ...result.statusCounts.map(({ status, count }) => [status, count]),
      ]), 'Store summary');
      xlsx.writeFile(book, 'pim-store-reconciliation.xlsx');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const store = stores.find((entry) => entry.storeId === storeId);
  const visibleRows = preview?.rows.filter((row) => !onlyReview || row.matches.length > 0 || row.incomingCount > 1) ?? [];
  return <div className="space-y-4"><section className={`${panel} space-y-4`}>
    <h3 className="font-semibold">eBay store reconciliation</h3>
    <p className="text-sm text-slate-600 dark:text-slate-400">Review exact SKU overlaps against the store mirror. Confirm physical identity, status, price and fees before planning replacement.</p>
    <form onSubmit={compare} className="space-y-3">
      <PimSelect label="eBay store" options={Object.fromEntries(stores.map((entry) => [entry.storeId, entry.name]))} value={storeId}
        onChange={(value) => { setStoreId(value); setPreview(null); }} blank="Choose a store" disabled={busy} />
      {store && <p className="text-sm">Mirror health {store.syncStatus}. Last synced {store.lastSyncedAt ? new Date(store.lastSyncedAt).toLocaleString() : 'unknown'}.</p>}
      <label className="block text-sm font-medium">Upload a CSV or XLSX with a SKU column
        <input className={field} type="file" accept=".csv,.xlsx" disabled={busy}
          onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); }} />
      </label>
      {!file && <label className="block text-sm font-medium">Paste SKUs, one per line
        <textarea className={field} value={keys} rows={4} disabled={busy}
          onChange={(event) => { setKeys(event.target.value); setPreview(null); }} />
      </label>}
      <PrimaryButton type="submit" disabled={busy || !storeId || (!file && !keys.trim())}>{busy ? 'Comparing…' : 'Compare with mirror'}</PrimaryButton>
    </form>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {preview && <>
      <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-3 text-sm dark:border-slate-700" aria-live="polite">
        <strong>{preview.overlappingSkus.toLocaleString()} overlapping SKUs</strong>
        <span>{preview.incoming.toLocaleString()} incoming rows</span>
        <span>{preview.uniqueIncoming.toLocaleString()} unique SKUs</span>
        <span>{preview.mirrored.toLocaleString()} mirrored rows</span>
        <span>{preview.mirrorRowsWithoutIncomingSku.toLocaleString()} mirror rows without an incoming SKU</span>
        <button className={btn} onClick={() => void download(preview)}>Download comparison</button>
      </div>
      <p className="text-sm">{preview.statusCounts.map(({ status, count }) => `${count.toLocaleString()} ${status}`).join(' · ')}</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyReview}
        onChange={(event) => { setOnlyReview(event.target.checked); setPage(0); }} /> Show overlaps and repeated incoming SKUs</label>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr>{['SKU', 'Incoming rows', 'Mirror matches'].map((value) => <th key={value} className={cell}>{value}</th>)}</tr></thead>
          <tbody>{visibleRows.slice(page * 25, page * 25 + 25).map((row) => <tr key={row.sku} className="border-t border-slate-200 dark:border-slate-700">
            <td className={cell}>{row.sku}</td><td className={cell}>{row.incomingCount}</td>
            <td className={cell}>{row.matches.length ? row.matches.map((match, index) => <div key={index}>
              {match.itemId ?? 'No item ID'} · {match.marketplace} · {match.status} {match.price ? `· ${match.currency} ${match.price}` : ''}
            </div>) : 'No match in mirror'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="flex gap-2">
        <button className={btn} disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button className={btn} disabled={(page + 1) * 25 >= visibleRows.length} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </>}
  </section>
    {store && <PimDraftBatches key={storeId} org={org} storeId={storeId} skus={preview?.rows.map((row) => row.sku) ?? null} />}
  </div>;
}
