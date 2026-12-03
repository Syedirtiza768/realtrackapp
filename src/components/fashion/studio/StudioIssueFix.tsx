import { useState } from 'react';
import { Check, CheckCheck, Loader2, PauseCircle, Pencil, PlayCircle, Sparkles, Wrench } from 'lucide-react';
import { toProxyUrl } from '../../../lib/imageUrl';
import { issueLabel, type FixAction, type IssueGroup, type IssueGroupRow, type ReportRow } from './studioApi';

/**
 * The issue row of the Publish Studio (Apply suggested fix, Edit, Mark as
 * checked, Hold / Release hold, measurement unit) shared by the run report
 * and the batch tracking page, so both fix a listing the same way.
 */

export const btn = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
export const smallBtn = 'inline-flex min-h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
export const primary = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-pink-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-pink-700 disabled:opacity-50';
/** Raised before the AI step or by eBay itself: fix the cause, then re-check. */
export const NOT_ACCEPTABLE = new Set(['LIVE_CHECK_FAILED', 'LIVE_NOT_LINKED', 'LIVE_VARIATION', 'LIVE_CURRENCY', 'LIVE_SNAPSHOT_FAILED', 'NO_USABLE_IMAGES', 'AI_CHECK_FAILED', 'AI_BILLING', 'ALREADY_LIVE', 'LISTING_BUILD', 'PRICE_MISSING', 'QUANTITY_ZERO', 'MISSING_REQUIRED_ASPECT', 'MEASUREMENT_UNITS']);
export const SEVERITY_TONE: Record<string, string> = {
  block: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  review: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
};
/** The field the Edit form opens on, per issue code. */
export const CODE_FIELD: Record<string, string> = {
  PRICE_MISSING: 'price',
  QUANTITY_ZERO: 'quantity',
  BRAND_MISSING: 'brand',
  BRAND_LABEL_MISMATCH: 'brand',
  LOGO_BRAND_MISMATCH: 'brand',
  BRAND_TITLE_MISMATCH: 'title',
  BRAND_COLLAB_CHECK: 'title',
  KEYWORD_SPAM: 'title',
  CONDITION_WORDING: 'title',
  CATEGORY_MISMATCH: 'categoryId',
  DEPARTMENT_MISMATCH: 'aspect:Department',
  SIZE_TYPE_MISMATCH: 'aspect:Size Type',
  SIZE_NOT_ALLOWED: 'aspect:Size',
  MEASUREMENT_UNITS: 'measurementsUnit',
};
/** Imported measurements carry no unit; a person confirms it from the values. */
export const UNIT_CODE = 'MEASUREMENT_UNITS';
export const UNITS: Array<{ value: 'in' | 'cm'; label: string }> = [{ value: 'in', label: 'Inches' }, { value: 'cm', label: 'Centimetres' }];
export const COMMON_FIELDS = ['title', 'brand', 'price', 'quantity', 'description', 'categoryId', 'aspect:Size', 'aspect:Size Type', 'aspect:Department', 'aspect:Color', 'aspect:Type', 'aspect:Material'];
export const OTHER_ASPECT = '__other_aspect__';

export const fieldName = (f: string) => (f.startsWith('aspect:') ? `Item specific: ${f.slice(7)}` : f === 'categoryId' ? 'Category ID' : f === 'measurementsUnit' ? 'Measurement unit' : f.charAt(0).toUpperCase() + f.slice(1));

export function editFieldFor(code: string, row: IssueGroupRow): string {
  if (row.fixes?.[0] ?? row.fix) return (row.fixes?.[0] ?? row.fix)!.field;
  if (code === 'MISSING_REQUIRED_ASPECT') {
    const m = /eBay requires (.+?) for this category/.exec(row.message);
    if (m) return `aspect:${m[1]}`;
  }
  if (CODE_FIELD[code]) return CODE_FIELD[code];
  if (row.field === 'category') return 'categoryId';
  if (row.field && row.field !== 'images') return row.field;
  return 'title';
}


export type FixFn = (group: IssueGroup, action: FixAction, productIds: string[], override?: { field: string; value: string }) => Promise<boolean>;

/** Fields the Edit form reads from the listing itself. */
export type FixRowData = Partial<Pick<ReportRow, 'title' | 'brand' | 'price' | 'quantity' | 'resolvedCodes' | 'measurements' | 'measurementsUnit'>>;

/** Whether "Mark as checked" is allowed for an issue group. */
export const canAcceptGroup = (group: IssueGroup) => group.severity !== 'block' && !NOT_ACCEPTABLE.has(group.code);

export function GroupRow({ group, row: r, full, canFix, canAccept, busy, selected = false, onSelect, editing, onEdit, onFix, selectable = true }: {
  group: IssueGroup;
  row: IssueGroupRow;
  full: FixRowData | undefined;
  canFix: boolean;
  canAccept: boolean;
  busy: string;
  selected?: boolean;
  onSelect?: () => void;
  /** Show a selection checkbox (the run report's group toolbar uses it). */
  selectable?: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onFix: FixFn;
}) {
  const fixes = r.fixes?.length ? r.fixes : r.fix ? [r.fix] : [];
  const pending = !r.done && !r.held;
  const rowBusy = busy.startsWith(`${group.code}:`) && (busy.endsWith(`:${r.productId}`) || busy.endsWith(':many'));
  const resolved = new Set(full?.resolvedCodes ?? []);
  const others = (r.otherCodes ?? []).filter((c) => !resolved.has(c));
  return (
    <li className={`flex flex-wrap items-start gap-3 py-2 ${pending ? '' : 'opacity-70'}`}>
      {canFix && pending && selectable ? <input type="checkbox" className="mt-3" aria-label={`Select ${r.sku ?? r.title}`} checked={selected} onChange={onSelect} /> : pending ? null : r.done ? <Check size={16} className="mt-3 text-emerald-600" aria-label="Done" /> : <PauseCircle size={16} className="mt-3 text-orange-600" aria-label="On hold" />}
      {r.thumbnail ? <img src={toProxyUrl(r.thumbnail)} alt="" className="h-12 w-12 rounded object-cover" loading="lazy" /> : <span className="h-12 w-12 rounded bg-slate-100 dark:bg-slate-800" />}
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-mono text-xs">{r.sku}</span> · {r.title}
          {r.done ? <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Done · waiting for re-check</span> : null}
          {r.held ? <span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-medium text-orange-800 dark:bg-orange-950 dark:text-orange-200">On hold</span> : null}
        </p>
        <p className="text-xs text-slate-600 dark:text-slate-300">{r.message}</p>
        {group.code === UNIT_CODE ? <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-200">Measurements: {full?.measurements ?? 'none recorded'}{full?.measurementsUnit ? ` · unit ${full.measurementsUnit}` : ''}</p> : null}
        {r.ai && r.ai.reason ? (
          <p className="mt-0.5 flex items-start gap-1 text-xs text-violet-700 dark:text-violet-300">
            <Sparkles size={12} className="mt-0.5 shrink-0" aria-hidden />
            <span>AI {r.ai.action === 'accept' ? 'checked it' : r.ai.action === 'set' ? 'suggests a fix' : 'could not settle it'} ({r.ai.confidence} confidence): {r.ai.reason}{r.ai.action !== 'none' && r.ai.confidence !== 'high' ? ' · not applied automatically, so check it and click Apply' : ''}</span>
          </p>
        ) : null}
        {fixes.length ? <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-300">Suggested: {fixes.map((f) => `${f.label}${f.from ? ` (was “${f.from}”)` : ''}`).join(' · ')}</p> : null}
        {others.length ? <p className="mt-0.5 text-xs text-slate-500">Also open on this listing: {others.map(issueLabel).join(', ')}</p> : null}
        {editing ? <EditForm code={group.code} row={r} full={full} onCancel={() => onEdit(false)} onSave={async (field, value) => { if (await onFix(group, 'apply', [r.productId], { field, value })) onEdit(false); }} /> : null}
      </div>
      {canFix && !editing ? (
        <div className="flex flex-wrap gap-1">
          {pending && group.code === UNIT_CODE ? UNITS.map((u) => <button key={u.value} type="button" className={smallBtn} disabled={rowBusy} onClick={() => void onFix(group, 'apply', [r.productId], { field: 'measurementsUnit', value: u.value })}>{u.label}</button>) : null}
          {pending && fixes.length ? <button type="button" className={smallBtn} disabled={rowBusy} onClick={() => void onFix(group, 'apply', [r.productId])}><Wrench size={12} /> Apply</button> : null}
          {!r.held ? <button type="button" className={smallBtn} onClick={() => onEdit(true)}><Pencil size={12} /> Edit</button> : null}
          {pending && canAccept ? <button type="button" className={smallBtn} disabled={rowBusy} onClick={() => void onFix(group, 'accept', [r.productId])}><CheckCheck size={12} /> Checked</button> : null}
          {pending ? <button type="button" className={smallBtn} disabled={rowBusy} onClick={() => void onFix(group, 'hold', [r.productId])}><PauseCircle size={12} /> Hold</button> : null}
          {r.held ? <button type="button" className={smallBtn} disabled={rowBusy} onClick={() => void onFix(group, 'release', [r.productId])}><PlayCircle size={12} /> Release hold</button> : null}
        </div>
      ) : null}
    </li>
  );
}

export function EditForm({ code, row, full, onCancel, onSave }: {
  code: string;
  row: IssueGroupRow;
  full: FixRowData | undefined;
  onCancel: () => void;
  onSave: (field: string, value: string) => Promise<void>;
}) {
  const fixes = row.fixes?.length ? row.fixes : row.fix ? [row.fix] : [];
  const initial = editFieldFor(code, row);
  const options = [...new Set([...fixes.map((f) => f.field), initial, ...COMMON_FIELDS])];
  const current = (f: string) => {
    const fx = fixes.find((x) => x.field === f);
    if (fx) return fx.to;
    if (f === 'title') return full?.title ?? row.title ?? '';
    if (f === 'brand') return full?.brand ?? '';
    if (f === 'price') return full?.price ?? '';
    if (f === 'quantity') return full?.quantity != null ? String(full.quantity) : '';
    if (f === 'measurementsUnit') return full?.measurementsUnit ?? '';
    return '';
  };
  const [field, setField] = useState(initial);
  const [aspectName, setAspectName] = useState('');
  const [value, setValue] = useState(current(initial));
  const [saving, setSaving] = useState(false);
  const effective = field === OTHER_ASPECT ? `aspect:${aspectName.trim()}` : field;
  const valid = value.trim() && (field !== OTHER_ASPECT || aspectName.trim());
  const hint = field === 'measurementsUnit' ? `Measurements: ${full?.measurements ?? 'none recorded'}` : field === 'price' ? 'Amount in the store currency, e.g. 24.99' : field === 'categoryId' ? 'eBay category ID (numbers only)' : field === 'quantity' ? 'Whole number' : field.startsWith('aspect:') || field === OTHER_ASPECT ? 'Value exactly as eBay lists it' : field === 'title' ? 'Up to 80 characters' : '';
  const titleTooLong = field === 'title' && value.trim().length > 80;
  return (
    <form
      className="mt-2 space-y-1.5 rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60"
      onSubmit={async (e) => { e.preventDefault(); if (!valid || titleTooLong) return; setSaving(true); try { await onSave(effective, value.trim()); } finally { setSaving(false); } }}
    >
      <div className="flex flex-wrap gap-2">
        <select aria-label="Field to change" className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={field} onChange={(e) => { setField(e.target.value); setValue(e.target.value === OTHER_ASPECT ? '' : current(e.target.value)); }}>
          {options.map((f) => <option key={f} value={f}>{fieldName(f)}</option>)}
          <option value={OTHER_ASPECT}>Other item specific…</option>
        </select>
        {field === OTHER_ASPECT ? <input aria-label="Item specific name" placeholder="Name, e.g. Inseam" className="w-40 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={aspectName} onChange={(e) => setAspectName(e.target.value)} /> : null}
        {field === 'measurementsUnit'
          ? <select aria-label="New value" className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={value} onChange={(e) => setValue(e.target.value)}><option value="">Choose…</option>{UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}</select>
          : field === 'description'
          ? <textarea aria-label="New value" rows={4} className="min-w-64 flex-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={value} onChange={(e) => setValue(e.target.value)} />
          : <input aria-label="New value" inputMode={field === 'price' ? 'decimal' : field === 'quantity' || field === 'categoryId' ? 'numeric' : undefined} className="min-w-48 flex-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={value} onChange={(e) => setValue(e.target.value)} />}
        <button type="submit" className={primary} disabled={!valid || titleTooLong || saving}>{saving ? <Loader2 size={14} className="animate-spin" /> : null} Save</button>
        <button type="button" className={btn} onClick={onCancel}>Cancel</button>
      </div>
      <p className={`text-[11px] ${titleTooLong ? 'text-red-700 dark:text-red-300' : 'text-slate-500'}`}>
        {titleTooLong ? `Title is ${value.trim().length} characters; eBay allows 80.` : hint}
        {hint || titleTooLong ? ' · ' : ''}Saving writes the catalogue listing and marks “{issueLabel(code)}” done for it.
      </p>
    </form>
  );
}
