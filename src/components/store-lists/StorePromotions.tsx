import { useState } from 'react';
import { Megaphone, Pause, Play, Plus, Tag, XCircle } from 'lucide-react';
import { Badge, Drawer, Empty, Notice, PrimaryButton, Section, Stat, btn, card, field, fmtDate, fmtDay, fmtMoney, td, th, useAction, useLoad } from '../stock/stockUi';
import { Choice, DeskLog, ItemLink, ListingsInput, ReadLine, type DeskProps } from './DeskUi';
import { LARGE_AD_RATE, LARGE_DISCOUNT, itemNumbers, storeDeskApi, type Amount, type Campaign, type DeskListing, type Promotion } from './storeDeskApi';
import { useStoreMay } from './storeWorkspace';

/**
 * Sales and discounts, and promoted listings, of one store. Listings chosen
 * in "Live on eBay" arrive here as `handoff`. Rules: docs/product/store-workspace.md
 */
export type PromotionHandoff = { kind: 'sale' | 'ads'; items: DeskListing[] } | null;

const money = (a: Amount | null | undefined) => (a ? fmtMoney(a.value, a.currency) : '—');
const KIND: Record<string, string> = { MARKDOWN_SALE: 'Sale', ORDER_DISCOUNT: 'Order discount', VOLUME_DISCOUNT: 'Volume pricing', CODED_COUPON: 'Coupon' };
const TONE: Record<string, string> = { RUNNING: 'green', SCHEDULED: 'blue', PAUSED: 'amber', DRAFT: 'slate', ENDED: 'slate', INVALID: 'red' };
const word = (s: string) => (s ? s[0] + s.slice(1).toLowerCase().replace(/_/g, ' ') : '—');
const STATES = [['', 'All'], ['RUNNING', 'Running'], ['SCHEDULED', 'Scheduled'], ['PAUSED', 'Paused'], ['ENDED', 'Ended']] as const;
type State = (typeof STATES)[number][0];
const LENGTHS = [3, 7, 14, 30] as const;
const inDays = (n: number) => new Date(Date.now() + n * 86400_000);
/** `2026-12-31T23:59` in local time, as a date-and-time box wants it. */
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function SalePanel({ org, store, chosen, onClose, onDone }: DeskProps & { chosen: DeskListing[]; onClose: () => void; onDone: (m: string) => void }) {
  const [name, setName] = useState(`Sale ending ${fmtDay(inDays(7).toISOString())}`);
  const [percent, setPercent] = useState('10');
  const [end, setEnd] = useState(local(inDays(7)));
  const [scope, setScope] = useState<'listings' | 'store'>('listings');
  const [typed, setTyped] = useState('');
  const action = useAction();
  const off = Number(percent);
  const ids = chosen.length ? chosen.map((c) => c.itemId) : itemNumbers(typed);
  const wholeStore = scope === 'store' && !chosen.length;
  const ready = name.trim().length >= 3 && off >= 5 && off <= 80 && Number.isInteger(off) && !!end && (wholeStore || (ids.length > 0 && ids.length <= 500));
  async function create() {
    const large = off > LARGE_DISCOUNT || wholeStore;
    const what = wholeStore ? `every listing of ${store.storeName}` : `${ids.length} listing${ids.length === 1 ? '' : 's'}`;
    if (!window.confirm(`Put ${what} on sale at ${off}% off until ${fmtDate(new Date(end).toISOString())}?\n\nBuyers see the lower price within minutes of the start. eBay puts the prices back when the sale ends.`)) return;
    const out = await action.run(() => storeDeskApi.createSale(org, store.storeId, {
      name: name.trim(), percentOff: off, endDate: new Date(end).toISOString(),
      ...(wholeStore ? { wholeStore: true } : { itemIds: ids }), confirmLarge: large,
    }));
    if (out) onDone(out.result);
  }
  return (
    <Drawer title="New sale" subtitle={store.storeName} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label className="block text-sm font-medium">Name (buyers see it)<input className={field} required minLength={3} maxLength={90} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium">Percent off<input className={field} type="number" min="5" max="80" step="1" required value={percent} onChange={(e) => setPercent(e.target.value)} /><span className="mt-1 block text-xs font-normal text-slate-500">Whole numbers from 5 to 80.</span></label>
          <label className="block text-sm font-medium">Ends<input className={field} type="datetime-local" required value={end} min={local(inDays(0))} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-500">Run for</span>
          {LENGTHS.map((d) => <button key={d} type="button" className={btn} onClick={() => { setEnd(local(inDays(d))); setName(`Sale ending ${fmtDay(inDays(d).toISOString())}`); }}>{d} days</button>)}
        </div>
        {!chosen.length && <Choice label="What is on sale" value={scope} options={[['listings', 'Chosen listings'], ['store', 'The whole store']] as const} onChange={setScope} />}
        {wholeStore
          ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">Every listing of the store, also ones added while the sale runs, is reduced by {off || '…'}%.</p>
          : <ListingsInput chosen={chosen} value={typed} onChange={setTyped} />}
        {ids.length > 500 && !wholeStore && <p className="text-sm text-red-700 dark:text-red-300">At most 500 listings in one sale.</p>}
        {off > LARGE_DISCOUNT && <p className="text-sm text-amber-700 dark:text-amber-300">{off}% is a large discount. You are asked once more before it is sent.</p>}
        <p className="text-xs text-slate-500">The sale starts within minutes. A price is reduced only where eBay allows it for the listing; the result is in the list afterwards.</p>
        <Notice error={action.error} />
        <PrimaryButton type="submit" disabled={action.busy || !ready}>{action.busy ? 'Creating…' : 'Create the sale on eBay'}</PrimaryButton>
      </form>
    </Drawer>
  );
}

function SaleDetailsPanel({ org, store, promotion, onClose }: DeskProps & { promotion: Promotion; onClose: () => void }) {
  const { data, error, loading } = useLoad((signal) => storeDeskApi.sale(org, store.storeId, promotion.id, signal), [org, store.storeId, promotion.id]);
  return (
    <Drawer wide title={promotion.name} subtitle={`${fmtDate(promotion.startDate)} to ${fmtDate(promotion.endDate)}`} onClose={onClose}>
      <div className="space-y-3">
        <Notice error={error} />
        {loading && !data ? <p role="status" className="text-sm">Reading the sale from eBay…</p> : data && (
          <>
            <p className="text-sm">{data.discounts.map((d) => (d.percentOff != null ? `${d.percentOff}% off` : d.amountOff ? `${money(d.amountOff)} off` : 'A discount')).join(', ')} on {data.wholeStore ? 'every listing of the store' : `${data.listingCount.toLocaleString()} listing${data.listingCount === 1 ? '' : 's'}`}.</p>
            {data.listings.length > 0 && (
              <ul className={`${card} max-h-[60vh] space-y-2 overflow-y-auto`}>
                {data.listings.map((l) => <li key={l.itemId} className="flex items-center justify-between gap-3 text-sm"><span className="min-w-0 truncate"><ItemLink store={store} itemId={l.itemId}>{l.title ?? l.itemId}</ItemLink></span><span className="shrink-0 tabular-nums text-slate-500">{fmtMoney(l.price, l.currency)}</span></li>)}
              </ul>
            )}
            {data.listingCount > data.listings.length && <p className="text-xs text-slate-500">The first {data.listings.length} are shown.</p>}
          </>
        )}
      </div>
    </Drawer>
  );
}

function Sales({ org, store, handoff, onHandled, onDone, tick }: DeskProps & { handoff: DeskListing[] | null; onHandled: () => void; onDone: (m: string) => void; tick: number }) {
  const may = useStoreMay();
  const [state, setState] = useState<State>('');
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState<DeskListing[] | null>(handoff);
  const [details, setDetails] = useState<Promotion | null>(null);
  const action = useAction();
  const { data, error, loading } = useLoad(
    (signal) => storeDeskApi.promotions(org, store.storeId, { status: state || undefined, offset: 0, refresh: refresh > 0 }, signal), [org, store.storeId, state, refresh, tick]);
  const items = data?.items ?? [];
  const s = data?.summary;
  const canRun = store.canEdit && may.promotions;
  async function end(p: Promotion) {
    if (!window.confirm(`End "${p.name}" now? eBay puts the prices back to what they were.`)) return;
    const out = await action.run(() => storeDeskApi.endSale(org, store.storeId, p.id));
    if (out) onDone(out.result);
  }
  async function pause(p: Promotion) {
    const to = p.status === 'PAUSED' ? 'resume' : 'pause';
    const out = await action.run(() => storeDeskApi.pausePromotion(org, store.storeId, p.id, to));
    if (out) onDone(out.result);
  }
  return (
    <Section title="Sales and discounts" actions={
      <>
        <ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)} />
        {canRun && <PrimaryButton onClick={() => setCreating([])}><Plus className="h-4 w-4" /> New sale</PrimaryButton>}
      </>}>
      {s && (s.total || s.withPromotion) && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Sold with a promotion" value={money(s.withPromotion)} hint={s.lift ? `${s.lift} of all sales` : undefined} />
          <Stat label="Sold without" value={money(s.withoutPromotion)} />
          <Stat label="All sales in eBay's report" value={money(s.total)} hint={s.updatedAt ? `Updated ${fmtDate(s.updatedAt)}` : undefined} />
        </div>
      )}
      <Choice label="Which promotions" value={state} options={STATES} onChange={setState} />
      <Notice error={error || action.error} />
      {loading && !data ? <p role="status" className="text-sm">Reading promotions from eBay…</p> : !items.length && !error ? <Empty title="No promotions of this kind">A sale lowers the price of chosen listings for a set time and shows the old price crossed out.</Empty> : (
        <div className="overflow-x-auto" aria-busy={loading}>
          <table className="w-full min-w-[48rem]">
            <thead><tr>{['Promotion', 'Kind', 'Status', 'From', 'Until', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={td}>{p.canEnd ? <button type="button" className="max-w-sm truncate text-left text-blue-700 hover:underline dark:text-blue-300" onClick={() => setDetails(p)}>{p.name}</button> : <span className="block max-w-sm truncate">{p.name}</span>}{p.couponCode && <span className="block text-xs text-slate-500">Code {p.couponCode}</span>}</td>
                  <td className={td}>{KIND[p.type] ?? word(p.type)}</td>
                  <td className={td}><Badge tone={TONE[p.status] ?? 'slate'}>{word(p.status)}</Badge></td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(p.startDate)}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(p.endDate)}</td>
                  <td className={td}>
                    {canRun && (
                      <span className="flex flex-wrap gap-1.5">
                        {p.canEnd && p.status !== 'ENDED' && <button type="button" className={btn} disabled={action.busy} onClick={() => void end(p)}><XCircle className="h-4 w-4" /> End</button>}
                        {p.canPause && <button type="button" className={btn} disabled={action.busy} onClick={() => void pause(p)}>{p.status === 'PAUSED' ? <><Play className="h-4 w-4" /> Resume</> : <><Pause className="h-4 w-4" /> Pause</>}</button>}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > items.length && <p className="text-xs text-slate-500">The newest {items.length} of {data.total.toLocaleString()} are shown.</p>}
      <p className="text-xs text-slate-500">Order discounts, volume pricing and coupons are set up on eBay; here they can be paused and resumed.</p>
      {creating && <SalePanel org={org} store={store} chosen={creating} onClose={() => { setCreating(null); onHandled(); }} onDone={(m) => { setCreating(null); onHandled(); onDone(m); }} />}
      {details && <SaleDetailsPanel org={org} store={store} promotion={details} onClose={() => setDetails(null)} />}
    </Section>
  );
}

function AdsPanel({ org, store, campaigns, chosen, onClose, onDone }: DeskProps & { campaigns: Campaign[]; chosen: DeskListing[]; onClose: () => void; onDone: (m: string) => void }) {
  const open = campaigns.filter((c) => c.canAddListings);
  const [campaignId, setCampaignId] = useState(open[0]?.id ?? 'new');
  const [name, setName] = useState(`${store.storeName} ${fmtDay(new Date().toISOString())}`);
  const campaign = open.find((c) => c.id === campaignId);
  const [rate, setRate] = useState(String(campaign?.ratePercent ?? 5));
  const [typed, setTyped] = useState('');
  const [refused, setRefused] = useState<Array<{ itemId: string; reason: string }>>([]);
  const action = useAction();
  const percent = Number(rate);
  const ids = chosen.length ? chosen.map((c) => c.itemId) : itemNumbers(typed);
  const ready = percent >= 2 && percent <= 100 && ids.length > 0 && ids.length <= 500 && (campaignId !== 'new' || name.trim().length >= 3);
  async function add() {
    const large = percent > LARGE_AD_RATE;
    if (!window.confirm(`Advertise ${ids.length} listing${ids.length === 1 ? '' : 's'} at ${percent}%?\n\neBay keeps ${percent}% of the sale price, on top of its usual fees, each time an ad leads to a sale within 30 days. Nothing is charged for views or clicks.`)) return;
    const out = await action.run(async () => {
      let id = campaignId;
      if (id === 'new') {
        const made = await storeDeskApi.createCampaign(org, store.storeId, { name: name.trim(), ratePercent: percent, confirmLarge: large });
        if (!made.id) throw new Error('eBay created the campaign but did not return its number. Read the list again and add the listings to it.');
        id = made.id;
      }
      return storeDeskApi.campaignListings(org, store.storeId, id, { action: 'add', itemIds: ids, ratePercent: percent, confirmLarge: large });
    });
    if (!out) return;
    if (out.refused.length) { setRefused(out.refused); action.setMessage(out.result); } else onDone(out.result);
  }
  return (
    <Drawer title="Promote listings" subtitle={store.storeName} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <label className="block text-sm font-medium">Campaign
          <select className={field} value={campaignId} onChange={(e) => { setCampaignId(e.target.value); const c = open.find((x) => x.id === e.target.value); if (c?.ratePercent) setRate(String(c.ratePercent)); }}>
            {open.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.ratePercent ?? '?'}%)</option>)}
            <option value="new">A new campaign…</option>
          </select>
        </label>
        {campaignId === 'new' && <label className="block text-sm font-medium">Campaign name<input className={field} required minLength={3} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>}
        <label className="block text-sm font-medium">Ad rate, percent of the sale price
          <input className={field} type="number" min="2" max="100" step="0.1" required value={rate} onChange={(e) => setRate(e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-slate-500">Paid only when an ad leads to a sale. {percent > LARGE_AD_RATE ? `${percent}% is high: you are asked once more.` : 'Most sellers use 2 to 10%.'}</span>
        </label>
        <ListingsInput chosen={chosen} value={typed} onChange={setTyped} />
        <Notice error={action.error} message={action.message} />
        {refused.length > 0 && <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-red-700 dark:text-red-300">{refused.map((r) => <li key={r.itemId}><strong>{r.itemId}</strong>: {r.reason}</li>)}</ul>}
        <PrimaryButton type="submit" disabled={action.busy || !ready}>{action.busy ? 'Sending…' : `Promote ${ids.length || ''} listing${ids.length === 1 ? '' : 's'}`}</PrimaryButton>
      </form>
    </Drawer>
  );
}

function Ads({ org, store, handoff, onHandled, onDone, tick }: DeskProps & { handoff: DeskListing[] | null; onHandled: () => void; onDone: (m: string) => void; tick: number }) {
  const may = useStoreMay();
  const [showEnded, setShowEnded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [adding, setAdding] = useState<DeskListing[] | null>(handoff);
  const action = useAction();
  const { data, error, loading } = useLoad((signal) => storeDeskApi.campaigns(org, store.storeId, { refresh: refresh > 0 }, signal), [org, store.storeId, refresh, tick]);
  const all = data?.items ?? [];
  const items = showEnded ? all : all.filter((c) => c.status !== 'ENDED');
  const canRun = store.canEdit && may.promotions;
  async function change(c: Campaign, to: 'pause' | 'resume' | 'end') {
    if (to === 'end' && !window.confirm(`End the campaign "${c.name}"? Its listings stop being advertised and it cannot be started again.`)) return;
    const out = await action.run(() => storeDeskApi.campaignState(org, store.storeId, c.id, to));
    if (out) onDone(out.result);
  }
  return (
    <Section title="Promoted listings" actions={
      <>
        <ReadLine readAt={data?.readAt} loading={loading} onRefresh={() => setRefresh((n) => n + 1)} />
        {canRun && <PrimaryButton onClick={() => setAdding([])}><Megaphone className="h-4 w-4" /> Promote listings</PrimaryButton>}
      </>}>
      <Notice error={error || action.error} />
      {loading && !data ? <p role="status" className="text-sm">Reading campaigns from eBay…</p> : !items.length && !error ? <Empty title={all.length ? 'No campaign is running' : 'No campaigns yet'}>Promoted listings appear higher in search; eBay takes the ad rate only when an ad leads to a sale.</Empty> : (
        <div className="overflow-x-auto" aria-busy={loading}>
          <table className="w-full min-w-[48rem]">
            <thead><tr>{['Campaign', 'Kind', 'Ad rate', 'Status', 'Since', ''].map((h, i) => <th key={h || i} scope="col" className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id} className="border-t border-slate-200 dark:border-slate-800">
                  <td className={td}><span className="block max-w-sm truncate">{c.name}</span><span className="text-xs text-slate-500">{[c.marketplaceId?.replace('EBAY_', ''), c.byRule ? 'eBay picks the listings by rule' : null].filter(Boolean).join(' · ')}</span></td>
                  <td className={td}>{c.kind === 'priority' ? 'Priority (per click)' : 'General (per sale)'}</td>
                  <td className={`${td} tabular-nums`}>{c.ratePercent != null ? `${c.ratePercent}%` : c.rateCapPercent != null ? `Set by eBay, up to ${c.rateCapPercent}%` : '—'}</td>
                  <td className={td}><Badge tone={TONE[c.status] ?? 'slate'}>{word(c.status)}</Badge></td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(c.startDate)}</td>
                  <td className={td}>
                    {canRun && c.status !== 'ENDED' && (
                      <span className="flex flex-wrap gap-1.5">
                        {c.status === 'RUNNING' && <button type="button" className={btn} disabled={action.busy} onClick={() => void change(c, 'pause')}><Pause className="h-4 w-4" /> Pause</button>}
                        {c.status === 'PAUSED' && <button type="button" className={btn} disabled={action.busy} onClick={() => void change(c, 'resume')}><Play className="h-4 w-4" /> Resume</button>}
                        <button type="button" className={btn} disabled={action.busy} onClick={() => void change(c, 'end')}><XCircle className="h-4 w-4" /> End</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {all.some((c) => c.status === 'ENDED') && <button type="button" className="text-sm text-blue-700 underline dark:text-blue-300" onClick={() => setShowEnded((v) => !v)}>{showEnded ? 'Hide' : 'Show'} ended campaigns</button>}
      <p className="text-xs text-slate-500">Campaigns paid per click and ones where eBay sets the rate are managed on eBay; here they can be paused, resumed and ended.</p>
      {adding && data && <AdsPanel org={org} store={store} campaigns={all} chosen={adding} onClose={() => { setAdding(null); onHandled(); }} onDone={(m) => { setAdding(null); onHandled(); onDone(m); }} />}
    </Section>
  );
}

export default function StorePromotions({ org, store, handoff, onHandled }: DeskProps & { handoff: PromotionHandoff; onHandled: () => void }) {
  const [sent, setSent] = useState('');
  const [tick, setTick] = useState(0);
  const done = (m: string) => { setSent(m); setTick((n) => n + 1); };
  return (
    <div className="space-y-4">
      <Notice message={sent} />
      <Sales org={org} store={store} tick={tick} handoff={handoff?.kind === 'sale' ? handoff.items : null} onHandled={onHandled} onDone={done} />
      <Ads org={org} store={store} tick={tick} handoff={handoff?.kind === 'ads' ? handoff.items : null} onHandled={onHandled} onDone={done} />
      <DeskLog org={org} store={store} kind="promotions" tick={tick} />
    </div>
  );
}

export const PROMOTION_TOOLS = { sale: { label: 'Put on sale', icon: Tag }, ads: { label: 'Promote', icon: Megaphone } } as const;
