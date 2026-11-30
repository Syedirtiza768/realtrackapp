import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Check, CheckCheck, Download, ListChecks, ExternalLink, Loader2, PauseCircle, Pencil, PlayCircle, RefreshCw, RotateCcw, Send, Wrench } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { toProxyUrl } from '../../../lib/imageUrl';
import { messageOf } from '../batch/batchApi';
import {
  issueLabel,
  studioApi,
  STUDIO_STATE_LABEL,
  STUDIO_STATE_TONE,
  type FixAction,
  type IssueGroup,
  type IssueGroupRow,
  type ReportRow,
  type RunReport,
  type StudioIssue,
  type StudioState,
} from './studioApi';

const btn = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
const smallBtn = 'inline-flex min-h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
const primary = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-pink-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-pink-700 disabled:opacity-50';
const ORDER: StudioState[] = ['PUBLISHED', 'READY', 'NEEDS_REVIEW', 'BLOCKED', 'SKIPPED', 'FAILED', 'PAUSED', 'PUBLISHING', 'ENRICHING', 'IMAGES_PROCESSING', 'COMPLIANCE_CHECK', 'UNPUBLISHED', 'IMAGES_READY'];
const FINAL: StudioState[] = ['PUBLISHED', 'READY', 'NEEDS_REVIEW', 'BLOCKED', 'SKIPPED', 'FAILED', 'PAUSED'];
/** Raised before the AI step or by eBay itself: fix the cause, then re-check. */
const NOT_ACCEPTABLE = new Set(['LIVE_CHECK_FAILED', 'LIVE_NOT_LINKED', 'LIVE_SNAPSHOT_FAILED', 'NO_USABLE_IMAGES', 'AI_CHECK_FAILED', 'AI_BILLING', 'ALREADY_LIVE', 'LISTING_BUILD', 'PRICE_MISSING', 'QUANTITY_ZERO', 'MISSING_REQUIRED_ASPECT', 'MEASUREMENT_UNITS']);
const SEVERITY_TONE: Record<string, string> = {
  block: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  review: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
};
/** The field the Edit form opens on, per issue code. */
const CODE_FIELD: Record<string, string> = {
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
const UNIT_CODE = 'MEASUREMENT_UNITS';
const UNITS: Array<{ value: 'in' | 'cm'; label: string }> = [{ value: 'in', label: 'Inches' }, { value: 'cm', label: 'Centimetres' }];
const COMMON_FIELDS = ['title', 'brand', 'price', 'quantity', 'description', 'categoryId', 'aspect:Size', 'aspect:Size Type', 'aspect:Department', 'aspect:Color', 'aspect:Type', 'aspect:Material'];
const OTHER_ASPECT = '__other_aspect__';

const isOpen = (i: StudioIssue) => !i.autoFixed && (i.severity === 'review' || i.severity === 'block');
const fieldName = (f: string) => (f.startsWith('aspect:') ? `Item specific: ${f.slice(7)}` : f === 'categoryId' ? 'Category ID' : f === 'measurementsUnit' ? 'Measurement unit' : f.charAt(0).toUpperCase() + f.slice(1));

function editFieldFor(code: string, row: IssueGroupRow): string {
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

/** Per listing: what is still open, what a person has handled, and whether it can be re-checked. */
type RowStatus = { open: string[]; handled: string[]; pending: string[]; touched: boolean; actionable: boolean };
function rowStatus(r: ReportRow): RowStatus {
  const open = [...new Set(r.issues.filter(isOpen).map((i) => i.code))];
  const resolved = new Set(r.resolvedCodes ?? []);
  const block = new Set(r.issues.filter((i) => isOpen(i) && i.severity === 'block').map((i) => i.code));
  const handled = open.filter((c) => resolved.has(c) && !block.has(c));
  const pending = open.filter((c) => !handled.includes(c));
  const live = !r.checkedLater && r.state !== 'PUBLISHED' && r.state !== 'SKIPPED';
  // A brand/title/photo edit on a blocked row also counts: the re-check runs a fresh AI check.
  const touched = live && open.some((c) => resolved.has(c));
  return { open, handled, pending, touched, actionable: live };
}

function csvCell(v: unknown) {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function downloadCsv(report: RunReport) {
  const lines = [['SKU', 'Title', 'State', 'eBay item', 'On hold', 'Open issue codes', 'Handled (waiting for re-check)', 'Issues', 'AI title', 'AI confidence', 'Applied fields'].join(',')];
  for (const r of report.rows) {
    const st = rowStatus(r);
    const open = r.issues.filter((i) => isOpen(i) && st.pending.includes(i.code));
    lines.push([r.sku, r.title, r.state, r.ebayItemId, r.held ? 'yes' : '', st.pending.join(' '), st.handled.join(' '), open.map((i) => i.message).join(' | '), r.enrichment?.title, r.enrichment?.confidence, r.enrichment?.appliedFields.join(' ')].map(csvCell).join(','));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `publish-studio-${report.batch.id.slice(0, 8)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type FixFn = (group: IssueGroup, action: FixAction, productIds: string[], override?: { field: string; value: string }) => Promise<boolean>;

export default function FashionStudioRunPage() {
  const { id = '' } = useParams();
  const { activeOrganizationId: org, permissions } = useAuth();
  const navigate = useNavigate();
  const canFix = permissions.includes('fashion.listings.update');
  const canRecheck = permissions.includes('fashion.publish');
  const canAutoPublish = permissions.includes('fashion.publish.ai_auto');
  const [report, setReport] = useState<RunReport | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [stateFilter, setStateFilter] = useState<StudioState | 'ALL'>('ALL');
  const [openRow, setOpenRow] = useState<string | null>(null);

  const load = useCallback(() => studioApi.report(id, org).then((r) => { setReport(r); setError(''); }).catch((e) => setError(messageOf(e))), [id, org]);
  useEffect(() => { setNotice(''); void load(); }, [load]);
  const running = report && report.batch.status !== 'completed';
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [running, load]);

  const status = useMemo(() => new Map((report?.rows ?? []).map((r) => [r.productId, rowStatus(r)])), [report]);
  const rowById = useMemo(() => new Map((report?.rows ?? []).map((r) => [r.productId, r])), [report]);
  const rows = useMemo(() => (report?.rows ?? []).filter((r) => stateFilter === 'ALL' || r.state === stateFilter), [report, stateFilter]);
  if (error && !report) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!report) return <p role="status" className="text-sm text-slate-500">Loading run…</p>;
  const n = report.rows.length;
  const done = report.rows.filter((r) => FINAL.includes(r.state)).length;
  const dry = report.batch.dryRun;
  const store = `${report.batch.storeName ?? 'the store'} (${report.batch.marketplaceId ?? 'marketplace'})`;

  const touched = report.rows.filter((r) => status.get(r.productId)?.touched && !r.held);
  const touchedWithOpen = touched.filter((r) => (status.get(r.productId)?.pending.length ?? 0) > 0).length;
  const ready = report.rows.filter((r) => r.state === 'READY' && !r.checkedLater && !r.held);
  const needAttention = report.rows.filter((r) => { const s = status.get(r.productId); return s?.actionable && s.pending.length > 0 && !r.held; }).length;
  const held = report.rows.filter((r) => r.held && status.get(r.productId)?.actionable).length;
  const later = report.rows.filter((r) => r.checkedLater).length;
  const retryable = report.rows.filter((r) => (r.state === 'FAILED' || r.state === 'PAUSED') && !r.checkedLater && !r.held);

  const fix: FixFn = async (group, action, productIds, override) => {
    if (!productIds.length) return false;
    setBusy(`${group.code}:${action}:${productIds.length === 1 ? productIds[0] : 'many'}`); setError(''); setNotice('');
    try {
      const r = await studioApi.fix(id, {
        code: group.code,
        action,
        items: productIds.map((productId) => ({ productId, ...(override ? { field: override.field, value: override.value } : {}) })),
        organizationId: org ?? undefined,
      });
      const failed = r.results.filter((x) => !x.ok);
      if (!r.applied) {
        setError(`${issueLabel(group.code)}: nothing changed. ${failed[0]?.message ?? ''}`);
        return false;
      }
      const verb = action === 'hold' ? 'put on hold' : action === 'release' ? 'released from hold' : action === 'accept' ? 'marked as checked' : action === 'remove' ? 'left out' : 'fixed';
      const next = action === 'hold' || action === 'release' ? '' : ` They are marked done here; ${dry ? 're-check them' : 're-check them to publish'} when you have finished.`;
      setNotice(`${issueLabel(group.code)}: ${r.applied} listing(s) ${verb}${failed.length ? `; ${failed.length} not changed (${failed[0].message})` : ''}.${next}`);
      await load();
      return true;
    } catch (e) { setError(messageOf(e)); return false; } finally { setBusy(''); }
  };

  async function recheck(productIds: string[], publish: boolean) {
    if (!productIds.length) return;
    if (publish && dry && !window.confirm(`Re-check ${productIds.length} listing(s) and publish the ones that pass to ${store}, with no further approval?\n\nListings that still have issues come back to the new report.`)) return;
    setBusy(publish ? 'publish' : 'recheck'); setError(''); setNotice('');
    try {
      const r = await studioApi.recheck(id, { productIds, organizationId: org ?? undefined, ...(dry && publish ? { dryRun: false } : {}) });
      if (r.runs[0]) navigate(`/fashion/publish-studio/runs/${r.runs[0].batchId}`);
      else setError(`Nothing was re-checked${r.notPicked.length ? ` (${r.notPicked.length} listing(s) could not be taken: on hold, in another run, or no longer eligible)` : ''}.`);
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  const publishable = [...new Map([...touched, ...ready].map((r) => [r.productId, r])).values()].map((r) => r.productId);

  return (
    <div className="space-y-5">
      <div>
        <Link to="/fashion/publish-studio" className="text-sm text-slate-500 underline">← Publish Studio</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold">{dry ? 'AI check' : 'Check and publish'} · {report.batch.status === 'waiting' ? report.batch.requestedCount : n} listing(s)</h1>
            <p className="mt-1 text-sm text-slate-500">Started {new Date(report.batch.createdAt).toLocaleString()} · {report.batch.storeName ? `${report.batch.storeName} · ` : ''}{report.batch.marketplaceId} · {dry ? 'check only, nothing is published' : 'listings that pass are published'} · {report.batch.status === 'completed' ? 'finished' : report.batch.status === 'waiting' ? 'waiting for the previous store' : `${done} of ${n} done`}{report.batch.parentBatchId ? <> · re-check of <Link className="underline" to={`/fashion/publish-studio/runs/${report.batch.parentBatchId}`}>an earlier run</Link></> : null}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => void load()}><RefreshCw size={14} className={running ? 'animate-spin motion-reduce:animate-none' : ''} /> Refresh</button>
            <button type="button" className={btn} onClick={() => downloadCsv(report)}><Download size={14} /> Report CSV</button>
            <Link to={`/fashion/publish-studio/runs/${report.batch.id}/track`} className={primary}><ListChecks size={14} /> Track this batch</Link>
          </div>
        </div>
      </div>

      {report.group.length > 1 ? (
        <nav aria-label="Stores in this run" className="rounded-2xl bg-white p-3 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
          <p className="px-1 text-xs font-medium uppercase tracking-wide text-slate-500">Stores in this run, in order</p>
          <ol className="mt-2 flex flex-wrap gap-2">
            {report.group.map((g, i) => {
              const total = Object.values(g.counts).reduce((a, b) => a + (b ?? 0), 0);
              const policies = [g.policyOverrides.fulfillmentPolicyId && 'shipping', g.policyOverrides.paymentPolicyId && 'payment', g.policyOverrides.returnPolicyId && 'return', g.policyOverrides.merchantLocationKey && `location ${g.policyOverrides.merchantLocationKey}`].filter(Boolean);
              return (
                <li key={g.id}>
                  <Link to={`/fashion/publish-studio/runs/${g.id}`} aria-current={g.id === report.batch.id ? 'page' : undefined} className={`block rounded-xl px-3 py-2 text-sm ring-1 ${g.id === report.batch.id ? 'bg-pink-50 ring-pink-400 dark:bg-pink-950/30' : 'ring-slate-200 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800'}`}>
                    <span className="block font-medium">{i + 1}. {g.storeName ?? 'Store'} · {g.marketplaceId}</span>
                    <span className="block text-xs text-slate-500">
                      {g.status === 'waiting' ? `Waiting · ${g.requestedCount} listing(s)` : g.status === 'completed' ? `Finished · ${total}` : `Running · ${total}`}
                      {g.counts.PUBLISHED ? ` · ${g.counts.PUBLISHED} published` : ''}{g.counts.READY ? ` · ${g.counts.READY} ready` : ''}{g.counts.NEEDS_REVIEW ? ` · ${g.counts.NEEDS_REVIEW} to fix` : ''}
                      {policies.length ? ` · chosen ${policies.join(', ')}` : ' · store defaults'}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </nav>
      ) : null}
      {report.batch.status === 'waiting' ? <p role="status" className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">This store starts when the store before it in the run has finished. The listings reuse the stored Claude check, so no new AI call is made unless a listing changed since.</p> : null}

      <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" role="progressbar" aria-valuemin={0} aria-valuemax={n} aria-valuenow={done}>
        <div className="h-full bg-pink-600 transition-all" style={{ width: `${n ? (done / n) * 100 : 0}%` }} />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {ORDER.filter((s) => report.totals[s]).map((s) => (
          <button key={s} type="button" aria-pressed={stateFilter === s} onClick={() => setStateFilter(stateFilter === s ? 'ALL' : s)} className={`rounded-xl p-3 text-left ring-1 ring-slate-200 dark:ring-slate-700 ${stateFilter === s ? 'bg-pink-50 ring-pink-400 dark:bg-pink-950/30' : 'bg-white dark:bg-slate-900'}`}>
            <span className="block text-2xl font-semibold tabular-nums">{report.totals[s]}</span>
            <span className="text-xs text-slate-500">{STUDIO_STATE_LABEL[s]}</span>
          </button>
        ))}
      </div>
      {(report.totals.PAUSED ?? 0) > 0 ? <p className="flex flex-wrap items-center gap-2 rounded-lg bg-orange-50 p-3 text-sm text-orange-900 dark:bg-orange-950/40 dark:text-orange-200"><PauseCircle size={16} /> The AI provider refused for billing or credit. Those rows are unchanged; top up, then retry them below.</p> : null}

      {/* What happens next: the one place to re-check (and publish) what was handled. */}
      {canRecheck && !running && (touched.length || (dry && canAutoPublish && ready.length) || retryable.length) ? (
        <section aria-label="Next step" className="sticky top-2 z-10 rounded-2xl bg-white p-4 shadow-md ring-1 ring-pink-200 dark:bg-slate-900 dark:ring-pink-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <p className="font-semibold">
                {touched.length ? `${touched.length} listing(s) fixed or checked, waiting for the re-check` : 'Nothing fixed yet'}
                {dry && ready.length ? ` · ${ready.length} passed the check` : ''}
              </p>
              <p className="text-xs text-slate-500">
                {touchedWithOpen ? `${touchedWithOpen} of them still have other open issues and will come back to the new report. ` : ''}
                {dry ? 'A re-check reuses the stored AI result unless the title, brand, category or photos changed.' : `A re-check publishes the listings that pass to ${store}.`}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {retryable.length ? <button type="button" className={btn} disabled={!!busy} onClick={() => void recheck(retryable.map((r) => r.productId), false)}><RotateCcw size={14} /> Retry {retryable.length} failed / paused</button> : null}
              {touched.length ? (
                <button type="button" className={dry ? btn : primary} disabled={!!busy} onClick={() => void recheck(touched.map((r) => r.productId), false)}>
                  {busy === 'recheck' ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} {dry ? `Re-check ${touched.length}` : `Re-check and publish ${touched.length}`}
                </button>
              ) : null}
              {dry && canAutoPublish && publishable.length ? (
                <button type="button" className={primary} disabled={!!busy} onClick={() => void recheck(publishable, true)}>
                  {busy === 'publish' ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Re-check and publish {publishable.length}…
                </button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}
      {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null}
      {notice ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">{notice}</p> : null}

      <section aria-labelledby="studio-groups">
        <h2 id="studio-groups" className="text-xl font-semibold">Issues to fix</h2>
        <p className="mt-0.5 text-sm text-slate-500">
          {needAttention ? `${needAttention} listing(s) still need attention.` : running ? 'Rows are still being checked.' : 'Every issue is handled.'}
          {held ? ` ${held} on hold.` : ''}
          {later ? ` ${later} ${later === 1 ? 'was' : 'were'} checked again in a later run and ${later === 1 ? 'is' : 'are'} reported there.` : ''}
          {' '}A listing can have several issues; it passes only when all of them are handled.
        </p>
        <div className="mt-3 space-y-3">
          {report.groups.map((g) => <GroupCard key={g.code} group={g} canFix={canFix} busy={busy} rowById={rowById} onFix={fix} />)}
        </div>
      </section>

      <section aria-labelledby="studio-rows">
        <h2 id="studio-rows" className="text-xl font-semibold">Listings{stateFilter !== 'ALL' ? ` · ${STUDIO_STATE_LABEL[stateFilter]}` : ''}</h2>
        <div className="mt-3 overflow-x-auto rounded-xl bg-white shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800"><tr><th className="p-3">Item</th><th className="p-3">State</th><th className="p-3">AI enrichment</th><th className="p-3">eBay</th></tr></thead>
            <tbody>
              {rows.map((r) => <RowLine key={r.productId} row={r} status={status.get(r.productId)!} open={openRow === r.productId} onToggle={() => setOpenRow(openRow === r.productId ? null : r.productId)} />)}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function GroupCard({ group, canFix, busy, rowById, onFix }: {
  group: IssueGroup;
  canFix: boolean;
  busy: string;
  rowById: Map<string, ReportRow>;
  onFix: FixFn;
}) {
  const doneCount = group.done ?? group.rows.filter((r) => r.done).length;
  const pending = group.rows.filter((r) => !r.done && !r.held);
  const [open, setOpen] = useState(pending.length > 0 && group.count <= 8);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const sel = pending.filter((r) => selected.has(r.productId));
  const target = sel.length ? sel : pending;
  const targetWithFix = target.filter((r) => (r.fixes?.length ?? 0) > 0 || r.fix);
  const isBlock = group.severity === 'block';
  const canAccept = !isBlock && !NOT_ACCEPTABLE.has(group.code);
  const isBusy = busy.startsWith(`${group.code}:`);
  const scope = sel.length ? `${sel.length} selected` : String(target.length);
  const allSelected = pending.length > 0 && sel.length === pending.length;
  const run = async (action: FixAction, ids: string[]) => { if (await onFix(group, action, ids)) setSelected(new Set()); };
  const settled = pending.length === 0;
  const heldCount = group.rows.filter((r) => r.held && !r.done).length;

  return (
    <div className={`rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800 ${settled ? 'opacity-75' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="flex flex-wrap items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          {settled ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Done</span> : <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${SEVERITY_TONE[group.severity] ?? 'bg-slate-100 dark:bg-slate-800'}`}>{isBlock ? 'Blocks' : 'To fix'}</span>}
          <span className="font-semibold">{issueLabel(group.code)}</span>
          <span className="text-sm text-slate-500">
            {group.count} listing(s)
            {doneCount ? ` · ${doneCount} done` : ''}
            {heldCount ? ` · ${heldCount} on hold` : ''}
            {group.fixable ? ` · ${group.fixable} with a suggested fix` : ''}
          </span>
        </button>
        {canFix && pending.length && group.code === UNIT_CODE ? (
          <div className="flex flex-wrap gap-2">
            {UNITS.map((u) => (
              <button key={u.value} type="button" className={u.value === 'in' ? primary : btn} disabled={isBusy} onClick={async () => { if (await onFix(group, 'apply', target.map((r) => r.productId), { field: 'measurementsUnit', value: u.value })) setSelected(new Set()); }}>
                {u.label} ({scope})
              </button>
            ))}
            <button type="button" className={btn} disabled={isBusy} onClick={() => void run('hold', target.map((r) => r.productId))}><PauseCircle size={14} /> Hold ({scope})</button>
          </div>
        ) : canFix && pending.length ? (
          <div className="flex flex-wrap gap-2">
            {targetWithFix.length ? <button type="button" className={primary} disabled={isBusy} onClick={() => void run('apply', targetWithFix.map((r) => r.productId))}>{isBusy && busy.includes(':apply:') ? <Loader2 size={14} className="animate-spin" /> : <Wrench size={14} />} Apply suggested fix ({sel.length ? `${targetWithFix.length} selected` : targetWithFix.length})</button> : null}
            {canAccept ? <button type="button" className={btn} disabled={isBusy} onClick={() => void run('accept', target.map((r) => r.productId))}><CheckCheck size={14} /> Mark as checked ({scope})</button> : null}
            <button type="button" className={btn} disabled={isBusy} onClick={() => void run('hold', target.map((r) => r.productId))}><PauseCircle size={14} /> Hold ({scope})</button>
          </div>
        ) : null}
      </div>
      {isBlock && pending.length ? <p className="mt-2 text-xs text-slate-500">This stops the listing and cannot be marked as checked. Correct the brand or the photos with Edit (the re-check then runs a fresh AI check), or put the listing on hold.</p> : null}
      {group.code === UNIT_CODE && pending.length ? <p className="mt-2 text-xs text-slate-500">The imported measurements have no unit, and eBay needs one. Read the values on each row (a T-shirt chest of 20 is inches; 50 is centimetres), then confirm the unit for the selected rows or all of them. The labels in the source are not reliable, so go by the numbers.</p> : null}
      {!isBlock && !canAccept && pending.length && group.code !== UNIT_CODE ? <p className="mt-2 text-xs text-slate-500">Fix the cause with Edit, then re-check; this one cannot be marked as checked.</p> : null}
      {open ? (
        <>
          {canFix && pending.length > 1 ? (
            <label className="mt-3 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(pending.map((r) => r.productId)))} />
              Select all {pending.length} to fix (the buttons above then act on the selection)
            </label>
          ) : null}
          <ul className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
            {group.rows.map((r) => (
              <GroupRow
                key={r.productId}
                group={group}
                row={r}
                full={rowById.get(r.productId)}
                canFix={canFix}
                canAccept={canAccept}
                busy={busy}
                selected={selected.has(r.productId)}
                onSelect={() => setSelected((p) => { const n = new Set(p); if (n.has(r.productId)) n.delete(r.productId); else n.add(r.productId); return n; })}
                editing={editing === r.productId}
                onEdit={(on) => setEditing(on ? r.productId : null)}
                onFix={onFix}
              />
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function GroupRow({ group, row: r, full, canFix, canAccept, busy, selected, onSelect, editing, onEdit, onFix }: {
  group: IssueGroup;
  row: IssueGroupRow;
  full: ReportRow | undefined;
  canFix: boolean;
  canAccept: boolean;
  busy: string;
  selected: boolean;
  onSelect: () => void;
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
      {canFix && pending ? <input type="checkbox" className="mt-3" aria-label={`Select ${r.sku ?? r.title}`} checked={selected} onChange={onSelect} /> : r.done ? <Check size={16} className="mt-3 text-emerald-600" aria-label="Done" /> : <PauseCircle size={16} className="mt-3 text-orange-600" aria-label="On hold" />}
      {r.thumbnail ? <img src={toProxyUrl(r.thumbnail)} alt="" className="h-12 w-12 rounded object-cover" loading="lazy" /> : <span className="h-12 w-12 rounded bg-slate-100 dark:bg-slate-800" />}
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-mono text-xs">{r.sku}</span> · {r.title}
          {r.done ? <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Done · waiting for re-check</span> : null}
          {r.held ? <span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-medium text-orange-800 dark:bg-orange-950 dark:text-orange-200">On hold</span> : null}
        </p>
        <p className="text-xs text-slate-600 dark:text-slate-300">{r.message}</p>
        {group.code === UNIT_CODE ? <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-200">Measurements: {full?.measurements ?? 'none recorded'}{full?.measurementsUnit ? ` · unit ${full.measurementsUnit}` : ''}</p> : null}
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

function EditForm({ code, row, full, onCancel, onSave }: {
  code: string;
  row: IssueGroupRow;
  full: ReportRow | undefined;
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

function RowLine({ row, status, open, onToggle }: { row: ReportRow; status: RowStatus; open: boolean; onToggle: () => void }) {
  const openIssues = row.issues.filter((i) => isOpen(i) && status.pending.includes(i.code));
  const notes = row.issues.filter((i) => i.autoFixed || i.severity === 'warn' || i.severity === 'info');
  return (
    <>
      <tr className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50" onClick={onToggle} aria-expanded={open}>
        <td className="p-3">
          <div className="flex items-center gap-2">
            {row.thumbnail ? <img src={toProxyUrl(row.thumbnail)} alt="" className="h-10 w-10 rounded object-cover" loading="lazy" /> : <span className="h-10 w-10 rounded bg-slate-100 dark:bg-slate-800" />}
            <div className="min-w-0"><p className="font-mono text-xs">{row.sku}</p><p className="max-w-md truncate">{row.title}</p></div>
          </div>
        </td>
        <td className="p-3">
          <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STUDIO_STATE_TONE[row.state]}`}>{STUDIO_STATE_LABEL[row.state]}</span>
          {row.held ? <span className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-800 dark:bg-orange-950 dark:text-orange-200">On hold</span> : null}
          {row.laterRun ? (
            <Link className="ml-2 text-xs text-pink-600 underline" to={`/fashion/publish-studio/runs/${row.laterRun.batchId}`} onClick={(e) => e.stopPropagation()}>Checked again: {STUDIO_STATE_LABEL[row.laterRun.state] ?? row.laterRun.state}</Link>
          ) : status.open.length ? (
            <span className="ml-2 text-xs text-slate-500">{status.pending.length ? `${status.pending.length} open` : ''}{status.pending.length && status.handled.length ? ' · ' : ''}{status.handled.length ? `${status.handled.length} done` : ''}</span>
          ) : null}
        </td>
        <td className="p-3 text-xs text-slate-600 dark:text-slate-300">{row.enrichment ? `${row.enrichment.confidence ?? '?'} confidence · ${row.enrichment.appliedFields.length ? `wrote ${row.enrichment.appliedFields.length} field(s)` : 'nothing written'}` : '—'}</td>
        <td className="p-3 text-xs">{row.ebayItemId ? <a className="inline-flex items-center gap-1 text-pink-600 underline" href={`https://www.ebay.com/itm/${row.ebayItemId}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{row.ebayItemId} <ExternalLink size={11} /></a> : row.error ? <span className="text-red-700">{row.error.slice(0, 80)}</span> : '—'}{row.hasLiveSnapshot ? <span className="ml-1 text-slate-500">(backup kept)</span> : null}</td>
      </tr>
      {open ? (
        <tr className="bg-slate-50 dark:bg-slate-800/40">
          <td colSpan={4} className="p-4 text-sm">
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="font-medium">Photos</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {row.photos.map((p) => (
                    <figure key={p.index} className="w-20">
                      {p.thumb ? <img src={toProxyUrl(p.thumb)} alt={`Photo ${p.index + 1}`} className={`h-20 w-20 rounded object-cover ${p.excluded ? 'opacity-40 ring-2 ring-red-400' : ''}`} loading="lazy" /> : null}
                      <figcaption className="mt-0.5 text-[11px] text-slate-500">{p.index + 1}{p.excluded ? ` · removed: ${p.excluded.reason.replace(/^Photo \d+: /, '')}` : ''}</figcaption>
                    </figure>
                  ))}
                </div>
              </div>
              <div>
                {row.enrichment ? (
                  <>
                    <p className="font-medium">AI title</p>
                    <p className="text-slate-700 dark:text-slate-200">{row.enrichment.title}</p>
                    <p className="mt-1 text-xs text-slate-500">Verdict {row.enrichment.verdict} · {row.enrichment.confidence} confidence · enriched {new Date(row.enrichment.createdAt).toLocaleString()}{row.enrichment.appliedFields.length ? ` · wrote ${row.enrichment.appliedFields.join(', ')}` : ''}</p>
                    {row.enrichment.citations.length ? <p className="mt-1 text-xs text-slate-500">Web sources: {row.enrichment.citations.slice(0, 4).map((c, i) => <a key={c.url} className="underline" href={c.url} target="_blank" rel="noreferrer">{i ? ', ' : ''}{c.title || safeHost(c.url)}</a>)}</p> : null}
                  </>
                ) : null}
                {openIssues.length ? <><p className="mt-3 font-medium">Open issues</p><ul className="mt-1 list-disc pl-5 text-xs">{openIssues.map((i, k) => <li key={k}><strong>{issueLabel(i.code)}:</strong> {i.message}</li>)}</ul></> : null}
                {status.handled.length ? <p className="mt-3 text-xs text-emerald-700 dark:text-emerald-300">Done, waiting for the re-check: {status.handled.map(issueLabel).join(', ')}</p> : null}
                {notes.length ? <><p className="mt-3 font-medium">Notes</p><ul className="mt-1 list-disc pl-5 text-xs text-slate-500">{notes.map((i, k) => <li key={k}>{i.message}</li>)}</ul></> : null}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function safeHost(url: string) {
  try { return new URL(url).hostname; } catch { return url; }
}
