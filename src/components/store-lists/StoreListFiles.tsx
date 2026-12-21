import { useState } from 'react';
import { Copy, Download, Undo2, Upload } from 'lucide-react';
import { Badge, Drawer, Empty, Notice, PrimaryButton, btn, card, field, fmtDate, useAction, useLoad } from '../stock/stockUi';
import {
  FIELD_LABEL, marketplace, storeListApi,
  type ExportRow, type ImportCheckedRow, type ImportStatus, type ImportSummary, type StoreListItem, type StoreListStore,
} from './storeListApi';
import { batches, buildCsv, buildExcel, instructions, readFile } from './enrichFile';

/** Export parts for enrichment outside Omni Core, and import the result. Rules: docs/product/store-lists.md */

const parts = (n: number) => `${n.toLocaleString()} part${n === 1 ? '' : 's'}`;
/** Parts in one file; also the most one import takes. */
const FILE_LIMIT = 2000;
const PAGE = 200;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type ExportProps = {
  org: string;
  store: StoreListStore;
  items: StoreListItem[];
  /** The page's filters, as they are in its address. */
  filter: Record<string, string>;
  total: number;
  onClose: () => void;
};

export function ExportPanel({ org, store, items, filter, total, onClose }: ExportProps) {
  const [scope, setScope] = useState<'chosen' | 'all'>(items.length ? 'chosen' : 'all');
  const [start, setStart] = useState(0);
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [read, setRead] = useState(0);
  const { busy, error, message, run, setMessage } = useAction();
  const count = scope === 'chosen' ? items.length : Math.min(FILE_LIMIT, total - start);

  async function download() {
    setRead(0);
    await run(async () => {
      const rows: ExportRow[] = [];
      let waiting = false;
      for (let from = 0; from < count; from += PAGE) {
        const page = await storeListApi.exportParts(org, store.storeId, scope === 'chosen'
          ? { catalogProductIds: items.slice(from, from + PAGE).map((x) => x.catalogProductId) }
          : { filter, offset: start + from });
        rows.push(...page.rows);
        waiting ||= !!page.specificsWaiting;
        setRead(rows.length);
      }
      if (!rows.length) throw new Error('None of these parts has a SKU, so there is nothing to export.');
      const file = format === 'xlsx' ? await buildExcel(store, rows) : buildCsv(store, rows);
      save(file.blob, file.name);
      return { n: rows.length, waiting };
    }, ({ n, waiting }) => `${parts(n)} exported. Fill in the "New" columns, then use Import.${waiting
      ? ' eBay has not told us yet which specifics it wants for some categories, so "Specifics eBay asks for" is empty there. Export again in a few minutes to have them.' : ''}`);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${instructions(store).map((l) => `- ${l}`).join('\n')}\n\nGive the filled-in file back with the same sheet and column names.`);
      setMessage('Instructions copied. Paste them into the chat with the file.');
    } catch {
      setMessage('Your browser did not allow copying. The instructions are also the first sheet of the Excel file.');
    }
  }

  const filtered = Object.keys(filter).some((k) => k !== 'sort');
  return (
    <Drawer title="Export for enrichment" subtitle={`${store.storeName} · ${marketplace(store.marketplaceId).label}`} onClose={onClose}>
      <div className="space-y-5">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          The file shows each part as this store would list it now, with photo links and empty "New" columns to fill in. Give it to Claude or any other tool, or fill it in yourself, then import it here. Exporting changes nothing.
        </p>
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="text-sm font-medium">Parts</legend>
          {items.length > 0 && (
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="scope" checked={scope === 'chosen'} onChange={() => setScope('chosen')} /> The {parts(items.length)} selected</label>
          )}
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="scope" checked={scope === 'all'} onChange={() => setScope('all')} /> {filtered ? 'Everything the page is filtered to' : 'The whole list'}, {parts(total)}</label>
          {scope === 'all' && total > FILE_LIMIT && (
            <label className="block text-sm font-medium">A file holds {FILE_LIMIT.toLocaleString()} parts
              <select className={field} value={start} onChange={(e) => setStart(Number(e.target.value))}>
                {Array.from({ length: Math.ceil(total / FILE_LIMIT) }, (_, i) => i * FILE_LIMIT).map((from) => (
                  <option key={from} value={from}>Parts {(from + 1).toLocaleString()} to {Math.min(from + FILE_LIMIT, total).toLocaleString()}</option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="text-sm font-medium">File</legend>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="format" checked={format === 'xlsx'} onChange={() => setFormat('xlsx')} /> Excel, with instructions and a sheet for vehicles</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="format" checked={format === 'csv'} onChange={() => setFormat('csv')} /> CSV, without vehicles</label>
        </fieldset>
        <Notice error={error} message={message} />
        <div className="flex flex-wrap gap-2">
          <PrimaryButton disabled={busy || count < 1} onClick={() => void download()}>
            <Download className="h-4 w-4" /> {busy ? `Reading ${read.toLocaleString()} of ${count.toLocaleString()}…` : `Export ${parts(count)}`}
          </PrimaryButton>
          <button type="button" className={btn} onClick={() => void copy()}><Copy className="h-4 w-4" /> Copy instructions for Claude</button>
        </div>
      </div>
    </Drawer>
  );
}

// ─── Import ───

const STATUS: Record<ImportStatus, { label: string; tone: string }> = {
  ok: { label: 'Will change', tone: 'green' },
  conflict: { label: 'Changed since export', tone: 'amber' },
  refused: { label: 'Refused', tone: 'red' },
  unchanged: { label: 'No change', tone: 'slate' },
};
const OUTCOME: Record<string, string> = { applied: 'Saved', skipped: 'Not saved', undone: 'Undone', kept: 'Kept' };

function Change({ name, before, after }: { name: string; before: string; after: string | null }) {
  const box = 'max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg px-2 py-1 text-xs';
  return (
    <div>
      <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">{name}</p>
      <div className="mt-1 grid gap-2 sm:grid-cols-2">
        <p className={`${box} bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300`}><span className="sr-only">Now: </span>{before || 'Empty'}</p>
        <p className={`${box} bg-emerald-50 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200`}><span className="sr-only">New: </span>{after ?? 'Back to the PIM value'}</p>
      </div>
    </div>
  );
}

function CheckedRow({ row, included, held, onToggle }: { row: ImportCheckedRow; included?: boolean; held?: boolean; onToggle?: () => void }) {
  const changes = Object.keys(FIELD_LABEL).flatMap((f) => (row.changes[f] ? [[f, row.changes[f]] as const] : []));
  return (
    <li className={`${card} space-y-3 p-3`}>
      <div className="flex items-start gap-3">
        {onToggle && <input type="checkbox" className="mt-1" aria-label={`Save ${row.sku}`} checked={included && !held} disabled={held} title={held ? 'Not saved unless you tick the option above' : undefined} onChange={onToggle} />}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{row.title ?? row.sku}</p>
          <p className="text-xs text-slate-500">{row.sku} · row {row.row}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          {row.lowPrice && <Badge tone="amber">Low price</Badge>}
          {row.outcome ? <Badge tone={row.outcome === 'applied' ? 'green' : 'slate'}>{OUTCOME[row.outcome]}</Badge>
            : held && !onToggle && (row.status === 'ok' || row.status === 'conflict') ? <Badge tone="slate">Not saved</Badge>
              : <Badge tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Badge>}
        </div>
      </div>
      {row.messages.length > 0 && (
        <ul className={`space-y-0.5 text-xs ${row.status === 'refused' ? 'text-red-700 dark:text-red-300' : 'text-amber-800 dark:text-amber-300'}`}>
          {row.messages.map((m) => <li key={m}>{m}</li>)}
        </ul>
      )}
      {changes.map(([name, c]) => <Change key={name} name={FIELD_LABEL[name]} {...c} />)}
    </li>
  );
}

function outcome(i: ImportSummary): string {
  const c = i.counts;
  if (i.status === 'undone') return `${parts(c.undone)} put back${c.kept ? `. ${parts(c.kept)} kept, because ${c.kept === 1 ? 'it was' : 'they were'} published or edited since` : ''}`;
  return `${parts(c.applied)} saved${c.skipped ? `, ${c.skipped.toLocaleString()} not saved` : ''}${c.refused ? `, ${c.refused.toLocaleString()} refused` : ''}`;
}

export function ImportRows({ org, storeId, id, status, leaveOut, goes, onToggle }: {
  org: string; storeId: string; id: string; status?: ImportStatus;
  leaveOut?: Map<string, ImportCheckedRow>; goes?: (row: ImportCheckedRow) => boolean; onToggle?: (row: ImportCheckedRow) => void;
}) {
  const [offset, setOffset] = useState(0);
  const { data, error, loading } = useLoad((signal) => storeListApi.importRows(org, storeId, id, { status, offset }, signal), [org, storeId, id, status, offset]);
  if (!data) return error ? <Notice error={error} /> : <p role="status" className="text-sm">Loading…</p>;
  return (
    <div className="space-y-3" aria-busy={loading}>
      <Notice error={error} />
      {!data.rows.length && <Empty title="No parts here" />}
      <ul className="space-y-3">
        {data.rows.map((r) => (
          <CheckedRow key={r.id} row={r} included={!leaveOut?.has(r.id)} held={goes && !goes(r)}
            onToggle={onToggle && (r.status === 'ok' || r.status === 'conflict') ? () => onToggle(r) : undefined} />
        ))}
      </ul>
      {data.total > data.pageSize && (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" className={btn} disabled={!offset} onClick={() => setOffset(Math.max(0, offset - data.pageSize))}>Previous</button>
          <span>{(offset + 1).toLocaleString()}–{Math.min(offset + data.pageSize, data.total).toLocaleString()} of {data.total.toLocaleString()}</span>
          <button type="button" className={btn} disabled={offset + data.pageSize >= data.total} onClick={() => setOffset(offset + data.pageSize)}>Next</button>
        </div>
      )}
    </div>
  );
}

export function ImportPanel({ org, store, onClose, onDone }: { org: string; store: StoreListStore; onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState<ImportSummary | null>(null);
  const [untouched, setUntouched] = useState(0);
  const [status, setStatus] = useState<ImportStatus>('ok');
  const [leaveOut, setLeaveOut] = useState<Map<string, ImportCheckedRow>>(new Map());
  const [includeConflicts, setIncludeConflicts] = useState(false);
  const [confirmLow, setConfirmLow] = useState(false);
  const [progress, setProgress] = useState('');
  const { busy, error, run, setError } = useAction();
  const history = useLoad((signal) => storeListApi.imports(org, store.storeId, signal), [org, store.storeId]);

  async function choose(file: File) {
    setLeaveOut(new Map());
    setIncludeConflicts(false);
    setConfirmLow(false);
    setProgress('Reading the file…');
    const made = await run(async () => {
      const read = await readFile(file);
      if (!read.rows.length) throw new Error(`Nothing is filled in. ${read.untouched ? `${parts(read.untouched)} found, but every "New" cell is empty.` : 'The file has no parts.'}`);
      if (read.rows.length > FILE_LIMIT) throw new Error(`The file has ${read.rows.length.toLocaleString()} filled-in parts. One import can hold ${FILE_LIMIT.toLocaleString()}; split the file.`);
      let sum: ImportSummary | null = null;
      let done = 0;
      for (const rows of batches(read.rows)) {
        setProgress(`Checking ${done.toLocaleString()} of ${parts(read.rows.length)}…`);
        sum = await storeListApi.previewImport(org, store.storeId, { importId: sum?.id, fileName: file.name.slice(0, 255), rows });
        done += rows.length;
      }
      setUntouched(read.untouched);
      return sum!;
    });
    setProgress('');
    if (!made) return;
    setStatus((['ok', 'conflict', 'refused', 'unchanged'] as const).find((s) => made.counts[s]) ?? 'ok');
    setCurrent(made);
  }

  const goes = (r: Pick<ImportCheckedRow, 'status' | 'lowPrice'>) => (r.status === 'ok' || (r.status === 'conflict' && includeConflicts)) && (!r.lowPrice || confirmLow);
  const c = current?.counts;
  const willSave = c
    ? (c.ok - (confirmLow ? 0 : c.lowPrice - c.lowConflict))
      + (includeConflicts ? c.conflict - (confirmLow ? 0 : c.lowConflict) : 0)
      - [...leaveOut.values()].filter(goes).length
    : 0;

  async function apply() {
    const out = await run(() => storeListApi.applyImport(org, store.storeId, current!.id, { includeConflicts, confirmLow, leaveOut: [...leaveOut.keys()] }));
    if (!out) return;
    setCurrent(out);
    history.reload();
    onDone();
  }

  async function undo(i: ImportSummary) {
    if (!window.confirm(`Undo "${i.fileName}"? ${parts(i.counts.applied)} get back what they had before. Parts published or edited since stay as they are.`)) return;
    const out = await run(() => storeListApi.undoImport(org, store.storeId, i.id));
    if (!out) return;
    if (current?.id === out.id) setCurrent(out);
    history.reload();
    onDone();
  }

  const toggle = (r: ImportCheckedRow) => setLeaveOut((cur) => {
    const next = new Map(cur);
    if (next.has(r.id)) next.delete(r.id); else next.set(r.id, r);
    return next;
  });

  return (
    <Drawer wide title="Import a filled-in file" subtitle={`${store.storeName} · ${marketplace(store.marketplaceId).label}`} onClose={onClose}>
      <div className="space-y-5">
        {!current && (
          <>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Choose the file you exported from this page and filled in. You see every change before anything is saved. Changes are for {store.storeName} only; the PIM and other stores stay as they are.
            </p>
            <label className="block text-sm font-medium">Excel or CSV file
              <input type="file" accept=".xlsx,.csv" className={field} disabled={busy}
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void choose(f); }} />
            </label>
            {busy && progress && <p role="status" className="text-sm">{progress}</p>}
          </>
        )}
        <Notice error={error} />
        {current && c && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{current.fileName}</p>
              <button type="button" className={btn} disabled={busy} onClick={() => { setCurrent(null); setError(''); }}>Choose another file</button>
            </div>
            {current.status !== 'preview' && (
              <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200" role="status">
                {outcome(current)}.{current.status === 'applied' && c.applied > 0 && ' Check or publish them from the list. Parts already live keep their eBay listing as it is.'}
                {current.status === 'applied' && c.applied > 0 && (
                  <button type="button" className={`${btn} ml-3`} disabled={busy} onClick={() => void undo(current)}><Undo2 className="h-4 w-4" /> Undo</button>
                )}
              </div>
            )}
            <nav aria-label="Result" className="flex flex-wrap gap-2">
              {(Object.keys(STATUS) as ImportStatus[]).filter((s) => c[s] || s === 'ok').map((s) => (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)} className={`${btn} ${status === s ? 'border-blue-500 text-blue-700 dark:text-blue-300' : ''}`}>
                  {STATUS[s].label} <span className="tabular-nums text-slate-500">{c[s].toLocaleString()}</span>
                </button>
              ))}
            </nav>
            {untouched > 0 && <p className="text-xs text-slate-500">{parts(untouched)} in the file had nothing filled in.</p>}
            {current.status === 'preview' && (
              <div className="sticky top-0 z-10 space-y-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900/50 dark:bg-blue-950">
                {c.conflict > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={includeConflicts} onChange={(e) => setIncludeConflicts(e.target.checked)} /> Also save the {parts(c.conflict)} changed in Omni Core since the export, replacing that change</label>}
                {c.lowPrice > 0 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={confirmLow} onChange={(e) => setConfirmLow(e.target.checked)} /> Accept {c.lowPrice === 1 ? 'the 1 price' : `the ${c.lowPrice.toLocaleString()} prices`} more than 30% under the PIM price</label>}
                <PrimaryButton disabled={busy || willSave < 1} onClick={() => void apply()}><Upload className="h-4 w-4" /> {busy ? 'Saving…' : `Save ${parts(Math.max(0, willSave))} to ${store.storeName}`}</PrimaryButton>
              </div>
            )}
            <ImportRows key={`${current.id}${status}${current.status}`} org={org} storeId={store.storeId} id={current.id} status={status}
              leaveOut={leaveOut} goes={goes} onToggle={current.status === 'preview' ? toggle : undefined} />
          </>
        )}
        {!current && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Earlier imports</h3>
            <Notice error={history.error} />
            {history.data && !history.data.imports.length && <p className="text-sm text-slate-500">None yet.</p>}
            <ul className="space-y-2">
              {history.data?.imports.map((i) => (
                <li key={i.id} className={`${card} flex flex-wrap items-center justify-between gap-2 p-3`}>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{i.fileName}</p>
                    <p className="text-xs text-slate-500">{fmtDate(i.appliedAt)} · {i.createdBy ?? 'Unknown'} · {outcome(i)}</p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={btn} onClick={() => { setUntouched(0); setStatus('ok'); setCurrent(i); }}>See changes</button>
                    {i.status === 'applied' && i.counts.applied > 0 && <button type="button" className={btn} disabled={busy} onClick={() => void undo(i)}><Undo2 className="h-4 w-4" /> Undo</button>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Drawer>
  );
}
