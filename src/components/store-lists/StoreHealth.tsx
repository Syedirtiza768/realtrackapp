import { useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, ChevronRight, Zap } from 'lucide-react';
import { Badge, Empty, Notice, PrimaryButton, btn, card, useAction, useLoad } from '../stock/stockUi';
import { ItemLink, ReadLine, type DeskProps } from './DeskUi';
import { storeDeskApi, type HealthFinding } from './storeDeskApi';

/**
 * Store health: what eBay's rules and good selling practice say about the
 * store right now. It only advises; nothing here blocks other work. Each
 * finding gives its reason and, where one safe step fixes it, that step.
 * Rules: docs/product/store-workspace.md, "Store health".
 */
const SEVERITY = {
  act_now: ['Act now', 'red'],
  should: ['Worth doing', 'amber'],
  could: ['Idea', 'blue'],
} as const;
const AREA = { buyers: 'Buyers', listings: 'Listings', selling: 'Selling more', account: 'Account' } as const;
const LEVEL = {
  good: ['In good shape', 'text-emerald-600 dark:text-emerald-400', 'stroke-emerald-500'],
  fair: ['Needs some attention', 'text-amber-600 dark:text-amber-400', 'stroke-amber-500'],
  poor: ['Needs attention', 'text-red-600 dark:text-red-400', 'stroke-red-500'],
} as const;

function Score({ score, level }: { score: number; level: keyof typeof LEVEL }) {
  const [label, text, stroke] = LEVEL[level];
  const r = 34;
  const around = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 80 80" className="h-20 w-20 shrink-0" role="img" aria-label={`Health score ${score} of 100`}>
        <circle cx="40" cy="40" r={r} fill="none" strokeWidth="8" className="stroke-slate-200 dark:stroke-slate-800" />
        <circle cx="40" cy="40" r={r} fill="none" strokeWidth="8" strokeLinecap="round" className={stroke} strokeDasharray={`${(score / 100) * around} ${around}`} transform="rotate(-90 40 40)" />
        <text x="40" y="46" textAnchor="middle" className="fill-slate-900 text-xl font-bold dark:fill-slate-100">{score}</text>
      </svg>
      <div>
        <p className={`text-lg font-semibold ${text}`}>{label}</p>
        <p className="text-sm text-slate-500">Out of 100. Each finding below shows the points it costs.</p>
      </div>
    </div>
  );
}

function Finding({ store, f, busy, onOpen, onApply }: Pick<DeskProps, 'store'> & { f: HealthFinding; busy: boolean; onOpen?: () => void; onApply: () => void }) {
  const [open, setOpen] = useState(f.severity === 'act_now');
  const [asking, setAsking] = useState(false);
  const [label, tone] = SEVERITY[f.severity];
  return (
    <li className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-w-0 flex-1 items-start gap-2 text-left">
          {open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />}
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2"><Badge tone={tone}>{label}</Badge><span className="text-xs text-slate-500">{AREA[f.area]} · −{f.points} point{f.points === 1 ? '' : 's'}</span></span>
            <span className="mt-1 block font-medium text-slate-900 dark:text-slate-100">{f.title}</span>
          </span>
        </button>
        <div className="flex flex-wrap gap-2">
          {f.see && onOpen && <button type="button" className={btn} onClick={onOpen}>Show {f.see.view === 'live' ? 'the listings' : 'them'} <ArrowRight className="h-4 w-4" /></button>}
          {f.action && (f.action.allowed
            ? <PrimaryButton disabled={busy} onClick={() => { setOpen(true); setAsking(true); }}><Zap className="h-4 w-4" /> {f.action.label}</PrimaryButton>
            : <button type="button" className={btn} disabled title="Your account is not set up to do this">{f.action.label}</button>)}
        </div>
      </div>
      {open && (
        <div className="space-y-3 pl-6 text-sm">
          <p className="text-slate-600 dark:text-slate-300">{f.why}</p>
          {f.examples.length > 0 && (
            <ul className="space-y-1">
              {f.examples.map((e, i) => <li key={`${e.itemId ?? ''}${i}`} className="truncate"><ItemLink store={store} itemId={e.itemId ?? null}>{e.label}</ItemLink>{e.detail && <span className="text-slate-500"> · {e.detail}</span>}</li>)}
              {f.count > f.examples.length && <li className="text-xs text-slate-500">and {(f.count - f.examples.length).toLocaleString()} more</li>}
            </ul>
          )}
          {asking && f.action && (
            <div role="alertdialog" aria-label="Confirm" className="space-y-3 rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-900/50 dark:bg-blue-950">
              <p>{f.action.confirm}</p>
              <div className="flex flex-wrap gap-2">
                <PrimaryButton disabled={busy} onClick={() => { setAsking(false); onApply(); }}>{busy ? 'Sending…' : 'Yes, do it'}</PrimaryButton>
                <button type="button" className={btn} onClick={() => setAsking(false)}>Not now</button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function StoreHealth({ org, store, onOpen }: DeskProps & { onOpen: (view: string, filters?: Record<string, string>) => void }) {
  const [refresh, setRefresh] = useState(0);
  const { data, error, loading } = useLoad((signal) => storeDeskApi.health(org, store.storeId, refresh > 0, signal), [org, store.storeId, refresh]);
  const action = useAction();
  async function apply(f: HealthFinding) {
    if (!f.action) return;
    const out = await action.run(() => storeDeskApi.applyHealth(org, store.storeId, f.action!.id), (r) => r.result);
    if (out) setRefresh((n) => n + 1);
  }
  return (
    <div className="space-y-4">
      <div className={`${card} flex flex-wrap items-center justify-between gap-4`}>
        {data ? <Score score={data.score} level={data.level} /> : <p role="status" className="text-sm">{loading ? 'Checking the store against eBay’s rules and good practice…' : ''}</p>}
        <ReadLine readAt={data?.checkedAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)}>
          {data && <span><strong className="tabular-nums">{data.listings.toLocaleString()}</strong> live listings checked</span>}
        </ReadLine>
      </div>
      <Notice error={error || action.error} message={action.message} />
      {data && data.unchecked.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">Could not be checked just now: {data.unchecked.join(', ')}. The score leaves {data.unchecked.length === 1 ? 'it' : 'them'} out; read again in a minute.</p>}
      {data && !data.findings.length && !error && <Empty title="Nothing needs doing"><span className="inline-flex items-center gap-1"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> Every check passed.</span></Empty>}
      {data && data.findings.length > 0 && (
        <ul className="space-y-3">
          {data.findings.map((f) => <Finding key={f.id} store={store} f={f} busy={action.busy} onOpen={f.see ? () => onOpen(f.see!.view, f.see!.filters) : undefined} onApply={() => void apply(f)} />)}
        </ul>
      )}
      <p className="text-xs text-slate-500">These are suggestions: nothing here stops publishing, orders or any other work. Counts come from this store’s listings as last read from eBay, and from eBay itself for buyers, offers, feedback and limits. eBay gives outside apps no report of policy violations, so each rule is checked here.</p>
    </div>
  );
}
