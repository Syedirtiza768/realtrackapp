import { useEffect, useState } from 'react';
import { Badge, Drawer, Empty, Notice, Section, Stat, btn, card, fmtDate, fmtMoney, td, th, useLoad } from '../stock/stockUi';
import { Pager } from './LiveListings';
import { ItemLink, NotAllowed, type DeskProps } from './DeskUi';
import { storeDeskApi, type Amount, type MoneyEntry } from './storeDeskApi';
import { useStoreMay } from './storeWorkspace';

/**
 * What eBay holds and pays out for the store, each entry behind a payout, and
 * how much the account may list. Read only. Rules: docs/product/store-workspace.md
 */
const money = (a: Amount | null | undefined) => (a ? fmtMoney(a.value, a.currency) : '—');
const TYPES: Record<string, string> = {
  '': 'Everything', SALE: 'Sales', REFUND: 'Refunds', NON_SALE_CHARGE: 'Fees and charges', SHIPPING_LABEL: 'Shipping labels',
  DISPUTE: 'Disputes', CREDIT: 'Credits', TRANSFER: 'Transfers', ADJUSTMENT: 'Adjustments',
};
const kind = (t: string) => TYPES[t] ?? (t ? t[0] + t.slice(1).toLowerCase().replace(/_/g, ' ') : '—');
const STATUS_TONE: Record<string, string> = { SUCCEEDED: 'green', INITIATED: 'blue', RETRYABLE_FAILED: 'amber', TERMINAL_FAILED: 'red', REVERSED: 'red' };

function Entries({ org, store, payoutId, type }: DeskProps & { payoutId?: string; type?: string }) {
  const [offset, setOffset] = useState(0);
  useEffect(() => { setOffset(0); }, [payoutId, type]);
  const { data, error, loading } = useLoad(
    (signal) => storeDeskApi.moneyEntries(org, store.storeId, { payoutId, type: type || undefined, offset }, signal), [org, store.storeId, payoutId, type, offset]);
  const items = data?.items ?? [];
  if (loading && !data) return <p role="status" className="text-sm">Reading from eBay…</p>;
  return (
    <div className="space-y-3">
      <Notice error={error} />
      {!items.length && !error ? <Empty title="Nothing here" /> : (
        <div className="overflow-x-auto" aria-busy={loading}>
          <table className="w-full min-w-[44rem]">
            <thead><tr>{['When', 'What', 'Amount', 'eBay fees', 'For'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((e: MoneyEntry) => (
                <tr key={`${e.id}${e.type}${e.date}`} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(e.date)}</td>
                  <td className={td}>{kind(e.type)}{e.note && <span className="block max-w-xs truncate text-xs text-slate-500" title={e.note}>{e.note}</span>}</td>
                  <td className={`${td} whitespace-nowrap tabular-nums ${e.direction === 'out' ? 'text-red-700 dark:text-red-300' : ''}`}>{e.direction === 'out' ? '−' : ''}{money(e.amount)}</td>
                  <td className={`${td} tabular-nums`}>{money(e.fees)}</td>
                  <td className={td}>{e.orderId ? <span className="block">Order {e.orderId}</span> : null}{e.itemId ? <ItemLink store={store} itemId={e.itemId}>Item {e.itemId}</ItemLink> : null}{e.buyer && <span className="block text-xs text-slate-500">{e.buyer}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.total != null && <Pager offset={offset} pageSize={50} total={data.total} onChange={setOffset} />}
    </div>
  );
}

export function SellingLimitCard({ org, store }: DeskProps) {
  const { data, error } = useLoad((signal) => storeDeskApi.limits(org, store.storeId, signal), [org, store.storeId]);
  if (error || !data || (!data.amount && data.quantity == null)) return null;
  const used = data.amount && data.activeValue != null && data.amount.value > 0 ? Math.min(100, Math.round((data.activeValue / data.amount.value) * 100)) : null;
  const usedQty = data.quantity ? Math.min(100, Math.round((data.activeListings / data.quantity) * 100)) : null;
  const near = (used ?? 0) >= 85 || (usedQty ?? 0) >= 85;
  return (
    <Section title="How much the account may list each month">
      <div className="grid gap-3 sm:grid-cols-2">
        <Stat label="Value limit" value={money(data.amount)} hint={used != null ? `About ${used}% taken by what is live now` : undefined} tone={near ? 'warn' : undefined} />
        <Stat label="Quantity limit" value={data.quantity?.toLocaleString() ?? '—'} hint={usedQty != null ? `${data.activeListings.toLocaleString()} listings live now (about ${usedQty}%)` : undefined} tone={near ? 'warn' : undefined} />
      </div>
      <p className="text-xs text-slate-500">eBay also counts what was sold this month, so the real room is smaller. {near ? 'This store is close to its limit: new listings may be refused. Only the seller can ask eBay for more.' : 'When a publish is refused for the limit, only the seller can ask eBay for more.'}</p>
    </Section>
  );
}

export default function StoreMoney({ org, store }: DeskProps) {
  const may = useStoreMay();
  const [offset, setOffset] = useState(0);
  const [type, setType] = useState('');
  const [payout, setPayout] = useState<string | null>(null);
  const { data, error, loading } = useLoad((signal) => (may.money ? storeDeskApi.money(org, store.storeId, offset, signal) : Promise.resolve(null)), [org, store.storeId, offset, may.money]);
  if (!may.money) return <div className="space-y-4"><SellingLimitCard org={org} store={store} /><NotAllowed what="see payouts and fees" /></div>;
  const f = data?.funds;
  return (
    <div className="space-y-4">
      <Notice error={error} />
      {f && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Held by eBay in all" value={money(f.total)} />
          <Stat label="Ready for payout" value={money(f.available)} tone={f.available && f.available.value < 0 ? 'bad' : undefined} hint={f.available && f.available.value < 0 ? 'Below zero: fees or refunds are larger than sales' : undefined} />
          <Stat label="On hold" value={money(f.onHold)} tone={f.onHold && f.onHold.value > 0 ? 'warn' : undefined} hint="Released by eBay after delivery" />
          <Stat label="Being processed" value={money(f.processing)} />
        </div>
      )}
      <Section title="Payouts">
        {loading && !data ? <p role="status" className="text-sm">Reading payouts from eBay…</p> : !data?.payouts.length ? <Empty title="No payouts yet" /> : (
          <div className="overflow-x-auto" aria-busy={loading}>
            <table className="w-full min-w-[40rem]">
              <thead><tr>{['Date', 'Amount', 'Status', 'Paid to', 'Entries', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {data.payouts.map((p) => (
                  <tr key={p.id} className="border-t border-slate-200 dark:border-slate-800">
                    <td className={`${td} whitespace-nowrap`}>{fmtDate(p.date)}</td>
                    <td className={`${td} whitespace-nowrap font-semibold tabular-nums`}>{money(p.amount)}</td>
                    <td className={td}><Badge tone={STATUS_TONE[p.status] ?? 'slate'}>{p.statusText ?? kind(p.status)}</Badge></td>
                    <td className={td}>{p.to ?? '—'}</td>
                    <td className={`${td} tabular-nums`}>{p.transactions?.toLocaleString() ?? '—'}</td>
                    <td className={td}><button type="button" className={btn} onClick={() => setPayout(p.id)}>What is in it</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.total != null && <Pager offset={offset} pageSize={25} total={data.total} onChange={setOffset} />}
      </Section>
      <Section title="Sales, refunds and fees" actions={
        <label className="flex items-center gap-2 text-sm">Show
          <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950" value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(TYPES).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>}>
        <Entries org={org} store={store} type={type} />
      </Section>
      <SellingLimitCard org={org} store={store} />
      <p className={`${card} text-xs text-slate-500`}>Read from eBay as it is now; nothing here can be changed. Bank details, tax forms and payout schedules stay on eBay.</p>
      {payout && <Drawer wide title={`Payout ${payout}`} subtitle={store.storeName} onClose={() => setPayout(null)}><Entries org={org} store={store} payoutId={payout} /></Drawer>}
    </div>
  );
}
