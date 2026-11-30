import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Check, CheckCheck, Download, ExternalLink, Loader2, PauseCircle, Pencil, RefreshCw, RotateCcw, Wrench } from 'lucide-react';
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
  type ReportRow,
  type RunReport,
  type StudioState,
} from './studioApi';

const btn = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200';
const primary = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-pink-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-pink-700 disabled:opacity-50';
const ORDER: StudioState[] = ['PUBLISHED', 'READY', 'NEEDS_REVIEW', 'BLOCKED', 'SKIPPED', 'FAILED', 'PAUSED', 'PUBLISHING', 'ENRICHING', 'IMAGES_PROCESSING', 'COMPLIANCE_CHECK', 'UNPUBLISHED', 'IMAGES_READY'];
const FINAL: StudioState[] = ['PUBLISHED', 'READY', 'NEEDS_REVIEW', 'BLOCKED', 'SKIPPED', 'FAILED', 'PAUSED'];
/** Raised before the AI step or by eBay itself: fix the cause, then re-check. */
const NOT_ACCEPTABLE = new Set(['LIVE_CHECK_FAILED', 'LIVE_NOT_LINKED', 'LIVE_SNAPSHOT_FAILED', 'NO_USABLE_IMAGES', 'AI_CHECK_FAILED', 'AI_BILLING', 'ALREADY_LIVE']);
const SEVERITY_TONE: Record<string, string> = {
  block: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  review: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
};

function csvCell(v: unknown) {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function downloadCsv(report: RunReport) {
  const lines = [['SKU', 'Title', 'State', 'eBay item', 'Issue codes', 'Issues', 'AI title', 'AI confidence', 'Applied fields'].join(',')];
  for (const r of report.rows) {
    const open = r.issues.filter((i) => !i.autoFixed && (i.severity === 'review' || i.severity === 'block'));
    lines.push([r.sku, r.title, r.state, r.ebayItemId, open.map((i) => i.code).join(' '), open.map((i) => i.message).join(' | '), r.enrichment?.title, r.enrichment?.confidence, r.enrichment?.appliedFields.join(' ')].map(csvCell).join(','));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `publish-studio-${report.batch.id.slice(0, 8)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function FashionStudioRunPage() {
  const { id = '' } = useParams();
  const { activeOrganizationId: org, permissions } = useAuth();
  const navigate = useNavigate();
  const canFix = permissions.includes('fashion.listings.update');
  const canRecheck = permissions.includes('fashion.publish');
  const [report, setReport] = useState<RunReport | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [fixed, setFixed] = useState<Set<string>>(new Set());
  const [stateFilter, setStateFilter] = useState<StudioState | 'ALL'>('ALL');
  const [openRow, setOpenRow] = useState<string | null>(null);

  const load = useCallback(() => studioApi.report(id, org).then((r) => { setReport(r); setError(''); }).catch((e) => setError(messageOf(e))), [id, org]);
  useEffect(() => { void load(); }, [load]);
  const running = report && report.batch.status !== 'completed';
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [running, load]);

  const rows = useMemo(() => (report?.rows ?? []).filter((r) => stateFilter === 'ALL' || r.state === stateFilter), [report, stateFilter]);
  if (error && !report) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!report) return <p role="status" className="text-sm text-slate-500">Loading run…</p>;
  const n = report.rows.length;
  const done = report.rows.filter((r) => FINAL.includes(r.state)).length;

  async function fix(group: IssueGroup, action: FixAction, productIds: string[], override?: { field: string; value: string }) {
    if (!productIds.length) return;
    setBusy(`${group.code}:${action}`); setError(''); setNotice('');
    try {
      const r = await studioApi.fix(id, {
        code: group.code,
        action,
        items: productIds.map((productId) => ({ productId, ...(override ? { field: override.field, value: override.value } : {}) })),
        organizationId: org ?? undefined,
      });
      const ok = r.results.filter((x) => x.ok).map((x) => x.productId);
      if (action !== 'remove') setFixed((p) => new Set([...p, ...ok]));
      const failed = r.results.filter((x) => !x.ok);
      if (!r.applied) {
        setError(`${issueLabel(group.code)}: nothing changed. ${failed[0]?.message ?? ''}`);
        return;
      }
      setNotice(`${issueLabel(group.code)}: ${r.applied} row(s) ${action === 'hold' ? 'held' : action === 'accept' ? 'marked as checked' : action === 'remove' ? 'left out' : 'fixed'}${failed.length ? `, ${failed.length} failed (${failed[0].message})` : ''}. Re-check the fixed rows to publish them.`);
      await load();
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  async function recheck(productIds: string[]) {
    if (!productIds.length) return;
    setBusy('recheck'); setError('');
    try {
      const r = await studioApi.recheck(id, { productIds, organizationId: org ?? undefined });
      setFixed(new Set());
      if (r.runs[0]) navigate(`/fashion/publish-studio/runs/${r.runs[0].batchId}`);
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  const fixedIds = [...fixed].filter((pid) => report.rows.some((r) => r.productId === pid));
  const recheckable = report.rows.filter((r) => ['NEEDS_REVIEW', 'FAILED', 'PAUSED', 'READY'].includes(r.state)).map((r) => r.productId);

  return (
    <div className="space-y-5">
      <div>
        <Link to="/fashion/publish-studio" className="text-sm text-slate-500 underline">← Publish Studio</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold">{report.batch.dryRun ? 'AI check' : 'Check and publish'} · {report.batch.status === 'waiting' ? report.batch.requestedCount : n} listing(s)</h1>
            <p className="mt-1 text-sm text-slate-500">Started {new Date(report.batch.createdAt).toLocaleString()} · {report.batch.storeName ? `${report.batch.storeName} · ` : ''}{report.batch.marketplaceId} · {report.batch.status === 'completed' ? 'finished' : report.batch.status === 'waiting' ? 'waiting for the previous store' : `${done} of ${n} done`}{report.batch.parentBatchId ? <> · re-check of <Link className="underline" to={`/fashion/publish-studio/runs/${report.batch.parentBatchId}`}>an earlier run</Link></> : null}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => void load()}><RefreshCw size={14} className={running ? 'animate-spin motion-reduce:animate-none' : ''} /> Refresh</button>
            <button type="button" className={btn} onClick={() => downloadCsv(report)}><Download size={14} /> Report CSV</button>
            {canRecheck && fixedIds.length ? <button type="button" className={primary} disabled={busy === 'recheck'} onClick={() => void recheck(fixedIds)}>{busy === 'recheck' ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} Re-check {fixedIds.length} fixed row(s)</button> : null}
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
      {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null}
      {notice ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">{notice}</p> : null}

      <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" role="progressbar" aria-valuemin={0} aria-valuemax={n} aria-valuenow={done}>
        <div className="h-full bg-pink-600 transition-all" style={{ width: `${n ? (done / n) * 100 : 0}%` }} />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {ORDER.filter((s) => report.totals[s]).map((s) => (
          <button key={s} type="button" onClick={() => setStateFilter(stateFilter === s ? 'ALL' : s)} className={`rounded-xl p-3 text-left ring-1 ring-slate-200 dark:ring-slate-700 ${stateFilter === s ? 'bg-pink-50 ring-pink-400 dark:bg-pink-950/30' : 'bg-white dark:bg-slate-900'}`}>
            <span className="block text-2xl font-semibold tabular-nums">{report.totals[s]}</span>
            <span className="text-xs text-slate-500">{STUDIO_STATE_LABEL[s]}</span>
          </button>
        ))}
      </div>
      {(report.totals.PAUSED ?? 0) > 0 ? <p className="flex items-center gap-2 rounded-lg bg-orange-50 p-3 text-sm text-orange-900 dark:bg-orange-950/40 dark:text-orange-200"><PauseCircle size={16} /> The AI provider refused for billing or credit. Those rows are unchanged; top up and re-check them.{canRecheck ? <button type="button" className="underline" onClick={() => void recheck(report.rows.filter((r) => r.state === 'PAUSED').map((r) => r.productId))}>Re-check paused rows</button> : null}</p> : null}

      <section aria-labelledby="studio-groups">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="studio-groups" className="text-xl font-semibold">Issues to fix ({report.groups.reduce((a, g) => a + g.count, 0)})</h2>
          {canRecheck && recheckable.length ? <button type="button" className={btn} disabled={busy === 'recheck'} onClick={() => void recheck(recheckable)}><RotateCcw size={14} /> Re-check all open rows ({recheckable.length})</button> : null}
        </div>
        {!report.groups.length ? <p className="mt-2 rounded-xl bg-white p-4 text-sm text-slate-500 dark:bg-slate-900">{running ? 'Rows are still being checked.' : 'No open issues.'}</p> : null}
        <div className="mt-3 space-y-3">
          {report.groups.map((g) => <GroupCard key={g.code} group={g} canFix={canFix} busy={busy} fixed={fixed} onFix={fix} />)}
        </div>
      </section>

      <section aria-labelledby="studio-rows">
        <h2 id="studio-rows" className="text-xl font-semibold">Listings</h2>
        <div className="mt-3 overflow-x-auto rounded-xl bg-white shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800"><tr><th className="p-3">Item</th><th className="p-3">State</th><th className="p-3">AI enrichment</th><th className="p-3">eBay</th></tr></thead>
            <tbody>
              {rows.map((r) => <RowLine key={r.productId} row={r} open={openRow === r.productId} onToggle={() => setOpenRow(openRow === r.productId ? null : r.productId)} />)}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function GroupCard({ group, canFix, busy, fixed, onFix }: {
  group: IssueGroup;
  canFix: boolean;
  busy: string;
  fixed: Set<string>;
  onFix: (group: IssueGroup, action: FixAction, productIds: string[], override?: { field: string; value: string }) => Promise<void>;
}) {
  const [open, setOpen] = useState(group.count <= 8);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [editField, setEditField] = useState('');
  const [editValue, setEditValue] = useState('');
  const pending = group.rows.filter((r) => !fixed.has(r.productId));
  const withFix = pending.filter((r) => r.fix);
  const target = selected.size ? pending.filter((r) => selected.has(r.productId)) : pending;
  const targetWithFix = target.filter((r) => r.fix);
  const canAccept = group.severity !== 'block' && !NOT_ACCEPTABLE.has(group.code);
  const isBusy = busy.startsWith(`${group.code}:`);

  return (
    <div className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="flex items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${SEVERITY_TONE[group.severity] ?? 'bg-slate-100 dark:bg-slate-800'}`}>{group.severity === 'block' ? 'Blocks' : 'Fix'}</span>
          <span className="font-semibold">{issueLabel(group.code)}</span>
          <span className="text-sm text-slate-500">{group.count} row(s){group.fixable ? ` · ${group.fixable} with a recommended fix` : ''}{pending.length !== group.rows.length ? ` · ${group.rows.length - pending.length} done` : ''}</span>
        </button>
        {canFix && pending.length ? (
          <div className="flex flex-wrap gap-2">
            {withFix.length ? <button type="button" className={primary} disabled={isBusy || !targetWithFix.length} onClick={() => void onFix(group, 'apply', targetWithFix.map((r) => r.productId))}><Wrench size={14} /> Apply fix to {selected.size ? `${targetWithFix.length} selected` : `all ${targetWithFix.length}`}</button> : null}
            {canAccept ? <button type="button" className={btn} disabled={isBusy} onClick={() => void onFix(group, 'accept', target.map((r) => r.productId))}><CheckCheck size={14} /> Mark as checked</button> : null}
            <button type="button" className={btn} disabled={isBusy} onClick={() => void onFix(group, 'hold', target.map((r) => r.productId))}><PauseCircle size={14} /> Hold</button>
          </div>
        ) : null}
      </div>
      {open ? (
        <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
          {group.rows.map((r) => {
            const done = fixed.has(r.productId);
            return (
              <li key={r.productId} className={`flex flex-wrap items-start gap-3 py-2 ${done ? 'opacity-60' : ''}`}>
                {canFix && !done ? <input type="checkbox" className="mt-3" aria-label={`Select ${r.sku}`} checked={selected.has(r.productId)} onChange={() => setSelected((p) => { const n = new Set(p); if (n.has(r.productId)) n.delete(r.productId); else n.add(r.productId); return n; })} /> : done ? <Check size={16} className="mt-3 text-emerald-600" aria-label="Fixed" /> : null}
                {r.thumbnail ? <img src={toProxyUrl(r.thumbnail)} alt="" className="h-12 w-12 rounded object-cover" loading="lazy" /> : <span className="h-12 w-12 rounded bg-slate-100 dark:bg-slate-800" />}
                <div className="min-w-0 flex-1">
                  <p className="text-sm"><span className="font-mono text-xs">{r.sku}</span> · {r.title}</p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{r.message}</p>
                  {r.fix ? <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-300">Fix: {r.fix.label}{r.fix.from ? ` (was “${r.fix.from}”)` : ''}</p> : null}
                  {editing === r.productId ? (
                    <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void onFix(group, 'apply', [r.productId], { field: editField, value: editValue }).then(() => setEditing(null)); }}>
                      <select aria-label="Field" className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={editField} onChange={(e) => setEditField(e.target.value)}>
                        {[r.fix?.field, 'title', 'brand', 'description', 'categoryId', 'quantity', 'aspect:Size', 'aspect:Size Type', 'aspect:Department', 'aspect:Color', 'aspect:Type'].filter((f, i, a): f is string => !!f && a.indexOf(f) === i).map((f) => <option key={f} value={f}>{f.replace(/^aspect:/, 'Item specific: ')}</option>)}
                      </select>
                      <input aria-label="New value" className="min-w-48 flex-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950" value={editValue} onChange={(e) => setEditValue(e.target.value)} />
                      <button type="submit" className={primary} disabled={!editValue.trim()}>Save</button>
                      <button type="button" className={btn} onClick={() => setEditing(null)}>Cancel</button>
                    </form>
                  ) : null}
                </div>
                {canFix && !done && editing !== r.productId ? (
                  <div className="flex gap-1">
                    {r.fix ? <button type="button" className={btn} disabled={isBusy} onClick={() => void onFix(group, 'apply', [r.productId])}>Apply</button> : null}
                    <button type="button" className={btn} onClick={() => { setEditing(r.productId); setEditField(r.fix?.field ?? 'title'); setEditValue(r.fix?.to ?? ''); }}><Pencil size={13} /> Edit</button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function RowLine({ row, open, onToggle }: { row: ReportRow; open: boolean; onToggle: () => void }) {
  const openIssues = row.issues.filter((i) => !i.autoFixed && (i.severity === 'review' || i.severity === 'block'));
  const notes = row.issues.filter((i) => i.autoFixed || i.severity === 'warn' || i.severity === 'info');
  return (
    <>
      <tr className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50" onClick={onToggle}>
        <td className="p-3">
          <div className="flex items-center gap-2">
            {row.thumbnail ? <img src={toProxyUrl(row.thumbnail)} alt="" className="h-10 w-10 rounded object-cover" loading="lazy" /> : <span className="h-10 w-10 rounded bg-slate-100 dark:bg-slate-800" />}
            <div className="min-w-0"><p className="font-mono text-xs">{row.sku}</p><p className="max-w-md truncate">{row.title}</p></div>
          </div>
        </td>
        <td className="p-3"><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STUDIO_STATE_TONE[row.state]}`}>{STUDIO_STATE_LABEL[row.state]}</span>{openIssues.length ? <span className="ml-2 text-xs text-slate-500">{openIssues.length} issue(s)</span> : null}</td>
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
                    {row.enrichment.citations.length ? <p className="mt-1 text-xs text-slate-500">Web sources: {row.enrichment.citations.slice(0, 4).map((c, i) => <a key={c.url} className="underline" href={c.url} target="_blank" rel="noreferrer">{i ? ', ' : ''}{c.title || new URL(c.url).hostname}</a>)}</p> : null}
                  </>
                ) : null}
                {openIssues.length ? <><p className="mt-3 font-medium">Open issues</p><ul className="mt-1 list-disc pl-5 text-xs">{openIssues.map((i, k) => <li key={k}><strong>{issueLabel(i.code)}:</strong> {i.message}</li>)}</ul></> : null}
                {notes.length ? <><p className="mt-3 font-medium">Notes</p><ul className="mt-1 list-disc pl-5 text-xs text-slate-500">{notes.map((i, k) => <li key={k}>{i.message}</li>)}</ul></> : null}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
