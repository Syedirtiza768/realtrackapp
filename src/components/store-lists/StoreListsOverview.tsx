import { useMemo, useState } from 'react';
import { Badge, Empty, Notice, btn, card, field, td, th, useLoad } from '../stock/stockUi';
import {
  STAGE_LABEL, marketplace, storeListApi,
  type OverviewMetric, type OverviewRow, type StoreListStage, type StoreListStore,
} from './storeListApi';

/**
 * Overview for managers: where every store's parts stand now, and what was
 * done in the last days, per store and person. Rules: docs/product/store-lists.md
 */
const RANGES = [[1, '24 hours'], [7, '7 days'], [30, '30 days'], [90, '90 days']] as const;
const NOW: StoreListStage[] = ['picked', 'needs_work', 'ready', 'failed', 'live'];
const STORE_METRICS: OverviewMetric[] = ['added', 'published', 'sold', 'failed', 'orders'];
const PEOPLE_METRICS: OverviewMetric[] = ['added', 'improved', 'priced', 'published', 'sold', 'failed', 'changed', 'ended', 'orders'];
const LABEL: Record<OverviewMetric, { short: string; long: string }> = {
  added: { short: 'Added', long: 'Parts put into a store list' },
  improved: { short: 'Improved', long: 'Parts whose text, specifics or vehicles were saved from a file or an assistant' },
  priced: { short: 'Priced', long: 'Parts whose store price was set, reset or sent to eBay' },
  published: { short: 'Published', long: 'Parts that went live, from a store list, the Catalog or an assistant' },
  failed: { short: 'Not published', long: 'Parts that did not go live because of an error' },
  changed: { short: 'Listings edited', long: 'Live listings edited or relisted' },
  ended: { short: 'Ended', long: 'Live listings ended' },
  orders: { short: 'Orders handled', long: 'Orders and returns sent, cancelled, refunded or answered from Omni Core' },
  sold: { short: 'Sold', long: 'Units sold, credited to the person who last published the part to that store' },
};
const first = `${td} sticky left-0 z-10 min-w-36 bg-white sm:min-w-52 dark:bg-slate-900`;
const firstHead = `${th} sticky left-0 z-10 bg-white dark:bg-slate-900`;
const right = `${th} text-right`;
const num = `${td} whitespace-nowrap text-right tabular-nums`;

type Sums = Partial<Record<OverviewMetric, number>>;
function sum(rows: OverviewRow[]): Sums {
  const out: Sums = {};
  for (const r of rows) for (const m of PEOPLE_METRICS) if (r[m]) out[m] = (out[m] ?? 0) + r[m]!;
  return out;
}
const Count = ({ n }: { n: number | undefined }) => (n ? <>{n.toLocaleString()}</> : <span className="text-slate-400">0</span>);
const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;

export default function StoreListsOverview({ org, stores, expired, days, onDays, onOpen }: {
  org: string; stores: StoreListStore[]; expired: Array<{ storeId: string; storeName: string }>;
  days: number; onDays: (days: number) => void; onOpen: (storeId: string, stage?: StoreListStage) => void;
}) {
  const [only, setOnly] = useState('');
  const { data, error, loading } = useLoad((signal) => storeListApi.overview(org, days, signal), [org, days]);
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const byStore = useMemo(() => new Map([...new Set(rows.map((r) => r.storeId))].map((id) => [id, sum(rows.filter((r) => r.storeId === id))])), [rows]);
  const persons = useMemo(() => {
    const groups = new Map<string, OverviewRow[]>();
    for (const r of rows) {
      if (only && r.storeId !== only) continue;
      const key = r.userId ?? r.who;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return [...groups.entries()]
      .map(([key, list]) => ({ key, who: list[0].who, name: list[0].name, email: list[0].email, stores: new Set(list.map((r) => r.storeId)).size, sums: sum(list) }))
      .sort((a, b) => Number(a.who !== 'person') - Number(b.who !== 'person') || (b.sums.published ?? 0) - (a.sums.published ?? 0) || (a.name ?? '').localeCompare(b.name ?? ''));
  }, [rows, only]);
  const range = RANGES.find(([d]) => d === days)?.[1] ?? `${days} days`;
  const closed = expired.filter((s) => byStore.has(s.storeId));
  const all = sum(rows);
  const now = (s: StoreListStage) => stores.reduce((n, x) => n + (x.counts[s] ?? 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Period">
        {RANGES.map(([d, label]) => (
          <button key={d} type="button" aria-pressed={d === days} onClick={() => onDays(d)}
            className={`${btn} ${d === days ? '!border-blue-600 !bg-blue-50 !text-blue-800 dark:!bg-blue-500/20 dark:!text-blue-100' : ''}`}>{label}</button>
        ))}
        {loading && data && <span role="status" className="text-sm text-slate-500">Loading…</span>}
      </div>
      <Notice error={error} />
      {!data ? !error && <p role="status" className="text-sm">Loading the overview…</p> : (
        <>
          <section className="space-y-2">
            <h2 className="text-lg font-semibold">Stores</h2>
            <div className={`${card} overflow-x-auto !p-0`} aria-busy={loading}>
              <table className="w-full min-w-[52rem]">
                <thead className="border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className={firstHead} rowSpan={2} scope="col">Store</th>
                    <th className={`${th} text-center`} colSpan={NOW.length} scope="colgroup">Parts now</th>
                    <th className={`${th} border-l border-slate-200 text-center dark:border-slate-800`} colSpan={STORE_METRICS.length} scope="colgroup">Last {range}</th>
                  </tr>
                  <tr>
                    {NOW.map((s) => <th key={s} className={right} scope="col">{STAGE_LABEL[s]}</th>)}
                    {STORE_METRICS.map((m, i) => <th key={m} className={`${right} ${i ? '' : 'border-l border-slate-200 dark:border-slate-800'}`} scope="col" title={LABEL[m].long}>{LABEL[m].short}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {stores.map((s) => (
                    <tr key={s.storeId}>
                      <td className={first}>
                        <button type="button" className="text-left font-medium text-blue-700 hover:underline dark:text-blue-300" onClick={() => onOpen(s.storeId)}>{s.storeName}</button>
                        <span className="block text-xs text-slate-500">{marketplace(s.marketplaceId).label} · {s.teams.map((t) => t.name).join(', ') || 'No team yet'}</span>
                      </td>
                      {NOW.map((stage) => (
                        <td key={stage} className={num}>
                          {s.counts[stage] ? <button type="button" className="hover:underline" aria-label={`${s.storeName}: ${s.counts[stage]} ${STAGE_LABEL[stage]}`} onClick={() => onOpen(s.storeId, stage)}>{s.counts[stage]!.toLocaleString()}</button> : <Count n={0} />}
                        </td>
                      ))}
                      {STORE_METRICS.map((m, i) => <td key={m} className={`${num} ${i ? '' : 'border-l border-slate-200 dark:border-slate-800'}`}><Count n={byStore.get(s.storeId)?.[m]} /></td>)}
                    </tr>
                  ))}
                  {closed.map((s) => (
                    <tr key={s.storeId}>
                      <td className={first}>{s.storeName}<span className="block text-xs text-amber-700 dark:text-amber-300">eBay login expired</span></td>
                      {NOW.map((stage) => <td key={stage} className={num}><span className="text-slate-400">—</span></td>)}
                      {STORE_METRICS.map((m, i) => <td key={m} className={`${num} ${i ? '' : 'border-l border-slate-200 dark:border-slate-800'}`}><Count n={byStore.get(s.storeId)?.[m]} /></td>)}
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-slate-300 font-semibold dark:border-slate-700">
                  <tr>
                    <td className={first}>All stores</td>
                    {NOW.map((s) => <td key={s} className={num}>{now(s).toLocaleString()}</td>)}
                    {STORE_METRICS.map((m, i) => <td key={m} className={`${num} ${i ? '' : 'border-l border-slate-200 dark:border-slate-800'}`}>{(all[m] ?? 0).toLocaleString()}</td>)}
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          <section className="space-y-2">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{data.seesEveryone ? 'People' : 'Your work'} <span className="text-sm font-normal text-slate-500">last {range}{data.seesEveryone && persons.length > 0 ? ` · ${people(persons.filter((p) => p.who === 'person').length)}` : ''}</span></h2>
                <p className="text-sm text-slate-500">Sold counts units, for whoever last published the part to that store. People who share a login count as one.</p>
              </div>
              <label className="text-sm font-medium">Store
                <select className={field} value={only} onChange={(e) => setOnly(e.target.value)}>
                  <option value="">All stores</option>
                  {[...stores, ...closed].map((s) => <option key={s.storeId} value={s.storeId}>{s.storeName}</option>)}
                </select>
              </label>
            </div>
            {!persons.length ? <Empty title="Nothing was done in this period" /> : (
              <div className={`${card} overflow-x-auto !p-0`} aria-busy={loading}>
                <table className="w-full min-w-[56rem]">
                  <thead className="border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className={firstHead} scope="col">Person</th>
                      {PEOPLE_METRICS.map((m) => <th key={m} className={right} scope="col" title={LABEL[m].long}>{LABEL[m].short}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {persons.map((p) => (
                      <tr key={p.key}>
                        <td className={first}>
                          {p.who === 'person' ? <><span className="font-medium text-slate-900 dark:text-slate-100">{p.name ?? 'Deleted account'}</span>{p.email && p.email !== p.name && <span className="block text-xs text-slate-500">{p.email}</span>}</>
                            : <Badge>{p.who === 'others' ? 'Everyone else' : 'No person on record'}</Badge>}
                          {!only && <span className="block text-xs text-slate-500">{p.stores} store{p.stores === 1 ? '' : 's'}</span>}
                        </td>
                        {PEOPLE_METRICS.map((m) => <td key={m} className={num}><Count n={p.sums[m]} /></td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {persons.some((p) => p.who === 'unknown') && <p className="text-xs text-slate-500">"No person on record" covers automatic jobs and parts that were listed outside Omni Core or before it kept a record.</p>}
          </section>
        </>
      )}
    </div>
  );
}
