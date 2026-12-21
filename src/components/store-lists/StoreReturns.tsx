import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';
import {
  Badge, Drawer, Empty, Notice, PrimaryButton, Section, Thumb, btn, card, field, fmtDate, fmtDay, fmtMoney, td, th, useAction, useLoad,
} from '../stock/stockUi';
import { ActionLog, CarrierFields } from './StoreOrders';
import type { StoreListStore } from './storeListApi';
import {
  RETURN_KIND, sentDate, storeOrdersApi, today, words,
  type ReturnAction, type ReturnAnswer, type StoreReturn, type StoreReturnDetails,
} from './storeOrdersApi';

type Base = { org: string; store: StoreListStore };
const VIEWS = [['reply', 'Waiting for us'], ['open', 'Open'], ['all', 'All']] as const;
type View = (typeof VIEWS)[number][0];
const link = 'text-blue-700 hover:underline dark:text-blue-300';

/** eBay's own page for it; there is no direct address for requests and cases. */
const ebayPage = (r: StoreReturn) =>
  r.kind === 'return' ? `https://www.ebay.com/rtn/Return/ReturnsDetail?returnId=${r.id}`
    : r.kind === 'cancellation' ? 'https://www.ebay.com/sh/ord/cancel'
      : 'https://www.ebay.com/sh/ord';

const money = (a: { value: number; currency: string } | null) => (a ? fmtMoney(a.value, a.currency) : '—');
const PART: Record<string, string> = { PURCHASE_PRICE: 'Price', ORIGINAL_SHIPPING: 'Delivery paid by the buyer', RETURN_SHIPPING: 'Return postage', ITEM_TAX: 'Tax' };

const LABEL: Record<StoreReturn['kind'], Partial<Record<ReturnAction, string>>> = {
  return: { approve: 'Accept the return', refund: 'Refund…', partial_refund: 'Offer part of the money…', received: 'It came back', message: 'Message the buyer…', decline: 'Decline…' },
  cancellation: { approve: 'Accept and refund', decline: 'Decline…' },
  not_received: { tracking: 'Give the tracking number…', refund: 'Refund in full…', message: 'Message the buyer…' },
  case: {},
};
const pays = (kind: StoreReturn['kind'], a: ReturnAction) => a === 'refund' || a === 'partial_refund' || (kind === 'cancellation' && a === 'approve');

/** One answer: what it needs, and a question first when it moves money or can't be taken back. */
function AnswerForm({ org, store, item, action, onDone, onBack }: Base & { item: StoreReturnDetails; action: ReturnAction; onDone: (message: string) => void; onBack: () => void }) {
  const [message, setMessage] = useState('');
  const [amount, setAmount] = useState('');
  const [parts, setParts] = useState(() => item.refund.map((p) => ({ ...p, typed: p.amount.toFixed(2) })));
  const [ship, setShip] = useState({ carrier: '', tracking: '' });
  const [day, setDay] = useState(today());
  const run = useAction();
  const { kind } = item;
  const currency = item.refund[0]?.currency ?? item.amount?.currency ?? 'USD';
  const itemised = kind === 'return' && action === 'refund';
  const total = itemised ? parts.reduce((n, p) => n + Number(p.typed || 0), 0)
    : action === 'partial_refund' ? Number(amount || 0) : (item.amount?.value ?? 0);
  const withTracking = action === 'tracking' || (kind === 'cancellation' && action === 'decline');
  const needsMessage = action === 'message' || (kind === 'return' && action === 'decline');
  const ready = (!needsMessage || message.trim()) && (action !== 'tracking' || (ship.carrier.trim() && ship.tracking.trim()))
    && (action !== 'partial_refund' || total > 0) && (!itemised || (parts.length > 0 && total > 0 && parts.every((p) => p.typed !== '' && Number(p.typed) <= p.amount)));
  const question = pays(kind, action)
    ? action === 'partial_refund' ? `Offer ${fmtMoney(total, currency)} back to the buyer? If they accept, the store pays it.` : `Give ${total ? fmtMoney(total, currency) : 'the money'} back to the buyer? This can't be undone.`
    : action === 'decline' ? "Decline? The buyer can then ask eBay to step in." : action === 'approve' ? 'Accept this return?' : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (question && !window.confirm(question)) return;
    const body: ReturnAnswer = { action, message: message.trim() || undefined };
    if (itemised) body.parts = parts.map((p) => ({ type: p.type, amount: Number(p.typed) }));
    if (action === 'partial_refund') body.amount = Number(amount);
    if (withTracking && ship.tracking.trim()) Object.assign(body, { carrier: ship.carrier.trim() || undefined, trackingNumber: ship.tracking.trim(), shippedDate: sentDate(day) });
    const out = await run.run(() => storeOrdersApi.answer(org, store.storeId, kind, item.id, body));
    if (out) onDone(out.result);
  }
  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      {itemised && (parts.length ? (
        <div className="space-y-2">
          {parts.map((p, i) => (
            <label key={p.type} className="flex items-center justify-between gap-3 text-sm font-medium">{PART[p.type] ?? words(p.type)}
              <span className="flex items-center gap-2">
                <input type="number" inputMode="decimal" min="0" max={p.amount} step="0.01" disabled={!p.editable} className={`${field} !mt-0 !w-32 text-right`} value={p.typed}
                  onChange={(e) => setParts((cur) => cur.map((x, n) => (n === i ? { ...x, typed: e.target.value } : x)))} />
                <span className="font-normal text-slate-500">of {fmtMoney(p.amount, p.currency)}</span>
              </span>
            </label>
          ))}
          <p className="flex justify-between border-t border-slate-200 pt-2 text-sm font-semibold dark:border-slate-800"><span>Refund</span><span className="tabular-nums">{fmtMoney(total, currency)}</span></p>
        </div>
      ) : <Notice error="eBay gave no amounts for this return. Refund it on eBay." />)}
      {action === 'refund' && kind === 'not_received' && <p className="text-sm">eBay refunds the whole amount: {money(item.amount)}.</p>}
      {action === 'partial_refund' && (
        <label className="block text-sm font-medium">Offer ({currency})
          <input type="number" inputMode="decimal" min="0.01" step="0.01" required className={`${field} sm:w-40`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-slate-500">The buyer keeps the item if they accept.</span>
        </label>
      )}
      {withTracking && (
        <>
          {kind === 'cancellation' && <p className="text-sm">If it was already sent, add the tracking number.</p>}
          <CarrierFields {...ship} onChange={setShip} />
          <label className="block text-sm font-medium">Sent on
            <input type="date" className={`${field} sm:w-48`} max={today()} value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        </>
      )}
      {kind !== 'cancellation' && action !== 'received' && (
        <label className="block text-sm font-medium">{needsMessage ? 'Message to the buyer' : 'Message to the buyer (optional)'}
          <textarea className={field} rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
      )}
      <Notice error={run.error} />
      <div className="flex gap-2">
        <PrimaryButton type="submit" disabled={!ready || run.busy}>{run.busy ? 'Sending to eBay…' : LABEL[kind][action]?.replace('…', '')}</PrimaryButton>
        <button type="button" className={btn} onClick={onBack}>Back</button>
      </div>
    </form>
  );
}

function BuyerPhotos({ org, store, id }: Base & { id: string }) {
  const { data, error } = useLoad((signal) => storeOrdersApi.returnPhotos(org, store.storeId, id, signal), [org, store.storeId, id]);
  if (error) return <Notice error={error} />;
  if (!data) return <p role="status" className="text-sm">Loading photos…</p>;
  return (
    <ul className="flex flex-wrap gap-2">
      {data.photos.map((p, i) => {
        const img = <img src={p.image} alt={`Photo ${i + 1}${p.by ? ` from the ${p.by.toLowerCase()}` : ''}`} className="h-28 w-28 rounded-lg border border-slate-200 object-cover dark:border-slate-800" />;
        return <li key={p.id}>{p.url ? <a href={p.url} target="_blank" rel="noreferrer" title="Open full size">{img}</a> : img}</li>;
      })}
    </ul>
  );
}

function ReturnPanel({ org, store, item, onClose, onChanged }: Base & { item: StoreReturn; onClose: () => void; onChanged: () => void }) {
  const { has } = usePermissions();
  const { data, error, loading, reload } = useLoad((signal) => storeOrdersApi.returnDetails(org, store.storeId, item.kind, item.id, signal), [org, store.storeId, item.kind, item.id]);
  const [form, setForm] = useState<ReturnAction | null>(null);
  const [message, setMessage] = useState('');
  const r = data ?? item;
  const mayAnswer = store.canEdit && has('orders.update');
  const order = Object.keys(LABEL[item.kind]) as ReturnAction[];
  const offered = order.filter((a) => data?.actions.includes(a));
  const allowed = offered.filter((a) => !pays(item.kind, a) || has('orders.refund'));
  const done = (text: string) => { setMessage(text); setForm(null); reload(); onChanged(); };
  return (
    <Drawer wide title={`${RETURN_KIND[item.kind]} ${item.id}`} subtitle={r.title} onClose={onClose}>
      <div className="space-y-4">
        <Notice error={error} message={message} />
        {loading && !data && <p role="status" className="text-sm">Reading it from eBay…</p>}
        <Section title="What happened">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {([['State', words(r.state)], ['Reason', words(r.reason)], ['Buyer', r.buyer ?? '—'], ['Order', r.orderId ?? '—'], ['Amount', money(r.amount)],
              ['Opened', fmtDate(r.createdAt)], ...(r.open && r.respondBy ? [['Next date', fmtDate(r.respondBy)]] : [])] as Array<[string, string]>).map(([k, v]) => (
              <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
          {r.comment && <blockquote className="whitespace-pre-wrap border-l-2 border-slate-300 pl-3 text-sm dark:border-slate-700">{r.comment}</blockquote>}
          {data?.tracking && <p className="text-sm">{item.kind === 'return' ? 'Coming back with' : 'Sent with'} {data.tracking.carrier ?? 'carrier unknown'}: {data.tracking.number}{data.tracking.state && data.tracking.state !== 'UNKNOWN' ? ` (${words(data.tracking.state).toLowerCase()})` : ''}</p>}
        </Section>
        {!!data?.photoCount && <Section title="Photos"><BuyerPhotos org={org} store={store} id={item.id} /></Section>}
        {data && item.kind === 'case' && <p className="text-sm">Cases can only be answered on eBay. Use the link below.</p>}
        {data && mayAnswer && offered.length > 0 && (
          <Section title="Answer">
            {form ? <AnswerForm key={form} org={org} store={store} item={data} action={form} onDone={done} onBack={() => setForm(null)} /> : (
              <div className="flex flex-wrap gap-2">{allowed.map((a) => <button key={a} type="button" className={btn} onClick={() => setForm(a)}>{LABEL[item.kind][a]}</button>)}</div>
            )}
            {allowed.length < offered.length && <p className="text-sm text-slate-500">Giving money back has to be done by a manager or admin.</p>}
          </Section>
        )}
        {!!data?.history.length && (
          <Section title="History on eBay">
            <ol className="space-y-2 text-sm">
              {data.history.map((h, i) => (
                <li key={i}>{h.what?.includes('_') ? words(h.what) : h.what ?? '—'}
                  <span className="block text-xs text-slate-500">{[h.by && words(h.by), fmtDate(h.at)].filter(Boolean).join(' · ')}</span>
                  {h.note && <span className="block whitespace-pre-wrap text-slate-600 dark:text-slate-300">{h.note}</span>}
                </li>
              ))}
            </ol>
          </Section>
        )}
        {data && <ActionLog log={data.log} />}
        <a className={`inline-flex items-center gap-1 text-sm ${link}`} href={ebayPage(item)} target="_blank" rel="noreferrer">Open on eBay <ExternalLink className="h-3.5 w-3.5" /></a>
      </div>
    </Drawer>
  );
}

export default function StoreReturns({ org, store }: Base) {
  const [params, setParams] = useSearchParams();
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<StoreReturn | null>(null);
  const { data, error, loading } = useLoad((signal) => storeOrdersApi.returns(org, store.storeId, tick > 0, signal), [org, store.storeId, tick]);
  const chosen = VIEWS.find(([v]) => v === params.get('returns'))?.[0];
  // Start where there is something to do.
  const view: View = chosen ?? (data?.counts.needsReply ? 'reply' : 'open');
  const items = (data?.items ?? []).filter((r) => (view === 'reply' ? r.needsReply : view === 'open' ? r.open : true));
  const count = { reply: data?.counts.needsReply, open: data?.counts.open, all: data?.counts.all };
  const refresh = () => setTick((n) => n + 1);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Return states" className="flex flex-wrap gap-2">
          {VIEWS.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={view === v}
              onClick={() => setParams((cur) => { const p = new URLSearchParams(cur); p.set('returns', v); return p; }, { replace: true })}
              className={`${btn} ${view === v ? '!border-blue-600 !bg-blue-50 !text-blue-800 dark:!bg-blue-500/20 dark:!text-blue-100' : ''}`}>
              {label} <span className="tabular-nums text-slate-500">{count[v] ?? '…'}</span>
            </button>
          ))}
        </nav>
        <button type="button" className={btn} disabled={loading} onClick={refresh}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Read again</button>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Returns, cancellations, "item not received" requests and eBay cases of the last {data?.daysBack ?? 180} days{data ? `, read from eBay at ${new Date(data.readAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}` : ''}. Payment disputes are only on eBay.
      </p>
      <Notice error={error || data?.problems.join(' ')} />
      {loading && !data ? <p role="status" className="text-sm">Reading from eBay…</p> : !items.length ? (!error && <Empty title={view === 'reply' ? 'Nothing is waiting for an answer' : view === 'open' ? 'Nothing is open' : 'Nothing in this period'} />) : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[52rem]">
            <thead><tr>{['Type', 'Item', 'Reason', 'Amount', 'State', 'Opened', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((r) => (
                <tr key={`${r.kind}${r.id}`} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={td}><span className="font-medium">{RETURN_KIND[r.kind]}</span><span className="block text-xs text-slate-500">{r.buyer}</span></td>
                  <td className={td}>
                    <div className="flex gap-3">
                      <Thumb src={r.imageUrl} alt="" />
                      <div className="min-w-0 max-w-sm"><p className="line-clamp-2">{r.title ?? (r.itemId ? `Item ${r.itemId}` : '—')}</p><p className="text-xs text-slate-500">{[r.sku, r.orderId].filter(Boolean).join(' · ')}</p></div>
                    </div>
                  </td>
                  <td className={`${td} max-w-56`}>{words(r.reason)}{r.comment && <span className="line-clamp-2 text-xs text-slate-500">{r.comment}</span>}</td>
                  <td className={`${td} whitespace-nowrap tabular-nums`}>{money(r.amount)}</td>
                  <td className={td}>
                    <Badge tone={r.needsReply ? 'red' : r.open ? 'amber' : 'slate'}>{words(r.state)}</Badge>
                    {r.needsReply && r.respondBy && <span className="mt-1 block text-xs text-red-700 dark:text-red-300">Answer by {fmtDay(r.respondBy)}</span>}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(r.createdAt)}</td>
                  <td className={td}><button type="button" className={btn} onClick={() => setOpen(r)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ReturnPanel org={org} store={store} item={open} onClose={() => setOpen(null)} onChanged={refresh} />}
    </div>
  );
}
