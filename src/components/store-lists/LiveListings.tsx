import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DollarSign, Hash, Image, Pencil, RefreshCw, RotateCcw, ScrollText, XCircle, type LucideIcon } from 'lucide-react';
import { Badge, Empty, Notice, Thumb, btn, card, fmtDate, fmtDay, fmtMoney, td, th, useAction, useLoad } from '../stock/stockUi';
import StoreFilters, { LIVE_FILTERS, LIVE_SORTS } from './StoreFilters';
import { LiveBulkPanel, LiveEditPanel, listings, type BulkAction, type Chosen } from './LivePanels';
import { LIVE_ACTION_LABEL, marketplace, storeListApi, type LiveChange, type LiveListing, type StoreListStore } from './storeListApi';
import { currentWorkspace } from './storeWorkspace';

type Props = {
  org: string;
  store: StoreListStore;
  canSell: boolean;
  filters: Record<string, string>;
  onFilters: (next: Record<string, string | undefined>) => void;
  /** More things to do with the chosen listings, such as a sale or an ad campaign. */
  extraTools?: Array<{ label: string; icon: LucideIcon; onPick: (items: Chosen[]) => void }>;
};

export function Pager({ offset, pageSize, total, onChange }: { offset: number; pageSize: number; total: number; onChange: (offset: number) => void }) {
  if (total <= pageSize) return null;
  return (
    <div className="flex items-center gap-3 text-sm">
      <button type="button" className={btn} disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - pageSize))}>Previous</button>
      <span>{(offset + 1).toLocaleString()}–{Math.min(offset + pageSize, total).toLocaleString()} of {total.toLocaleString()}</span>
      <button type="button" className={btn} disabled={offset + pageSize >= total} onClick={() => onChange(offset + pageSize)}>Next</button>
    </div>
  );
}

const CHANGE_TONE = { queued: 'blue', running: 'blue', done: 'green', failed: 'red' } as const;
const CHANGE_LABEL = { queued: 'Waiting', running: 'Sending', done: 'Done', failed: 'Not changed' } as const;

/** Follows one batch until eBay has answered for every listing. */
export function BatchProgress({ org, store, batchId, onChanged }: { org: string; store: StoreListStore; batchId: string; onChanged: () => void }) {
  const { data, reload } = useLoad((signal) => storeListApi.liveChanges(org, store.storeId, batchId, signal), [org, store.storeId, batchId]);
  const open = data?.open ?? 1;
  const finished = (data?.done ?? 0) + (data?.failed ?? 0);
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(reload, 3000);
    return () => window.clearInterval(timer);
  }, [open, reload]);
  useEffect(() => { if (finished) onChanged(); }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  const failed = data.items.filter((i) => i.status === 'failed');
  const label = LIVE_ACTION_LABEL[data.items[0]?.action ?? 'edit'];
  return (
    <div role="status" className={`${card} space-y-2 text-sm`}>
      <p className="font-medium">{label}: {open ? `${finished.toLocaleString()} of ${(finished + open).toLocaleString()} finished` : `${listings(data.done)} done${data.failed ? `, ${data.failed.toLocaleString()} not changed` : ''}`}</p>
      {!open && !failed.length && data.items.length === 1 && data.items[0].result && <p className="text-slate-600 dark:text-slate-300">{data.items[0].result}</p>}
      {failed.length > 0 && <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-red-700 dark:text-red-300">{failed.map((f) => <li key={f.id}><strong>{f.sku ?? f.itemId}</strong>: {f.result}</li>)}</ul>}
    </div>
  );
}

const chosenOf = (l: LiveListing): Chosen => ({ itemId: l.itemId, sku: l.sku, title: l.title, imageUrl: l.imageUrl ?? l.catalogImage, price: l.price, currency: l.currency });

/** Every listing the store has on eBay, from Omni's synced copy, with all changes made from here. */
export default function LiveListings({ org, store, canSell, filters, onFilters, extraTools = [] }: Props) {
  // Catalogue links, catalogue filters and photo templates belong to Auto Parts.
  const auto = currentWorkspace() === 'auto-parts';
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Map<string, Chosen>>(new Map());
  const [editing, setEditing] = useState<LiveListing | null>(null);
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [batch, setBatch] = useState<string | null>(null);
  const key = JSON.stringify(filters);
  useEffect(() => { setOffset(0); setSelected(new Map()); }, [key]);
  const { data, error, loading, reload } = useLoad((signal) => storeListApi.live(org, store.storeId, { ...filters, offset }, signal), [org, store.storeId, key, offset]);
  const facets = useLoad((signal) => (auto ? storeListApi.facets(org, store.storeId, 'list', signal) : Promise.resolve(null)), [org, store.storeId, auto]).data;
  const action = useAction();
  const site = marketplace(store.marketplaceId);
  const ended = filters.status === 'ended';
  const items = data?.items ?? [];
  const allChecked = items.length > 0 && items.every((i) => selected.has(i.itemId));

  // Changes made by someone else, or before a reload, are followed too.
  useEffect(() => {
    if (!data?.changing || batch) return;
    const timer = window.setInterval(reload, 6000);
    return () => window.clearInterval(timer);
  }, [data?.changing, batch, reload]);

  const toggle = (l: LiveListing) => setSelected((cur) => {
    const next = new Map(cur);
    if (next.has(l.itemId)) next.delete(l.itemId); else next.set(l.itemId, chosenOf(l));
    return next;
  });
  const toggleAll = () => setSelected((cur) => {
    const next = new Map(cur);
    for (const l of items) if (allChecked) next.delete(l.itemId); else next.set(l.itemId, chosenOf(l));
    return next;
  });
  const queued = (batchId: string) => { setBatch(batchId); setSelected(new Map()); reload(); };
  async function readChosen() {
    const out = await action.run(() => storeListApi.changeLive(org, store.storeId, { itemIds: [...selected.keys()], action: 'refresh' }));
    if (out) queued(out.batchId);
  }
  async function readStore() {
    if (!window.confirm(`Read every ${store.storeName} listing from eBay again? This uses part of today's shared eBay allowance and can take a while.`)) return;
    await action.run(() => storeListApi.refreshLive(org, store.storeId), (r) => `Reading the whole store from eBay (about ${r.calls.toLocaleString()} calls). The list updates when it finishes.`);
  }

  const tools = (ended
    ? [['relist', 'Relist', RotateCcw]]
    : [['price', 'Price', DollarSign], ['quantity', 'Quantity', Hash], ['photos', 'Photo template', Image], ['policies', 'Policies', ScrollText], ['end', 'End', XCircle]]
  ).filter(([a]) => auto || a !== 'photos') as Array<[BulkAction, string, typeof Hash]>;

  return (
    <div className="space-y-4">
      <StoreFilters specs={auto ? LIVE_FILTERS : LIVE_FILTERS.filter((f) => !['inCatalog', 'brand'].includes(f.key))} values={filters} sorts={LIVE_SORTS} defaultSort="sku" facets={facets} onApply={onFilters} />
      <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
        {data && <span><strong className="tabular-nums">{data.total.toLocaleString()}</strong> {ended ? 'ended' : filters.status === 'out_of_stock' ? 'out-of-stock' : 'live'} listings</span>}
        {data && <span>Whole store last read from eBay: {fmtDate(data.syncedAt)}</span>}
        {canSell && <button type="button" className={btn} disabled={action.busy} onClick={() => void readStore()}><RefreshCw className="h-4 w-4" /> Read all from eBay</button>}
      </div>
      {batch && <BatchProgress org={org} store={store} batchId={batch} onChanged={reload} />}
      {canSell && selected.size > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900/50 dark:bg-blue-950">
          <span className="mr-1 text-sm font-medium text-blue-800 dark:text-blue-200">{selected.size} selected</span>
          {tools.map(([a, label, Icon]) => <button key={a} type="button" className={btn} disabled={selected.size > 200} title={selected.size > 200 ? 'Choose at most 200 listings at a time' : undefined} onClick={() => setBulk(a)}><Icon className="h-4 w-4" /> {label}</button>)}
          {!ended && extraTools.map(({ label, icon: Icon, onPick }) => <button key={label} type="button" className={btn} onClick={() => onPick([...selected.values()])}><Icon className="h-4 w-4" /> {label}</button>)}
          <button type="button" className={btn} disabled={action.busy || selected.size > 200} onClick={() => void readChosen()}><RefreshCw className="h-4 w-4" /> Read from eBay</button>
          <button type="button" className="text-xs text-slate-600 underline dark:text-slate-300" onClick={() => setSelected(new Map())}>Clear</button>
        </div>
      )}
      <Notice error={action.error || error} message={action.message} />
      {loading && !data ? <p role="status" className="text-sm">Loading listings…</p> : !items.length && !error ? <Empty title="No listings match" /> : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[62rem]">
            <thead><tr>
              {canSell && <th className={th}><input type="checkbox" aria-label="Select all on this page" checked={allChecked} onChange={toggleAll} /></th>}
              {['Listing', 'Price', 'Quantity', 'Sold', 'Photos', 'Listed', ...(auto ? ['Our catalogue'] : []), ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}
            </tr></thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.id} className="border-t border-slate-200 dark:border-slate-800">
                  {canSell && <td className={td}><input type="checkbox" aria-label={`Select ${l.sku ?? l.title}`} checked={selected.has(l.itemId)} onChange={() => toggle(l)} /></td>}
                  <td className={td}>
                    <div className="flex gap-3">
                      <Thumb src={l.imageUrl ?? l.catalogImage} alt="" />
                      <div className="min-w-0 max-w-md">
                        <a className="font-medium text-blue-700 hover:underline dark:text-blue-300" href={`https://${site.site}/itm/${l.itemId}`} target="_blank" rel="noreferrer">{l.title}</a>
                        <div className="text-xs text-slate-500">{[l.sku, l.itemId, l.category].filter(Boolean).join(' · ')}</div>
                        {l.lastChange && l.lastChange.status !== 'done' && (
                          <p title={l.lastChange.result ?? undefined} className={`mt-1 line-clamp-2 text-xs ${l.lastChange.status === 'failed' ? 'text-red-700 dark:text-red-300' : 'text-blue-700 dark:text-blue-300'}`}>
                            {LIVE_ACTION_LABEL[l.lastChange.action]}: {l.lastChange.status === 'failed' ? l.lastChange.result : 'being sent to eBay…'}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className={`${td} tabular-nums`}>{fmtMoney(l.price, l.currency)}</td>
                  <td className={`${td} tabular-nums`}>{l.quantity}</td>
                  <td className={`${td} tabular-nums`}>{l.sold ?? 0}</td>
                  <td className={`${td} tabular-nums`}>{l.photoCount}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(l.listedAt)}</td>
                  {auto && <td className={td}>{l.catalogProductId ? <Link className="text-blue-700 hover:underline dark:text-blue-300" to={`/auto-parts/catalog/products/${l.catalogProductId}`}>Open part</Link> : <span className="text-slate-500">Not in catalogue</span>}</td>}
                  <td className={td}>{canSell && !ended && <button type="button" className={btn} onClick={() => setEditing(l)}><Pencil className="h-4 w-4" /> Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager offset={offset} pageSize={data.pageSize} total={data.total} onChange={setOffset} />}
      {editing && <LiveEditPanel org={org} store={store} itemId={editing.itemId} title={editing.title} onClose={() => setEditing(null)} onQueued={queued} />}
      {bulk && <LiveBulkPanel org={org} store={store} action={bulk} items={[...selected.values()]} onClose={() => setBulk(null)} onQueued={queued} />}
    </div>
  );
}

/** What was changed on eBay from here, by whom, and whether it worked. */
export function StoreActivity({ org, store }: { org: string; store: StoreListStore }) {
  const { data, error, loading, reload } = useLoad((signal) => storeListApi.liveChanges(org, store.storeId, undefined, signal), [org, store.storeId]);
  const open = data?.open ?? 0;
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(reload, 5000);
    return () => window.clearInterval(timer);
  }, [open, reload]);
  if (loading && !data) return <p role="status" className="text-sm">Loading changes…</p>;
  if (error) return <Notice error={error} />;
  if (!data?.items.length) return <Empty title="Nothing changed yet">Edits, price changes, ended listings and photo changes made here are kept in this log.</Empty>;
  return (
    <div className={`${card} overflow-x-auto p-0`}>
      <table className="w-full min-w-[48rem]">
        <thead><tr>{['When', 'Listing', 'Change', 'Result', 'By'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
        <tbody>
          {data.items.map((c: LiveChange) => (
            <tr key={c.id} className="border-t border-slate-200 dark:border-slate-800">
              <td className={`${td} whitespace-nowrap`}>{fmtDate(c.createdAt)}</td>
              <td className={td}><span className="block max-w-sm truncate">{c.title}</span><span className="text-xs text-slate-500">{[c.sku, c.itemId].filter(Boolean).join(' · ')}</span></td>
              <td className={`${td} whitespace-nowrap`}>{LIVE_ACTION_LABEL[c.action]}</td>
              <td className={td}><Badge tone={CHANGE_TONE[c.status]}>{CHANGE_LABEL[c.status]}</Badge><span className="mt-1 block max-w-md text-xs text-slate-500">{c.result}</span></td>
              <td className={td}>{c.by ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
