import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MapPin, Plus, Search, Upload } from 'lucide-react';
import {
  itemLocationsApi,
  stockApi,
  stockError,
  type ItemLocationRow,
  type LocationState,
  type LocationImportRow,
  type LocationImportStructure,
  type RowsImportReport,
  type StructureImportReport,
} from '../../lib/stockApi';
import { chunk, rowsFromLocationCsv, structureFromJson } from '../../lib/locationImport';
import { useLocations } from './StockItemDrawer';
import { useStock } from './StockWorkspace';
import WarehouseSheetDrawer from './WarehouseSheetDrawer';
import { Badge, btn, card, Drawer, Empty, field, fmtDate, Notice, PrimaryButton, Section, Stat, td, th, useAction, useLoad } from './stockUi';

const PAGE = 50;
const BATCH = 1000;

const FILTERS: Array<[string, string]> = [
  ['', 'All located SKUs'],
  ['unbinned', 'No bin yet'],
  ['edited', 'Changed in Omni Core'],
  ['needs_push', 'Changed here, not sent back to SellerPundit'],
];

/** For workspaces with warehouse sheets, whose items Omni follows through its orders. */
const SHEET_FILTERS: Array<[string, string]> = [
  ['', 'In the warehouse now'],
  ['in_stock', 'Free'],
  ['reserved', 'Reserved for an order'],
  ['check', 'In two places, one sold: check'],
  ['sent', 'Sent'],
  ['removed', 'Taken out: no longer on the sheet'],
  ['unbinned', 'No box'],
  ['edited', 'Changed in Omni Core'],
];

const STATES: Record<LocationState, [string, string]> = {
  in_stock: ['Free', 'green'], reserved: ['Reserved', 'amber'], sent: ['Sent', 'slate'], removed: ['Taken out', 'slate'], check: ['Check', 'red'],
};
const SOURCES = { sellerpundit: 'SellerPundit', warehouse_sheet: 'Warehouse sheet', omni: 'Omni Core' };

const where = (r: Pick<ItemLocationRow, 'warehouseCode' | 'locationCode'>) => `${r.warehouseCode}${r.locationCode ? ` / ${r.locationCode}` : ''}`;

/**
 * Item locations: which warehouse and bin each SKU sits in. Imported from SellerPundit /
 * SalvageOS (Auto Parts) or from the warehouses' own sheets (Fashion), and editable here. Separate from stock quantities (Stock tab): changing a
 * location never changes on-hand stock or a listing quantity.
 */
export default function StockItemLocationsTab() {
  const { org, warehouses, can, vertical } = useStock();
  const sheets = vertical === 'fashion';
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const filter = params.get('filter') ?? '';
  const warehouseId = params.get('warehouseId') ?? '';
  const source = params.get('source') ?? '';
  const offset = Number(params.get('offset') ?? 0);
  const selected = params.get('loc');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'offset' && key !== 'loc') next.delete('offset');
    setParams(next);
  };

  useEffect(() => {
    const t = setTimeout(() => { if ((params.get('q') ?? '') !== q) setParam('q', q); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const summary = useLoad((signal) => itemLocationsApi.summary(org, signal), [org]);
  const list = useLoad(
    (signal) => itemLocationsApi.list(org, { q: params.get('q') ?? undefined, filter: filter || undefined, warehouseId: warehouseId || undefined, source: source || undefined, limit: PAGE, offset }, signal),
    [org, params.get('q'), filter, warehouseId, source, offset],
  );
  const reload = () => { list.reload(); summary.reload(); };

  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const s = summary.data;

  return (
    <div className="space-y-3">
      {sheets ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="In the warehouses" value={s?.total?.toLocaleString() ?? '—'} hint={s?.toCheck ? `${s.toCheck.toLocaleString()} to check` : 'Items with a known place'} tone={s?.toCheck ? 'warn' : undefined} />
          <Stat label="Reserved" value={s?.reserved?.toLocaleString() ?? '—'} hint="Sold, still to be sent" />
          <Stat label="Sent" value={s?.sent?.toLocaleString() ?? '—'} hint="Taken out by Omni's orders" />
          <Stat label="Last import" value={<span className="text-base">{s?.lastImportAt ? fmtDate(s.lastImportAt) : 'Never'}</span>} />
        </div>
      ) : (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Located SKUs" value={s?.total?.toLocaleString() ?? '—'} hint={s?.fromSellerPundit ? `${s.fromSellerPundit.toLocaleString()} from SellerPundit` : undefined} />
        <Stat label="No bin yet" value={s?.unbinned?.toLocaleString() ?? '—'} hint="Warehouse known, shelf or bin not set" />
        <Stat label="Changed here" value={s?.needsPush?.toLocaleString() ?? '—'} hint="Not sent back to SellerPundit yet" tone={s?.needsPush ? 'warn' : undefined} />
        <Stat label="Last import" value={<span className="text-base">{s?.lastImportAt ? fmtDate(s.lastImportAt) : 'Never'}</span>} />
      </div>
      )}

      <div className={`${card} space-y-3`}>
        <div className="flex flex-col gap-2 lg:flex-row lg:items-end">
          <label className="flex-1 text-sm">
            <span className="sr-only">Search SKU, part number, title, bin or batch</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 mt-0.5 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input className={`${field} pl-9`} placeholder="Search SKU, part number, title, bin or batch" value={q} onChange={(e) => setQ(e.target.value)} />
            </span>
          </label>
          {can('stock.move') ? (
            <button type="button" className={`${btn} mt-1`} onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Add location</button>
          ) : null}
          {can('stock.warehouses.manage') ? (
            <PrimaryButton className="mt-1" onClick={() => setImporting(true)}><Upload className="h-4 w-4" aria-hidden /> {sheets ? 'Import a warehouse sheet' : 'Import from SellerPundit'}</PrimaryButton>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <select className={field} value={filter} onChange={(e) => setParam('filter', e.target.value)} aria-label="Location filter">
            {(sheets ? SHEET_FILTERS : FILTERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select className={field} value={warehouseId} onChange={(e) => setParam('warehouseId', e.target.value)} aria-label="Warehouse">
            <option value="">All warehouses</option>
            {(s?.byWarehouse ?? []).map((w) => <option key={w.warehouseId} value={w.warehouseId}>{w.code} — {w.name} ({w.skus.toLocaleString()})</option>)}
          </select>
          <select className={field} value={source} onChange={(e) => setParam('source', e.target.value)} aria-label="Source">
            <option value="">Any source</option>
            {sheets ? <option value="warehouse_sheet">From a warehouse sheet</option> : <option value="sellerpundit">From SellerPundit / SalvageOS</option>}
            <option value="omni">Added in Omni Core</option>
          </select>
        </div>
        <Notice error={list.error || summary.error} />
      </div>

      {list.loading && !list.data ? (
        <p role="status" className="text-sm text-slate-500">Loading locations…</p>
      ) : rows.length === 0 ? (
        <Empty title={s?.total || s?.followed ? 'No locations match' : 'No item locations yet'}>
          {s?.total || s?.followed ? (sheets && !filter ? 'It may have been sent: choose "Sent" above. Otherwise change the search or filters.' : 'Change the search or filters.')
            : `Import ${sheets ? 'the stock sheet of a warehouse' : 'the SellerPundit location export'}, or add a location for a SKU by hand.`}
        </Empty>
      ) : (
        <>
          <div className={`${card} hidden overflow-x-auto p-0 lg:block`}>
            <table className="w-full">
              <thead className="border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className={th}>SKU</th>
                  <th className={th}>Warehouse / {sheets ? 'box' : 'bin'}</th>
                  {!sheets && <th className={th}>Batch</th>}
                  <th className={`${th} text-right`}>{sheets ? 'Pieces' : 'Qty (source)'}</th>
                  <th className={th}>Status</th>
                  <th className={th}>Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((r) => (
                  <tr key={r.id} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={() => setParam('loc', r.id)}>
                    <td className={td}>
                      <button type="button" className="font-mono text-sm font-semibold hover:underline" onClick={(e) => { e.stopPropagation(); setParam('loc', r.id); }}>{r.sku}</button>
                      {r.parentSku ? <p className="font-mono text-xs text-slate-500">Part {r.parentSku}</p> : null}
                      <p className="max-w-md truncate text-xs text-slate-500">{r.title ?? '—'}</p>
                    </td>
                    <td className={td}>
                      <span className="font-medium">{r.warehouseCode}</span>
                      <span className="text-slate-500"> {r.locationCode ? `/ ${r.locationCode}` : sheets ? '/ no box' : '/ no bin'}</span>
                      <p className="text-xs text-slate-500">{r.warehouseName}{r.alsoIn ? ` · also in ${r.alsoIn}` : ''}</p>
                    </td>
                    {!sheets && <td className={td}>{r.batchNo ?? '—'}</td>}
                    <td className={`${td} text-right tabular-nums`}>{r.onHand ?? r.sourceQuantity ?? '—'}</td>
                    <td className={td}><LocationBadges row={r} /></td>
                    <td className={`${td} whitespace-nowrap text-xs text-slate-500`}>{fmtDate(r.updatedAt)}{r.updatedByEmail ? <p>{r.updatedByEmail}</p> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2 lg:hidden">
            {rows.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => setParam('loc', r.id)} className={`${card} flex w-full items-start gap-3 text-left`}>
                  <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-sm font-semibold">{r.sku}</p>
                    <p className="truncate text-xs text-slate-500">{r.title ?? '—'}</p>
                    <div className="mt-1"><LocationBadges row={r} /></div>
                  </div>
                  <div className="text-right text-sm">
                    <p className="font-semibold">{r.warehouseCode}</p>
                    <p className="text-xs text-slate-500">{r.locationCode ?? (sheets ? 'no box' : 'no bin')}</p>
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between text-sm text-slate-500">
            <span>{offset + 1}–{Math.min(offset + PAGE, total)} of {total.toLocaleString()}</span>
            <div className="flex gap-2">
              <button type="button" className={btn} disabled={offset === 0} onClick={() => setParam('offset', String(Math.max(0, offset - PAGE)))}>Previous</button>
              <button type="button" className={btn} disabled={offset + PAGE >= total} onClick={() => setParam('offset', String(offset + PAGE))}>Next</button>
            </div>
          </div>
        </>
      )}

      {selected ? <LocationDrawer id={selected} onClose={() => setParam('loc', '')} onChanged={reload} /> : null}
      {adding ? <AddLocationDrawer warehouses={warehouses} onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); reload(); setParam('loc', id); }} /> : null}
      {importing && sheets ? <WarehouseSheetDrawer onClose={() => setImporting(false)} onImported={reload} /> : null}
      {importing && !sheets ? <ImportDrawer onClose={() => setImporting(false)} onImported={reload} /> : null}
    </div>
  );
}

function LocationBadges({ row }: { row: ItemLocationRow }) {
  return (
    <div className="flex flex-wrap gap-1">
      {row.state ? <Badge tone={STATES[row.state][1]}>{STATES[row.state][0]}</Badge> : null}
      {row.source !== 'warehouse_sheet' ? <Badge tone={row.source === 'sellerpundit' ? 'blue' : 'slate'}>{SOURCES[row.source]}</Badge> : null}
      {row.needsPush ? <Badge tone="amber">Changed here</Badge> : null}
      {!row.locationId && row.source !== 'warehouse_sheet' ? <Badge>No bin</Badge> : null}
    </div>
  );
}

/** Warehouse + bin pickers. Bins load for the chosen warehouse. */
function WhereFields({ warehouseId, locationId, onWarehouse, onLocation }: {
  warehouseId: string; locationId: string; onWarehouse: (id: string) => void; onLocation: (id: string) => void;
}) {
  const { warehouses, vertical } = useStock();
  const sheets = vertical === 'fashion';
  const bins = useLocations(warehouseId);
  return (
    <>
      <label className="block text-sm">Warehouse
        <select className={field} required value={warehouseId} onChange={(e) => { onWarehouse(e.target.value); onLocation(''); }}>
          <option value="">Choose a warehouse</option>
          {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
        </select>
      </label>
      <label className="block text-sm">{sheets ? 'Box' : 'Bin'}
        <select className={field} value={locationId} onChange={(e) => onLocation(e.target.value)} disabled={!warehouseId || bins.loading}>
          <option value="">{sheets ? 'No box' : 'No bin'} (warehouse only)</option>
          {(bins.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.code}{b.rack || b.shelf ? ` — rack ${b.rack ?? '?'}${b.shelf ? `, shelf ${b.shelf}` : ''}` : ''}</option>)}
        </select>
        {warehouseId && !bins.loading && !(bins.data ?? []).length ? (
          <span className="mt-1 block text-xs text-slate-500">This warehouse has no {sheets ? 'boxes' : 'bins'} yet. Add them under Warehouses &amp; channels.</span>
        ) : null}
      </label>
    </>
  );
}

function LocationDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { org, can, vertical } = useStock();
  const loc = useLoad((signal) => itemLocationsApi.get(org, id, signal), [org, id]);
  const history = useLoad((signal) => itemLocationsApi.history(org, id, signal), [org, id]);
  const [warehouseId, setWarehouseId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [note, setNote] = useState('');
  const action = useAction();
  const r = loc.data;
  useEffect(() => {
    if (!r) return;
    setWarehouseId(r.warehouseId);
    setLocationId(r.locationId ?? '');
    setBatchNo(r.batchNo ?? '');
  }, [r]);
  const changed = !!r && (warehouseId !== r.warehouseId || (locationId || null) !== r.locationId || (batchNo.trim() || null) !== r.batchNo || !!note.trim());

  async function backInStock() {
    const updated = await action.run(() => itemLocationsApi.update(org, id, { backInStock: true }), 'Back in stock.');
    if (updated) { loc.setData(updated); history.reload(); onChanged(); }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!r) return;
    const updated = await action.run(
      () => itemLocationsApi.update(org, id, {
        ...(warehouseId !== r.warehouseId ? { warehouseId } : {}),
        locationId: locationId || null,
        batchNo: batchNo.trim() || null,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
      'Location saved.',
    );
    if (updated) { loc.setData(updated); setNote(''); history.reload(); onChanged(); }
  }

  return (
    <Drawer title={r?.sku ?? 'Item location'} subtitle={r ? <>{r.title ?? '—'}{r.parentSku ? <span className="block font-mono text-xs">Part {r.parentSku}</span> : null}</> : undefined} onClose={onClose}>
      {loc.loading && !r ? <p role="status" className="text-sm text-slate-500">Loading…</p> : null}
      <Notice error={loc.error} />
      {r ? (
        <div className="space-y-4">
          <Section title="Where it is">
            <p className="text-lg font-semibold">{where(r)}</p>
            <p className="text-sm text-slate-500">{r.warehouseName}{r.batchNo ? ` · batch ${r.batchNo}` : ''}{r.sourceQuantity !== null ? ` · ${r.state ? `${r.onHand} of ${r.sourceQuantity} there` : `${r.sourceQuantity} in ${r.source === 'sellerpundit' ? 'SellerPundit' : 'source'}`}` : ''}</p>
            <LocationBadges row={r} />
            {r.state === 'check' ? <p className="text-xs text-amber-700 dark:text-amber-300">It is also in {r.alsoIn}, and one was sold. Orders don't say which place it leaves from: look which one is still there.</p> : null}
            {r.needsPush ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">Changed in Omni Core on {fmtDate(r.editedInOmniAt)}. SellerPundit still has the old location until it is updated there; the next import keeps this change.</p>
            ) : null}
            {r.source === 'sellerpundit' ? <p className="text-xs text-slate-500">Last import {fmtDate(r.externalSyncedAt)} · SellerPundit mapping {r.externalId}</p> : null}
            {r.source === 'warehouse_sheet' ? <p className="text-xs text-slate-500">Last seen on a warehouse sheet {fmtDate(r.externalSyncedAt)}</p> : null}
          </Section>
          {r.orders?.length || (r.state && r.state !== 'in_stock') ? (
            <Section title="Orders">
              <ul className="space-y-1 text-sm">
                {(r.orders ?? []).map((o) => <li key={o.orderId}><span className="font-mono">{o.orderId}</span> <span className="text-slate-500">· {o.store} · {(o.status ?? 'unknown').replace(/_/g, ' ')} · {fmtDate(o.orderedAt)}</span></li>)}
              </ul>
              {can('stock.move') && r.state !== 'in_stock' ? (
                <>
                  <button type="button" className={btn} disabled={action.busy} onClick={() => void backInStock()}>It is in the warehouse again</button>
                  <p className="text-xs text-slate-500">For returns. The orders above then no longer count; a new sale does.</p>
                </>
              ) : null}
            </Section>
          ) : null}
          {can('stock.move') ? (
            <Section title="Move or edit">
              <form onSubmit={save} className="space-y-3">
                <WhereFields warehouseId={warehouseId} locationId={locationId} onWarehouse={setWarehouseId} onLocation={setLocationId} />
                {vertical !== 'fashion' || r.batchNo ? <label className="block text-sm">Batch / box<input className={field} maxLength={80} value={batchNo} onChange={(e) => setBatchNo(e.target.value)} /></label> : null}
                <label className="block text-sm">Note for the history (optional)<input className={field} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. moved during shelf re-count" /></label>
                <Notice error={action.error} message={action.message} />
                <PrimaryButton type="submit" disabled={action.busy || !changed || !warehouseId}>{action.busy ? 'Saving…' : 'Save location'}</PrimaryButton>
                <p className="text-xs text-slate-500">Moving a location does not change stock quantities or any listing.</p>
              </form>
            </Section>
          ) : null}
          <Section title="History">
            <Notice error={history.error} />
            {(history.data ?? []).length === 0 && !history.loading ? <p className="text-sm text-slate-500">No changes recorded.</p> : null}
            <ol className="space-y-2">
              {(history.data ?? []).map((e) => (
                <li key={e.id} className="border-l-2 border-slate-200 pl-3 text-sm dark:border-slate-700">
                  <p className="font-medium">
                    {e.eventType === 'imported' ? `Imported from ${e.source === 'warehouse_sheet' ? 'a warehouse sheet' : 'SellerPundit'}` : e.eventType === 'created' ? 'Added' : e.eventType === 'moved' ? 'Moved' : 'Edited'}
                    {e.fromWarehouseCode && (e.fromWarehouseCode !== e.toWarehouseCode || e.fromLocationCode !== e.toLocationCode)
                      ? `: ${e.fromWarehouseCode}${e.fromLocationCode ? ` / ${e.fromLocationCode}` : ''} → ${e.toWarehouseCode}${e.toLocationCode ? ` / ${e.toLocationCode}` : ''}`
                      : e.toWarehouseCode ? `: ${e.toWarehouseCode}${e.toLocationCode ? ` / ${e.toLocationCode}` : ''}` : ''}
                  </p>
                  {e.fromBatchNo !== e.toBatchNo && (e.fromBatchNo || e.toBatchNo) ? <p className="text-xs text-slate-500">Batch {e.fromBatchNo ?? '—'} → {e.toBatchNo ?? '—'}</p> : null}
                  {e.note ? <p className="text-xs">{e.note}</p> : null}
                  <p className="text-xs text-slate-500">{fmtDate(e.createdAt)}{e.actorEmail ? ` · ${e.actorEmail}` : ''}</p>
                </li>
              ))}
            </ol>
          </Section>
        </div>
      ) : null}
    </Drawer>
  );
}

function AddLocationDrawer({ warehouses, onClose, onCreated }: { warehouses: Array<{ id: string; isDefault: boolean }>; onClose: () => void; onCreated: (id: string) => void }) {
  const { org, vertical } = useStock();
  const [quantity, setQuantity] = useState('1');
  const [sku, setSku] = useState('');
  const [parentSku, setParentSku] = useState('');
  const [title, setTitle] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses.find((w) => w.isDefault)?.id ?? '');
  const [locationId, setLocationId] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const action = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const created = await action.run(() => itemLocationsApi.create(org, {
      sku: sku.trim(), parentSku: parentSku.trim() || undefined, title: title.trim() || undefined, warehouseId,
      locationId: locationId || null, batchNo: batchNo.trim() || null,
      ...(vertical === 'fashion' ? { quantity: Number(quantity) } : {}),
    }));
    if (created) onCreated(created.id);
  }
  return (
    <Drawer title="Add a location" subtitle="Record where a SKU sits. This does not add stock." onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <label className="block text-sm">SKU or stock label<input className={field} required maxLength={160} value={sku} onChange={(e) => setSku(e.target.value)} /></label>
        <label className="block text-sm">Part number / parent SKU (optional)<input className={field} maxLength={160} value={parentSku} onChange={(e) => setParentSku(e.target.value)} /></label>
        <label className="block text-sm">Title (optional)<input className={field} maxLength={500} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <WhereFields warehouseId={warehouseId} locationId={locationId} onWarehouse={setWarehouseId} onLocation={setLocationId} />
        {vertical !== 'fashion' ? <label className="block text-sm">Batch / box (optional)<input className={field} maxLength={80} value={batchNo} onChange={(e) => setBatchNo(e.target.value)} /></label> : null}
        {vertical === 'fashion' ? <label className="block text-sm">Pieces<input className={field} type="number" min={1} max={100000} required value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label> : null}
        <Notice error={action.error} />
        <PrimaryButton type="submit" disabled={action.busy || !sku.trim() || !warehouseId}>{action.busy ? 'Saving…' : 'Add location'}</PrimaryButton>
      </form>
    </Drawer>
  );
}

type Totals = Omit<RowsImportReport, 'dryRun' | 'source' | 'byWarehouse' | 'problems' | 'unknownSkuSamples' | 'warehousesCreated' | 'locationsCreated'> & {
  byWarehouse: Record<string, number>; problems: RowsImportReport['problems']; unknownSkuSamples: string[];
};

const emptyTotals = (): Totals => ({
  rows: 0, created: 0, moved: 0, updated: 0, unchanged: 0, keptOmniEdits: 0, skipped: 0, knownInOmni: 0,
  byWarehouse: {}, problems: [], unknownSkuSamples: [],
});

/** Retries a batch that hit the rate limit (429) or a brief gateway error, waiting longer each time. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (i + 1 >= attempts || !(status === 429 || status === 502 || status === 503 || status === 504)) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 5_000 * 2 ** i)));
    }
  }
}

function addReport(t: Totals, r: RowsImportReport): Totals {
  const byWarehouse = { ...t.byWarehouse };
  for (const [k, v] of Object.entries(r.byWarehouse)) byWarehouse[k] = (byWarehouse[k] ?? 0) + v;
  return {
    rows: t.rows + r.rows, created: t.created + r.created, moved: t.moved + r.moved, updated: t.updated + r.updated,
    unchanged: t.unchanged + r.unchanged, keptOmniEdits: t.keptOmniEdits + r.keptOmniEdits, skipped: t.skipped + r.skipped,
    knownInOmni: t.knownInOmni + r.knownInOmni, byWarehouse,
    problems: [...t.problems, ...r.problems].slice(0, 50),
    unknownSkuSamples: [...t.unknownSkuSamples, ...r.unknownSkuSamples].slice(0, 20),
  };
}

/**
 * Import the SellerPundit location export. The CSV is parsed in the browser and sent in
 * batches of 1,000 rows. "Check" runs everything as a dry run first; nothing is saved until
 * "Import".
 */
function ImportDrawer({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const { org, warehouses, reloadWarehouses } = useStock();
  const [rows, setRows] = useState<LocationImportRow[] | null>(null);
  const [fileInfo, setFileInfo] = useState('');
  const [structure, setStructure] = useState<LocationImportStructure | null>(null);
  const [structureInfo, setStructureInfo] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'checking' | 'checked' | 'importing' | 'done'>('idle');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [structureReport, setStructureReport] = useState<StructureImportReport | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [error, setError] = useState('');
  const stop = useRef(false);

  async function readCsv(file: File | undefined) {
    setError(''); setRows(null); setPhase('idle'); setTotals(null);
    if (!file) return;
    try {
      const parsed = rowsFromLocationCsv(await file.text());
      setRows(parsed.rows);
      setFileInfo(`${parsed.rows.length.toLocaleString()} location rows in ${file.name}${parsed.skippedBlank ? ` (${parsed.skippedBlank.toLocaleString()} rows without a SKU or warehouse left out)` : ''}`);
    } catch (err) { setError(stockError(err)); }
  }
  async function readStructure(file: File | undefined) {
    setError(''); setStructure(null); setPhase('idle'); setStructureReport(null);
    if (!file) return;
    try {
      const s = structureFromJson(JSON.parse(await file.text()));
      setStructure(s);
      setStructureInfo(`${s.warehouses.length} warehouses, ${s.racks.length} racks, ${s.shelves.length} shelves, ${s.bins.length} bins`);
    } catch (err) { setError(err instanceof SyntaxError ? 'The structure file is not valid JSON.' : stockError(err)); }
  }

  const newWarehouses = useMemo(() => {
    const known = new Set(warehouses.map((w) => w.code.toUpperCase()));
    return [...new Set((rows ?? []).map((r) => (r.warehouseCode ?? '').toUpperCase()).filter((c) => c && !known.has(c)))];
  }, [rows, warehouses]);

  async function run(dryRun: boolean) {
    if (!rows) return;
    stop.current = false;
    setError('');
    setPhase(dryRun ? 'checking' : 'importing');
    const batches = chunk(rows, BATCH);
    setProgress({ done: 0, total: rows.length });
    let t = emptyTotals();
    try {
      if (structure) setStructureReport(await withRetry(() => itemLocationsApi.importStructure(org, { source: 'sellerpundit', dryRun, ...structure })));
      for (const batch of batches) {
        if (stop.current) throw new Error(dryRun ? 'Check stopped.' : 'Import stopped. The batches already sent are saved; run the import again to finish (it skips rows that are already up to date).');
        const report = await withRetry(() => itemLocationsApi.importRows(org, { source: 'sellerpundit', dryRun, overwriteOmniEdits: overwrite, rows: batch }));
        t = addReport(t, report);
        setTotals(t);
        setProgress((p) => ({ ...p, done: p.done + batch.length }));
      }
      setPhase(dryRun ? 'checked' : 'done');
      if (!dryRun) { reloadWarehouses(); onImported(); }
    } catch (err) {
      setError(stockError(err));
      setPhase(dryRun ? 'idle' : 'done');
      if (!dryRun) { reloadWarehouses(); onImported(); }
    }
  }

  const busy = phase === 'checking' || phase === 'importing';
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const knownPct = totals?.rows ? Math.round((totals.knownInOmni / Math.max(1, totals.rows - totals.skipped)) * 100) : 0;

  return (
    <Drawer title="Import locations from SellerPundit" subtitle="Where each SKU sits, from the SellerPundit / SalvageOS export. Stock quantities and listings are not changed." onClose={() => { if (!busy) onClose(); }} wide>
      <div className="space-y-4">
        <Section title="1. Files">
          <label className="block text-sm">Locations CSV (required)
            <input className={field} type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => void readCsv(e.target.files?.[0])} />
          </label>
          {fileInfo && rows ? <p className="text-sm text-slate-600 dark:text-slate-300">{fileInfo}</p> : null}
          <label className="block text-sm">Storage structure JSON (optional: warehouses, racks, shelves, bins)
            <input className={field} type="file" accept=".json,application/json" disabled={busy} onChange={(e) => void readStructure(e.target.files?.[0])} />
          </label>
          {structure ? <p className="text-sm text-slate-600 dark:text-slate-300">{structureInfo}</p> : null}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={overwrite} disabled={busy} onChange={(e) => { setOverwrite(e.target.checked); setPhase('idle'); }} />
            <span>Replace locations that people changed in Omni Core since the last import. Leave this off to keep their changes.</span>
          </label>
          {newWarehouses.length ? (
            <p className="text-sm">New warehouses that will be created: <span className="font-medium">{newWarehouses.join(', ')}</span></p>
          ) : null}
        </Section>

        <Section title="2. Check, then import">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={!rows || busy} onClick={() => void run(true)}>{phase === 'checking' ? 'Checking…' : 'Check (nothing is saved)'}</button>
            <PrimaryButton disabled={!rows || busy || phase !== 'checked'} onClick={() => void run(false)}>
              {phase === 'importing' ? 'Importing…' : `Import ${rows ? rows.length.toLocaleString() : ''} rows`}
            </PrimaryButton>
            {busy ? <button type="button" className={btn} onClick={() => { stop.current = true; }}>Stop</button> : null}
          </div>
          {busy || progress.done ? (
            <div>
              <div className="h-2 w-full overflow-hidden rounded bg-slate-200 dark:bg-slate-800" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full" style={{ width: `${pct}%`, backgroundColor: 'var(--brand-primary, #2563eb)' }} />
              </div>
              <p className="mt-1 text-xs text-slate-500">{progress.done.toLocaleString()} of {progress.total.toLocaleString()} rows {phase === 'importing' || phase === 'done' ? 'imported' : 'checked'}</p>
            </div>
          ) : null}
          <Notice error={error} message={phase === 'done' && !error ? 'Import finished.' : phase === 'checked' ? 'Check finished. Review the numbers, then import.' : ''} />
        </Section>

        {structureReport ? (
          <Section title={structureReport.dryRun ? 'Storage structure (check)' : 'Storage structure'}>
            <p className="text-sm">
              Warehouses: {structureReport.warehouses.created} new, {structureReport.warehouses.linked} matched by code, {structureReport.warehouses.updated} renamed, {structureReport.warehouses.unchanged} unchanged.
              Bins: {structureReport.locations.created} new, {structureReport.locations.linked} matched by code, {structureReport.locations.unchanged} unchanged.
            </p>
            {structureReport.skipped.length ? <p className="text-xs text-amber-700">{structureReport.skipped.length} skipped: {structureReport.skipped.slice(0, 5).map((x) => `${x.kind} ${x.id} (${x.reason})`).join('; ')}</p> : null}
          </Section>
        ) : null}

        {totals ? (
          <Section title={phase === 'importing' || phase === 'done' ? 'Result' : 'What the import will do'}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
              <div><dt className="text-slate-500">New locations</dt><dd className="font-semibold tabular-nums">{totals.created.toLocaleString()}</dd></div>
              <div><dt className="text-slate-500">Moved</dt><dd className="font-semibold tabular-nums">{totals.moved.toLocaleString()}</dd></div>
              <div><dt className="text-slate-500">Details updated</dt><dd className="font-semibold tabular-nums">{totals.updated.toLocaleString()}</dd></div>
              <div><dt className="text-slate-500">Already up to date</dt><dd className="font-semibold tabular-nums">{totals.unchanged.toLocaleString()}</dd></div>
              <div><dt className="text-slate-500">Omni Core changes kept</dt><dd className="font-semibold tabular-nums">{totals.keptOmniEdits.toLocaleString()}</dd></div>
              <div><dt className="text-slate-500">Skipped</dt><dd className={`font-semibold tabular-nums ${totals.skipped ? 'text-amber-700' : ''}`}>{totals.skipped.toLocaleString()}</dd></div>
            </dl>
            <p className="text-sm">{totals.knownInOmni.toLocaleString()} of these SKUs ({knownPct}%) are already in Omni Core (catalogue, PIM, listings or stock). The rest are stored too and show up once the product is added.</p>
            <p className="text-sm text-slate-600 dark:text-slate-300">By warehouse: {Object.entries(totals.byWarehouse).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toLocaleString()}`).join(' · ')}</p>
            {totals.unknownSkuSamples.length ? <p className="text-xs text-slate-500">Not in Omni Core yet, e.g. {totals.unknownSkuSamples.slice(0, 8).join(', ')}</p> : null}
            {totals.problems.length ? (
              <details className="text-sm">
                <summary className="cursor-pointer text-amber-700">{totals.problems.length} problem rows (first 50)</summary>
                <ul className="mt-1 list-disc pl-5 text-xs">{totals.problems.map((p, i) => <li key={i}><span className="font-mono">{p.sku}</span>: {p.reason}</li>)}</ul>
              </details>
            ) : null}
          </Section>
        ) : null}
      </div>
    </Drawer>
  );
}
