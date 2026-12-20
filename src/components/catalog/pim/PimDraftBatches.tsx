import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePermissions } from '../../../hooks/usePermissions';
import { toProxyUrl } from '../../../lib/imageUrl';
import { Drawer, PrimaryButton, btn } from '../../stock/stockUi';
import { pimRead, pimWrite, REVIEW } from './pimApi';
import { PimSelect, cell, field, link, panel } from './pimUi';

type Batch = { id: string; createdAt: string; incomingCount: number; stagedCount: number };
type Draft = {
  id: string;
  stagedSku: string;
  sku: string | null;
  title: string;
  price: string | null;
  firstPhoto: string | null;
  disposition: 'pending' | 'reviewed' | 'excluded';
  note: string | null;
  inspection: keyof typeof REVIEW;
  version: string;
};
type DraftPage = { items: Draft[]; hasMore: boolean; pageSize: number };
type DraftSales = {
  windowDays: number;
  rows: Array<{ currency: string; observations: number; min: string; median: string; max: string; latestOrderAt: string }>;
};
const DISPOSITIONS = { pending: 'Pending', reviewed: 'Reviewed', excluded: 'Excluded' };

export default function PimDraftBatches({ org, storeId, skus }: { org: string; storeId: string; skus: string[] | null }) {
  const { has } = usePermissions();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatchId] = useState('');
  const [page, setPage] = useState<DraftPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [disposition, setDisposition] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [sales, setSales] = useState<DraftSales | null>(null);
  const [salesError, setSalesError] = useState('');
  const path = `stores/${storeId}/drafts`;
  const canEdit = has('catalog.update');
  const canViewSales = has('orders.view');

  useEffect(() => {
    const controller = new AbortController();
    pimRead<Batch[]>(path, org, {}, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setBatches(value); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [path, org, version]);

  useEffect(() => {
    if (!batchId) return;
    const controller = new AbortController();
    pimRead<DraftPage>(`${path}/${batchId}`, org, { offset: String(offset), disposition }, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setPage(value); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [org, path, batchId, offset, disposition, version]);

  useEffect(() => {
    if (!canViewSales || !draft || draft.sku !== draft.stagedSku) return;
    const controller = new AbortController();
    pimRead<DraftSales>(`${path}/${batchId}/${draft.id}/sales`, org, {}, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setSales(value); })
      .catch((err) => { if (!controller.signal.aborted) setSalesError(err.message); });
    return () => controller.abort();
  }, [batchId, canViewSales, draft, org, path]);

  function openBatch(id: string) {
    setPage(null);
    setBatchId(id);
    setOffset(0);
    setDisposition('');
    setError('');
  }

  async function stage() {
    if (!skus) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await pimWrite<{ id: string; stagedCount: number }>(path, org, 'POST', { skus });
      openBatch(result.id);
      setMessage(`${result.stagedCount.toLocaleString()} of ${skus.length.toLocaleString()} unique incoming SKUs staged from PIM.`);
      setVersion((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save(review: 'reviewed' | 'excluded') {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      await pimWrite(`${path}/${batchId}/${draft.id}`, org, 'PATCH', { disposition: review, note, version: draft.version });
      setDraft(null);
      setVersion((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className={`${panel} space-y-3`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Store draft review</h3>
      {canEdit && <PrimaryButton type="button" disabled={!skus?.length || busy} onClick={() => void stage()}>Stage compared SKUs</PrimaryButton>}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <PimSelect label="Draft batch" options={Object.fromEntries(batches.map((batch) => [
        batch.id, `${new Date(batch.createdAt).toLocaleString()} · ${batch.stagedCount.toLocaleString()} drafts`,
      ]))} value={batchId} onChange={openBatch} blank="Choose a batch" disabled={busy} />
      {batchId && <PimSelect label="Disposition" options={DISPOSITIONS} value={disposition}
        onChange={(value) => { setPage(null); setDisposition(value); setOffset(0); }} />}
    </div>
    {error && !draft && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {batchId && page && <>
      <div className="overflow-x-auto"><table className="w-full min-w-[38rem] text-sm">
        <thead><tr>{['First photo', 'Part', 'Price', 'Inspection', 'Disposition', ''].map((heading) => <th className={cell} key={heading}>{heading}</th>)}</tr></thead>
        <tbody>{page.items.map((row) => <tr key={row.id} className="border-t border-slate-200 dark:border-slate-700">
          <td className={cell}>{row.firstPhoto && /^https?:\/\//i.test(row.firstPhoto)
            ? <img className="h-12 w-12 rounded object-cover" src={toProxyUrl(row.firstPhoto)} alt="" loading="lazy" />
            : 'Missing'}</td>
          <td className={cell}>
            <Link className={link} to={`/auto-parts/catalog/products/${row.id}`}>{row.title}</Link>
            <div>{row.stagedSku}{row.stagedSku !== row.sku && <span className="ml-2 text-amber-700 dark:text-amber-300">Catalog SKU changed</span>}</div>
          </td>
          <td className={cell}>{row.price ?? '—'}</td>
          <td className={cell}>{REVIEW[row.inspection]}</td>
          <td className={cell}>{DISPOSITIONS[row.disposition]}</td>
          <td className={cell}><button type="button" className={btn} onClick={() => {
            setError('');
            setNote(row.note ?? '');
            setSales(null);
            setSalesError('');
            setDraft(row);
          }}>Open draft</button></td>
        </tr>)}</tbody>
      </table></div>
      {!page.items.length && <p className="text-sm">No drafts in this view.</p>}
      <div className="flex gap-2">
        <button type="button" className={btn} disabled={!offset} onClick={() => setOffset(Math.max(0, offset - page.pageSize))}>Previous</button>
        <button type="button" className={btn} disabled={!page.hasMore} onClick={() => setOffset(offset + page.pageSize)}>Next</button>
      </div>
    </>}
    {draft && <Drawer title="Store draft" subtitle={draft.title} onClose={() => setDraft(null)}>
      <div className="space-y-3 text-sm">
        {draft.firstPhoto && /^https?:\/\//i.test(draft.firstPhoto) && <img className="max-h-56 rounded object-contain" src={toProxyUrl(draft.firstPhoto)} alt="First listing photo" />}
        <p>Catalog price {draft.price ?? 'unrecorded'} · {DISPOSITIONS[draft.disposition]}</p>
        {canViewSales && draft.sku === draft.stagedSku && <section className="space-y-1">
          <h4 className="font-semibold">Recorded eBay sales for this SKU</h4>
          {salesError && <p role="alert" className="text-red-700 dark:text-red-300">{salesError}</p>}
          {!salesError && !sales && <p role="status">Checking store order history…</p>}
          {sales && !sales.rows.length && <p>No qualifying sales in this store’s imported orders in the last {sales.windowDays} days.</p>}
          {sales && sales.rows.length > 0 && <>
            <p>Single-unit orders in this store over the last {sales.windowDays} days.</p>
            <ul className="list-disc pl-5">{sales.rows.map((row) => <li key={row.currency}>
              {row.currency} {row.median} median, {row.min}–{row.max} range across {row.observations} order {row.observations === 1 ? 'line' : 'lines'}.
              Latest {new Date(row.latestOrderAt).toLocaleDateString()}.
            </li>)}</ul>
          </>}
        </section>}
        {has('ebay.publish') && <Link className={link} to={`/auto-parts/catalog/products/${draft.id}?publish=1&storeId=${encodeURIComponent(storeId)}`}>Validate against selected store</Link>}
        <label className="block font-medium">Review notes
          <textarea className={field} rows={4} value={note} disabled={!canEdit || busy} maxLength={1200}
            placeholder="Record price evidence, first-photo findings or why this SKU should be excluded." onChange={(event) => setNote(event.target.value)} />
        </label>
        {canEdit && <div className="flex gap-2">
          <PrimaryButton type="button" disabled={busy || !note.trim() || draft.stagedSku !== draft.sku} onClick={() => void save('reviewed')}>Mark reviewed</PrimaryButton>
          <button type="button" className={btn} disabled={busy || !note.trim()} onClick={() => void save('excluded')}>Exclude from draft batch</button>
        </div>}
        {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      </div>
    </Drawer>}
  </section>;
}
