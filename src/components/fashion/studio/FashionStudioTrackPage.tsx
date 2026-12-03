import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, Download, ExternalLink, Loader2, RefreshCw, Rocket, RotateCcw, Send, Sparkles, Wrench, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { fetchWithAuth } from '../../../lib/authApi';
import { toProxyUrl } from '../../../lib/imageUrl';
import { messageOf } from '../batch/batchApi';
import type { BusinessIndustrialAccount } from '../../catalog/shared/BusinessIndustrialPublishModal';
import StudioTargetPicker, { targetKey } from './StudioTargetPicker';
import { canAcceptGroup, GroupRow, SEVERITY_TONE, type FixFn } from './StudioIssueFix';
import {
  issueLabel,
  confirmSkipAi,
  studioApi,
  STUDIO_STATE_LABEL,
  TRACK_LABEL,
  TRACK_TONE,
  type StudioCapabilities,
  type StudioTarget,
  type IssueGroup,
  type TrackStatus,
  type TrackingReport,
} from './studioApi';

const btn = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
const primary = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-pink-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-pink-700 disabled:opacity-50';
const card = 'rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800';
const ORDER: TrackStatus[] = ['published', 'in_progress', 'needs_fix', 'blocked', 'failed', 'paused', 'checked', 'skipped', 'not_started'];
const BAR: Record<TrackStatus, string> = {
  published: 'bg-emerald-600', in_progress: 'bg-indigo-400', needs_fix: 'bg-amber-400', blocked: 'bg-red-400',
  failed: 'bg-red-600', paused: 'bg-orange-400', checked: 'bg-emerald-300', skipped: 'bg-slate-400', not_started: 'bg-slate-200 dark:bg-slate-700',
};
const shortMp = (mp: string | null) => (mp ?? '').replace(/^EBAY_/, '');
const ebayHost = (mp: string | null) => ({ EBAY_GB: 'ebay.co.uk', EBAY_DE: 'ebay.de', EBAY_AU: 'ebay.com.au', EBAY_CA: 'ebay.ca', EBAY_FR: 'ebay.fr', EBAY_IT: 'ebay.it', EBAY_ES: 'ebay.es' } as Record<string, string>)[mp ?? ''] ?? 'ebay.com';

type Row = TrackingReport['rows'][number];

function csvCell(v: unknown) {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function downloadCsv(report: TrackingReport) {
  const head = ['SKU', 'Title', 'Price', ...report.totals.flatMap((t) => [`${t.storeName ?? 'Store'} ${shortMp(t.marketplaceId)} status`, 'eBay item']), 'Also live on', 'Open issues'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of report.rows)
    lines.push([
      r.sku, r.title, r.price,
      ...r.targets.flatMap((t) => [TRACK_LABEL[t.status], t.ebayItemId]),
      r.otherStores.map((o) => `${o.storeName ?? 'Store'} ${shortMp(o.marketplaceId)} ${o.ebayItemId}`).join(' | '),
      r.targets.some((t) => t.status !== 'published') ? r.openCodes.map(issueLabel).join(' | ') : '',
    ].map(csvCell).join(','));
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `batch-${report.root.id.slice(0, 8)}-tracking.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Batch tracking: one original Studio run followed to the end across every
 * later run (re-checks, retries, live updates), with eBay links, and a way to
 * publish the listings to other stores.
 */
export default function FashionStudioTrackPage() {
  const { id = '' } = useParams();
  const { activeOrganizationId: org, permissions } = useAuth();
  const navigate = useNavigate();
  const canPublish = permissions.includes('fashion.publish');
  const canSyncPolicies = permissions.includes('fashion.stores.manage');
  const canFix = permissions.includes('fashion.listings.update');
  const canAutoPublish = permissions.includes('fashion.publish.ai_auto');
  const [report, setReport] = useState<TrackingReport | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [openFix, setOpenFix] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<TrackStatus | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState(false);

  const load = useCallback(
    () => studioApi.tracking(id, org).then((r) => { setReport(r); setError(''); }).catch((e) => setError(messageOf(e))),
    [id, org],
  );
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!report?.live) return undefined;
    const t = setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [report?.live, load]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (report?.rows ?? []).filter(
      (r) =>
        (filter === 'all' || r.targets.some((t) => t.status === filter)) &&
        (!q || `${r.sku ?? ''} ${r.title} ${r.brand ?? ''}`.toLowerCase().includes(q)),
    );
  }, [report, filter, query]);

  if (error && !report) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!report) return <p role="status" className="text-sm text-slate-500">Loading batch…</p>;
  const n = report.rows.length;
  const publishedIds = report.rows.filter((r) => r.targets.some((t) => t.status === 'published')).map((r) => r.productId);
  const allVisibleSelected = rows.length > 0 && rows.every((r) => selected.has(r.productId));
  const toggle = (pid: string) => setSelected((p) => { const s = new Set(p); if (s.has(pid)) s.delete(pid); else s.add(pid); return s; });
  const toggleFix = (pid: string) => setOpenFix((p) => { const s = new Set(p); if (s.has(pid)) s.delete(pid); else s.add(pid); return s; });

  // Fixes are saved against the listing's newest unfinished run, the same
  // endpoint the run report uses, so both pages stay in step.
  const fixRunOf = (r: Row) =>
    r.targets.find((t) => t.status !== 'published' && t.lastRunId)?.lastRunId ?? r.targets.find((t) => t.lastRunId)?.lastRunId ?? null;
  const makeFix = (r: Row): FixFn => async (group, action, productIds, override) => {
    const run = fixRunOf(r);
    if (!run) { setError('This listing has not been in a run yet, so there is nothing to fix here.'); return false; }
    setBusy(`${group.code}:${action}:${productIds.length === 1 ? productIds[0] : 'many'}`); setError(''); setNotice('');
    try {
      const res = await studioApi.fix(run, {
        code: group.code,
        action,
        items: productIds.map((productId) => ({ productId, ...(override ? { field: override.field, value: override.value } : {}) })),
        organizationId: org ?? undefined,
      });
      const failed = res.results.filter((x) => !x.ok);
      if (!res.applied) { setError(`${issueLabel(group.code)} on ${r.sku}: nothing changed. ${failed[0]?.message ?? ''}`); return false; }
      setNotice(`${issueLabel(group.code)} on ${r.sku}: ${action === 'hold' ? 'put on hold' : action === 'release' ? 'released from hold' : action === 'accept' ? 'marked as checked' : 'fixed'}. Re-check it when its issues are handled.`);
      await load();
      return true;
    } catch (e) { setError(messageOf(e)); return false; } finally { setBusy(''); }
  };

  // Listings with something fixed or checked and not on hold, ready for a re-check.
  const unfinished = (r: Row) => r.targets.some((t) => t.status !== 'published' && t.status !== 'in_progress');
  const pendingGroups = (r: Row) => (r.groups ?? []).filter((g) => g.rows.some((x) => !x.done && !x.held));
  const touched = report.rows.filter(
    (r) => unfinished(r) && !r.held && (r.groups ?? []).some((g) => g.rows.some((x) => x.done) || (g.severity === 'block' && (r.resolvedCodes ?? []).includes(g.code))),
  );
  const touchedWithOpen = touched.filter((r) => pendingGroups(r).length > 0).length;
  async function recheck(publish: boolean) {
    const byRun = new Map<string, string[]>();
    for (const r of touched)
      for (const t of r.targets)
        if (t.status !== 'published' && t.status !== 'in_progress' && t.lastRunId)
          byRun.set(t.lastRunId, [...new Set([...(byRun.get(t.lastRunId) ?? []), r.productId])]);
    if (!byRun.size) return;
    // A re-check of a run without AI stays without AI.
    const noAi = new Set(report!.runs.filter((x) => x.skipAi).map((x) => x.id));
    const goesLive = (run: string) => publish || report!.runs.find((x) => x.id === run)?.dryRun === false;
    const askNoAi = [...byRun.keys()].some((run) => noAi.has(run) && goesLive(run));
    if (askNoAi && !confirmSkipAi(touched.length, 'their stores')) return;
    if (publish && !askNoAi && !window.confirm(`Re-check ${touched.length} listing(s) and publish the ones that pass, with no further approval?`)) return;
    setBusy(publish ? 'publish' : 'recheck'); setError(''); setNotice('');
    try {
      let picked = 0;
      for (const [run, productIds] of byRun) {
        const res = await studioApi.recheck(run, { productIds, organizationId: org ?? undefined, ...(publish ? { dryRun: false } : {}), ...(noAi.has(run) && goesLive(run) ? { confirmAuthenticity: true } : {}) });
        picked += res.picked;
      }
      setNotice(`${picked} listing(s) re-checking${publish ? ' and publishing what passes' : ''}. This page follows them as they finish.`);
      await load();
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  // Listings still needing a fix on some store, for the AI fixer (since 2026-12-01).
  const aiRuns = new Map<string, string[]>();
  for (const r of report.rows) {
    if (r.held || !pendingGroups(r).length) continue;
    for (const t of r.targets)
      if (t.status === 'needs_fix' && t.lastRunId)
        aiRuns.set(t.lastRunId, [...new Set([...(aiRuns.get(t.lastRunId) ?? []), r.productId])]);
  }
  const aiCount = new Set([...aiRuns.values()].flat()).size;
  async function fixWithAi() {
    if (!aiRuns.size) return;
    // Each re-check keeps the mode of the run it re-checks (not of the
    // original run): count the listings that will be fixed and published live.
    const liveIds = new Set(
      [...aiRuns].filter(([run]) => report!.runs.find((x) => x.id === run)?.dryRun === false).flatMap(([, ids]) => ids),
    );
    const live = liveIds.size > 0;
    if (!window.confirm(live
      ? `Let the AI fix ${aiCount} listing(s)?

${liveIds.size} of them are in a live run: fixes the AI is sure of are written to the listing, re-checked automatically, and listings that pass are published with no further approval.${liveIds.size < aiCount ? ` The other ${aiCount - liveIds.size} only get suggested fixes (check-only run).` : ''} Authenticity doubts and uncertain fixes stay for a person.`
      : `Ask the AI to suggest a fix for every open issue of ${aiCount} listing(s)? Nothing is written in a check-only run.`)) return;
    setBusy('ai'); setError(''); setNotice('');
    try {
      let picked = 0;
      for (const [run, productIds] of aiRuns) picked += (await studioApi.recheck(run, { productIds, aiFix: true, organizationId: org ?? undefined })).picked;
      setNotice(`${picked} listing(s) sent to the AI fixer${live ? '; what it fixes in live runs is re-checked and published automatically' : ''}. This page follows them as they finish.`);
      await load();
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  return (
    <div className="space-y-5">
      <div>
        <Link to={`/fashion/publish-studio/runs/${report.root.id}`} className="text-sm text-slate-500 underline">← Run report</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold">Batch tracking · {n} listing(s)</h1>
            <p className="mt-1 text-sm text-slate-500">
              Started {new Date(report.root.createdAt).toLocaleString()} as {report.root.dryRun ? 'an AI check' : 'a live run'} · followed through {report.runs.length} run(s) ·{' '}
              {report.live ? <span className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-300"><Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> live, refreshing every 10 s</span> : 'all runs finished'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canPublish && aiCount && !report.live && (report.root.dryRun || canAutoPublish) ? (
              <button type="button" className={primary} disabled={!!busy} onClick={() => void fixWithAi()} title="Claude answers each open issue; authenticity doubts stay for a person">
                {busy === 'ai' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} Fix {aiCount} with AI
              </button>
            ) : null}
            <button type="button" className={btn} onClick={() => void load()}><RefreshCw size={14} /> Refresh</button>
            <button type="button" className={btn} onClick={() => downloadCsv(report)}><Download size={14} /> CSV</button>
          </div>
        </div>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null}
      {notice ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">{notice}</p> : null}
      {canPublish && touched.length ? (
        <section aria-label="Ready to re-check" className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 shadow-md ring-1 ring-pink-200 dark:bg-slate-900 dark:ring-pink-900">
          <div className="text-sm">
            <p className="font-semibold">{touched.length} listing(s) fixed or checked, waiting for the re-check</p>
            <p className="text-xs text-slate-500">{touchedWithOpen ? `${touchedWithOpen} of them still have other open issues and will come back. ` : ''}A re-check reuses the stored AI result unless the title, brand, category or photos changed.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={!!busy} onClick={() => void recheck(false)}>{busy === 'recheck' ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} Re-check {touched.length}</button>
            {canAutoPublish ? <button type="button" className={primary} disabled={!!busy} onClick={() => void recheck(true)}>{busy === 'publish' ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Re-check and publish {touched.length}…</button> : null}
          </div>
        </section>
      ) : null}

      <section aria-label="Totals per store" className="grid gap-3 md:grid-cols-2">
        {report.totals.map((t) => {
          const published = t.counts.published ?? 0;
          return (
            <div key={targetKey(t)} className={card}>
              <div className="flex items-baseline justify-between gap-2">
                <p className="font-semibold">{t.storeName ?? 'Store'} · {shortMp(t.marketplaceId)}</p>
                <p className="text-sm text-slate-500"><span className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">{published}</span> of {n} published</p>
              </div>
              <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="img" aria-label={ORDER.filter((s) => t.counts[s]).map((s) => `${TRACK_LABEL[s]} ${t.counts[s]}`).join(', ')}>
                {ORDER.filter((s) => t.counts[s]).map((s) => <div key={s} className={BAR[s]} style={{ width: `${((t.counts[s] ?? 0) / Math.max(n, 1)) * 100}%` }} />)}
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {ORDER.filter((s) => t.counts[s]).map((s) => (
                  <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(filter === s ? 'all' : s)} className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${TRACK_TONE[s]} ${filter === s ? 'ring-2 ring-pink-500 ring-offset-1 dark:ring-offset-slate-900' : ''}`}>
                    {TRACK_LABEL[s]} {t.counts[s]}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </section>

      {canPublish ? (
        <section className={`${card} flex flex-wrap items-center justify-between gap-3`} aria-label="Publish to other stores">
          <div className="text-sm">
            <p className="font-semibold">Publish to other stores</p>
            <p className="text-xs text-slate-500">Pick listings below (or all {publishedIds.length} published ones), then choose stores. It starts a normal Studio run that reuses the stored AI check; listings already live on a chosen store are left alone.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={!publishedIds.length} onClick={() => setSelected(new Set(publishedIds))}>Select all published ({publishedIds.length})</button>
            <button type="button" className={primary} disabled={!selected.size} onClick={() => setPanel(true)}><Send size={14} /> Publish {selected.size || ''} to other stores…</button>
          </div>
        </section>
      ) : null}
      {panel ? <PublishElsewhere org={org} productIds={[...selected]} canSyncPolicies={canSyncPolicies} onClose={() => setPanel(false)} onStarted={(runId) => navigate(`/fashion/publish-studio/runs/${runId}/track`)} /> : null}

      <section aria-labelledby="track-rows">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 id="track-rows" className="text-xl font-semibold">Listings{filter !== 'all' ? ` · ${TRACK_LABEL[filter]}` : ''} ({rows.length})</h2>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by SKU, title or brand" aria-label="Filter listings" className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900" />
        </div>
        <div className="mt-3 overflow-x-auto rounded-xl bg-white shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
              <tr>
                {canPublish ? <th className="w-8 p-3"><input type="checkbox" aria-label="Select all shown" checked={allVisibleSelected} onChange={() => setSelected((p) => { const s = new Set(p); for (const r of rows) { if (allVisibleSelected) s.delete(r.productId); else s.add(r.productId); } return s; })} /></th> : null}
                <th className="p-3">Listing</th>
                {report.totals.map((t) => <th key={targetKey(t)} className="p-3">{t.storeName ?? 'Store'} · {shortMp(t.marketplaceId)}</th>)}
                <th className="p-3">Also live on</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <TrackRow
                  key={r.productId}
                  row={r}
                  canSelect={canPublish}
                  selected={selected.has(r.productId)}
                  onToggle={() => toggle(r.productId)}
                  canFix={canFix}
                  fixOpen={openFix.has(r.productId)}
                  onToggleFix={() => toggleFix(r.productId)}
                  onFix={makeFix(r)}
                  busy={busy}
                  colSpan={(canPublish ? 1 : 0) + 2 + report.totals.length}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="track-runs" className={card}>
        <h2 id="track-runs" className="text-lg font-semibold">Runs in this batch, oldest first</h2>
        <ol className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
          {report.runs.map((run) => (
            <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              {run.mode === 'studio'
                ? <Link to={`/fashion/publish-studio/runs/${run.id}`} className="hover:text-pink-600">{new Date(run.createdAt).toLocaleString()} · {run.dryRun ? 'Check only' : 'Live'} · {run.storeName ?? 'Store'} {shortMp(run.marketplaceId)}{run.parentBatchId ? ' · re-check' : ''}{run.status !== 'completed' ? ` · ${run.status}` : ''}</Link>
                : <span>{new Date(run.createdAt).toLocaleString()} · Publish batches screen · {run.storeName ?? 'Store'} {shortMp(run.marketplaceId)}</span>}
              <span className="flex flex-wrap gap-1">{Object.entries(run.counts).map(([s, c]) => <span key={s} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800">{STUDIO_STATE_LABEL[s as keyof typeof STUDIO_STATE_LABEL] ?? s} {c}</span>)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function TrackRow({ row, canSelect, selected, onToggle, canFix, fixOpen, onToggleFix, onFix, busy, colSpan }: {
  row: Row;
  canSelect: boolean;
  selected: boolean;
  onToggle: () => void;
  canFix: boolean;
  fixOpen: boolean;
  onToggleFix: () => void;
  onFix: FixFn;
  busy: string;
  colSpan: number;
}) {
  const notDone = row.targets.some((t) => t.status !== 'published');
  const groups = row.groups ?? [];
  const pending = groups.filter((g) => g.rows.some((x) => !x.done && !x.held)).length;
  const hasLastRun = row.targets.some((t) => t.lastRunId);
  return (
    <>
    <tr className="border-t border-slate-100 align-top dark:border-slate-800">
      {canSelect ? <td className="p-3"><input type="checkbox" aria-label={`Select ${row.sku ?? row.title}`} checked={selected} onChange={onToggle} /></td> : null}
      <td className="p-3">
        <div className="flex items-start gap-2">
          {row.thumbnail ? <img src={toProxyUrl(row.thumbnail)} alt="" className="h-12 w-12 rounded object-cover" loading="lazy" /> : <span className="h-12 w-12 rounded bg-slate-100 dark:bg-slate-800" />}
          <div className="min-w-0">
            <p className="font-mono text-xs">{row.sku}{row.price ? <span className="ml-2 font-sans text-slate-500">${Number(row.price).toFixed(2)}</span> : null}{row.held ? <span className="ml-2 rounded-full bg-orange-100 px-1.5 font-sans text-[11px] text-orange-800 dark:bg-orange-950 dark:text-orange-200">On hold</span> : null}</p>
            <p className="max-w-md">{row.title}</p>
            {notDone && row.openCodes.length ? <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-300">Open: {row.openCodes.map(issueLabel).join(', ')}</p> : null}
            {groups.length && hasLastRun ? (
              <button type="button" className="mt-1 inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800" aria-expanded={fixOpen} onClick={onToggleFix}>
                {fixOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<Wrench size={12} /> {pending ? `Fix ${pending} issue(s)` : 'Show issues'}
              </button>
            ) : null}
          </div>
        </div>
      </td>
      {row.targets.map((t) => (
        <td key={targetKey(t)} className="p-3 text-xs">
          <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 font-medium ${TRACK_TONE[t.status]}`}>{TRACK_LABEL[t.status]}</span>
          {t.updatePending ? <span className="ml-1 text-slate-500">· update {t.state ? STUDIO_STATE_LABEL[t.state] : 'pending'}</span> : null}
          {t.ebayItemId ? <a className="mt-1 flex items-center gap-1 text-pink-600 underline" href={`https://www.${ebayHost(t.marketplaceId)}/itm/${t.ebayItemId}`} target="_blank" rel="noreferrer">{t.ebayItemId} <ExternalLink size={11} /></a> : null}
          {t.lastRunId ? <Link className="mt-1 block text-slate-500 underline" to={`/fashion/publish-studio/runs/${t.lastRunId}`}>last run {t.lastRunId.slice(0, 8)}</Link> : null}
          {t.status === 'failed' && t.error ? <p className="mt-1 max-w-xs text-red-700 dark:text-red-300">{t.error.slice(0, 140)}</p> : null}
        </td>
      ))}
      <td className="p-3 text-xs">
        {row.otherStores.length
          ? <ul className="space-y-1">{row.otherStores.map((o) => <li key={`${o.ebayAccountId}:${o.marketplaceId}`}><a className="text-pink-600 underline" href={`https://www.${ebayHost(o.marketplaceId)}/itm/${o.ebayItemId}`} target="_blank" rel="noreferrer">{o.storeName ?? 'Store'} · {shortMp(o.marketplaceId)}</a></li>)}</ul>
          : <span className="text-slate-400">—</span>}
      </td>
    </tr>
    {fixOpen && groups.length ? (
      <tr className="bg-slate-50 dark:bg-slate-800/40">
        <td colSpan={colSpan} className="px-3 pb-3 pt-1">
          <div className="space-y-3 rounded-xl bg-white p-3 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700">
            {groups.map((g) => <InlineIssue key={g.code} group={g} row={row} canFix={canFix} onFix={onFix} busy={busy} />)}
          </div>
        </td>
      </tr>
    ) : null}
    </>
  );
}

/** One issue of one listing, with the run report's own actions. */
function InlineIssue({ group, row, canFix, onFix, busy }: { group: IssueGroup; row: Row; canFix: boolean; onFix: FixFn; busy: string }) {
  const [editing, setEditing] = useState(false);
  const isBlock = group.severity === 'block';
  const r = group.rows[0];
  if (!r) return null;
  return (
    <div>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.done ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' : SEVERITY_TONE[group.severity] ?? 'bg-slate-100 dark:bg-slate-800'}`}>{r.done ? 'Done' : isBlock ? 'Blocks' : 'To fix'}</span>
        <span className="font-semibold">{issueLabel(group.code)}</span>
        {isBlock && !r.done ? <span className="text-xs text-slate-500">Cannot be marked as checked: correct the brand or photos with Edit (a fresh AI check runs), or hold the listing.</span> : null}
      </p>
      <ul className="mt-1">
        <GroupRow
          group={group}
          row={r}
          full={row}
          canFix={canFix}
          canAccept={canAcceptGroup(group)}
          busy={busy}
          selectable={false}
          editing={editing}
          onEdit={setEditing}
          onFix={onFix}
        />
      </ul>
    </div>
  );
}

function PublishElsewhere({ org, productIds, canSyncPolicies, onClose, onStarted }: {
  org: string | null;
  productIds: string[];
  canSyncPolicies: boolean;
  onClose: () => void;
  onStarted: (runId: string) => void;
}) {
  const [accounts, setAccounts] = useState<BusinessIndustrialAccount[]>([]);
  const [caps, setCaps] = useState<StudioCapabilities | null>(null);
  const [targets, setTargets] = useState<StudioTarget[]>([]);
  // Check only by default, like the Studio start page; publishing asks to confirm.
  const [dryRun, setDryRun] = useState(true);
  const [skipAi, setSkipAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    studioApi.capabilities(org).then(setCaps).catch((e) => setError(messageOf(e)));
    const q = org ? `?organizationId=${encodeURIComponent(org)}` : '';
    fetchWithAuth<BusinessIndustrialAccount[]>(`/api/fashion/ebay/accounts${q}`)
      .then((list) => setAccounts((Array.isArray(list) ? list : []).filter((a) => a.storeId)))
      .catch((e) => setError(messageOf(e)));
  }, [org]);
  const tooMany = !!caps?.maxTargets && targets.length > caps.maxTargets;
  async function start() {
    if (!targets.length) return;
    if (!dryRun && skipAi && !confirmSkipAi(productIds.length, `${targets.length} store target(s)`)) return;
    if (!dryRun && !skipAi && !window.confirm(`Check ${productIds.length} listing(s) and create or update the ones that pass on ${targets.length} store target(s), with no further approval?`)) return;
    setBusy(true); setError('');
    try {
      const r = await studioApi.start({ catalogProductIds: productIds, targets, dryRun, ...(skipAi ? { skipAi: true, confirmAuthenticity: !dryRun } : {}), onExisting: 'update', organizationId: org ?? undefined });
      const first = r.runs[0]?.batchId;
      if (first) onStarted(first);
      else setError(`Nothing was started${r.notPicked.length ? `: ${r.notPicked.length} listing(s) could not be taken (on hold, in another run, or no longer eligible)` : ''}.`);
    } catch (e) { setError(messageOf(e)); } finally { setBusy(false); }
  }
  return (
    <section className={`${card} space-y-3 ring-pink-300 dark:ring-pink-900`} aria-label="Choose stores">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Publish {productIds.length} listing(s) to other stores</h2>
          <p className="text-xs text-slate-500">Choose one or more stores and marketplaces, with their policies and item location. A listing that is not on a store yet is created; one that is already there gets its title, description, item specifics and photos updated, plus any policy or location you pick here (“Default” keeps what it has on eBay). Stores run one after another.</p>
        </div>
        <button type="button" className={btn} onClick={onClose} aria-label="Close"><X size={14} /></button>
      </div>
      <StudioTargetPicker accounts={accounts} value={targets} onChange={setTargets} org={org} canSyncPolicies={canSyncPolicies} />
      <div className="text-sm">
        <label className="flex items-start gap-2 py-1"><input type="radio" name="elsewhere-mode" className="mt-1" checked={dryRun} onChange={() => setDryRun(true)} /><span><strong>Check only.</strong> Shows what would pass on those stores; nothing is published or updated.</span></label>
        <label className="flex items-start gap-2 py-1"><input type="radio" name="elsewhere-mode" className="mt-1" checked={!dryRun} onChange={() => setDryRun(false)} disabled={!caps?.canAutoPublish} /><span><strong>Check and publish.</strong> Creates or updates every listing that passes on each chosen store. {caps?.canAutoPublish ? '' : 'Only Fashion admins can start this.'}</span></label>
        <label className="flex items-start gap-2 py-1"><input type="checkbox" className="mt-1" checked={skipAi} onChange={(e) => setSkipAi(e.target.checked)} /><span><strong>Skip the AI check.</strong> Only the basic checks run; the AI does not look at the photos or improve the text.</span></label>
      </div>
      {tooMany ? <p className="text-xs text-red-700">At most {caps?.maxTargets} store targets per run.</p> : null}
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
      <button type="button" className={primary} disabled={!targets.length || busy || tooMany || (!dryRun && (!caps?.canAutoPublish || (skipAi && !caps.canSkipAiLive)))} onClick={() => void start()}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : dryRun ? <Sparkles size={14} /> : <Rocket size={14} />} {dryRun ? 'Run check on those stores' : 'Check and publish'}
      </button>
    </section>
  );
}
