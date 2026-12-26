import { useMemo, useState, type FormEvent } from 'react';
import { itemLocationsApi, stockError, type SheetImportReport } from '../../lib/stockApi';
import { readTab, suggestedTabs, type SheetTab } from '../../lib/warehouseSheet';
import { tablesOf } from '../store-lists/enrichFile';
import { useStock } from './StockWorkspace';
import { btn, Drawer, field, Notice, PrimaryButton, Section } from './stockUi';

const n = (v: number | undefined) => (v ?? 0).toLocaleString();
const items = (v: number) => `${n(v)} item${v === 1 ? '' : 's'}`;

const NOT_READ = {
  orders: 'Not read: orders or returns with buyer details',
  unknown: 'Not read: no SKUs found',
};

/**
 * Import a warehouse's own stock sheet. The file is read in the browser and only SKU, box
 * and pieces are sent; tabs with orders never leave the computer. "Check" shows what would
 * happen; nothing is saved until "Import".
 */
export default function WarehouseSheetDrawer({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const { org, warehouses, reloadWarehouses } = useStock();
  const [fileName, setFileName] = useState('');
  const [tabs, setTabs] = useState<SheetTab[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [warehouseId, setWarehouseId] = useState('');
  const [fresh, setFresh] = useState({ name: '', code: '' });
  const [sold, setSold] = useState<'listed' | 'removed'>('listed');
  const [day, setDay] = useState('');
  const [removeMissing, setRemoveMissing] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState<'' | 'reading' | 'checking' | 'importing'>('');
  const [report, setReport] = useState<SheetImportReport | null>(null);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');

  const rows = useMemo(() => tabs.filter((t) => chosen.includes(t.name)).flatMap((t) => t.rows), [tabs, chosen]);
  const isNew = warehouseId === 'new';
  const ready = rows.length > 0 && (isNew ? !!fresh.name.trim() && !!fresh.code.trim() : !!warehouseId) && (sold === 'listed' || !!day);
  const done = !!report && !report.dryRun;
  /** Any change means the last check no longer describes what will happen. */
  const change = <T,>(set: (v: T) => void) => (v: T) => { set(v); setReport(null); setError(''); };

  async function read(file: File | undefined) {
    setTabs([]); setChosen([]); setReport(null); setError(''); setFileError(''); setFileName('');
    if (!file) return;
    setBusy('reading');
    try {
      const found = (await tablesOf(file)).map((t) => readTab(t.name, t.rows));
      setTabs(found);
      setChosen(suggestedTabs(found));
      setFileName(file.name);
      if (!found.some((t) => t.rows.length)) setFileError('No stock found in this file. A sheet needs a column headed "SKU", or columns headed "Box 1", "Box 2" with the SKUs under them.');
    } catch (err) { setFileError(stockError(err)); }
    setBusy('');
  }

  async function run(dryRun: boolean) {
    setBusy(dryRun ? 'checking' : 'importing');
    setError('');
    try {
      const result = await itemLocationsApi.importSheet(org, {
        ...(isNew ? { newWarehouse: { code: fresh.code.trim().toUpperCase(), name: fresh.name.trim() } } : { warehouseId }),
        dryRun, removeMissing, overwriteOmniEdits: overwrite, rows,
        ...(sold === 'removed' ? { salesFrom: new Date(`${day}T00:00`).toISOString() } : {}),
      });
      setReport(result);
      if (!dryRun) { reloadWarehouses(); onImported(); }
    } catch (err) {
      setReport(null);
      setError(stockError(err));
    }
    setBusy('');
  }

  return (
    <Drawer wide title="Import a warehouse sheet" subtitle="Which items a warehouse holds, and in which box. Listings and stock quantities are not changed." onClose={() => { if (!busy) onClose(); }}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(true); }}>
        <Section title="1. The sheet">
          <label className="block text-sm">Excel or CSV file
            <input className={field} type="file" accept=".xlsx,.csv" disabled={!!busy || done} onChange={(e) => void read(e.target.files?.[0])} />
          </label>
          {busy === 'reading' && <p role="status" className="text-sm text-slate-500">Reading the file…</p>}
          <Notice error={fileError} />
          {tabs.length > 0 && (
            <fieldset className="space-y-2 text-sm" disabled={!!busy || done}>
              <legend className="font-medium">Tabs in {fileName}</legend>
              {tabs.map((t) => {
                const usable = t.rows.length > 0;
                return (
                  <label key={t.name} className={`flex items-start gap-2 ${usable ? '' : 'text-slate-500'}`}>
                    <input type="checkbox" className="mt-1" disabled={!usable} checked={chosen.includes(t.name)}
                      onChange={() => change(setChosen)(chosen.includes(t.name) ? chosen.filter((x) => x !== t.name) : [...chosen, t.name])} />
                    <span>{t.name.trim()} <span className="block text-xs text-slate-500">
                      {t.kind === 'orders' || t.kind === 'unknown' ? NOT_READ[t.kind] : `${items(t.rows.length)}${t.boxes ? ` in ${n(t.boxes)} boxes` : ', no box numbers'}`}
                    </span></span>
                  </label>
                );
              })}
            </fieldset>
          )}
        </Section>

        <Section title="2. The warehouse">
          <label className="block text-sm">Warehouse
            <select className={field} value={warehouseId} disabled={!!busy || done} onChange={(e) => change(setWarehouseId)(e.target.value)}>
              <option value="">Choose the warehouse of this sheet</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
              <option value="new">Add a new warehouse…</option>
            </select>
          </label>
          {isNew && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm">Name<input className={field} maxLength={120} placeholder="PrebBiz (US)" value={fresh.name} disabled={!!busy || done} onChange={(e) => change(setFresh)({ ...fresh, name: e.target.value })} /></label>
              <label className="block text-sm">Short code<input className={field} maxLength={40} placeholder="PREBBIZ" pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*" title="Letters, digits, dash, underscore and dot" value={fresh.code} disabled={!!busy || done} onChange={(e) => change(setFresh)({ ...fresh, code: e.target.value })} /></label>
            </div>
          )}
          <fieldset className="space-y-2 text-sm" disabled={!!busy || done}>
            <legend className="font-medium">Items that were sold</legend>
            <label className="flex items-start gap-2">
              <input type="radio" name="sold" className="mt-1" checked={sold === 'listed'} onChange={() => change(setSold)('listed')} />
              <span>are still on the sheet <span className="block text-xs text-slate-500">Omni takes out everything its orders show as sent.</span></span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="sold" className="mt-1" checked={sold === 'removed'} onChange={() => change(setSold)('removed')} />
              <span>have been taken off the sheet <span className="block text-xs text-slate-500">Only orders from the day of the sheet on count.</span></span>
            </label>
            {sold === 'removed' && <label className="block pl-6">Date of the sheet<input type="date" required className={`${field} sm:w-48`} value={day} max={new Date().toISOString().slice(0, 10)} onChange={(e) => change(setDay)(e.target.value)} /></label>}
          </fieldset>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={removeMissing} disabled={!!busy || done} onChange={(e) => change(setRemoveMissing)(e.target.checked)} />
            <span>Take out items this sheet no longer lists <span className="block text-xs text-slate-500">Only for a complete list of this warehouse.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={overwrite} disabled={!!busy || done} onChange={(e) => change(setOverwrite)(e.target.checked)} />
            <span>Replace boxes that people changed in Omni Core</span>
          </label>
        </Section>

        <Section title="3. Check, then import">
          <div className="flex flex-wrap gap-2">
            {done ? <PrimaryButton onClick={onClose}>Close</PrimaryButton> : (
              <>
                <button type="submit" className={btn} disabled={!ready || !!busy}>{busy === 'checking' ? 'Checking…' : 'Check (nothing is saved)'}</button>
                <PrimaryButton disabled={!report || !!busy} onClick={() => void run(false)}>{busy === 'importing' ? 'Importing…' : `Import ${rows.length ? items(rows.length) : ''}`}</PrimaryButton>
              </>
            )}
          </div>
          <Notice error={error} message={done ? `Imported into ${report.warehouse.name}.` : report ? 'Check finished. Nothing is saved yet.' : ''} />
        </Section>

        {report && <Report report={report} />}
      </form>
    </Drawer>
  );
}

function Figures({ list }: { list: Array<[string, number | undefined]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
      {list.map(([label, v]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd className="font-semibold tabular-nums">{n(v)}</dd></div>)}
    </dl>
  );
}

function Report({ report: r }: { report: SheetImportReport }) {
  const unknown = r.rows - r.skipped - r.knownInOmni;
  const figures: Array<[string, number]> = [
    ['New', r.created], ['Moved to another box', r.moved], ['Details updated', r.updated], ['No change', r.unchanged],
    ['Changed by people, kept', r.keptOmniEdits], ['Left out', r.skipped],
  ];
  const after: Array<[string, number | undefined]> = [
    ['Free', r.states.in_stock], ['Reserved for an order', r.states.reserved], ['Already sent', r.states.sent],
    ['To check', r.states.check], ['Taken out', r.states.removed],
  ];
  return (
    <Section title={r.dryRun ? 'What the import will do' : 'Result'}>
      <Figures list={figures} />
      <h4 className="pt-2 text-sm font-semibold">{r.warehouse.name} after the import</h4>
      <Figures list={after} />
      {r.missing.count > 0 && (
        <p className="text-sm">
          {items(r.missing.count)} from an earlier sheet {r.missing.count === 1 ? 'is' : 'are'} not on this one{r.missing.removed ? (r.dryRun ? ' and will be taken out' : ' and were taken out') : ' and stay as they are'}: {r.missing.samples.slice(0, 6).join(', ')}{r.missing.count > 6 ? '…' : ''}
        </p>
      )}
      {unknown > 0 && <p className="text-sm">{items(unknown)} {unknown === 1 ? 'is' : 'are'} not in the catalogue: {r.unknownSkuSamples.slice(0, 8).join(', ')}{unknown > 8 ? '…' : ''}</p>}
      {r.respelled.count > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer">{items(r.respelled.count)} written differently in the catalogue</summary>
          <ul className="mt-1 list-disc pl-5 text-xs">{r.respelled.samples.map((x) => <li key={x.sku}><span className="font-mono">{x.sheet}</span> is <span className="font-mono">{x.sku}</span></li>)}</ul>
        </details>
      )}
      {r.problems.length > 0 && (
        <details className="text-sm" open={r.problems.length <= 5}>
          <summary className="cursor-pointer text-amber-700 dark:text-amber-300">{r.skipped > 50 ? `${n(r.skipped)} rows left out (first 50)` : `${n(r.skipped)} row${r.skipped === 1 ? '' : 's'} left out`}</summary>
          <ul className="mt-1 list-disc pl-5 text-xs">{r.problems.map((p, i) => <li key={i}><span className="font-mono">{p.sku}</span>: {p.reason}</li>)}</ul>
        </details>
      )}
    </Section>
  );
}
