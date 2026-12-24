import { useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Undo2 } from 'lucide-react';
import { fetchTableEditHistory } from '../../lib/publishedListingsApi';
import { Badge, Drawer, Empty, Notice, PrimaryButton, btn, field as input, fmtDate, useLoad } from '../stock/stockUi';
import {
  FIELDS, FIELD_LABEL, MAX_ROWS,
  adjustError, errorsOf, fieldError, formatPrice, isLowPrice, parsePrice, shownText,
  type Adjust, type Draft, type Drafts, type Field, type Shown,
} from './tableEdits';
import type { RowResult } from './useTableEdits';

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const cellId = (row: number, field: Field) => `edit-${field}-${row}`;
export function focusCell(row: number, field: Field) {
  const el = document.getElementById(cellId(row, field)) as HTMLInputElement | null;
  el?.focus();
  el?.select();
}

/** One editable cell. Enter and the arrows move between rows like a spreadsheet. */
export function EditCell({ row, index, field, draft, locked, onChange, onPaste, onCopyDown }: {
  row: Shown; index: number; field: Field; draft: Draft | undefined; locked: boolean;
  onChange: (text: string) => void;
  onPaste: (text: string) => void;
  /** Ctrl+D: take the value of the row above. */
  onCopyDown: () => void;
}) {
  const typed = draft?.values[field];
  const shown = draft?.shown ?? row;
  const before = shownText(shown, field);
  const value = typed ?? before;
  const error = typed == null ? null : fieldError(field, typed);
  const id = cellId(index, field);
  const name = `${FIELD_LABEL[field]} of ${row.sku ?? row.title}`;

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusCell(index + (e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1), field);
    } else if (e.key === 'Escape') onChange(before);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      onCopyDown();
    }
  }
  function paste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text/plain');
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return; // one value: a normal paste
    e.preventDefault();
    onPaste(text);
  }
  return (
    <div className={field === 'title' ? 'min-w-[20rem]' : field === 'price' ? 'w-28' : 'w-20'}>
      <input
        id={id}
        aria-label={name}
        aria-invalid={!!error}
        aria-describedby={typed != null ? `${id}-note` : undefined}
        autoComplete="off"
        inputMode={field === 'title' ? 'text' : field === 'price' ? 'decimal' : 'numeric'}
        disabled={locked}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={paste}
        className={`w-full rounded-md border px-2 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-60 dark:text-slate-100 ${
          error
            ? 'border-red-500 bg-red-50 dark:bg-red-500/10'
            : typed != null
              ? 'border-amber-400 bg-amber-50 dark:border-amber-500/60 dark:bg-amber-500/10'
              : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'
        } ${field === 'title' ? '' : 'text-right tabular-nums'}`}
      />
      {typed != null && (
        <p id={`${id}-note`} className={`mt-0.5 whitespace-normal break-words text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-slate-500'} ${field === 'title' ? '' : 'text-right'}`}>
          {error ?? `was ${field === 'price' ? (shown.price == null ? 'none' : formatPrice(shown.price, shown.currency)) : before}`}
          {field === 'title' && !error ? ` · ${typed.trim().length}/80` : ''}
        </p>
      )}
    </div>
  );
}

export function RowState({ result, onUndo }: { result: RowResult | undefined; onUndo: (() => void) | null }) {
  return (
    <>
      {result?.state === 'sending' && <p role="status" className="mt-1 flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Sending to eBay…</p>}
      {result?.state === 'done' && <p className="mt-1 flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" /> {result.message?.startsWith('eBay already') ? result.message : 'Updated on eBay'}</p>}
      {result?.state === 'failed' && <p role="alert" className="mt-1 flex items-start gap-1 text-xs text-red-700 dark:text-red-300"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span>{result.message || 'Not updated'}</span></p>}
      {onUndo && <button type="button" onClick={onUndo} className="mt-1 inline-flex items-center gap-1 text-xs text-slate-500 underline hover:text-slate-700 dark:hover:text-slate-300"><Undo2 className="h-3 w-3" /> Undo this row</button>}
    </>
  );
}

const HOW: Array<{ key: string; label: string; make: (value: string, other: string) => Adjust; hint: string }> = [
  { key: 'percent', label: 'Price: up or down by %', make: (value) => ({ field: 'price', how: 'percent', value }), hint: '10 or -5' },
  { key: 'amount', label: 'Price: up or down by an amount', make: (value) => ({ field: 'price', how: 'amount', value }), hint: '2.50 or -5' },
  { key: 'price', label: 'Price: set to', make: (value) => ({ field: 'price', how: 'set', value }), hint: '49.99' },
  { key: 'quantity', label: 'Quantity: set to', make: (value) => ({ field: 'quantity', how: 'set', value }), hint: '1' },
  { key: 'title', label: 'Title: replace text', make: (value, other) => ({ field: 'title', how: 'replace', value, with: other }), hint: 'Text to find' },
];

/** The same change for every ticked row. It fills the cells; nothing is sent yet. */
export function AdjustBar({ count, onApply, onClear }: { count: number; onApply: (a: Adjust) => void; onClear: () => void }) {
  const [key, setKey] = useState('percent');
  const [value, setValue] = useState('');
  const [other, setOther] = useState('');
  const [error, setError] = useState('');
  const how = HOW.find((h) => h.key === key)!;
  function submit(e: FormEvent) {
    e.preventDefault();
    const adjust = how.make(value, other);
    const problem = adjustError(adjust);
    setError(problem ?? '');
    if (!problem) onApply(adjust);
  }
  const box = `${input} !mt-0 sm:w-44`;
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
      <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{count ? `${plural(count, 'row')} ticked` : 'Tick rows to change them together'}</span>
      <select aria-label="What to change" className={`${input} !mt-0 sm:w-64`} value={key} onChange={(e) => { setKey(e.target.value); setError(''); }}>
        {HOW.map((h) => <option key={h.key} value={h.key}>{h.label}</option>)}
      </select>
      <input aria-label={key === 'title' ? 'Text to find' : 'Value'} className={box} placeholder={how.hint} value={value} onChange={(e) => setValue(e.target.value)} />
      {key === 'title' && <input aria-label="Replace with" className={box} placeholder="Replace with" value={other} onChange={(e) => setOther(e.target.value)} />}
      <button type="submit" className={btn} disabled={!count}>Fill in</button>
      {count > 0 && <button type="button" className="text-sm text-slate-500 underline hover:text-slate-700 dark:hover:text-slate-300" onClick={onClear}>Clear ticks</button>}
      {error && <span role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</span>}
      <span className="basis-full text-xs text-slate-500">You can also paste cells from Excel. Enter or the arrow keys move between rows, Ctrl+D copies the cell above, Esc puts the old value back.</span>
    </form>
  );
}

/** Always in view while there are changes. */
export function SaveBar({ drafts, running, left, saving, onReview, onDiscard }: {
  drafts: Drafts; running: boolean; left: number; saving: boolean; onReview: () => void; onDiscard: () => void;
}) {
  const all = Object.values(drafts);
  const cells = all.reduce((n, d) => n + Object.keys(d.values).length, 0);
  const wrong = all.reduce((n, d) => n + errorsOf(d).length, 0);
  if (!all.length && !running) return null;
  return (
    <div className="sticky -bottom-3 z-20 flex flex-wrap sm:-bottom-4 lg:-bottom-6 items-center gap-3 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
      <p role="status" className="text-sm font-medium text-slate-800 dark:text-slate-100">
        {running ? `Sending to eBay: ${left.toLocaleString()} left. You can leave this page.` : `${plural(cells, 'change')} on ${plural(all.length, 'listing')}, not saved yet`}
      </p>
      {!running && wrong > 0 && <p className="text-sm text-red-600 dark:text-red-400">{wrong === 1 ? '1 cell needs' : `${wrong} cells need`} fixing first</p>}
      {!running && all.length > MAX_ROWS && <p className="text-sm text-red-600 dark:text-red-400">At most {MAX_ROWS} listings can be saved at a time</p>}
      {!running && (
        <div className="ml-auto flex gap-2">
          <button type="button" className={btn} onClick={onDiscard}>Discard</button>
          <PrimaryButton disabled={saving || wrong > 0 || all.length > MAX_ROWS} onClick={onReview}>Review and save</PrimaryButton>
        </div>
      )}
    </div>
  );
}

function Change({ field, from, to, currency }: { field: Field; from: string | number | null | undefined; to: string | number; currency: string }) {
  const show = (v: string | number | null | undefined) => (v == null || v === '' ? 'none' : field === 'price' ? formatPrice(v, currency) : String(v));
  return (
    <li className="break-words text-sm">
      <span className="text-slate-500">{FIELD_LABEL[field]}: </span>
      <span className="text-slate-500 line-through">{show(from)}</span> → <span className="font-medium text-slate-900 dark:text-slate-100">{show(to)}</span>
    </li>
  );
}

/** Old and new values of everything that will be sent, before it is sent. */
export function ReviewPanel({ drafts, saving, error, onSave, onClose }: {
  drafts: Drafts; saving: boolean; error: string; onSave: (confirmLow: boolean) => void; onClose: () => void;
}) {
  const [confirmLow, setConfirmLow] = useState(false);
  // Big price drops first: they are the ones worth a look.
  const all = Object.values(drafts).sort((a, b) => Number(isLowPrice(b)) - Number(isLowPrice(a)));
  const low = all.filter(isLowPrice).length;
  const quantity = all.some((d) => d.values.quantity != null);
  return (
    <Drawer wide title={`Save ${plural(all.length, 'listing')} to eBay`} subtitle="These changes go live on eBay." onClose={onClose}>
      <div className="space-y-4">
        {low > 0 && (
          <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <input type="checkbox" className="mt-1" checked={confirmLow} onChange={(e) => setConfirmLow(e.target.checked)} />
            {low === 1 ? '1 price drops' : `${low} prices drop`} by more than 30%. {low === 1 ? 'It is' : 'They are'} correct; send {low === 1 ? 'it' : 'them'}.
          </label>
        )}
        {quantity && <p className="text-xs text-slate-500">Quantities change on that eBay listing only. Stock counted in Omni stays the same, and the next sale of the part can set it again.</p>}
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {all.map((d) => (
            <li key={d.shown.id} className="space-y-1 p-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs">{d.shown.sku ?? 'No SKU'}</span>
                <span className="text-xs text-slate-500">{d.shown.store}</span>
                {isLowPrice(d) && <Badge tone="amber">Over 30% lower</Badge>}
              </p>
              {d.values.title == null && <p className="truncate text-sm text-slate-600 dark:text-slate-300">{d.shown.title}</p>}
              <ul>
                {FIELDS.filter((f) => d.values[f] != null).map((f) => (
                  <Change key={f} field={f} currency={d.shown.currency} from={d.shown[f]} to={f === 'price' ? parsePrice(d.values.price!)! : d.values[f]!.trim()} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <Notice error={error} />
        <div className="sticky bottom-0 -mx-4 flex gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-950">
          <PrimaryButton disabled={saving || (low > 0 && !confirmLow)} onClick={() => onSave(confirmLow)}>{saving ? 'Sending…' : 'Save to eBay'}</PrimaryButton>
          <button type="button" className={btn} onClick={onClose}>Back to the table</button>
        </div>
      </div>
    </Drawer>
  );
}

const STATUS: Record<string, [tone: string, label: string]> = {
  queued: ['blue', 'Waiting'], running: ['blue', 'Sending'], done: ['green', 'Updated'], failed: ['red', 'Not updated'],
};

/** Who changed what in the table during the last 90 days. */
export function HistoryPanel({ organizationId, onClose }: { organizationId: string; onClose: () => void }) {
  const { data, error, loading } = useLoad((signal) => fetchTableEditHistory(organizationId, signal), [organizationId]);
  return (
    <Drawer wide title="Edit history" subtitle="The latest 200 changes made in this table, up to 90 days back" onClose={onClose}>
      <Notice error={error} />
      {loading && <p role="status" className="text-sm">Loading…</p>}
      {data && !data.items.length && <Empty title="No edits yet">Changes saved from the table are kept here with the old values.</Empty>}
      {!!data?.items.length && (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {data.items.map((h) => (
            <li key={h.id} className="space-y-1 p-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={STATUS[h.status][0]}>{STATUS[h.status][1]}</Badge>
                <span className="font-mono text-xs">{h.sku ?? h.itemId}</span>
                <span className="text-xs text-slate-500">{h.store} · {fmtDate(h.createdAt)}{h.by ? ` · ${h.by}` : ''}</span>
              </p>
              <ul>
                {FIELDS.filter((f) => h.wanted[f] != null).map((f) => (
                  <Change key={f} field={f} currency={h.currency ?? 'USD'} from={h.before[f]} to={h.wanted[f]!} />
                ))}
              </ul>
              {h.status === 'failed' && h.result && <p className="text-xs text-red-700 dark:text-red-300">{h.result}</p>}
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
