import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, FileUp, Loader2, Plus, Rocket, Search, Sparkles, Trash2, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { fetchWithAuth } from '../../../lib/authApi';
import { toProxyUrl } from '../../../lib/imageUrl';
import { messageOf } from '../batch/batchApi';
import type { BusinessIndustrialAccount } from '../../catalog/shared/BusinessIndustrialPublishModal';
import StudioTargetPicker, { targetKey } from './StudioTargetPicker';
import {
  DEFAULT_UPDATE_FIELDS,
  FLAG_LABEL,
  UPDATE_FIELDS,
  confirmSkipAi,
  studioApi,
  STUDIO_STATE_LABEL,
  STUDIO_STATE_TONE,
  type ResolvedRow,
  type ResolveResult,
  type RunSummary,
  type SearchHit,
  type StudioCapabilities,
  type StudioFlag,
  type StudioTarget,
  type UpdateField,
} from './studioApi';

const btn = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200';
const primary = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-pink-600 px-4 py-2 text-sm font-semibold text-white hover:bg-pink-700 disabled:opacity-50';
const input = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950';
const card = 'rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800';
const isActive = (a: BusinessIndustrialAccount) => (a.status || a.connectionStatus || '').toLowerCase() === 'active';

/**
 * Split pasted text into SKUs. Commas, semicolons and tabs always separate;
 * several lines with none = one SKU per line (keeps SKUs with spaces); a
 * single line with none splits on spaces. Same rule as the backend.
 */
export function parseSkuText(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const sep = lines.some((l) => /[,;\t]/.test(l));
  const parts = sep ? lines.flatMap((l) => l.split(/[,;\t]+/)) : lines.length === 1 ? lines[0].split(/\s+/) : lines;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const sku = raw.trim().replace(/^["']|["']$/g, '');
    if (!sku || seen.has(sku.toLowerCase())) continue;
    seen.add(sku.toLowerCase());
    out.push(sku);
  }
  return out;
}

const SKU_HEADERS = ['sku', 'custom label', 'custom label (sku)', 'customlabel', 'item sku', 'seller sku', 'inventory sku'];

/** Read SKUs from a CSV/XLSX file in the browser; returns the column used. */
async function skusFromFile(file: File, column?: string): Promise<{ skus: string[]; columns: string[]; column: string | null }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false });
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const chosen =
    column ??
    columns.find((c) => SKU_HEADERS.includes(c.trim().toLowerCase())) ??
    columns.find((c) => /sku/i.test(c)) ??
    null;
  if (!chosen) return { skus: [], columns, column: null };
  const skus = parseSkuText(rows.map((r) => String(r[chosen] ?? '').trim()).filter(Boolean).join('\n'));
  return { skus, columns, column: chosen };
}

export default function FashionPublishStudioPage() {
  const { activeOrganizationId: org, permissions } = useAuth();
  const navigate = useNavigate();
  const canPublish = permissions.includes('fashion.publish');
  const canSyncPolicies = permissions.includes('fashion.stores.manage');
  const [caps, setCaps] = useState<StudioCapabilities | null>(null);
  const [accounts, setAccounts] = useState<BusinessIndustrialAccount[]>([]);
  const [targets, setTargetsState] = useState<StudioTarget[]>([]);
  const [paste, setPaste] = useState('');
  const [tray, setTray] = useState<string[]>([]);
  const [fileInfo, setFileInfo] = useState<{ name: string; columns: string[]; column: string | null; count: number } | null>(null);
  const pendingFile = useRef<File | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [resolved, setResolved] = useState<ResolveResult | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  // Not on the store → create; already there → update (user rule, 2026-12-03).
  const [onExisting, setOnExisting] = useState<'update' | 'skip'>('update');
  const [updateFields, setUpdateFields] = useState<UpdateField[]>(DEFAULT_UPDATE_FIELDS);
  const [flagFilter, setFlagFilter] = useState<StudioFlag | 'runnable' | 'all'>('all');
  const [dryRun, setDryRun] = useState(true);
  // Since 2026-12-01 the AI answers the issues it raised; on by default.
  const [aiFix, setAiFix] = useState(true);
  const [skipAi, setSkipAi] = useState(false);
  const [busy, setBusy] = useState<'' | 'resolve' | 'start' | 'file'>('');
  const [error, setError] = useState('');
  const [runs, setRuns] = useState<RunSummary[]>([]);

  useEffect(() => {
    studioApi.capabilities(org).then(setCaps).catch((e) => setError(messageOf(e)));
    studioApi.runs(org).then(setRuns).catch(() => setRuns([]));
    const q = org ? `?organizationId=${encodeURIComponent(org)}` : '';
    fetchWithAuth<BusinessIndustrialAccount[]>(`/api/fashion/ebay/accounts${q}`)
      .then((list) => {
        const usable = (Array.isArray(list) ? list : []).filter((a) => a.storeId);
        setAccounts(usable);
        setTargetsState((current) => {
          if (current.length) return current;
          const first = usable.find(isActive);
          return first ? [{ ebayAccountId: first.id, marketplaceId: first.marketplaceId ?? first.marketplaces?.[0]?.marketplaceId }] : [];
        });
      })
      .catch((e) => setError(messageOf(e)));
  }, [org]);

  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) { setHits([]); return undefined; }
    setSearching(true);
    const t = window.setTimeout(() => {
      studioApi.search(term, org).then(setHits).catch(() => setHits([])).finally(() => setSearching(false));
    }, 300);
    return () => window.clearTimeout(t);
  }, [query, org]);

  /** Changing stores re-checks live status, so the resolved table is cleared. */
  const setTargets = (next: StudioTarget[]) => {
    const keys = (l: StudioTarget[]) => l.map(targetKey).sort().join('|');
    if (keys(next) !== keys(targets)) setResolved(null);
    setTargetsState(next);
  };
  const storeLabel = (t: { ebayAccountId: string; marketplaceId?: string | null }) => {
    const a = accounts.find((x) => x.id === t.ebayAccountId);
    return `${a?.storeName || a?.accountName || 'Store'} · ${t.marketplaceId ?? a?.marketplaceId ?? ''}`;
  };
  const pasted = useMemo(() => parseSkuText(paste), [paste]);
  const allSkus = useMemo(() => {
    const seen = new Set<string>();
    return [...pasted, ...tray].filter((s) => (seen.has(s.toLowerCase()) ? false : (seen.add(s.toLowerCase()), true)));
  }, [pasted, tray]);

  function addToTray(skus: string[]) {
    setTray((prev) => {
      const have = new Set(prev.map((s) => s.toLowerCase()));
      return [...prev, ...skus.filter((s) => !have.has(s.toLowerCase()))];
    });
    setResolved(null);
  }

  async function onFile(file: File, column?: string) {
    setBusy('file'); setError('');
    try {
      pendingFile.current = file;
      const r = await skusFromFile(file, column);
      setFileInfo({ name: file.name, columns: r.columns, column: r.column, count: r.skus.length });
      if (r.skus.length) addToTray(r.skus);
      else if (!r.column) setError('No SKU column found. Pick the column that holds the SKUs.');
    } catch (e) {
      setError(`Could not read ${file.name}: ${messageOf(e)}`);
    } finally { setBusy(''); }
  }

  async function resolve() {
    if (!targets.length || !allSkus.length) return;
    setBusy('resolve'); setError('');
    try {
      const r = await studioApi.resolve({ skus: allSkus, targets, organizationId: org ?? undefined });
      setResolved(r);
      setExcluded(new Set());
      setFlagFilter('all');
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  const runnable = useMemo(() => (resolved?.rows ?? []).filter((r) => r.runnable && r.productId && !excluded.has(r.productId)), [resolved, excluded]);
  const liveRows = runnable.filter((r) => r.flags.includes('live_on_store'));
  const newChecks = runnable.filter((r) => !r.enrichedAt).length;
  const shown = (resolved?.rows ?? []).filter((r) =>
    flagFilter === 'all' ? true : flagFilter === 'runnable' ? r.runnable : r.flags.includes(flagFilter),
  );
  /** Expected work from Omni's records; the run asks eBay itself for each SKU. */
  const updateCount = liveRows.reduce((n, r) => n + (r.liveOn?.length ?? 0), 0);
  const createCount = Math.max(0, runnable.length * targets.length - updateCount);
  /** A policy or location picked in step 1 is sent to live listings too. */
  const anyPick = targets.some((t) => t.fulfillmentPolicyId || t.paymentPolicyId || t.returnPolicyId || t.merchantLocationKey);
  const noFields = onExisting === 'update' && !updateFields.length && !anyPick;
  const liveBlocked = !dryRun && (!caps?.canAutoPublish || (skipAi && !caps.canSkipAiLive));

  async function start() {
    if (!targets.length || !runnable.length || liveBlocked) return;
    if (skipAi && !dryRun && !confirmSkipAi(runnable.length, targets.map(storeLabel).join(', '))) return;
    setBusy('start'); setError('');
    try {
      const r = await studioApi.start({
        catalogProductIds: runnable.map((r) => r.productId!),
        targets,
        dryRun,
        aiFix: aiFix && !skipAi,
        ...(skipAi ? { skipAi: true, confirmAuthenticity: !dryRun } : {}),
        onExisting,
        ...(onExisting === 'update' ? { updateFields: updateFields.length ? updateFields : (['policies'] as UpdateField[]) } : {}),
        organizationId: org ?? undefined,
      });
      if (r.runs[0]) navigate(`/fashion/publish-studio/runs/${r.runs[0].batchId}`);
    } catch (e) { setError(messageOf(e)); } finally { setBusy(''); }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold">Publish Studio</h1>
        <p className="mt-2 max-w-3xl text-slate-500">Choose SKUs and one or more eBay stores and marketplaces, each with its own shipping, payment and return policy. Claude checks each item’s photos and listing, enriches the title, item specifics and description once, then creates the listings that are not on the store and updates the ones that are. The rest come back in a report, grouped by issue, with fixes you can apply on the spot.</p>
      </div>

      {caps && !caps.aiConfigured ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><AlertTriangle size={16} className="mt-0.5 shrink-0" />The Anthropic key is not configured for the backend yet, so runs can start only without the AI check. An administrator has to add ANTHROPIC_API_KEY to the backend service.</p>
      ) : null}
      {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null}

      <section className={card} aria-labelledby="studio-store">
        <h2 id="studio-store" className="text-lg font-semibold">1. Stores, marketplaces and policies</h2>
        <StudioTargetPicker accounts={accounts} value={targets} onChange={setTargets} org={org} canSyncPolicies={canSyncPolicies} />
        <p className="mt-2 text-xs text-slate-500">A policy or location you pick here goes on every listing of the run on that store, new or already live. With “Default”, new listings get the store’s own setting (or the listing’s own override) and live listings keep what they have on eBay.</p>
      </section>

      <section className={card} aria-labelledby="studio-skus">
        <h2 id="studio-skus" className="text-lg font-semibold">2. SKUs</h2>
        <div className="mt-3 grid gap-4 lg:grid-cols-3">
          <label className="block text-sm font-medium">Type or paste
            <textarea className={`${input} h-40 font-mono`} placeholder={'AV21-5538\nFA15-2108\nAV18 -4809'} value={paste} onChange={(e) => { setPaste(e.target.value); setResolved(null); }} />
            <span className="mt-1 block text-xs text-slate-500">One per line, or separated by commas. {pasted.length ? `${pasted.length} SKU(s)` : ''}</span>
          </label>

          <div className="text-sm">
            <span className="font-medium">Upload CSV or Excel</span>
            <label className="mt-1 flex h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 text-slate-500 hover:border-pink-400 dark:border-slate-700">
              {busy === 'file' ? <Loader2 className="animate-spin" size={20} /> : <FileUp size={20} />}
              <span>{fileInfo ? `${fileInfo.name} · ${fileInfo.count} SKU(s)` : 'Choose a .csv, .xlsx or .xls file'}</span>
              <input type="file" className="sr-only" accept=".csv,.xlsx,.xls,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
            </label>
            {fileInfo && fileInfo.columns.length ? (
              <label className="mt-2 block text-xs">SKU column
                <select className={input} value={fileInfo.column ?? ''} onChange={(e) => pendingFile.current && void onFile(pendingFile.current, e.target.value)}>
                  <option value="" disabled>Pick a column</option>
                  {fileInfo.columns.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
            ) : null}
          </div>

          <div className="text-sm">
            <label className="block font-medium">Search the catalogue
              <span className="relative mt-1 block">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input className={`${input} mt-0 pl-9`} placeholder="SKU, title or brand" value={query} onChange={(e) => setQuery(e.target.value)} />
              </span>
            </label>
            <div className="mt-2 max-h-32 overflow-y-auto rounded-lg ring-1 ring-slate-200 dark:ring-slate-800" role="listbox" aria-label="Search results">
              {searching ? <p className="p-2 text-xs text-slate-500">Searching…</p> : null}
              {!searching && query.trim().length >= 2 && !hits.length ? <p className="p-2 text-xs text-slate-500">No matches</p> : null}
              {hits.map((h) => {
                const inTray = !!h.sku && tray.some((s) => s.toLowerCase() === h.sku!.toLowerCase());
                return (
                  <button key={h.id} type="button" disabled={!h.sku || inTray} onClick={() => h.sku && addToTray([h.sku])} className="flex w-full items-center gap-2 border-b border-slate-100 px-2 py-1.5 text-left text-xs last:border-0 hover:bg-pink-50 disabled:opacity-50 dark:border-slate-800 dark:hover:bg-pink-950/30">
                    <Plus size={12} className="shrink-0" />
                    <span className="font-mono">{h.sku || 'no SKU'}</span>
                    <span className="truncate text-slate-500">{h.title}</span>
                  </button>
                );
              })}
            </div>
            {hits.length > 1 ? <button type="button" className="mt-1 text-xs text-pink-600 underline" onClick={() => addToTray(hits.map((h) => h.sku).filter((s): s is string => !!s))}>Add all {hits.length} results</button> : null}
          </div>
        </div>

        {tray.length ? (
          <div className="mt-4">
            <div className="flex items-center justify-between text-sm"><span className="font-medium">Selected from file and search: {tray.length}</span><button type="button" className="text-xs text-slate-500 underline" onClick={() => { setTray([]); setFileInfo(null); setResolved(null); }}>Clear</button></div>
            <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {tray.map((s) => <span key={s} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs dark:bg-slate-800">{s}<button type="button" aria-label={`Remove ${s}`} onClick={() => setTray((p) => p.filter((x) => x !== s))}><X size={11} /></button></span>)}
            </div>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className={primary} disabled={!targets.length || !allSkus.length || busy === 'resolve'} onClick={() => void resolve()}>
            {busy === 'resolve' ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Check {allSkus.length || ''} SKU(s)
          </button>
          {!targets.length ? <span className="text-xs text-slate-500">Choose at least one store first.</span> : null}
          {caps && allSkus.length > caps.maxSkus ? <span className="text-xs text-red-700">At most {caps.maxSkus} SKUs at a time.</span> : null}
        </div>
      </section>

      {resolved ? (
        <section className={card} aria-labelledby="studio-review">
          <h2 id="studio-review" className="text-lg font-semibold">3. Review the selection</h2>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            {(['all', 'runnable'] as const).map((f) => (
              <button key={f} type="button" onClick={() => setFlagFilter(f)} className={`rounded-full px-3 py-1 ring-1 ${flagFilter === f ? 'bg-pink-600 text-white ring-pink-600' : 'ring-slate-300 dark:ring-slate-700'}`}>{f === 'all' ? `All ${resolved.counts.total}` : `Ready to run ${resolved.counts.runnable}`}</button>
            ))}
            {(Object.keys(FLAG_LABEL) as StudioFlag[]).filter((f) => resolved.counts[f]).map((f) => (
              <button key={f} type="button" onClick={() => setFlagFilter(f)} className={`rounded-full px-3 py-1 ring-1 ${flagFilter === f ? 'bg-pink-600 text-white ring-pink-600' : 'ring-slate-300 dark:ring-slate-700'}`}>{FLAG_LABEL[f]} {resolved.counts[f]}</button>
            ))}
          </div>

          <fieldset className="mt-4 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700">
            <legend className="px-1 font-medium">If a SKU is already live on the store</legend>
            <label className="flex items-start gap-2 py-1"><input type="radio" name="studio-existing" className="mt-1" checked={onExisting === 'update'} onChange={() => setOnExisting('update')} /><span><strong>Update the listing.</strong> The parts ticked here are sent, plus any policy or location picked in step 1. Everything else stays as it is on eBay.</span></label>
            {onExisting === 'update' ? (
              <div className="ml-6 mt-1 flex flex-wrap gap-x-5 gap-y-2" role="group" aria-label="Parts to update">
                {UPDATE_FIELDS.map((f) => (
                  <label key={f.key} className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={updateFields.includes(f.key)} onChange={(e) => setUpdateFields((p) => (e.target.checked ? [...p, f.key] : p.filter((x) => x !== f.key)))} /> {f.label}
                  </label>
                ))}
              </div>
            ) : null}
            {noFields ? <p className="ml-6 mt-1 text-xs text-red-700">Tick at least one part to update, or pick a policy or location in step 1.</p> : null}
            <label className="mt-1 flex items-start gap-2 py-1"><input type="radio" name="studio-existing" className="mt-1" checked={onExisting === 'skip'} onChange={() => setOnExisting('skip')} /><span><strong>Leave it alone.</strong> Only SKUs that are not on the store get a new listing.</span></label>
          </fieldset>

          <div className="mt-4 max-h-[28rem] overflow-auto rounded-lg ring-1 ring-slate-200 dark:ring-slate-800">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800"><tr><th className="p-2">Run</th><th className="p-2">Item</th><th className="p-2">Status</th><th className="p-2">AI</th><th className="p-2">What will happen</th></tr></thead>
              <tbody>
                {shown.map((r, i) => <ResolvedLine key={`${r.input}-${i}`} row={r} liveLabel={(r.liveOn ?? []).map(storeLabel).join(', ')} excluded={!!r.productId && excluded.has(r.productId)} onToggle={(id) => setExcluded((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; })} targets={targets} onExisting={onExisting} storeLabel={storeLabel} />)}
              </tbody>
            </table>
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-[1fr_auto] lg:items-end">
            <fieldset className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700">
              <legend className="px-1 font-medium">Mode</legend>
              <label className="flex items-start gap-2 py-1"><input type="radio" name="studio-mode" className="mt-1" checked={dryRun} onChange={() => setDryRun(true)} /><span><strong>Check only.</strong> {skipAi ? 'Shows' : 'Runs the AI check and shows'} what would be created or updated. Nothing is written to the catalogue or eBay.</span></label>
              <label className="flex items-start gap-2 py-1"><input type="radio" name="studio-mode" className="mt-1" checked={!dryRun} onChange={() => setDryRun(false)} disabled={!caps?.canAutoPublish} /><span><strong>{skipAi ? 'Create or update.' : 'Check, then create or update.'}</strong> {skipAi ? 'Creates or updates every listing that passes the basic checks, with no approval step.' : 'Saves the AI’s improvements to the catalogue, then creates or updates every listing that passes, with no approval step.'} {caps?.canAutoPublish ? '' : 'Only Fashion admins can start this.'}</span></label>
              <label className="mt-1 flex items-start gap-2 border-t border-slate-200 pt-2 dark:border-slate-700"><input type="checkbox" className="mt-1" checked={skipAi} onChange={(e) => setSkipAi(e.target.checked)} /><span><strong>Skip the AI check.</strong> Faster and free. The AI does not look at the photos or improve the text. The basic checks (photos, banned words, policies, eBay) still run, and a listing an earlier AI check blocked stays blocked while its photos and details are the same.{skipAi && !dryRun ? (caps?.canSkipAiLive ? ' You confirm authenticity when you start.' : ' Only a Fashion admin who can review authenticity can start this live.') : ''}</span></label>
              <label className={`mt-1 flex items-start gap-2 ${skipAi ? 'opacity-50' : ''}`}><input type="checkbox" className="mt-1" checked={aiFix && !skipAi} disabled={skipAi} onChange={(e) => setAiFix(e.target.checked)} /><span><strong>Let the AI fix the issues it finds.</strong> {dryRun ? 'Each issue gets a suggested fix you can apply in one click.' : 'Fixes it is sure of are written to the listing and re-checked automatically, so rows that pass publish without anyone. Authenticity doubts always wait for a person.'}</span></label>
            </fieldset>
            <div className="text-sm">
              <p className="text-slate-600 dark:text-slate-300">{runnable.length} listing(s) × {targets.length} store target(s) · {skipAi ? 'no AI check, no AI cost' : `${newChecks} new AI check(s)${caps ? `, about $${(newChecks * caps.approxUsdPerCheck).toFixed(2)}` : ''}`}</p>
              <p className="text-slate-600 dark:text-slate-300">Expected: {createCount} to create, {updateCount} {onExisting === 'update' ? 'to update' : 'left alone'}. The run checks eBay itself before each one.</p>
              {targets.length > 1 ? <p className="text-xs text-slate-500">Order: {targets.map(storeLabel).join(' → ')}. Each store starts when the one before it finishes.</p> : null}
              {caps?.maxTargets && targets.length > caps.maxTargets ? <p className="text-xs text-red-700">At most {caps.maxTargets} store targets per run.</p> : null}
              {caps && runnable.length > caps.maxPerRun ? <p className="text-xs text-slate-500">Runs in {Math.ceil(runnable.length / caps.maxPerRun)} parts of up to {caps.maxPerRun}.</p> : null}
              <button type="button" className={`${primary} mt-2`} disabled={!canPublish || !runnable.length || !targets.length || busy === 'start' || liveBlocked || noFields || (!skipAi && !caps?.aiConfigured) || (!!caps?.maxTargets && targets.length > caps.maxTargets)} onClick={() => void start()}>
                {busy === 'start' ? <Loader2 size={15} className="animate-spin" /> : dryRun && !skipAi ? <Sparkles size={15} /> : <Rocket size={15} />}
                {dryRun ? (skipAi ? 'Run check without AI' : 'Run AI check') : onExisting === 'update' ? 'Create or update listings' : 'Create listings'}
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-500">{resolved.estimate.note}</p>
        </section>
      ) : null}

      {runs.length ? (
        <section className={card} aria-labelledby="studio-runs">
          <h2 id="studio-runs" className="text-lg font-semibold">Recent runs</h2>
          <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {runs.slice(0, 12).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Link to={`/fashion/publish-studio/runs/${r.id}`} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 py-2 hover:text-pink-600">
                  <span className="text-sm">{r.dryRun ? 'Check only' : 'Live'} · {r.storeName ?? 'Store'} {r.marketplaceId ?? ''} · {r.status === 'waiting' ? `${r.requestedProductIds?.length ?? 0} listing(s) waiting for the previous store` : `${Object.values(r.counts).reduce((a, b) => a + (b ?? 0), 0)} listing(s)`}{r.parentBatchId ? ' · re-check' : ''}{r.skipAi ? ' · no AI check' : ''}{r.status === 'cancelled' ? ' · stopped' : ''} · {new Date(r.createdAt).toLocaleString()}</span>
                  <span className="flex flex-wrap gap-1">{(Object.keys(r.counts) as Array<keyof typeof r.counts>).map((s) => <span key={s} className={`rounded-full px-2 py-0.5 text-xs ${STUDIO_STATE_TONE[s]}`}>{STUDIO_STATE_LABEL[s]} {r.counts[s]}</span>)}</span>
                </Link>
                <Link to={`/fashion/publish-studio/runs/${r.id}/track`} className="text-xs text-pink-600 underline" aria-label={`Track the batch of the run started ${new Date(r.createdAt).toLocaleString()}`}>Track</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ResolvedLine({ row, liveLabel, excluded, onToggle, targets, onExisting, storeLabel }: {
  row: ResolvedRow;
  liveLabel: string;
  excluded: boolean;
  onToggle: (id: string) => void;
  targets: StudioTarget[];
  onExisting: 'update' | 'skip';
  storeLabel: (t: { ebayAccountId: string; marketplaceId?: string | null }) => string;
}) {
  const live = row.flags.includes('live_on_store');
  return (
    <tr className={`border-t border-slate-100 dark:border-slate-800 ${!row.runnable || excluded ? 'opacity-60' : ''}`}>
      <td className="p-2">{row.productId && row.runnable ? <input type="checkbox" aria-label={`Include ${row.sku}`} checked={!excluded} onChange={() => onToggle(row.productId!)} /> : <Trash2 size={14} className="text-slate-400" aria-label="Not runnable" />}</td>
      <td className="p-2">
        <div className="flex items-center gap-2">
          {row.thumbnail ? <img src={toProxyUrl(row.thumbnail)} alt="" className="h-10 w-10 rounded object-cover" loading="lazy" /> : <span className="h-10 w-10 rounded bg-slate-100 dark:bg-slate-800" />}
          <div className="min-w-0">
            <p className="font-mono text-xs">{row.sku ?? row.input}</p>
            <p className="max-w-md truncate">{row.title ?? '—'}</p>
          </div>
        </div>
      </td>
      <td className="p-2 text-xs">
        <div className="flex flex-wrap gap-1">
          {row.status ? <span className="rounded-full bg-slate-100 px-2 py-0.5 dark:bg-slate-800">{row.status}</span> : null}
          {row.flags.map((f) => <span key={f} title={f === 'live_on_store' && liveLabel ? `Live on ${liveLabel}` : undefined} className={`rounded-full px-2 py-0.5 ${f === 'live_on_store' ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'}`}>{FLAG_LABEL[f]}</span>)}
          <span className="text-slate-500">{row.photoCount} photo(s)</span>
          {live && liveLabel ? <span className="w-full text-sky-700 dark:text-sky-300">Live on {liveLabel}</span> : null}
        </div>
      </td>
      <td className="p-2 text-xs text-slate-500">{row.enrichedAt ? `Enriched ${new Date(row.enrichedAt).toLocaleDateString()}` : 'Not yet'}</td>
      <td className="p-2 text-xs">
        {row.productId && row.runnable && !excluded ? (
          <ul className="space-y-0.5">
            {targets.map((t) => {
              const on = (row.liveOn ?? []).some((l) => l.ebayAccountId === t.ebayAccountId && (!t.marketplaceId || l.marketplaceId === t.marketplaceId));
              const what = !on ? 'Create' : onExisting === 'update' ? 'Update' : 'Leave alone';
              return <li key={targetKey(t)}><span className={`mr-1 rounded-full px-2 py-0.5 ${!on ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' : onExisting === 'update' ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{what}</span><span className="text-slate-500">{storeLabel(t)}</span></li>;
            })}
          </ul>
        ) : null}
      </td>
    </tr>
  );
}
