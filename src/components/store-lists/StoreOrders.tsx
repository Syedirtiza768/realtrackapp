import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ExternalLink, PackageCheck, Printer, Search } from 'lucide-react';
import { useStoreMay } from './storeWorkspace';
import {
  Badge, Drawer, Empty, Notice, PrimaryButton, Section, Thumb, btn, card, field, fmtDate, fmtDay, fmtMoney, td, th, useAction, useLoad,
} from '../stock/stockUi';
import { itemLocationsApi, stockError, type ItemLocationRow } from '../../lib/stockApi';
import { useAuth } from '../auth/AuthContext';
import { Pager } from './LiveListings';
import { marketplace, type StoreListStore } from './storeListApi';
import { printSlips } from './packingSlip';
import {
  CARRIERS, ORDER_VIEWS, orderStatus, sentDate, storeOrdersApi, today, words,
  type LogEntry, type OrderView, type StoreOrder, type StoreOrderDetails,
} from './storeOrdersApi';

type Base = { org: string; store: StoreListStore };
const orders = (n: number) => `${n} order${n === 1 ? '' : 's'}`;
const link = 'text-blue-700 hover:underline dark:text-blue-300';

type Places = Record<string, ItemLocationRow[]>;
/** Where a line's item is: "PREBBIZ, BOX-21". Only people who may see stock get it. */
function Place({ sku, places }: { sku: string | null; places: Places | null }) {
  const at = (sku && places?.[sku.trim().split(/\s+/).join(' ').toUpperCase()]) || [];
  if (!at.length) return null;
  return <span className="mt-0.5 block text-xs font-medium text-slate-700 dark:text-slate-200">{at.map((p) => `${p.warehouseCode}${p.locationCode ? `, ${p.locationCode}` : ''}`).join(' or ')}</span>;
}

/** What was sent to eBay for this order or return, by whom, and the answer. */
export function ActionLog({ log }: { log: LogEntry[] }) {
  if (!log.length) return null;
  const tone = { done: 'green', failed: 'red', unknown: 'amber', running: 'blue' } as const;
  const label = { done: 'Done', failed: 'Refused', unknown: 'Not certain', running: 'Sending' } as const;
  return (
    <Section title="Done from Omni Core">
      <ul className="space-y-2 text-sm">
        {log.map((l) => (
          <li key={l.id} className="flex flex-wrap items-start gap-2">
            <Badge tone={tone[l.status]}>{label[l.status]}</Badge>
            <span className="min-w-0 flex-1">{l.result ?? words(l.action)}
              <span className="block text-xs text-slate-500">{[l.by, fmtDate(l.createdAt)].filter(Boolean).join(' · ')}</span>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function CarrierFields({ carrier, tracking, onChange, autoFocus }: {
  carrier: string; tracking: string; autoFocus?: boolean;
  onChange: (next: { carrier: string; tracking: string }) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-sm font-medium">Carrier
        <input className={field} list="store-carriers" value={carrier} autoFocus={autoFocus} maxLength={60} onChange={(e) => onChange({ carrier: e.target.value, tracking })} />
      </label>
      <label className="block text-sm font-medium">Tracking number
        <input className={field} value={tracking} maxLength={80} onChange={(e) => onChange({ carrier, tracking: e.target.value })} />
      </label>
      <datalist id="store-carriers">{CARRIERS.map((c) => <option key={c} value={c} />)}</datalist>
    </div>
  );
}

/** Marks several orders as sent, one after the other; the ones eBay refuses stay with the reason. */
function ShipPanel({ org, store, items, onClose, onDone }: Base & { items: StoreOrder[]; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState(() => Object.fromEntries(items.map((o) => [o.id, { carrier: '', tracking: '' }])));
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [day, setDay] = useState(today());
  const [busy, setBusy] = useState(false);
  const open = items.filter((o) => !results[o.id]?.ok);
  const filled = open.filter((o) => rows[o.id].carrier.trim() && rows[o.id].tracking.trim());
  const set = (id: string, next: { carrier: string; tracking: string }) => setRows((cur) => ({ ...cur, [id]: next }));

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    for (const o of filled) {
      try {
        const { result } = await storeOrdersApi.ship(org, store.storeId, o.id, { carrier: rows[o.id].carrier.trim(), trackingNumber: rows[o.id].tracking.trim(), shippedDate: sentDate(day) });
        setResults((cur) => ({ ...cur, [o.id]: { ok: true, text: result } }));
      } catch (err) {
        setResults((cur) => ({ ...cur, [o.id]: { ok: false, text: stockError(err) } }));
      }
    }
    setBusy(false);
    onDone();
  }
  return (
    <Drawer wide title={`Mark ${orders(items.length)} as sent`} subtitle="eBay tells each buyer and shows them the tracking number." onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => void send(e)}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-sm font-medium">Sent on
            <input type="date" className={field} value={day} max={today()} onChange={(e) => setDay(e.target.value)} />
          </label>
          {items.length > 1 && (
            <label className="block text-sm font-medium">Carrier for all
              <input className={field} list="store-carriers" maxLength={60} placeholder="Fills every order"
                onChange={(e) => { const carrier = e.target.value; setRows((cur) => Object.fromEntries(Object.entries(cur).map(([id, r]) => [id, { ...r, carrier }]))); }} />
            </label>
          )}
        </div>
        {items.map((o, i) => (
          <div key={o.id} className={`${card} space-y-3`}>
            <div className="text-sm">
              <p className="font-medium text-slate-900 dark:text-slate-100">{o.address.name ?? o.buyer} <span className="font-normal text-slate-500">· {o.orderId}</span></p>
              <p className="text-slate-500">{o.lines.map((l) => `${l.quantity} × ${l.title}`).join('; ')}</p>
            </div>
            {results[o.id]?.ok ? <Notice message={results[o.id].text} /> : (
              <>
                <CarrierFields {...rows[o.id]} autoFocus={i === 0} onChange={(next) => set(o.id, next)} />
                <Notice error={results[o.id]?.text} />
              </>
            )}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          {open.length > 0 && <PrimaryButton type="submit" disabled={busy || !filled.length}>{busy ? 'Sending to eBay…' : `Mark ${orders(filled.length)} as sent`}</PrimaryButton>}
          <button type="button" className={btn} onClick={onClose}>{Object.keys(results).length ? 'Close' : 'Cancel'}</button>
        </div>
      </form>
    </Drawer>
  );
}

const REFUND_REASONS = [
  ['OTHER_ADJUSTMENT', 'Other adjustment'],
  ['ITEM_NOT_AS_DESCRIBED', 'Item not as described'],
  ['ITEM_NOT_RECEIVED', 'Item not received'],
  ['BUYER_RETURN', 'Buyer returned it'],
  ['SHIPPING_DISCOUNT', 'Shipping discount'],
  ['BUYER_CANCEL', 'Buyer cancelled'],
  ['SELLER_CANCEL', 'We cancelled'],
];
const CANCEL_REASONS = [
  ['BUYER_ASKED_CANCEL', 'The buyer asked for it'],
  ['ADDRESS_ISSUES', "Something is wrong with the buyer's address"],
  ['OUT_OF_STOCK_OR_CANNOT_FULFILL', "Out of stock, or it can't be sent (counts as a defect for the store)"],
];

function RefundForm({ org, store, order, onDone }: Base & { order: StoreOrderDetails; onDone: (message: string) => void }) {
  const live = order.live!;
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const action = useAction();
  const value = Number(amount);
  const ok = value > 0 && value <= live.refundable && !!reason;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm(`Give ${fmtMoney(value, live.currency)} back to ${order.buyer ?? 'the buyer'}? This can't be undone.`)) return;
    const out = await action.run(() => storeOrdersApi.refund(org, store.storeId, order.id, { amount: value, reason, comment: comment.trim() || undefined, refundedSoFar: live.refunded }));
    if (out) onDone(`${out.result}. eBay can take a few minutes to show it.`);
  }
  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">Amount ({live.currency})
          <input className={field} type="number" inputMode="decimal" min="0.01" max={live.refundable} step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            At most {fmtMoney(live.refundable, live.currency)}. <button type="button" className={link} onClick={() => setAmount(live.refundable.toFixed(2))}>Use all</button>
          </span>
        </label>
        <label className="block text-sm font-medium">Reason
          <select className={field} required value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">Choose…</option>
            {REFUND_REASONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
      </div>
      <label className="block text-sm font-medium">Note to the buyer (optional)
        <input className={field} maxLength={100} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      <Notice error={action.error} />
      <PrimaryButton type="submit" disabled={!ok || action.busy}>{action.busy ? 'Sending to eBay…' : ok ? `Refund ${fmtMoney(value, live.currency)}` : 'Refund'}</PrimaryButton>
    </form>
  );
}

function CancelForm({ org, store, order, onDone }: Base & { order: StoreOrderDetails; onDone: (message: string) => void }) {
  const [reason, setReason] = useState('');
  const action = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm(`Cancel order ${order.orderId} and refund the buyer in full? This can't be undone.`)) return;
    const out = await action.run(() => storeOrdersApi.cancel(org, store.storeId, order.id, reason));
    if (out) onDone(out.result);
  }
  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      <label className="block text-sm font-medium">Why?
        <select className={field} required value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose…</option>
          {CANCEL_REASONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </label>
      <Notice error={action.error} />
      <PrimaryButton type="submit" disabled={!reason || action.busy}>{action.busy ? 'Sending to eBay…' : 'Cancel the order'}</PrimaryButton>
    </form>
  );
}

function SendForm({ org, store, order, onDone }: Base & { order: StoreOrderDetails; onDone: (message: string) => void }) {
  const open = order.live!.unsentLines;
  const [chosen, setChosen] = useState<string[]>(open);
  const [ship, setShip] = useState({ carrier: '', tracking: '' });
  const [day, setDay] = useState(today());
  const [noTracking, setNoTracking] = useState(false);
  const action = useAction();
  const ready = chosen.length > 0 && (noTracking || (ship.carrier.trim() && ship.tracking.trim()));
  async function submit(e: FormEvent) {
    e.preventDefault();
    const out = await action.run(() => storeOrdersApi.ship(org, store.storeId, order.id, {
      ...(noTracking ? { withoutTracking: true } : { carrier: ship.carrier.trim(), trackingNumber: ship.tracking.trim() }),
      shippedDate: sentDate(day),
      ...(chosen.length < open.length ? { lineItemIds: chosen } : {}),
    }));
    if (out) onDone(out.result);
  }
  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      {open.length > 1 && (
        <fieldset className="space-y-1 text-sm">
          <legend className="font-medium">In this parcel</legend>
          {order.lines.filter((l) => l.lineItemId && open.includes(l.lineItemId)).map((l) => (
            <label key={l.lineItemId} className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={chosen.includes(l.lineItemId!)}
                onChange={() => setChosen((cur) => (cur.includes(l.lineItemId!) ? cur.filter((x) => x !== l.lineItemId) : [...cur, l.lineItemId!]))} />
              {l.quantity} × {l.title}
            </label>
          ))}
        </fieldset>
      )}
      {!noTracking && <CarrierFields {...ship} onChange={setShip} />}
      <label className="block text-sm font-medium">Sent on
        <input type="date" className={`${field} sm:w-48`} value={day} max={today()} onChange={(e) => setDay(e.target.value)} />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={noTracking} onChange={(e) => setNoTracking(e.target.checked)} />
        <span>No tracking number <span className="block text-xs text-slate-500">Without one there is no proof if the buyer says it never arrived.</span></span>
      </label>
      <Notice error={action.error} />
      <PrimaryButton type="submit" disabled={!ready || action.busy}>{action.busy ? 'Sending to eBay…' : 'Mark as sent'}</PrimaryButton>
    </form>
  );
}

function CancelRequest({ org, store, request, onDone }: Base & { request: { id: string; reason: string | null }; onDone: (message: string) => void }) {
  const may = useStoreMay();
  const [ship, setShip] = useState({ carrier: '', tracking: '' });
  const [declining, setDeclining] = useState(false);
  const action = useAction();
  async function answer(accept: boolean) {
    if (accept && !window.confirm("Accept the cancellation and refund the buyer in full? This can't be undone.")) return;
    const out = await action.run(() => storeOrdersApi.answer(org, store.storeId, 'cancellation', request.id, accept
      ? { action: 'approve' } : { action: 'decline', trackingNumber: ship.tracking.trim() || undefined }));
    if (out) onDone(out.result);
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">The buyer asked to cancel{request.reason ? `: ${words(request.reason).toLowerCase()}` : ''}. Accept if it hasn't left yet.</p>
      <Notice error={action.error} />
      {declining ? (
        <>
          <label className="block text-sm font-medium">Tracking number, if it was already sent
            <input className={field} maxLength={80} value={ship.tracking} onChange={(e) => setShip({ ...ship, tracking: e.target.value })} />
          </label>
          <div className="flex gap-2">
            <PrimaryButton disabled={action.busy} onClick={() => void answer(false)}>Decline the cancellation</PrimaryButton>
            <button type="button" className={btn} onClick={() => setDeclining(false)}>Back</button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          {may.refund ? <PrimaryButton disabled={action.busy} onClick={() => void answer(true)}>Accept and refund</PrimaryButton>
            : <p className="text-sm text-slate-500">Accepting refunds the buyer, so a manager or admin has to do it.</p>}
          <button type="button" className={btn} disabled={action.busy} onClick={() => setDeclining(true)}>Decline…</button>
        </div>
      )}
    </div>
  );
}

function OrderPanel({ org, store, order, places, onClose, onChanged }: Base & { order: StoreOrder; places: Places | null; onClose: () => void; onChanged: () => void }) {
  const may = useStoreMay();
  const { data, error, loading, reload } = useLoad((signal) => storeOrdersApi.details(org, store.storeId, order.id, signal), [org, store.storeId, order.id]);
  const [message, setMessage] = useState('');
  const [form, setForm] = useState<'refund' | 'cancel' | null>(null);
  const site = marketplace(store.marketplaceId);
  const o = data ?? order;
  const live = data?.live;
  const [label, tone] = orderStatus(o.status);
  const a = o.address;
  const done = (text: string) => { setMessage(text); setForm(null); reload(); onChanged(); };
  const canSend = store.canEdit && may.ship && ['awaiting_shipment', 'partly_shipped', 'partly_refunded'].includes(o.status ?? '');
  const canCancel = canSend && o.status === 'awaiting_shipment' && may.refund;
  const canRefund = store.canEdit && may.refund && !!live && live.refundable > 0 && !['cancel_requested', 'awaiting_payment', 'payment_failed', 'cancelled'].includes(o.status ?? '');
  const money: Array<[string, ReactNode]> = live ? [
    ['Buyer paid, without tax eBay collects', fmtMoney(live.total, live.currency)],
    ['Of which delivery', fmtMoney(live.delivery, live.currency)],
    ...(live.fee != null ? [['eBay fees', fmtMoney(live.fee, live.currency)] as [string, ReactNode]] : []),
    ...(live.refunded ? [['Refunded', fmtMoney(live.refunded, live.currency)] as [string, ReactNode]] : []),
    ...(live.earnings != null ? [['Paid out to the store', fmtMoney(live.earnings, live.currency)] as [string, ReactNode]] : []),
  ] : [['Order total', fmtMoney(o.total, o.currency)]];
  return (
    <Drawer wide title={`Order ${o.orderId}`} subtitle={<span className="flex flex-wrap items-center gap-2"><Badge tone={tone}>{label}</Badge>{fmtDate(o.orderedAt)}{o.buyer && ` · ${o.buyer}`}</span>} onClose={onClose}>
      <div className="space-y-4">
        <Notice error={error} message={message} />
        {loading && !data && <p role="status" className="text-sm">Reading the order from eBay…</p>}
        {data && !live && <Notice error="eBay could not be reached, so this is the last known state. Nothing can be changed right now." />}
        {live?.note && <Section title="Note from the buyer"><p className="whitespace-pre-wrap text-sm">{live.note}</p></Section>}
        {live?.cancelRequest && store.canEdit && may.answer && (
          <Section title="Cancellation asked"><CancelRequest org={org} store={store} request={live.cancelRequest} onDone={done} /></Section>
        )}
        {canSend && live && live.unsentLines.length > 0 && (
          <Section title="Send it" actions={o.shipBy && <SendBy date={o.shipBy} />}>
            <SendForm key={live.unsentLines.join()} org={org} store={store} order={data!} onDone={done} />
          </Section>
        )}
        <Section title="Items">
          <ul className="space-y-3">
            {o.lines.map((l, i) => (
              <li key={l.lineItemId ?? i} className="flex gap-3 text-sm">
                <Thumb src={l.imageUrl} alt="" />
                <div className="min-w-0 flex-1">
                  {l.itemId ? <a className={`font-medium ${link}`} href={`https://${site.site}/itm/${l.itemId}`} target="_blank" rel="noreferrer">{l.title}</a> : <p className="font-medium">{l.title}</p>}
                  <p className="text-slate-500">{l.quantity} × {l.sku && `SKU ${l.sku} · `}{fmtMoney(l.price, o.currency)}</p>
                  <Place sku={l.sku} places={places} />
                </div>
              </li>
            ))}
          </ul>
        </Section>
        <div className="grid gap-4 sm:grid-cols-2">
          <Section title="Send to" actions={<button type="button" className={btn} onClick={() => printSlips([o], store.storeName)}><Printer className="h-4 w-4" /> Packing slip</button>}>
            <address className="text-sm not-italic">
              {[a.name, a.address1, a.address2, [a.city, a.state, a.zip].filter(Boolean).join(', '), a.country].filter(Boolean).map((x, i) => <span key={i} className="block">{x}</span>)}
            </address>
          </Section>
          <Section title="Money">
            <dl className="space-y-1 text-sm">{money.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}</dl>
          </Section>
        </div>
        {!!live?.parcels.length && (
          <Section title="Parcels">
            <ul className="space-y-1 text-sm">{live.parcels.map((p) => <li key={p.id}>{p.trackingNumber ? `${p.carrier ?? 'Carrier unknown'}: ${p.trackingNumber}` : 'Sent without tracking'} <span className="text-slate-500">· {fmtDay(p.shippedAt)}</span></li>)}</ul>
          </Section>
        )}
        {(canRefund || canCancel) && (
          <Section title="Money back">
            {form === 'refund' ? <RefundForm org={org} store={store} order={data!} onDone={done} />
              : form === 'cancel' ? <CancelForm org={org} store={store} order={data!} onDone={done} />
                : <p className="text-sm text-slate-500">A refund leaves the order as it is. Cancelling refunds everything and frees the stock.</p>}
            <div className="flex flex-wrap gap-2">
              {form ? <button type="button" className={btn} onClick={() => setForm(null)}>Back</button> : <>
                {canRefund && <button type="button" className={btn} onClick={() => setForm('refund')}>Refund…</button>}
                {canCancel && <button type="button" className={btn} onClick={() => setForm('cancel')}>Cancel the order…</button>}
              </>}
            </div>
          </Section>
        )}
        {data && <ActionLog log={data.log} />}
        <a className={`inline-flex items-center gap-1 text-sm ${link}`} href={`https://www.ebay.com/mesh/ord/details?orderid=${encodeURIComponent(o.orderId)}`} target="_blank" rel="noreferrer">
          Open on eBay <ExternalLink className="h-3.5 w-3.5" />
        </a>
        <p className="text-xs text-slate-500">To buy a shipping label or correct a tracking number, open the order on eBay.</p>
      </div>
    </Drawer>
  );
}

function SendBy({ date }: { date: string }) {
  const late = new Date(date).getTime() < Date.now();
  return late ? <Badge tone="red">Late since {fmtDay(date)}</Badge> : <span className="whitespace-nowrap text-sm">by {fmtDay(date)}</span>;
}

export default function StoreOrders({ org, store, onChanged }: Base & { /** Something was sent or cancelled. */ onChanged: () => void }) {
  const [params, setParams] = useSearchParams();
  const may = useStoreMay();
  const view = ORDER_VIEWS.find(([v]) => v === params.get('orders'))?.[0] ?? 'to_ship';
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<StoreOrder | null>(null);
  const [shipping, setShipping] = useState<StoreOrder[] | null>(null);
  const { data, error, loading, reload } = useLoad((signal) => storeOrdersApi.list(org, store.storeId, { view, q, offset }, signal), [org, store.storeId, view, q, offset]);
  const changed = () => { reload(); onChanged(); };
  useEffect(() => { setOffset(0); }, [view, q]);
  useEffect(() => { setSelected(new Set()); }, [view, q, offset]);
  const set = (key: string, value: string | undefined) => setParams((cur) => {
    const p = new URLSearchParams(cur);
    if (value) p.set(key, value); else p.delete(key);
    return p;
  }, { replace: true });

  const items = data?.items ?? [];
  const { permissions } = useAuth();
  const skus = permissions.includes('stock.view') ? [...new Set(items.flatMap((o) => o.lines.map((l) => l.sku ?? '')).filter(Boolean))].sort().join(',') : '';
  const places = useLoad((signal) => (skus ? itemLocationsApi.bySku(org, skus.split(','), signal).then((r) => r.locations) : Promise.resolve(null)), [org, skus]);
  const canShip = store.canEdit && may.ship && view === 'to_ship';
  const chosen = items.filter((o) => selected.has(o.id));
  const all = items.length > 0 && items.every((o) => selected.has(o.id));
  const toggle = (id: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <div className="space-y-4">
      <nav aria-label="Order states" className="flex flex-wrap gap-2">
        {ORDER_VIEWS.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => set('orders', v === 'to_ship' ? undefined : v)}
            className={`${btn} ${view === v ? '!border-blue-600 !bg-blue-50 !text-blue-800 dark:!bg-blue-500/20 dark:!text-blue-100' : ''}`}>
            {label} <span className="tabular-nums text-slate-500">{(data?.counts[v] ?? 0).toLocaleString()}</span>
            {v === 'to_ship' && !!data?.counts.late && <Badge tone="red">{data.counts.late} late</Badge>}
          </button>
        ))}
      </nav>
      <form className="flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); set('q', text.trim() || undefined); }}>
        <input type="search" aria-label="Search orders" className={`${field} !mt-0`} placeholder="Order, buyer, SKU, title or tracking number" value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) set('q', undefined); }} />
        <button type="submit" className={btn}><Search className="h-4 w-4" /> Search</button>
      </form>
      {selected.size > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 dark:border-blue-900/50 dark:bg-blue-950">
          <span className="mr-1 text-sm font-medium text-blue-800 dark:text-blue-200">{selected.size} selected</span>
          {canShip && <PrimaryButton onClick={() => setShipping(chosen)}><PackageCheck className="h-4 w-4" /> Mark as sent</PrimaryButton>}
          <button type="button" className={btn} onClick={() => printSlips(chosen, store.storeName)}><Printer className="h-4 w-4" /> Packing slips</button>
        </div>
      )}
      <Notice error={error || data?.checkError} />
      {loading && !data ? <p role="status" className="text-sm">Loading orders…</p> : !items.length && !error ? (
        <Empty title={q ? 'No orders match' : view === 'to_ship' ? 'Nothing to send' : 'No orders here'}>
          {q ? <button type="button" className={btn} onClick={() => { setText(''); set('q', undefined); }}>Clear search</button> : 'New sales appear here within a minute or two.'}
        </Empty>
      ) : (
        <div className={`${card} overflow-x-auto p-0`} aria-busy={loading}>
          <table className="w-full min-w-[56rem]">
            <thead>
              <tr>
                <th className={th}><input type="checkbox" aria-label="Select all on this page" checked={all} onChange={() => setSelected(all ? new Set() : new Set(items.map((o) => o.id)))} /></th>
                {['Order', 'Items', 'Total', view === 'to_ship' ? 'Send' : 'State', 'Send to', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {items.map((o) => {
                const [label, tone] = orderStatus(o.status);
                return (
                  <tr key={o.id} className="border-t border-slate-200 dark:border-slate-800">
                    <td className={td}><input type="checkbox" aria-label={`Select order ${o.orderId}`} checked={selected.has(o.id)} onChange={() => toggle(o.id)} /></td>
                    <td className={td}>
                      <button type="button" className={`font-medium ${link}`} onClick={() => setOpen(o)}>{o.orderId}</button>
                      <span className="block text-xs text-slate-500">{fmtDate(o.orderedAt)}</span>
                      <span className="block text-xs text-slate-500">{o.buyer}</span>
                    </td>
                    <td className={td}>
                      <div className="flex gap-3">
                        <Thumb src={o.lines[0]?.imageUrl} alt="" />
                        <div className="min-w-0 max-w-md">
                          <p className="line-clamp-2">{o.lines[0]?.title ?? '—'}</p>
                          <p className="text-xs text-slate-500">{o.lines[0] && `${o.lines[0].quantity} × ${o.lines[0].sku ?? 'no SKU'}`}{o.lines.length > 1 && ` · and ${o.lines.length - 1} more`}</p>
                          <Place sku={o.lines[0]?.sku ?? null} places={places.data} />
                        </div>
                      </div>
                    </td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{fmtMoney(o.total, o.currency)}</td>
                    <td className={td}>
                      {view === 'to_ship' && o.shipBy ? <SendBy date={o.shipBy} /> : <Badge tone={tone}>{label}</Badge>}
                      {view === 'to_ship' && o.status !== 'awaiting_shipment' && <span className="mt-1 block text-xs text-slate-500">{label}</span>}
                      {o.trackingNumber && <span className="mt-1 block text-xs text-slate-500">{[o.carrier, o.trackingNumber].filter(Boolean).join(' ')}</span>}
                    </td>
                    <td className={td}>{o.address.name}<span className="block text-xs text-slate-500">{[o.address.city, o.address.state, o.address.country].filter(Boolean).join(', ')}</span></td>
                    <td className={td}><button type="button" className={btn} onClick={() => setOpen(o)}>Open</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager offset={offset} pageSize={data.pageSize} total={data.total} onChange={setOffset} />}
      {open && <OrderPanel org={org} store={store} order={open} places={places.data} onClose={() => setOpen(null)} onChanged={changed} />}
      {shipping && <ShipPanel org={org} store={store} items={shipping} onClose={() => { setShipping(null); setSelected(new Set()); }} onDone={changed} />}
    </div>
  );
}
