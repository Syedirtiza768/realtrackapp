import { useState } from 'react';
import { Check, Eye, Reply, X } from 'lucide-react';
import { Badge, Drawer, Empty, Notice, PrimaryButton, Section, Thumb, btn, card, field, fmtDate, fmtMoney, td, th, useAction, useLoad } from '../stock/stockUi';
import { DeskLog, ItemLink, NotAllowed, ReadLine, Results, type DeskProps } from './DeskUi';
import { LARGE_DISCOUNT, storeDeskApi, type BestOffer, type ManyResult } from './storeDeskApi';
import { marketplace } from './storeListApi';
import { useStoreMay } from './storeWorkspace';

/**
 * Offers buyers made on the store's listings, and offers the store can send
 * to buyers who watch a listing. Rules: docs/product/store-workspace.md
 */
type Answer = 'accept' | 'decline' | 'counter';
const HEADING: Record<Answer, string> = { accept: 'Accept the offer', decline: 'Decline the offer', counter: 'Make a counter-offer' };
const share = (o: BestOffer) => (o.offer && o.listPrice?.value ? Math.round((o.offer.value / o.listPrice.value) * 100) : null);

function AnswerPanel({ org, store, offer, answer, onClose, onSent }: DeskProps & { offer: BestOffer; answer: Answer; onClose: () => void; onSent: (message: string) => void }) {
  const offered = offer.offer?.value ?? 0;
  const currency = offer.offer?.currency ?? marketplace(store.marketplaceId).currency;
  const list = offer.listPrice?.value;
  // Half way between the offer and the listing price is the usual counter.
  const [price, setPrice] = useState(list && list > offered ? ((offered + list) / 2).toFixed(2) : '');
  const [message, setMessage] = useState('');
  const action = useAction();
  const counter = Number(price);
  const badCounter = answer === 'counter' && (!(counter > offered) || (list != null && counter >= list));
  async function send() {
    const out = await action.run(() => storeDeskApi.answerOffer(org, store.storeId, {
      itemId: offer.itemId, offerId: offer.offerId, action: answer, offered,
      ...(answer === 'counter' ? { price: counter, currency: offer.offer?.currency, quantity: offer.quantity } : {}),
      message: message.trim() || undefined,
    }));
    if (out) onSent(out.result);
  }
  return (
    <Drawer title={HEADING[answer]} subtitle={offer.itemTitle ?? offer.itemId} onClose={onClose}>
      <div className="space-y-4">
        <dl className={`${card} grid grid-cols-2 gap-3 text-sm`}>
          <div><dt className="text-xs text-slate-500">Buyer offers</dt><dd className="text-lg font-semibold tabular-nums">{fmtMoney(offered, currency)}{offer.quantity > 1 ? ` × ${offer.quantity}` : ''}</dd></div>
          <div><dt className="text-xs text-slate-500">Listing price</dt><dd className="text-lg font-semibold tabular-nums">{fmtMoney(list, offer.listPrice?.currency ?? currency)}</dd></div>
          <div><dt className="text-xs text-slate-500">Buyer</dt><dd>{offer.buyer}{offer.buyerFeedback != null ? ` (${offer.buyerFeedback})` : ''}</dd></div>
          <div><dt className="text-xs text-slate-500">Open until</dt><dd>{fmtDate(offer.expiresAt)}</dd></div>
        </dl>
        {offer.buyerMessage && <p className={`${card} whitespace-pre-wrap break-words text-sm`}><span className="block text-xs text-slate-500">The buyer wrote</span>{offer.buyerMessage}</p>}
        {answer === 'accept' && <p className="text-sm">Accepting sells {offer.quantity > 1 ? `${offer.quantity} of this item` : 'this item'} to {offer.buyer} for <strong>{fmtMoney(offered * offer.quantity, currency)}</strong>{list ? `, ${fmtMoney((list - offered) * offer.quantity, currency)} under the listing price` : ''}. eBay turns it into an order at once; it cannot be taken back.</p>}
        {answer === 'counter' && (
          <label className="block text-sm font-medium">Your price{offer.quantity > 1 ? ' for each' : ''}
            <input className={field} type="number" min="0.01" step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} />
            <span className="mt-1 block text-xs font-normal text-slate-500">{badCounter ? `Between the offer${list ? ` and the listing price of ${fmtMoney(list, currency)}` : ''}.` : 'The buyer can accept, decline or answer with another offer.'}</span>
          </label>
        )}
        <label className="block text-sm font-medium">Message to the buyer (optional)
          <textarea className={`${field} min-h-20`} maxLength={250} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <Notice error={action.error} />
        {answer === 'decline'
          ? <button type="button" className={`${btn} !border-red-300 !text-red-700 dark:!border-red-800 dark:!text-red-300`} disabled={action.busy} onClick={() => void send()}>{action.busy ? 'Sending…' : 'Decline the offer'}</button>
          : <PrimaryButton disabled={action.busy || badCounter} onClick={() => void send()}>{action.busy ? 'Sending…' : answer === 'accept' ? `Accept ${fmtMoney(offered, currency)}` : `Offer ${fmtMoney(counter || 0, currency)}`}</PrimaryButton>}
      </div>
    </Drawer>
  );
}

function BuyerOffers({ org, store, onSent, tick }: DeskProps & { onSent: (m: string) => void; tick: number }) {
  const may = useStoreMay();
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState<{ offer: BestOffer; answer: Answer } | null>(null);
  const { data, error, loading } = useLoad((signal) => storeDeskApi.offers(org, store.storeId, refresh > 0, signal), [org, store.storeId, refresh, tick]);
  const items = data?.items ?? [];
  const canAnswer = store.canEdit && may.answer;
  return (
    <Section title="Offers from buyers" actions={<ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)} />}>
      <Notice error={error} />
      {loading && !data ? <p role="status" className="text-sm">Reading offers from eBay…</p> : !items.length && !error ? <Empty title="No offer is waiting for an answer">Offers on listings that accept them appear here, soonest to expire first.</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem]">
            <thead><tr>{['Listing', 'Offer', 'Listing price', 'Buyer', 'Open until', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((o) => (
                <tr key={o.offerId} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={td}><span className="block max-w-sm truncate"><ItemLink store={store} itemId={o.itemId}>{o.itemTitle ?? o.itemId}</ItemLink></span>{o.buyerMessage && <span className="mt-1 line-clamp-2 block max-w-sm text-xs text-slate-500">"{o.buyerMessage}"</span>}</td>
                  <td className={`${td} whitespace-nowrap tabular-nums`}><strong>{fmtMoney(o.offer?.value, o.offer?.currency)}</strong>{o.quantity > 1 ? ` × ${o.quantity}` : ''}{share(o) != null && <span className="block text-xs text-slate-500">{share(o)}% of the price</span>}{o.kind === 'BuyerCounterOffer' && <Badge tone="violet">Counter from buyer</Badge>}</td>
                  <td className={`${td} tabular-nums`}>{fmtMoney(o.listPrice?.value, o.listPrice?.currency)}</td>
                  <td className={td}>{o.buyer}{o.buyerFeedback != null && <span className="block text-xs text-slate-500">Feedback {o.buyerFeedback}</span>}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(o.expiresAt)}</td>
                  <td className={td}>
                    {canAnswer && (
                      <span className="flex flex-wrap gap-1.5">
                        {may.listings && <button type="button" className={btn} onClick={() => setOpen({ offer: o, answer: 'accept' })}><Check className="h-4 w-4" /> Accept</button>}
                        {may.listings && <button type="button" className={btn} onClick={() => setOpen({ offer: o, answer: 'counter' })}><Reply className="h-4 w-4" /> Counter</button>}
                        <button type="button" className={btn} onClick={() => setOpen({ offer: o, answer: 'decline' })}><X className="h-4 w-4" /> Decline</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <AnswerPanel org={org} store={store} offer={open.offer} answer={open.answer} onClose={() => setOpen(null)} onSent={(m) => { setOpen(null); onSent(m); }} />}
    </Section>
  );
}

function WatcherOffers({ org, store, onSent }: DeskProps & { onSent: (m: string) => void }) {
  const may = useStoreMay();
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [percent, setPercent] = useState('10');
  const [message, setMessage] = useState('');
  const [out, setOut] = useState<ManyResult | null>(null);
  const action = useAction();
  const { data, error, loading } = useLoad((signal) => storeDeskApi.watchers(org, store.storeId, 1, refresh > 0, signal), [org, store.storeId, refresh]);
  const items = data?.items ?? [];
  const all = items.length > 0 && items.every((i) => selected.has(i.itemId));
  const off = Number(percent);
  const canSend = store.canEdit && may.promotions;
  const toggle = (id: string) => setSelected((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  async function send() {
    const ids = [...selected].slice(0, 50);
    const large = off > LARGE_DISCOUNT;
    if (!window.confirm(`Send ${off}% off to the buyers watching ${ids.length} listing${ids.length === 1 ? '' : 's'}? Each offer stays open for 2 days and a buyer who accepts has bought the item.${large ? `\n\n${off}% is a large discount.` : ''}`)) return;
    const done = await action.run(() => storeDeskApi.offerToWatchers(org, store.storeId, { itemIds: ids, percentOff: off, message: message.trim() || undefined, confirmLarge: large }));
    if (done) { setOut(done); setSelected(new Set()); setRefresh((n) => n + 1); onSent(`Offers sent for ${done.sent} listing${done.sent === 1 ? '' : 's'}`); }
  }
  return (
    <Section title="Offers to buyers who watch a listing" actions={<ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)} />}>
      <p className="text-sm text-slate-500">eBay lists the listings with watchers or carts that can get an offer now. One listing can get an offer about every 5 days.</p>
      <Notice error={error || action.error} />
      <Results out={out} noun="listing" />
      {loading && !data ? <p role="status" className="text-sm">Asking eBay which listings can get an offer…</p> : !items.length && !error ? <Empty title="No listing can get an offer right now" /> : (
        <>
          {canSend && (
            <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <label className="block text-sm font-medium">Percent off<input className={`${field} w-24`} type="number" min="5" max="90" step="1" value={percent} onChange={(e) => setPercent(e.target.value)} /></label>
              <label className="block min-w-[14rem] flex-1 text-sm font-medium">Message (optional)<input className={field} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="A short note the buyer sees with the offer" /></label>
              <PrimaryButton disabled={action.busy || !selected.size || !(off >= 5 && off <= 90) || selected.size > 50} title={selected.size > 50 ? 'At most 50 listings at a time' : undefined} onClick={() => void send()}><Eye className="h-4 w-4" /> {action.busy ? 'Sending…' : `Send to ${selected.size} listing${selected.size === 1 ? '' : 's'}`}</PrimaryButton>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem]">
              <thead><tr>
                {canSend && <th className={th}><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSelected(all ? new Set() : new Set(items.map((i) => i.itemId)))} /></th>}
                {['Listing', 'Price', 'After the offer'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}
              </tr></thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.itemId} className="border-t border-slate-200 dark:border-slate-800">
                    {canSend && <td className={td}><input type="checkbox" aria-label={`Select ${i.title ?? i.itemId}`} checked={selected.has(i.itemId)} onChange={() => toggle(i.itemId)} /></td>}
                    <td className={td}><span className="flex items-center gap-3"><Thumb src={i.imageUrl} alt="" /><span className="min-w-0"><span className="block max-w-md truncate"><ItemLink store={store} itemId={i.itemId}>{i.title ?? i.itemId}</ItemLink></span><span className="text-xs text-slate-500">{[i.sku, i.itemId].filter(Boolean).join(' · ')}</span></span></span></td>
                    <td className={`${td} tabular-nums`}>{fmtMoney(i.price, i.currency)}</td>
                    <td className={`${td} tabular-nums`}>{i.price != null && off >= 5 ? fmtMoney(Number(i.price) * (1 - off / 100), i.currency) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data && data.total > items.length && <p className="text-xs text-slate-500">Showing the first {items.length} of {data.total.toLocaleString()}.</p>}
        </>
      )}
    </Section>
  );
}

export default function StoreOffers({ org, store }: DeskProps) {
  const may = useStoreMay();
  const [sent, setSent] = useState('');
  const [tick, setTick] = useState(0);
  const done = (m: string) => { setSent(m); setTick((n) => n + 1); };
  return (
    <div className="space-y-4">
      <Notice message={sent} />
      {may.buyers ? <BuyerOffers org={org} store={store} tick={tick} onSent={done} /> : <NotAllowed what="see offers from buyers" />}
      <WatcherOffers org={org} store={store} onSent={done} />
      <DeskLog org={org} store={store} kind={may.buyers ? 'buyers' : 'promotions'} tick={tick} />
    </div>
  );
}
