import { useState } from 'react';
import { ArrowRight, HeartPulse } from 'lucide-react';
import { Badge, Notice, btn, card, fmtDate, useLoad } from '../stock/stockUi';
import { marketplace } from './storeListApi';
import { storeDeskApi, storesWaiting, type StoreHealth, type StoreWaiting } from './storeDeskApi';

/**
 * Every store of the workspace at a glance: what waits in each today, most
 * urgent first, each count opening the view that deals with it. Counted from
 * Omni's own data, so it costs no eBay call; a store's full health check is
 * read from eBay only when asked for.
 * Rules: docs/product/store-workspace.md, "Every store at a glance".
 */
const urgency = (s: StoreWaiting) =>
  (s.late ?? 0) * 100 + (s.cancelRequests ?? 0) * 50 + (s.dueToday ?? 0) * 10 + (s.uncertain ?? 0) * 5 + (s.failedChanges ?? 0) + (s.toSend ?? 0) * 0.1;
const daysSince = (at?: string | null) => (at ? Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000) : null);
const LEVEL = { good: 'green', fair: 'amber', poor: 'red' } as const;

function Count({ n, label, tone, onOpen }: { n?: number; label: (n: number) => string; tone: string; onOpen: () => void }) {
  if (!n) return null;
  return (
    <button type="button" onClick={onOpen} className="rounded-full focus-visible:outline-2 focus-visible:outline-blue-500" title="Open">
      <Badge tone={tone}>{label(n)} <ArrowRight className="ml-1 h-3 w-3" aria-hidden="true" /></Badge>
    </button>
  );
}

function Row({ org, store, onOpen }: { org: string; store: StoreWaiting; onOpen: (storeId: string, view?: string) => void }) {
  const [health, setHealth] = useState<StoreHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const age = daysSince(store.readAt);
  const quiet = !urgency(store);
  async function check() {
    setChecking(true);
    setError('');
    try { setHealth(await storeDeskApi.health(org, store.storeId)); } catch (e) { setError(e instanceof Error ? e.message : 'The health check could not be read.'); } finally { setChecking(false); }
  }
  const open = (view?: string) => onOpen(store.storeId, view);
  return (
    <li className={`${card} space-y-2`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button type="button" onClick={() => open()} className="min-w-0 text-left focus-visible:outline-2 focus-visible:outline-blue-500">
          <span className="block truncate font-semibold text-blue-700 hover:underline dark:text-blue-300">{store.storeName}</span>
          <span className="text-xs text-slate-500">
            {marketplace(store.marketplaceId).label}{store.canEdit ? '' : ' · view only'} · {store.onEbay == null ? 'counting listings…' : `${store.onEbay.toLocaleString()} live on eBay`}
            {age != null && age > 8 ? ` · last read from eBay ${age} days ago` : ''}
          </span>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {health && <button type="button" onClick={() => open('health')} title="Open the health view"><Badge tone={LEVEL[health.level]}>Health {health.score} · {health.findings.length} finding{health.findings.length === 1 ? '' : 's'}</Badge></button>}
          {!health && <button type="button" className={btn} disabled={checking} onClick={() => void check()}><HeartPulse className="h-4 w-4" /> {checking ? 'Checking…' : 'Check health'}</button>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Count n={store.late} tone="red" label={(n) => `${n} order${n === 1 ? '' : 's'} late`} onOpen={() => open('orders')} />
        <Count n={store.cancelRequests} tone="red" label={(n) => `${n} cancellation request${n === 1 ? '' : 's'}`} onOpen={() => open('orders')} />
        <Count n={store.dueToday} tone="amber" label={(n) => `${n} to send today`} onOpen={() => open('orders')} />
        <Count n={store.uncertain} tone="amber" label={(n) => `${n} not confirmed by eBay`} onOpen={() => open('orders')} />
        <Count n={store.failedChanges} tone="amber" label={(n) => `${n} change${n === 1 ? '' : 's'} refused`} onOpen={() => open('activity')} />
        <Count n={(store.toSend ?? 0) - (store.late ?? 0) - (store.dueToday ?? 0) > 0 ? (store.toSend ?? 0) - (store.late ?? 0) - (store.dueToday ?? 0) : 0} tone="blue" label={(n) => `${n} more to send`} onOpen={() => open('orders')} />
        {quiet && <span className="text-sm text-slate-500">Nothing waiting.</span>}
      </div>
      <Notice error={error} />
    </li>
  );
}

export default function StoresAttention({ org, onOpen, onlyWaiting = false }: {
  org: string;
  onOpen: (storeId: string, view?: string) => void;
  /** Show only stores where something waits (for a page that lists its stores itself). */
  onlyWaiting?: boolean;
}) {
  const { data, error, loading } = useLoad((signal) => storesWaiting(org, signal), [org]);
  if (loading && !data) return onlyWaiting ? null : <p role="status" className="text-sm">Loading your stores…</p>;
  if (error) return onlyWaiting ? null : <Notice error={error} />;
  const stores = [...(data?.stores ?? [])].sort((a, b) => urgency(b) - urgency(a) || a.storeName.localeCompare(b.storeName));
  const shown = onlyWaiting ? stores.filter((s) => urgency(s) > 0) : stores;
  if (!shown.length) return null;
  const waiting = stores.filter((s) => urgency(s) > 0).length;
  return (
    <section aria-label="What waits in each store" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-slate-900 dark:text-slate-100">{waiting ? `${waiting} store${waiting === 1 ? ' has' : 's have'} something waiting` : 'Nothing is waiting in any store'}</h2>
        <span className="text-xs text-slate-500">From Omni’s own records as of {fmtDate(new Date().toISOString())}; orders arrive every minute.</span>
      </div>
      <ul className="space-y-3">{shown.map((s) => <Row key={s.storeId} org={org} store={s} onOpen={onOpen} />)}</ul>
    </section>
  );
}
