import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { usePermissions } from '../../../hooks/usePermissions';
import { fetchWithAuth } from '../../../lib/authApi';
import { PrimaryButton, btn } from '../../stock/stockUi';
import PimProductReview from './PimProductReview';
import PimReconciliation from './PimReconciliation';
import AddToStoreListDrawer from '../../store-lists/AddToStoreListDrawer';
import { storeListApi, type ProductStoreLists, type StoreListPick } from '../../store-lists/storeListApi';
import { ENGINE_CONDITIONS, PART_CLASSES, PRODUCTION, REVIEW, SOURCES, pimRead, type PimProduct, type ProductionCount } from './pimApi';
import { PimInput, PimSelect, cell, link, panel } from './pimUi';

type CatalogPage = { items: PimProduct[]; total: number; pageSize: number };
type Tab = 'catalog' | 'production' | 'reconciliation';

function PimCatalog({ org }: { org: string }) {
  const { has } = usePermissions();
  const [tab, setTab] = useState<Tab>('catalog');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<CatalogPage | null>(null);
  const [production, setProduction] = useState<ProductionCount[]>([]);
  const [selected, setSelected] = useState<PimProduct | null>(null);
  const [picking, setPicking] = useState<StoreListPick | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [inLists, setInLists] = useState<Record<string, ProductStoreLists>>({});
  const [listsTick, setListsTick] = useState(0);
  const canPick = has('pim.claim');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    if (tab === 'reconciliation') return;
    setError('');
    setLoading(true);
    const query = tab === 'production'
      ? pimRead<ProductionCount[]>('production', org, {}, controller.signal).then((result) => {
          if (!controller.signal.aborted) setProduction(result);
        })
      : pimRead<CatalogPage>('products', org, { ...filters, offset: String(offset) }, controller.signal).then((result) => {
          if (!controller.signal.aborted) setData(result);
        });
    query.catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [tab, org, filters, offset, reload]);

  // Which store lists the parts on screen are in.
  useEffect(() => {
    const ids = tab === 'catalog' ? data?.items.map((item) => item.id) ?? [] : [];
    if (!ids.length) return;
    const controller = new AbortController();
    storeListApi.products(org, ids, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setInLists(Object.fromEntries(items.map((row) => [row.catalogProductId, row])));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [tab, org, data, listsTick]);

  useEffect(() => { setChecked(new Set()); }, [data]);
  const toggle = (id: string) => setChecked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const set = (name: string, value: string) => setInputs((current) => ({ ...current, [name]: value }));
  function search(event: FormEvent) {
    event.preventDefault();
    setLoading(true); // hide the old results and their count at once
    setFilters({ ...inputs });
    setOffset(0);
  }
  function preset(next: Record<string, string>) {
    setInputs(next);
    setLoading(true);
    setFilters(next);
    setOffset(0);
    setTab('catalog');
  }

  return <main className="space-y-4 text-slate-900 dark:text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-2xl font-bold">Review &amp; stock</h2>
      <div className="flex flex-wrap gap-4 text-sm">
        {has('catalog.import') && <Link className={link} to="/auto-parts/catalog/import">Import stock sheet</Link>}
        {canPick && <Link className={link} to="/auto-parts/store-lists">Store lists</Link>}
        {has('pim.stock.lookup') && <Link className={link} to={{ pathname: '/auto-parts/pim-stock', search: new URLSearchParams({ organizationId: org }).toString() }}>Part lookup</Link>}
        <Link className={link} to="/auto-parts/catalog">Catalog</Link>
      </div>
    </header>
    <nav aria-label="PIM views" className="flex flex-wrap gap-2">
      {([
        ['catalog', 'Stock & review'],
        ['production', 'Daily production'],
        ...(has('published_listings.view') ? [['reconciliation', 'Store reconciliation']] : []),
      ] as [Tab, string][]).map(([value, label]) => <button key={value} className={btn} type="button"
        aria-pressed={tab === value} onClick={() => setTab(value)}>{label}</button>)}
    </nav>
    {tab === 'catalog' && <>
      <section className={`${panel} space-y-3`}>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={() => preset({})}>All stock</button>
          <button type="button" className={btn} onClick={() => preset({ partClass: 'engine' })}>Engines</button>
          <button type="button" className={btn} onClick={() => preset({ partClass: 'bumper' })}>Bumpers</button>
          <button type="button" className={btn} onClick={() => preset({ source: 'new_vendor' })}>New vendor</button>
          <button type="button" className={btn} onClick={() => preset({ source: 'used_vendor' })}>Used vendor</button>
          <button type="button" className={btn} onClick={() => preset({ review: 'submitted' })}>Awaiting owner review</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-slate-600 dark:text-slate-400">Price review</span>
          <button type="button" className={btn} onClick={() => preset({ minPrice: '40', maxPrice: '59.99' })}>$40–$59.99</button>
          <button type="button" className={btn} onClick={() => preset({ minPrice: '60', maxPrice: '93' })}>$60–$93</button>
          <button type="button" className={btn} onClick={() => preset({ minPrice: '93.99', maxPrice: '93.99' })}>$93.99</button>
          <button type="button" className={btn} onClick={() => preset({ minPrice: '95.01' })}>Above $95</button>
        </div>
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6" onSubmit={search}>
          <PimInput label="Find a part" value={inputs.q ?? ''} maxLength={120} onChange={(e) => set('q', e.target.value)} />
          <PimSelect label="Stock source" options={{ ...SOURCES, unclassified: 'Unclassified' }} value={inputs.source ?? ''} onChange={(value) => set('source', value)} />
          <PimSelect label="Production type" options={PRODUCTION} value={inputs.production ?? ''} onChange={(value) => set('production', value)} />
          <PimSelect label="Part class" options={PART_CLASSES} value={inputs.partClass ?? ''} onChange={(value) => set('partClass', value)} />
          <PimSelect label="Engine condition" options={ENGINE_CONDITIONS} value={inputs.engineCondition ?? ''} onChange={(value) => set('engineCondition', value)} />
          <PimSelect label="Review status" options={REVIEW} value={inputs.review ?? ''} onChange={(value) => set('review', value)} />
          <PimInput label="Vehicle make" value={inputs.make ?? ''} maxLength={80} onChange={(e) => set('make', e.target.value)} />
          <PimInput label="Minimum price" type="number" min="0" step="0.01" value={inputs.minPrice ?? ''} onChange={(e) => set('minPrice', e.target.value)} />
          <PimInput label="Maximum price" type="number" min="0" step="0.01" value={inputs.maxPrice ?? ''} onChange={(e) => set('maxPrice', e.target.value)} />
          <PimInput label="Stocked from" type="date" value={inputs.stockedFrom ?? ''} onChange={(e) => set('stockedFrom', e.target.value)} />
          <PimInput label="Stocked through" type="date" value={inputs.stockedTo ?? ''} onChange={(e) => set('stockedTo', e.target.value)} />
          <PimInput label="Date added from" type="date" value={inputs.dateAddedFrom ?? ''} onChange={(e) => set('dateAddedFrom', e.target.value)} />
          <PimInput label="Date added through" type="date" value={inputs.dateAddedTo ?? ''} onChange={(e) => set('dateAddedTo', e.target.value)} />
          <PrimaryButton className="self-end" type="submit">Apply filters</PrimaryButton>
        </form>
        {filters.source === 'used_vendor' && <p className="text-sm text-slate-600 dark:text-slate-400">Used-vendor intake is reserved for a later phase.</p>}
      </section>
      <section className={`${panel} space-y-2`} aria-busy={loading}>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {loading ? <p role="status" className="text-sm">Loading PIM products…</p> : !error && data && <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-slate-500">{data.total.toLocaleString()} matching parts</p>
            {canPick && checked.size > 0 && <PrimaryButton onClick={() => setPicking({ kind: 'products', ids: [...checked] })}>
              Add {checked.size} to store list</PrimaryButton>}
            {canPick && data.total > data.items.length && Object.values(filters).some(Boolean) && <button type="button" className={btn}
              onClick={() => setPicking({ kind: 'filter', filter: filters, total: data.total })}>Add all {data.total.toLocaleString()} matching</button>}
          </div>
          {data.total === 0 && (
            Object.values(filters).some(Boolean) ? (
              <button type="button" className={btn} onClick={() => preset({})}>Clear filters</button>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-400">This workspace has no Auto Parts catalog records. Select a workspace with catalog records or import a stock sheet.</p>
            )
          )}
          {data.total > 0 && <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-sm">
              <thead><tr>
                {canPick && <th scope="col" className={cell}><input type="checkbox" aria-label="Select all on this page"
                  checked={data.items.every((item) => checked.has(item.id))}
                  onChange={(e) => setChecked(e.target.checked ? new Set(data.items.map((item) => item.id)) : new Set())} /></th>}
                {['Part', 'Stock source', 'Production', 'Stocked on', 'Condition / review', 'Price', 'Stock', 'Store lists', ''].map((heading) => <th scope="col" key={heading} className={cell}>{heading}</th>)}</tr></thead>
              <tbody>{data.items.map((item) => <tr key={item.id} className="border-t border-slate-200 dark:border-slate-700">
                {canPick && <td className={cell}><input type="checkbox" aria-label={`Select ${item.sku ?? item.title}`} checked={checked.has(item.id)} onChange={() => toggle(item.id)} /></td>}
                <td className={cell}>
                  <Link className={link} to={`/auto-parts/catalog/products/${item.id}`}>{item.title}</Link>
                  <div className="text-xs text-slate-500">{[item.sku, item.mpn, item.partType].filter(Boolean).join(' · ')}</div>
                </td>
                <td className={cell}>
                  {item.pimStockSource ? SOURCES[item.pimStockSource] : 'Unclassified'}
                  {item.sourceFile && <div className="max-w-44 truncate text-xs text-slate-500" title={item.sourceFile}>{item.sourceFile}</div>}
                </td>
                <td className={cell}>{item.pimProductionType ? PRODUCTION[item.pimProductionType] : '—'}{item.pimProducedOn && <div className="text-xs text-slate-500">{item.pimProducedOn}</div>}</td>
                <td className={cell}>{item.pimStockedOn ?? '—'}</td>
                <td className={cell}>
                  {item.pimEngineCondition && <div>{item.pimEngineCondition}</div>}
                  <span>{REVIEW[item.pimReviewState]}</span>
                </td>
                <td className={cell}>{item.price == null ? '—' : Number(item.price).toFixed(2)}</td>
                <td className={cell}>{inLists[item.id]?.quantity ?? '—'}</td>
                <td className={cell}>
                  {inLists[item.id]?.blocked && <div className="max-w-48 text-xs text-amber-700 dark:text-amber-300">{inLists[item.id].blocked}</div>}
                  {inLists[item.id]?.stores.slice(0, 3).map((s) => <div key={s.storeId} className="whitespace-nowrap text-xs">{s.storeName}{s.live && <span className="text-emerald-700 dark:text-emerald-300"> · live</span>}</div>)}
                  {(inLists[item.id]?.stores.length ?? 0) > 3 && <div className="text-xs text-slate-500" title={inLists[item.id].stores.map((s) => s.storeName).join(', ')}>
                    and {inLists[item.id].stores.length - 3} more</div>}
                </td>
                <td className={cell}>
                  <div className="flex flex-wrap gap-2">
                    <button className={btn} type="button" onClick={() => setSelected(item)}>Review</button>
                    {canPick && <button className={btn} type="button" disabled={!!inLists[item.id]?.blocked} title={inLists[item.id]?.blocked ?? undefined}
                      onClick={() => setPicking({ kind: 'products', ids: [item.id] })}>Add to list</button>}
                  </div>
                </td>
              </tr>)}</tbody>
            </table>
          </div>}
          {data.total > data.pageSize && <div className="flex items-center gap-3">
            <button className={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - data.pageSize))}>Previous</button>
            <span className="text-sm">Page {Math.floor(offset / data.pageSize) + 1}</span>
            <button className={btn} disabled={offset + data.pageSize >= data.total} onClick={() => setOffset(offset + data.pageSize)}>Next</button>
          </div>}
        </>}
      </section>
    </>}
    {tab === 'production' && <section className={panel} aria-busy={loading}>
      <h3 className="font-semibold">Production by day · last 31 days</h3>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {loading ? <p role="status">Loading production…</p> : !error && <>
        {!production.length && <p className="mt-2 text-sm text-slate-500">No Studio or Catalog records with a production date in this period.</p>}
        {!!production.length && <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr>{['Produced on', 'Stock source', 'Production type', 'Parts'].map((value) => <th className={cell} key={value}>{value}</th>)}</tr></thead>
          <tbody>{production.map(({ day, source, production: type, count }) => <tr className="border-t border-slate-200 dark:border-slate-700" key={`${day}/${source}/${type}`}>
            <td className={cell}>{day}</td><td className={cell}>{source ? SOURCES[source] : 'Unclassified'}</td><td className={cell}>{PRODUCTION[type]}</td><td className={cell}>{count.toLocaleString()}</td>
          </tr>)}</tbody>
        </table></div>}
      </>}
    </section>}
    {tab === 'reconciliation' && has('published_listings.view') && <PimReconciliation org={org} />}
    {picking && <AddToStoreListDrawer org={org} pick={picking}
      onClose={() => setPicking(null)} onDone={() => { setChecked(new Set()); setListsTick((value) => value + 1); }} />}
    {selected && <PimProductReview key={selected.id} org={org} item={selected} onClose={() => setSelected(null)}
      onSaved={() => { setSelected(null); setReload((value) => value + 1); }} />}
  </main>;
}

export default function PimCatalogPage() {
  const { activeOrganizationId, organizations } = useAuth();
  const [selectedOrganizationId, setSelectedOrganizationId] = useState('');
  const [available, setAvailable] = useState<string[] | null>(null);
  const [discoveryError, setDiscoveryError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setDiscoveryError('');
    fetchWithAuth<{ organizationIds: string[] }>('/api/pim-operations/workspaces', { signal: controller.signal })
      .then(({ organizationIds }) => {
        if (!controller.signal.aborted) setAvailable(organizationIds);
      })
      .catch((error: Error) => {
        if (controller.signal.aborted) return;
        setAvailable([]);
        setDiscoveryError(error.message);
      });
    return () => controller.abort();
  }, [retry]);

  if (available === null) return <p role="status">Finding Auto Parts catalog workspaces.</p>;

  const hasRecords = new Set(available);
  const active = organizations.find(({ organizationId }) => organizationId === activeOrganizationId);
  const current = organizations.find(({ organizationId }) => organizationId === selectedOrganizationId)
    ?? (active && hasRecords.has(active.organizationId) ? active : undefined)
    ?? organizations.find(({ organizationId }) => hasRecords.has(organizationId))
    ?? active
    ?? organizations[0];
  const options = Object.fromEntries(organizations.map(({ organizationId, name }) => [
    organizationId,
    hasRecords.has(organizationId) ? `${name} (has catalog records)` : name,
  ]));

  return <div className="space-y-4">
    {discoveryError && <div role="alert" className="flex items-center gap-3 text-sm text-red-700 dark:text-red-300">
      <span>Could not check which workspaces have catalog records. {discoveryError}</span>
      <button type="button" className={btn} onClick={() => setRetry((value) => value + 1)}>Retry</button>
    </div>}
    {current ? <>
      <div className="max-w-sm">
        <PimSelect label="PIM workspace" blank="Use workspace with catalog records" options={options}
          value={current.organizationId} onChange={setSelectedOrganizationId} />
      </div>
      <PimCatalog key={current.organizationId} org={current.organizationId} />
    </> : <p>Your account has no workspace access.</p>}
  </div>;
}
