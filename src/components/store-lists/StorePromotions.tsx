import { useState } from 'react';
import { Megaphone, Pause, Play, Plus, Tag, XCircle } from 'lucide-react';
import { Badge, Drawer, Empty, Notice, PrimaryButton, Section, Stat, btn, card, field, fmtDate, fmtDay, fmtMoney, td, th, useAction, useLoad } from '../stock/stockUi';
import { Choice, DeskLog, ItemLink, ListingsInput, ReadLine, type DeskProps } from './DeskUi';
import { LARGE_AD_RATE, LARGE_DISCOUNT, itemNumbers, storeDeskApi, type Amount, type Campaign, type DeskListing, type DiscountDraft, type DiscountKind, type Promotion } from './storeDeskApi';
import { marketplace } from './storeListApi';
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

const DISCOUNT = {
  volume: ['Volume pricing', 'Buy more of the same item, save more. eBay shows the steps on the listing.'],
  order: ['Order discount', 'Buy several items or spend an amount, save on the whole order.'],
  coupon: ['Coupon', 'A code the buyer types at checkout.'],
} as const;
const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

/** Volume pricing, an order discount or a coupon. The server checks the combination again. */
function DiscountPanel({ org, store, kind, onClose, onDone }: DeskProps & { kind: DiscountKind; onClose: () => void; onDone: (m: string) => void }) {
  const currency = marketplace(store.marketplaceId).currency;
  const [name, setName] = useState(kind === 'volume' ? 'Buy more, save more' : kind === 'order' ? 'Buy 2 or more, save 10%' : 'Extra 5% off');
  const [end, setEnd] = useState(local(inDays(30)));
  const [scope, setScope] = useState<'listings' | 'store'>('listings');
  const [typed, setTyped] = useState('');
  const [tiers, setTiers] = useState(['10', '15', '20']);
  const [how, setHow] = useState<'percent' | 'amount'>('percent');
  const [off, setOff] = useState(kind === 'coupon' ? '5' : '10');
  const [when, setWhen] = useState<'quantity' | 'amount'>('quantity');
  const [min, setMin] = useState('2');
  const [max, setMax] = useState('');
  const [code, setCode] = useState('');
  const [hidden, setHidden] = useState(false);
  const action = useAction();
  const ids = itemNumbers(typed);
  const whole = scope === 'store';
  const steps = tiers.map(num).map((p, i) => ({ quantity: i + 2, percentOff: p })).filter((t): t is { quantity: number; percentOff: number } => !!t.percentOff);
  const largest = kind === 'volume' ? Math.max(0, ...steps.map((t) => t.percentOff)) : how === 'percent' ? Number(off) || 0 : 0;
  const ready = name.trim().length >= 3 && !!end && (whole || (ids.length > 0 && ids.length <= 500))
    && (kind === 'volume' ? steps.length > 0 && steps[0].quantity === 2 : Number(off) > 0)
    && (kind !== 'order' || Number(min) > 0) && (kind !== 'coupon' || /^[A-Z0-9]{4,15}$/.test(code));
  const summary = () => {
    if (kind === 'volume') return steps.map((t) => `${t.percentOff}% off for ${t.quantity}${t.quantity === 4 ? ' or more' : ''}`).join(', ');
    const saving = how === 'percent' ? `${off}% off` : `${fmtMoney(Number(off), currency)} off`;
    if (kind === 'coupon') return `${saving} with code ${code}${when === 'amount' && min ? ` on ${fmtMoney(Number(min), currency)} or more` : ''}`;
    return `${saving} when a buyer ${when === 'quantity' ? `buys ${min} or more items` : `spends ${fmtMoney(Number(min), currency)} or more`}`;
  };
  const draft = (confirmLarge: boolean): DiscountDraft => ({
    kind, name: name.trim(), endDate: new Date(end).toISOString(), confirmLarge, ...(whole ? { wholeStore: true } : { itemIds: ids }),
    ...(kind === 'volume' ? { tiers: steps } : how === 'percent' ? { percentOff: Number(off) } : { amountOff: Number(off) }),
    ...(kind === 'order' ? (when === 'quantity' ? { minQuantity: Number(min) } : { minAmount: Number(min) }) : {}),
    ...(kind === 'coupon' ? { couponCode: code, privateCoupon: hidden, ...(when === 'amount' && num(min) ? { minAmount: Number(min) } : {}), ...(num(max) ? { maxDiscount: Number(max) } : {}) } : {}),
  });
  /**
   * The first try is sent without the extra "yes". When the server answers
   * that it needs one (a large discount, the whole store, the price floor),
   * its words are shown and the button becomes "Yes, create it anyway".
   */
  async function create(confirmed = false) {
    if (!confirmed) {
      const what = whole ? `every listing of ${store.storeName}` : `${ids.length} listing${ids.length === 1 ? '' : 's'}`;
      if (!window.confirm(`Create this on eBay for ${what}, until ${fmtDate(new Date(end).toISOString())}?\n\n${summary()}`)) return;
    }
    const out = await action.run(() => storeDeskApi.createDiscount(org, store.storeId, draft(confirmed)));
    if (out) onDone(out.result);
  }
  const needsConfirm = /Confirm it to go on\.$/.test(action.error);
  return (
    <Drawer title={`New ${DISCOUNT[kind][0].toLowerCase()}`} subtitle={store.storeName} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <p className="text-sm text-slate-500">{DISCOUNT[kind][1]}</p>
        <label className="block text-sm font-medium">Name (buyers see it)<input className={field} required minLength={3} maxLength={90} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {kind === 'volume' ? (
          <fieldset className="grid gap-3 sm:grid-cols-3">
            <legend className="mb-1 text-sm font-medium">Percent off when a buyer takes</legend>
            {tiers.map((t, i) => (
              <label key={i} className="block text-sm">{i + 2}{i === 2 ? ' or more' : ''}
                <input className={field} type="number" min="1" max="80" step="1" value={t} onChange={(e) => setTiers(tiers.map((x, j) => (j === i ? e.target.value : x)))} />
              </label>
            ))}
            <p className="text-xs text-slate-500 sm:col-span-3">Leave a later step empty to stop there. A larger quantity cannot save less.</p>
          </fieldset>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Choice label="Kind of saving" value={how} options={[['percent', 'Percent off'], ['amount', `${currency} off`]] as const} onChange={setHow} /></div>
              <label className="block text-sm font-medium">{how === 'percent' ? 'Percent off the order' : `Amount off the order (${currency})`}<input className={field} type="number" min="1" max={how === 'percent' ? 80 : undefined} step={how === 'percent' ? 1 : 0.01} required value={off} onChange={(e) => setOff(e.target.value)} /></label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Choice label="When it applies" value={when} options={(kind === 'order' ? [['quantity', 'Items bought'], ['amount', 'Amount spent']] : [['quantity', 'Any order'], ['amount', 'Amount spent']]) as ReadonlyArray<readonly ['quantity' | 'amount', string]>} onChange={setWhen} /></div>
              {(kind === 'order' || when === 'amount') && <label className="block text-sm font-medium">{when === 'quantity' ? 'At least this many items' : `At least this much (${currency})`}<input className={field} type="number" min="1" step={when === 'quantity' ? 1 : 0.01} required value={min} onChange={(e) => setMin(e.target.value)} /></label>}
            </div>
          </>
        )}
        {kind === 'coupon' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-medium">Code<input className={`${field} font-mono uppercase`} required maxLength={15} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} placeholder="WINTER5" /><span className="mt-1 block text-xs font-normal text-slate-500">4 to 15 capital letters and digits.</span></label>
            <label className="block text-sm font-medium">Most one order can save ({currency}, optional)<input className={field} type="number" min="1" step="0.01" value={max} onChange={(e) => setMax(e.target.value)} /></label>
            <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-1" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> <span>Only for people who are given the code<span className="block text-xs text-slate-500">Otherwise eBay shows the code on the listings.</span></span></label>
          </div>
        )}
        <label className="block text-sm font-medium">Ends<input className={field} type="datetime-local" required value={end} min={local(inDays(0))} onChange={(e) => setEnd(e.target.value)} /></label>
        <Choice label="Which listings" value={scope} options={[['listings', 'Chosen listings'], ['store', 'The whole store']] as const} onChange={setScope} />
        {whole
          ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">It applies to every listing of the store, also ones added later.</p>
          : <ListingsInput chosen={[]} value={typed} onChange={setTyped} />}
        {largest > LARGE_DISCOUNT && <p className="text-sm text-amber-700 dark:text-amber-300">{largest}% is a large discount. You are asked once more before it is sent.</p>}
        <p className="text-xs text-slate-500">It starts within minutes. {kind !== 'volume' && 'eBay shows a banner for it, with a photo of one of the listings.'}</p>
        <Notice error={action.error} />
        {needsConfirm
          ? <PrimaryButton disabled={action.busy} onClick={() => void create(true)}>{action.busy ? 'Creating…' : 'Yes, create it anyway'}</PrimaryButton>
          : <PrimaryButton type="submit" disabled={action.busy || !ready}>{action.busy ? 'Creating…' : `Create the ${DISCOUNT[kind][0].toLowerCase()} on eBay`}</PrimaryButton>}
      </form>
    </Drawer>
  );
}

function DiscountDetailsPanel({ org, store, promotion, onClose }: DeskProps & { promotion: Promotion; onClose: () => void }) {
  const { data, error, loading } = useLoad((signal) => storeDeskApi.discount(org, store.storeId, promotion.id, signal), [org, store.storeId, promotion.id]);
  return (
    <Drawer wide title={promotion.name} subtitle={`${KIND[promotion.type] ?? word(promotion.type)} · ${fmtDate(promotion.startDate)} to ${fmtDate(promotion.endDate)}`} onClose={onClose}>
      <div className="space-y-3">
        <Notice error={error} />
        {loading && !data ? <p role="status" className="text-sm">Reading it from eBay…</p> : data && (
          <>
            {data.couponCode && <p className="text-sm">Code <strong className="font-mono">{data.couponCode}</strong>{data.privateCoupon ? ' (only for people who are given it)' : ' (shown on the listings)'}</p>}
            <ul className={`${card} space-y-1 text-sm`}>
              {data.rules.map((r, i) => (
                <li key={i}>
                  <strong>{r.percentOff != null ? `${r.percentOff}% off` : r.amountOff ? `${money(r.amountOff)} off` : 'A saving'}</strong>
                  {r.minAmount ? ` on ${money(r.minAmount)} or more` : r.minQuantity && r.minQuantity > 1 ? ` for ${r.minQuantity} or more${data.sameItemOnly ? ' of the same item' : ' items'}` : ''}
                  {r.maxDiscount ? `, at most ${money(r.maxDiscount)}` : ''}
                </li>
              ))}
            </ul>
            <p className="text-sm">{data.wholeStore ? 'Applies to the listings eBay selects for the whole store.' : `Applies to ${data.listingCount.toLocaleString()} listing${data.listingCount === 1 ? '' : 's'}.`}</p>
            {data.listings.length > 0 && (
              <ul className={`${card} max-h-[50vh] space-y-2 overflow-y-auto`}>
                {data.listings.map((l) => <li key={l.itemId} className="flex items-center justify-between gap-3 text-sm"><span className="min-w-0 truncate"><ItemLink store={store} itemId={l.itemId}>{l.title ?? l.itemId}</ItemLink></span><span className="shrink-0 tabular-nums text-slate-500">{fmtMoney(l.price, l.currency)}</span></li>)}
              </ul>
            )}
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
  const [discount, setDiscount] = useState<DiscountKind | null>(null);
  const action = useAction();
  const { data, error, loading } = useLoad(
    (signal) => storeDeskApi.promotions(org, store.storeId, { status: state || undefined, offset: 0, refresh: refresh > 0 }, signal), [org, store.storeId, state, refresh, tick]);
  const items = data?.items ?? [];
  const s = data?.summary;
  const canRun = store.canEdit && may.promotions;
  async function end(p: Promotion) {
    if (!window.confirm(p.isSale ? `End "${p.name}" now? eBay puts the prices back to what they were.` : `End "${p.name}" now? Buyers no longer get this discount.`)) return;
    const out = await action.run(() => (p.isSale ? storeDeskApi.endSale(org, store.storeId, p.id) : storeDeskApi.endDiscount(org, store.storeId, p.id)));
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
      {canRun && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-500">Also new:</span>
          {(Object.keys(DISCOUNT) as DiscountKind[]).map((k) => <button key={k} type="button" className={btn} onClick={() => setDiscount(k)}><Plus className="h-4 w-4" /> {DISCOUNT[k][0]}</button>)}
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
                  <td className={td}><button type="button" className="max-w-sm truncate text-left text-blue-700 hover:underline dark:text-blue-300" onClick={() => setDetails(p)}>{p.name}</button>{p.couponCode && <span className="block text-xs text-slate-500">Code {p.couponCode}</span>}</td>
                  <td className={td}>{KIND[p.type] ?? word(p.type)}</td>
                  <td className={td}><Badge tone={TONE[p.status] ?? 'slate'}>{word(p.status)}</Badge></td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(p.startDate)}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(p.endDate)}</td>
                  <td className={td}>
                    {canRun && (
                      <span className="flex flex-wrap gap-1.5">
                        {p.canEnd && <button type="button" className={btn} disabled={action.busy} onClick={() => void end(p)}><XCircle className="h-4 w-4" /> End</button>}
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
      {creating && <SalePanel org={org} store={store} chosen={creating} onClose={() => { setCreating(null); onHandled(); }} onDone={(m) => { setCreating(null); onHandled(); onDone(m); }} />}
      {details && (details.isSale
        ? <SaleDetailsPanel org={org} store={store} promotion={details} onClose={() => setDetails(null)} />
        : <DiscountDetailsPanel org={org} store={store} promotion={details} onClose={() => setDetails(null)} />)}
      {discount && <DiscountPanel org={org} store={store} kind={discount} onClose={() => setDiscount(null)} onDone={(m) => { setDiscount(null); onDone(m); }} />}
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
